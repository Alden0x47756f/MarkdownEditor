using System.Text;

namespace Moji;

internal sealed partial class LargeDocumentView
{
    private long? keyboardAnchor;
    private long keyboardFocus;
    private int? extendingFrom;
    private bool HasWideSelection => parkedSelection is { } selection && selection.End - selection.Start > WindowBytes * 2;

    // Let RichEdit move the active endpoint one visual line/word/grapheme,
    // then attach its logical document anchor again (which can be off screen).
    private bool PrepareKeyboardSelection(KeyEventArgs key)
    {
        int direction = key.KeyCode switch {
            Keys.End or Keys.Down or Keys.PageDown or Keys.Right => 1,
            Keys.Home or Keys.Up or Keys.PageUp or Keys.Left => -1, _ => 0
        };
        if (key.Shift && direction != 0)
        {
            var selection = SelectionBytes();
            long anchor = keyboardAnchor ?? (direction > 0 ? selection.Start : selection.End);
            long focus = keyboardAnchor != null ? keyboardFocus : direction > 0 ? selection.End : selection.Start;
            if (key.Control && key.KeyCode is Keys.Home or Keys.End)
            {
                Jump(direction > 0 ? size : 0);
                SelectLogical(anchor, direction > 0 ? size : 0);
                key.SuppressKeyPress = true;
                return true;
            }
            if (focus < page.Start || focus > page.End) Jump(focus);
            editor.Select(page.DisplayIndex(focus), 0);
            parkedSelection = null;
            editor.ScrollToCaret();
            ScrollSource(direction);
            keyboardAnchor = anchor;
            extendingFrom = page.DisplayIndex(focus);
            editor.Select(extendingFrom.Value, 0);
            return true;
        }
        if (key.KeyCode is Keys.ShiftKey or Keys.ControlKey or Keys.Menu) return false;
        keyboardAnchor = null;
        if (HasWideSelection)
        {
            var selection = SelectionBytes();
            if (direction != 0 && !key.Control)
            {
                Jump(direction > 0 ? selection.End : selection.Start);
                key.SuppressKeyPress = true;
                return true;
            }
            if (key.KeyCode is Keys.Delete or Keys.Back or Keys.Enter or Keys.Tab)
            {
                ReplaceWideSelection(key.KeyCode == Keys.Enter ? "\n" : key.KeyCode == Keys.Tab ? "\t" : "");
                key.SuppressKeyPress = true;
                return true;
            }
        }
        return false;
    }

    private void FinishKeyboardSelection()
    {
        if (extendingFrom is not int first || keyboardAnchor is not long anchor) return;
        extendingFrom = null;
        int start = editor.SelectionStart;
        long focus = page.ByteOffset(start == first ? start + editor.SelectionLength : start);
        SelectLogical(anchor, focus);
    }

    private void SelectLogical(long anchor, long focus)
    {
        keyboardAnchor = anchor;
        keyboardFocus = focus;
        long start = Math.Min(anchor, focus), end = Math.Max(anchor, focus);
        editor.SelectTo(page.DisplayIndex(anchor), page.DisplayIndex(focus));
        parkedSelection = start < page.Start || end > page.End ? (start, end) : null;
    }

    private string SelectedSource()
    {
        if (!HasWideSelection) return editor.SelectedText;
        var text = new StringBuilder();
        foreach (string part in SelectionChunks()) text.Append(part);
        return text.ToString();
    }

    private IEnumerable<string> SelectionChunks()
    {
        var selection = SelectionBytes();
        return RangeChunks(selection.Start, selection.End);
    }

    private IEnumerable<string> RangeChunks(long start, long end)
    {
        for (long offset = start; offset < end;)
        {
            var part = engine.Call(new { op = "read", offset, limit = Math.Min(256 * 1024, end - offset) });
            yield return part.GetProperty("text").GetString()!;
            offset = part.GetProperty("end").GetInt64();
        }
    }

    // RichEdit's native typing, deletion, and IME send a replacement for the
    // visible selection. Apply the same replacement to its full logical range.
    private bool ReplaceVisibleSelection(string value)
    {
        var selection = SelectionBytes();
        int first = page.DisplayIndex(selection.Start), last = page.DisplayIndex(selection.End);
        value = TextWindow.Normalize(value);
        int tail = page.Display.Length - last;
        if (value.Length < first + tail || !value.AsSpan(0, first).SequenceEqual(page.Display.AsSpan(0, first)) ||
            !value.AsSpan(value.Length - tail).SequenceEqual(page.Display.AsSpan(last))) return false;
        ReplaceWideSelection(value[first..(value.Length - tail)]);
        return true;
    }

    // Byte-aligned reads expand a single-byte request to the containing UTF-8
    // character or CRLF, without materializing the surrounding document.
    private bool PreviousIsCr(long at) => at > 0 && RangeChunks(at - 1, at).First().EndsWith('\r');
    private bool NextIsLf(long at) => at < size && RangeChunks(at, at + 1).First().StartsWith('\n');

    private void ReplaceWideSelection(string value, bool raw = false)
    {
        var selection = SelectionBytes();
        Flush();
        long start = selection.Start, end = selection.End;
        string replacement = raw ? value : page.WithDocumentNewlines(value);
        if (replacement.Length == 0 && PreviousIsCr(start) && NextIsLf(end))
        {
            // Include the CR in the archive so undo never splits the new CRLF.
            start--;
            replacement = "\r\n";
        }
        else replacement = TextWindow.SeparateEndings(replacement,
            replacement.StartsWith('\n') && PreviousIsCr(start), replacement.EndsWith('\r') && NextIsLf(end));
        long archive = engine.Call(new { op = "archive", start, end }).GetProperty("offset").GetInt64();
        var reply = engine.Call(new { op = "edit", start, end, text = replacement });
        size = reply.GetProperty("size").GetInt64();
        RecordChange(new(start, "", replacement, archive, end - start), buffered: false);
        Jump(start + Encoding.UTF8.GetByteCount(replacement));
        BeginIndex();
    }

    private void WrapWideSelection(string command, string left, string right)
    {
        var selection = SelectionBytes();
        Flush();
        string prefix = page.WithDocumentNewlines(left), suffix = page.WithDocumentNewlines(right);
        long start = selection.Start, end = selection.End, length = end - start;
        prefix = TextWindow.SeparateEndings(prefix, prefix.StartsWith('\n') && PreviousIsCr(start), prefix.EndsWith('\r') && NextIsLf(start));
        suffix = TextWindow.SeparateEndings(suffix, suffix.StartsWith('\n') && PreviousIsCr(end), suffix.EndsWith('\r') && NextIsLf(end));
        long offset = engine.Call(new { op = "archive", start, end }).GetProperty("offset").GetInt64();
        var result = engine.Call(new { op = "restore", start, end, offset, limit = length, prefix, suffix });
        size = result.GetProperty("size").GetInt64();
        RecordChange(new(start, "", prefix, offset, length, suffix), buffered: false);
        long from = start + Encoding.UTF8.GetByteCount(prefix);
        if (command == "link") Jump(from + length + 2);
        else
        {
            Jump(from);
            SelectLogical(from + length, from);
        }
        BeginIndex();
    }
}
