using System.Text.RegularExpressions;
using Markdig.Extensions.Tables;
using Markdig.Extensions.Yaml;
using Markdig.Syntax;

namespace Moji;

internal sealed partial class LargeDocumentView
{
    void InsertImageAtCaret(string image)
    {
        string text = editor.Text;
        int caret = editor.SelectionStart;
        int first = caret == 0 ? 0 : text.LastIndexOf('\n', caret - 1) + 1;
        int last = text.IndexOf('\n', caret);
        if (last == -1) last = text.Length;
        string line = text[first..last];
        var block = SidebarOutlinePreview.Parse(text).FirstOrDefault(b => b.Span.Start <= caret && b.Span.End + 1 >= caret);
        int? boundary = null;
        if (block != null) {
            int end = Math.Min(block.Span.End + 1, text.Length);
            while (end > block.Span.Start && text[end - 1] == '\n') end--;
            string raw = text[block.Span.Start..end].Trim();
            if (block is ThematicBreakBlock or YamlFrontMatterBlock ||
                raw.Equals("[TOC]", StringComparison.OrdinalIgnoreCase) ||
                raw.StartsWith("$$", StringComparison.Ordinal) && raw.EndsWith("$$", StringComparison.Ordinal) ||
                block is HeadingBlock { IsSetext: true } && Regex.IsMatch(line, @"^\s*(?:=+|-+)\s*$") ||
                block is Table && Regex.IsMatch(line, @"^[\s|:-]+$") && line.Contains('-'))
                boundary = end;
            else if (block is HeadingBlock && caret < first + Regex.Match(line, @"^ {0,3}#{1,6}[ \t]+").Length)
                boundary = block.Span.Start;
            else if (block is FencedCodeBlock fence && (first <= fence.Span.Start || Regex.IsMatch(line, @"^ {0,3}(?:`{3,}|~{3,})[ \t]*$")))
                boundary = fence.ClosingFencedCharCount >= fence.OpeningFencedCharCount ? end : fence.Span.Start;
        }
        if (boundary is int pos) {
            string before = text[..pos], after = text[pos..];
            string left = before.Length == 0 || before.EndsWith("\n\n", StringComparison.Ordinal) ? "" :
                before.EndsWith('\n') ? "\n" : "\n\n";
            string right = after.Length == 0 || after.StartsWith("\n\n", StringComparison.Ordinal) ? "" :
                after.StartsWith('\n') ? "\n" : "\n\n";
            editor.Select(pos, 0);
            InsertText(left + image + right);
            editor.Select(pos + left.Length + image.Length, 0);
        } else {
            bool beforeRule = string.IsNullOrWhiteSpace(line) && Regex.IsMatch(text[last..], @"^\n {0,3}-{3,}[ \t]*(?:\n|$)");
            InsertText(image + (beforeRule ? "\n" : ""));
            if (beforeRule) editor.Select(caret + image.Length, 0);
        }
    }
}
