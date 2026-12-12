using System.Text;
using System.Text.RegularExpressions;
using Markdig.Syntax;

namespace Moji;

internal sealed partial class LargeDocumentView
{
    private bool EnterBeforeSourceHeading(Keys key)
    {
        if (key != Keys.Enter || editor.SelectionLength != 0 || HasWideSelection) return false;
        int caret = editor.SelectionStart;
        if (caret == 0) return false;
        string text = editor.Text;
        int first = text.LastIndexOf('\n', caret - 1) + 1;
        if (!Regex.IsMatch(text[first..caret], @"\A {0,3}#{1,6}[ \t]+\z")) return false;
        if (first == 0 && page.Start > 0)
        {
            var preceding = ReadSide(page.Start, true).Text;
            if (!preceding.EndsWith('\n') && !preceding.EndsWith('\r')) return false;
        }
        if (CurrentFencePrefix() is not string prefix) return false;
        if (!SidebarOutlinePreview.Parse(prefix + text).Descendants<HeadingBlock>().Any(h =>
            !h.IsSetext && h.Span.Start >= prefix.Length + first && h.Span.Start < prefix.Length + caret)) return false;
        editor.Select(first, 0);
        editor.SelectedText = "\n";
        editor.Select(first, 0);
        return true;
    }

    string FormatParagraphs(string command, string source)
    {
        string bullet = settings.Markdown.BulletMarker;
        int level = command.Length == 2 && command[0] == 'h' ? command[1] - '0' : 0;
        bool relative = command is "headingUp" or "headingDown";
        bool heading = level != 0 || command == "paragraph" || relative;
        var lines = source.Split('\n');
        var headingLevels = new Dictionary<int, int>();
        var underlineLines = new HashSet<int>();
        if (relative)
            foreach (var h in SidebarOutlinePreview.Parse(source).Descendants<HeadingBlock>())
            {
                if (!h.IsSetext) { headingLevels[h.Line] = h.Level; continue; }
                // Markdig reports the underline's line number, and the span covers the title as well.
                int first = h.Line - source.AsSpan(h.Span.Start, h.Span.Length).Count('\n');
                headingLevels[first] = h.Level;
                int next = command == "headingUp" ? Math.Max(1, h.Level - 1) : h.Level + 1;
                string separator = next <= 2 && settings.Markdown.HeadingStyle == "setext" ? "\n" : " ";
                lines[first] = string.Join(separator, lines, first, h.Line - first);
                for (int i = first + 1; i <= h.Line; i++) underlineLines.Add(i);
            }
        for (int i = 0; i < lines.Length; i++)
        {
            string line = lines[i];
            if (heading)
            {
                if (underlineLines.Contains(i)) continue;
                if (relative)
                {
                    int current = headingLevels.GetValueOrDefault(i);
                    level = command == "headingUp" ? Math.Max(1, current - 1) : current is > 0 and < 6 ? current + 1 : 0;
                }
                string body = Regex.Replace(line, @"^ {0,3}#{1,6}(?:[ \t]+|$)", "");
                lines[i] = level is 1 or 2 && settings.Markdown.HeadingStyle == "setext"
                    ? body + (level == 1 ? "\n===" : "\n---")
                    : (level == 0 ? "" : new string('#', level) + " ") + body;
            }
            else if (command == "quote") lines[i] = settings.Editor.Marker(">") + line;
            else
            {
                var match = Regex.Match(line, @"^(?<indent>(?:[ \t]*>[ \t]?)*[ \t]*)(?:(?:[-+*]|\d{1,9}[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?");
                string marker = command == "orderedList" ? (settings.Markdown.OrderedStyle == "one" ? 1 : i + 1) + "." : bullet;
                string task = command == "taskList" ? (match.Value.Contains("[x]", StringComparison.OrdinalIgnoreCase) ? "[x] " : "[ ] ") : "";
                lines[i] = match.Groups["indent"].Value + settings.Editor.Marker(marker) + task + line[match.Length..];
            }
        }
        return string.Join("\n", lines.Where((_, i) => !underlineLines.Contains(i)));
    }

    static string ParagraphSelection(string text, string command, ref int start, ref int end)
    {
        if (command != "paragraph" && command[0] != 'h') return text[start..end];
        var underlines = new List<(int Start, int End)>();
        foreach (var h in SidebarOutlinePreview.Parse(text).Descendants<HeadingBlock>())
        {
            if (!h.IsSetext || h.Span.Start > end || h.Span.End < start) continue;
            int last = Math.Min(h.Span.End + 1, text.Length);
            int before = text.LastIndexOf('\n', last - 1);
            if (before < h.Span.Start) continue;
            start = Math.Min(start, h.Span.Start);
            end = Math.Max(end, last);
            underlines.Add((before, last));
        }
        if (underlines.Count == 0 || command is "headingUp" or "headingDown") return text[start..end];
        var body = new StringBuilder(text[start..end]);
        for (int i = underlines.Count - 1; i >= 0; i--)
            body.Remove(underlines[i].Start - start, underlines[i].End - underlines[i].Start);
        return body.ToString();
    }

