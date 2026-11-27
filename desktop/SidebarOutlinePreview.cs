using System.Buffers;
using System.Globalization;
using System.Text;
using Markdig;
using Markdig.Helpers;
using Markdig.Parsers;
using Markdig.Syntax;

namespace Moji;

internal static class SidebarOutlinePreview
{
    const int PrefixBytes = 64 * 1024;
    const int MaximumHeadings = 6;
    const int TitleElements = 28;
    const int TitleCodeUnits = 96;
    static readonly UTF8Encoding Utf8 = new(false, true);
    static readonly MarkdownPipeline Pipeline = CreatePipeline();

    public static string Read(string path, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        try
        {
            using var stream = new FileStream(path, FileMode.Open, FileAccess.Read,
                FileShare.ReadWrite | FileShare.Delete, 4096, FileOptions.Asynchronous);
            int requested = (int)Math.Min(stream.Length, PrefixBytes);
            if (requested == 0) return "";
            byte[] buffer = ArrayPool<byte>.Shared.Rent(requested);
            string source;
            try
            {
                int count = stream.ReadAtLeastAsync(buffer.AsMemory(0, requested), requested,
                    throwOnEndOfStream: false, cancellationToken).AsTask().GetAwaiter().GetResult();
                ReadOnlySpan<byte> bytes = buffer.AsSpan(0, count);
                bool truncated = stream.Length > count;
                if (truncated)
                {
                    // Drop the unfinished physical line, including a cut UTF-8 character.
                    int newline = bytes.LastIndexOfAny((byte)'\r', (byte)'\n');
                    if (newline < 0) return "";
                    bytes = bytes[..(newline + 1)];
                }
                if (bytes.StartsWith(Encoding.UTF8.Preamble)) bytes = bytes[Encoding.UTF8.Preamble.Length..];
                source = Utf8.GetString(bytes);
                // Markdig requires a closing YAML delimiter. When that delimiter is
                // beyond our window, prevent metadata comments becoming headings.
                // An empty line keeps the synthetic delimiter from forming a Setext title.
                if (truncated && source.StartsWith("---", StringComparison.Ordinal))
                    source += "\n\n---\n";
            }
            finally { ArrayPool<byte>.Shared.Return(buffer); }

            cancellationToken.ThrowIfCancellationRequested();
            var document = Parse(source);
            cancellationToken.ThrowIfCancellationRequested();
            var titles = new List<string>(MaximumHeadings);
            foreach (var heading in document.Descendants<HeadingBlock>())
            {
                cancellationToken.ThrowIfCancellationRequested();
                string title = ShortTitle(OutputIndex.PlainTitle(heading));
                if (title.Length == 0) continue;
                titles.Add(title);
                if (titles.Count == MaximumHeadings) break;
            }
            return string.Join(" · ", titles);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or DecoderFallbackException)
        {
            cancellationToken.ThrowIfCancellationRequested();
            return "";
        }
    }

    static string ShortTitle(string plain)
    {
        var title = new StringBuilder();
        var remaining = plain.AsSpan();
        bool space = false;
        int elements = 0;
        while (!remaining.IsEmpty)
        {
            int length = StringInfo.GetNextTextElementLength(remaining);
            var element = remaining[..length];
            remaining = remaining[length..];
            if (char.IsWhiteSpace(element[0]) || char.IsControl(element[0]))
            {
                space = title.Length > 0;
                continue;
            }
            if (elements == TitleElements || title.Length + length + (space ? 1 : 0) > TitleCodeUnits)
            {
                title.Append('…');
                break;
            }
            if (space) title.Append(' ');
            title.Append(element);
            space = false;
            elements++;
        }
        return title.ToString();
    }

    internal static MarkdownDocument Parse(string source) => Markdown.Parse(source, Pipeline);

    static MarkdownPipeline CreatePipeline()
    {
        var builder = new MarkdownPipelineBuilder()
            .UseYamlFrontMatter().UsePipeTables().UseMathematics().UseEmphasisExtras();
        builder.BlockParsers.InsertBefore<ListBlockParser>(new EmptyChildMarker());
        builder.BlockParsers.Insert(0, new DisplayMathParser());
        return builder.Build();
    }

    // The editor accepts both TeX bracket delimiters and dollar delimiters.
    // Parse them as opaque blocks so Markdown-looking math is never a heading.
    sealed class DisplayMathParser : BlockParser
    {
        public DisplayMathParser() => OpeningCharacters = ['\\', '$'];

        public override BlockState TryOpen(BlockProcessor processor)
        {
            if (processor.IsCodeIndent) return BlockState.None;
            var line = processor.Line.AsSpan();
            bool brackets = line.StartsWith(@"\[", StringComparison.Ordinal);
            if (!brackets && !line.StartsWith("$$", StringComparison.Ordinal)) return BlockState.None;
            string end = brackets ? @"\]" : "$$";
            processor.NewBlocks.Push(new DisplayMathBlock(this, end));
            return line[2..].Contains(end, StringComparison.Ordinal) ? BlockState.BreakDiscard : BlockState.ContinueDiscard;
        }

        public override BlockState TryContinue(BlockProcessor processor, Block block)
        {
            var math = (DisplayMathBlock)block;
            return processor.Line.AsSpan().Contains(math.End, StringComparison.Ordinal)
                ? BlockState.BreakDiscard : BlockState.ContinueDiscard;
        }
    }

    sealed class DisplayMathBlock(BlockParser parser, string end) : LeafBlock(parser)
    {
        public string End { get; } = end;
    }
}
