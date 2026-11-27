using System.Text;
using System.Text.Json.Serialization;
using Markdig;
using Markdig.Parsers;
using Markdig.Extensions.Mathematics;
using Markdig.Syntax;
using Markdig.Syntax.Inlines;

namespace Moji;

internal sealed class OutputIndex
{
    internal sealed record TocItem([property: JsonPropertyName("title")] string Title,
                                   [property: JsonPropertyName("level")] int Level);

    const int MaximumDefinitions = 4 * 1024 * 1024;
    const int MaximumTitles = 4 * 1024 * 1024;
    const int MaximumHeadings = 16 * 1024;
    static readonly MarkdownPipeline StrictPipeline = BuildPipeline(true), RelaxedPipeline = BuildPipeline(false);

    static MarkdownPipeline BuildPipeline(bool strict)
    {
        var builder = new MarkdownPipelineBuilder().UseYamlFrontMatter().UsePipeTables().UseMathematics()
            .UsePreciseSourceLocation().EnableTrackTrivia();
        builder.BlockParsers.InsertBefore<ListBlockParser>(new EmptyChildMarker());
        if (!strict) builder.BlockParsers.InsertBefore<HeadingBlockParser>(new RelaxedHeader());
        return builder.Build();
    }

    sealed class RelaxedHeader : HeadingBlockParser
    {
        public override BlockState TryOpen(BlockProcessor processor)
        {
            if (processor.IsCodeIndent) return BlockState.None;
            var line = processor.Line;
            int first = line.Start, count = 0;
            while (line.CurrentChar == '#') { line.NextChar(); count++; }
            if (count is < 1 or > 6 || line.CurrentChar == '\0' || char.IsWhiteSpace(line.CurrentChar)) return BlockState.None;
            var heading = new HeadingBlock(this) { Level = count, HeaderChar = '#', Column = processor.Column };
            heading.Span.Start = first;
            processor.GoToColumn(processor.Column + count);
            int end = processor.Line.End;
            while (end >= line.Start && char.IsWhiteSpace(line.Text[end])) end--;
            int lastText = end;
            while (lastText >= line.Start && line.Text[lastText] == '#') lastText--;
            if (lastText < end && lastText >= line.Start && char.IsWhiteSpace(line.Text[lastText])) processor.Line.End = lastText - 1;
            heading.Span.End = processor.Line.End;
            processor.NewBlocks.Push(heading);
            return BlockState.Break;
        }
    }

    public required string ReferenceDefinitions { get; init; }
    public required List<TocItem> TocItems { get; init; }

    public static OutputIndex Build(EngineClient engine, long length, CancellationToken cancel, bool strict = true)
    {
        var labels = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var definitions = new StringBuilder();
        var headings = new List<TocItem>();
        int referenceBytes = 0, titleBytes = 0;
        bool hasToc = false, tooManyHeadings = false;
        foreach (var part in LargeDocumentOutput.Segments(engine, length, cancel))
        {
            cancel.ThrowIfCancellationRequested();
            string text = part.Text;
            if (text.IndexOf('[') < 0 && (tooManyHeadings || text.AsSpan().IndexOfAny('#', '=', '-') < 0)) continue;
            var parsed = Markdown.Parse(text, strict ? StrictPipeline : RelaxedPipeline);
            foreach (var block in parsed.Descendants<Block>())
            {
                switch (block)
                {
                    case LinkReferenceDefinition { Label: { } key } definition when labels.Add(key):
                        string raw = DefinitionSource(text, definition);
                        referenceBytes += Encoding.UTF8.GetByteCount(raw) + 2;
                        if (referenceBytes > MaximumDefinitions)
                            throw new IOException("文档的链接和图片引用定义超过大文件导出索引的 4 MiB 上限。请拆分文档后再导出。");
                        definitions.Append(raw).Append("\n\n");
                        break;
                    case ParagraphBlock p when p.Parent == parsed:
                        if (text.AsSpan(p.Span.Start, p.Span.Length).Trim().Equals("[TOC]", StringComparison.OrdinalIgnoreCase))
                            hasToc = true;
                        break;
                    case HeadingBlock h when !tooManyHeadings:
                        string title = PlainTitle(h);
                        titleBytes += Encoding.UTF8.GetByteCount(title);
                        tooManyHeadings = headings.Count == MaximumHeadings || titleBytes > MaximumTitles;
                        if (tooManyHeadings) headings.Clear();
                        else headings.Add(new(title, h.Level));
                        break;
                }
                if (hasToc && tooManyHeadings)
                    throw new IOException("文档目录超过大文件导出索引的上限（16,384 个标题或 4 MiB 标题文字）。请拆分文档或移除 [TOC] 后再导出。");
            }
        }
        return new OutputIndex { ReferenceDefinitions = definitions.ToString(), TocItems = hasToc ? headings : [] };
    }

    static string DefinitionSource(string text, LinkReferenceDefinition definition)
    {
        int start = definition.LabelSpan.Start - 1;
        int lineStart = start > 0 ? text.LastIndexOf('\n', start - 1) + 1 : 0;
        if (text.AsSpan(lineStart, start - lineStart).Trim().IsEmpty)
        {
            // Tracking trivia preserves the source positions of continuation lines
            // for titles as well as the original angle brackets, escapes and quotes.
            int end = text.IndexOf('\n', Math.Min(definition.Span.End + 1, text.Length));
            return text[start..(end < 0 ? text.Length : end)].TrimEnd('\r');
        }
        // A definition inside a quote or list is still global. Copying its physical
        // continuation lines would inject the container's '>' or list indentation.
        string url = (definition.Url ?? "").Replace("\\", "\\\\").Replace("<", "\\<").Replace(">", "\\>");
        string title = string.IsNullOrEmpty(definition.Title) ? "" :
            " \"" + definition.Title.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"";
        return "[" + definition.Label + "]: <" + url + ">" + title;
    }

    internal static string PlainTitle(HeadingBlock heading)
    {
        if (heading.Inline == null) return "";
        var text = new StringBuilder();
        foreach (var inline in heading.Inline.Descendants())
        {
            switch (inline)
            {
                case LiteralInline literal: text.Append(literal.Content); break;
                case CodeInline code: text.Append(code.Content); break;
                case MathInline math: text.Append(math.Content); break;
                case HtmlEntityInline entity: text.Append(entity.Transcoded); break;
                case AutolinkInline link: text.Append(link.Url); break;
                case LineBreakInline: text.Append(' '); break;
            }
        }
        return text.ToString().Trim();
    }
}