    // Cross the native edit window in bounded chunks, including on a multi-MiB line.
    (long Start, long End) LogicalLine(long caret)
    {
        long start = caret, end = caret;
        while (start > 0)
        {
            var left = ReadSide(start, true);
            int mark = left.Text.LastIndexOfAny(['\r', '\n']);
            start = left.Start;
            if (mark < 0) continue;
            start += Encoding.UTF8.GetByteCount(left.Text.AsSpan(0, mark + 1));
            break;
        }
        while (end < size)
        {
            var right = ReadSide(end, false);
            int mark = right.Text.IndexOfAny(['\r', '\n']);
            if (mark < 0) { end = right.End; continue; }
            int stop = mark + (right.Text.AsSpan(mark).StartsWith("\r\n") ? 2 : 1);
            end = right.Start + Encoding.UTF8.GetByteCount(right.Text.AsSpan(0, stop));
            break;
        }
        return (start, end);
    }

    char ClosingFor(char key)
    {
        const string opens = "([{\"'（【《“‘「『", closes = ")]}\"'）】》”’」』";
        int index = settings.Editor.PairBrackets ? opens.IndexOf(key) : -1;
        if (index >= 0) return closes[index];
        return settings.Editor.PairMarkdown && "*_~\u0060$=".Contains(key) ? key : '\0';
    }

    private void WrapSourceSelection(string id, string left, string right)
    {
        int start = editor.SelectionStart, end = start + editor.SelectionLength;
        if (id is "bold" or "italic" or "underline" or "strike" or "mathInline" or "inlineCode")
        {
            var text = page.Display.AsSpan();
            var body = text[start..end];
            if (!body.IsWhiteSpace())
            {
                start += body.Length - body.TrimStart().Length;
                end -= body.Length - body.TrimEnd().Length;
            }
            if (id == "inlineCode" && end > start && (text[start] == '`' || text[end - 1] == '`'))
            {
                left += " ";
                right = " " + right;
            }
            // A repeated shortcut operates on the still-selected content.
            // Do not mistake the inner stars of bold for italic delimiters.
            var before = text[..start];
            var after = text[end..];
            if (before.EndsWith(left) && after.StartsWith(right) &&
                (id != "italic" || (before.Length - before.TrimEnd('*').Length) % 2 == 1 &&
                                   (after.Length - after.TrimStart('*').Length) % 2 == 1) &&
                (id != "mathInline" || !before.EndsWith("$$") && !after.StartsWith("$$")))
            {
                int first = start - left.Length;
                ReplaceSourceRange(first, end + right.Length, page.RawRange(start, end), first, end - start);
                return;
            }
        }
        string selected = page.RawRange(start, end);
        int caret = start + left.Length, count = end - start;
        if (id == "link" && count > 0)
        {
            caret += count + 2;
            count = 0;
        }
        string prefix = page.WithDocumentNewlines(left), suffix = page.WithDocumentNewlines(right);
        prefix = TextWindow.SeparateEndings(prefix, false, selected.StartsWith('\n'));
        suffix = TextWindow.SeparateEndings(suffix, selected.EndsWith('\r'), false);
        ReplaceSourceRange(start, end, prefix + selected + suffix, caret, count);
    }

    void HandlePair(object? sender, KeyPressEventArgs e)
    {
        if (e.Handled || (ModifierKeys & (Keys.Control | Keys.Alt)) != 0) return;
        char key = e.KeyChar, close = ClosingFor(key);
        bool closing = settings.Editor.PairBrackets && ")]}）】》”’」』".Contains(key);
        if (close == '\0' && !closing && key != '\b') return;
        if (HasWideSelection)
        {
            if (close != '\0') { WrapWideSelection("pair", key.ToString(), close.ToString()); e.Handled = true; }
            return;
        }
        int start = editor.SelectionStart, end = start + editor.SelectionLength;
        string text = page.Display;
        char before = start > 0 ? text[start - 1] : '\0';
        char after = end < text.Length ? text[end] : '\0';
        if (key == '\b')
        {
            if (start != end || after == '\0' || ClosingFor(before) != after) return;
            editor.Select(start - 1, 2);
            editor.SelectedText = "";
        }
        else if (start == end && key == after)
            editor.Select(end + 1, 0);
        else
        {
            if (close == '\0' || start == end && (before == '\\' || char.IsLetterOrDigit(after) ||
                (key == '"' || key == '\'') && char.IsLetterOrDigit(before))) return;
            WrapSourceSelection("pair", key.ToString(), close.ToString());
        }
        e.Handled = true;
    }
}
