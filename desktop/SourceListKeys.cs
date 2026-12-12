using System.Text.RegularExpressions;
using Markdig.Syntax;
using TextEdit = (int Start, int End, string Value);

namespace Moji;

// List editing in the native source control only parses its bounded text window.
internal sealed partial class LargeDocumentView
{
    [GeneratedRegex(@"\A(?<marker>[-+*]|[0-9]{1,9}[.)])(?:[ \t]+|$)(?<task>\[[ xX]\](?:[ \t]+|$))?")]
    private static partial Regex Marker();

    private static int Ordinal(ListBlock list, ListItemBlock item) =>
        ((ListItemBlock)list[0]).Order + list.IndexOf(item);

    private static void RenumberFollowing(List<TextEdit> edits, string text, ListItemBlock after,
        int delta, bool ones, ListItemBlock? stop = null)
    {
        if (after.Parent is not ListBlock { IsOrdered: true } group) return;
        int ordinal = Ordinal(group, after) + delta;
        for (int i = group.IndexOf(after) + 1; i < group.Count; i++)
        {
            var sibling = (ListItemBlock)group[i];
            if (sibling == stop) break;
            int at = sibling.Span.Start, end = at;
            while (end < text.Length && char.IsAsciiDigit(text[end])) end++;
            string value = (ones ? 1 : ++ordinal).ToString();
            if (text[at..end] != value) edits.Add((at, end, value));
        }
    }

    private void ApplyListEdits(int offset, List<TextEdit> edits, int caret, int selection = 0)
    {
        var buffer = new System.Text.StringBuilder();
        int start = edits[0].Start - offset, cursor = start, rawCursor = page.RawIndex(start);
        foreach (var edit in edits)
        {
            int first = edit.Start - offset, last = edit.End - offset;
            int rawFirst = page.RawIndex(first - cursor, rawCursor), rawLast = page.RawIndex(last - first, rawFirst);
            buffer.Append(page.Raw, rawCursor, rawFirst - rawCursor);
            buffer.Append(page.WithOriginalEndings(page.Raw[rawFirst..rawLast], edit.Value));
            rawCursor = rawLast;
            cursor = last;
        }
        ReplaceSourceRange(start, cursor, buffer.ToString(), caret - offset, selection);
    }

    private void InsertItem(int offset, string text, ListBlock list, ListItemBlock item,
        int depth, EditorPreferences options, bool ones)
    {
        bool alphabetic = depth == 3 && list.IsOrdered && list.Parent is ListItemBlock;
        var level = alphabetic && Ordinal(list, item) >= 26 ? (ListItemBlock)list.Parent! : item;
        var siblings = (ListBlock)level.Parent!;
        int markerStart = level.Span.Start;
        int row = markerStart == 0 ? 0 : text.LastIndexOf('\n', markerStart - 1) + 1;
        var mark = Marker().Match(text[markerStart..]);
        string symbol = mark.Groups["marker"].Value;
        int next = Ordinal(siblings, level) + 1;
        string bullet = siblings.IsOrdered ? (ones ? 1 : next) + symbol[^1].ToString() : symbol;
        string insert = "\n" + text[row..markerStart] + options.Marker(bullet) + (mark.Groups["task"].Success ? "[ ] " : "");
        int caret = offset + editor.SelectionStart;
        var edits = new List<TextEdit> { (caret, caret + editor.SelectionLength, insert) };
        int zIndex = 26 - ((ListItemBlock)list[0]).Order;
        var displaced = alphabetic && level == item && zIndex >= 0 && zIndex < list.Count ? (ListItemBlock)list[zIndex] : null;
        RenumberFollowing(edits, text, level, 1, ones, displaced);
        if (displaced != null)
        {
            var parent = (ListItemBlock)list.Parent!;
            var outer = (ListBlock)parent.Parent!;
            int prefix = parent.Span.Start == 0 ? 0 : text.LastIndexOf('\n', parent.Span.Start - 1) + 1;
            string outerIndent = text[prefix..parent.Span.Start];
            int start = text.LastIndexOf('\n', displaced.Span.Start - 1) + 1;
            int numberEnd = displaced.Span.Start;
            while (numberEnd < text.Length && char.IsAsciiDigit(text[numberEnd])) numberEnd++;
            edits.Add((start, numberEnd, outerIndent + (ones || !outer.IsOrdered ? 1 : Ordinal(outer, parent) + 1)));
            // Continuations belong to the promoted item at its new indentation.
            int delta = displaced.Column - parent.Column;
            for (int line = text.IndexOf('\n', numberEnd); line >= 0 && line < displaced.Span.End; line = text.IndexOf('\n', line + 1))
            {
                if (!text.AsSpan(line + 1).StartsWith(outerIndent)) continue;
                int indent = line + 1 + outerIndent.Length;
                int end = indent;
                while (end < text.Length && end - indent < delta && text[end] == ' ') end++;
                if (end > indent) edits.Add((indent, end, ""));
            }
            RenumberFollowing(edits, text, parent, 1, ones);
        }
        ApplyListEdits(offset, edits, caret + insert.Length);
    }

    private bool SourceListKey(Keys keys)
    {
        bool enter = (keys & Keys.KeyCode) == Keys.Enter;
        if (keys != Keys.Enter && keys != (Keys.Shift | Keys.Enter) && keys != (Keys.Control | Keys.Enter)
            && keys != Keys.Back && keys != Keys.Tab && keys != (Keys.Shift | Keys.Tab)) return false;
        string text = TextWindow.Normalize(page.Raw);
        int caret = editor.SelectionStart;
        int lineStart = caret == 0 ? 0 : text.LastIndexOf('\n', caret - 1) + 1;
        int lineEnd = text.IndexOf('\n', caret);
        if (lineEnd < 0) lineEnd = text.Length;
        if (caret + editor.SelectionLength > lineEnd) return false;
        if (lineEnd == lineStart || !(text[lineStart] is ' ' or '\t' or '-' or '+' or '*' or '>'
            || char.IsAsciiDigit(text[lineStart]))) return false;

        if (CurrentFencePrefix() is not string fence) return false;
        // Include a fence opened before this window in the parse only. All
        // offsets handed back to the actual control exclude that prefix.
        int offset = fence.Length;
        text = fence + text;
        caret += offset;
        lineStart += offset;
        lineEnd += offset;
        var options = settings.Editor;
        bool ones = settings.Markdown.OrderedStyle == "one";
        var parsed = SidebarOutlinePreview.Parse(text);
        var item = parsed.Descendants<ListItemBlock>().LastOrDefault(node =>
            node.Span.Start <= lineEnd && (node.Span.Start >= lineStart || node.Span.End >= lineStart
                || string.IsNullOrWhiteSpace(text[(node.Span.End + 1)..lineStart])));
        if (item?.Parent is not ListBlock list || item.Span.Start < offset) return false;
        int markerLine = text.LastIndexOf('\n', Math.Max(0, item.Span.Start - 1)) + 1;
        int markerLineEnd = text.IndexOf('\n', item.Span.Start);
        if (markerLineEnd < 0) markerLineEnd = text.Length;
        var marker = Marker().Match(text[item.Span.Start..markerLineEnd]);
        if (!marker.Success) return false;
        int bodyStart = item.Span.Start + marker.Length;
        if (enter && caret < bodyStart) return false;
        var parent = list.Parent as ListItemBlock;
        int depth = 1;
        for (var container = list.Parent; container != null; container = container.Parent)
            if (container is ListItemBlock) depth++;
        string quotePrefix = Regex.Match(text[markerLine..item.Span.Start], @"^(?:[ \t]*>[ \t]?)*").Value;
        string continuation = text[markerLine..item.Span.Start] + new string(' ', marker.Length - marker.Groups["task"].Length);
        if (lineStart != markerLine && (!text.AsSpan(lineStart, lineEnd-lineStart).StartsWith(continuation)
            || item.Descendants<CodeBlock>().Any(code => code.Span.Start <= caret && caret <= code.Span.End))) return false;
        if (keys == Keys.Back && (caret != bodyStart || editor.SelectionLength != 0)) return false;
        if (enter || keys == Keys.Back)
        {
            if (keys == (Keys.Shift | Keys.Enter) || keys == (Keys.Control | Keys.Enter))
            {
                if (keys == (Keys.Shift | Keys.Enter) && lineStart > markerLine && caret == lineEnd
                    && editor.SelectionLength == 0 && text.AsSpan(lineStart, lineEnd - lineStart).TrimEnd().SequenceEqual(quotePrefix.AsSpan().TrimEnd()))
                {
                    int previousEnd = lineStart - 1;
                    int previousStart = previousEnd == 0 ? 0 : text.LastIndexOf('\n', previousEnd - 1) + 1;
                    if (!text.AsSpan(previousStart, previousEnd - previousStart).TrimEnd().SequenceEqual(quotePrefix.AsSpan().TrimEnd()))
                    {
                        editor.Select(lineStart - offset, lineEnd - lineStart);
                        editor.SelectedText = quotePrefix.TrimEnd() + "\n" + continuation;
                        return true;
                    }
                }
                editor.SelectedText = (keys.HasFlag(Keys.Control) ? "\n" + quotePrefix.TrimEnd() : "") + "\n" + continuation;
                return true;
            }
            if (enter && !string.IsNullOrWhiteSpace(text[bodyStart..lineEnd]))
            {
                InsertItem(offset, text, list, item, depth, options, ones);
                return true;
            }
            if (parent == null)
            {
                int index = list.IndexOf(item);
                string before = index > 0 ? quotePrefix.TrimEnd() + "\n" + quotePrefix : quotePrefix;
                bool nextItemTouchesLine = index + 1 < list.Count && list[index + 1].Line == item.Line + 1;
                if (nextItemTouchesLine)
                {
                    // A numbered list starting at 2 or higher needs a blank line after the new paragraph.
                    editor.Select(markerLine - offset, markerLineEnd - markerLine);
                    editor.SelectedText = before + text[bodyStart..markerLineEnd] + "\n" + quotePrefix.TrimEnd();
                    editor.Select(markerLine - offset + before.Length, 0);
                }
                else
                {
                    editor.Select(markerLine - offset, bodyStart - markerLine);
                    editor.SelectedText = before;
                }
                return true;
            }
            keys = Keys.Shift | Keys.Tab;
        }

        if (lineStart != markerLine) return false;

        int shift, newOrdinal = 1;
        if (keys == Keys.Tab)
        {
            int index = list.IndexOf(item);
            if (index < 1 || list[index - 1] is not ListItemBlock previous) return true;
            if (list.IsOrdered && previous.LastChild is ListBlock { IsOrdered: true } nestedList &&
                nestedList.OrderedDelimiter == list.OrderedDelimiter && nestedList.LastChild is ListItemBlock tail)
            {
                newOrdinal = Ordinal(nestedList, tail) + 1;
                if (depth == 2 && newOrdinal > 26) return true;
            }
            int deepest = depth;
            foreach (var descendant in item.Descendants<ListItemBlock>())
            {
                int nested = depth;
                for (var owner = descendant.Parent; owner != null && owner != list; owner = owner.Parent)
                    if (owner is ListItemBlock) nested++;
                deepest = Math.Max(deepest, nested);
            }
            if (deepest >= 3) return true;
            var previousMarker = Marker().Match(text[previous.Span.Start..]);
            int markerWidth = previousMarker.Length - previousMarker.Groups["task"].Length;
            shift = Math.Max(options.Indent, previous.Column + markerWidth - item.Column);
        }
        else
        {
            if (parent == null) return true;
            shift = parent.Column - item.Column;
            if (parent.Parent is ListBlock { IsOrdered: true } outer) newOrdinal = Ordinal(outer, parent) + 1;
        }
        int end = Math.Max(lineEnd, Math.Min(text.Length, item.Span.End + 1));
        var lines = text[lineStart..end].Split('\n');
        for (int index = 0; index < lines.Length; index++)
        {
            var line = lines[index];
            if (line.Length == 0) continue;
            int prefix = 0;
            // Keep quote prefixes in place when indenting a contained list.
            while (prefix < line.Length)
            {
                int quote = prefix;
                while (quote < line.Length && line[quote] == ' ') quote++;
                if (quote == line.Length || line[quote] != '>') break;
                prefix = quote + 1;
                if (prefix < line.Length && line[prefix] == ' ') prefix++;
            }
            if (shift > 0) lines[index] = line.Insert(prefix, new string(' ', shift));
            else
            {
                int after = prefix, columns = 0;
                while (columns < -shift && after < line.Length && line[after] is ' ' or '\t')
                    columns += line[after++] == '\t' ? 4 - columns % 4 : 1;
                lines[index] = line[..prefix] + new string(' ', Math.Max(0, columns + shift)) + line[after..];
            }
        }
        if (list.IsOrdered)
        {
            int at = item.Span.Start - lineStart + lines[0].Length - (lineEnd - lineStart);
            int digits = marker.Groups["marker"].Length - 1;
            lines[0] = lines[0][..at] + (ones ? 1 : newOrdinal) + lines[0][(at + digits)..];
        }
        var edits = new List<TextEdit> { (lineStart, end, string.Join("\n", lines)) };
        if (list.IsOrdered)
        {
            if (keys == Keys.Tab) RenumberFollowing(edits, text, item, -1, ones);
            else RenumberFollowing(edits, text, parent!, 1, ones);
        }
        int firstLineDelta = lines[0].Length - (lineEnd - lineStart);
        ApplyListEdits(offset, edits, Math.Clamp(caret + firstLineDelta, lineStart, lineStart + lines[0].Length), editor.SelectionLength);
        return true;
    }
}
