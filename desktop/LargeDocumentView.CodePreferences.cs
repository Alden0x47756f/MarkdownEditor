using System.Text.Json;
using System.Text.RegularExpressions;
using Markdig.Syntax;

namespace Moji;

internal sealed partial class LargeDocumentView
{
    private int fenceGeneration;
    private Task<string> fencePrefix = Task.FromResult("");

    // A fence can begin before the bounded RichEdit window. Restore the same
    // sparse context as the preview, off the UI thread, after scrolling settles.
    private void UpdateFencePrefix(long start)
    {
        int generation = ++fenceGeneration;
        fencePrefix = start == 0 ? Task.FromResult("") : ReadPrefix();
        async Task<string> ReadPrefix()
        {
            await Task.Delay(180);
            try
            {
                while (!disposed && generation == fenceGeneration)
                {
                    string? prefix = await Task.Run(() => ReadFenceChunk(start));
                    if (prefix != null) return prefix;
                }
            }
            catch (Exception e) when (e is IOException or ObjectDisposedException) { }
            return "";
        }
    }

    private string? ReadFenceChunk(long start)
    {
        var state = engine.Call(new { op = "previewContext", offset = start, noMathBrackets = !settings.Markdown.MathBrackets });
        if (!state.GetProperty("done").GetBoolean()) return null;
        if (!state.TryGetProperty("fence", out var fence)) return "";
        string mark = fence.GetProperty("marker").GetString() ?? "";
        int width = fence.GetProperty("width").GetInt32();
        if (mark.Length != 1 || width is < 3 or > 2048) return "";
        return fence.GetProperty("prefix").GetString() + new string(mark[0], width) + fence.GetProperty("info").GetString() + "\n";
    }

    // A key can arrive before the scroll debounce expires. Try one bounded
    // read, falling back to normal typing while a longer scan is still busy.
    private string? CurrentFencePrefix()
    {
        if (fencePrefix.IsCompletedSuccessfully) return fencePrefix.Result;
        try { return ReadFenceChunk(page.Start); }
        catch (Exception e) when (e is IOException or ObjectDisposedException) { return null; }
    }

    private bool IndentSelection(bool outdent)
    {
        if (HasWideSelection) return false;
        string text = editor.Text;
        int caret = editor.SelectionStart, end = caret + editor.SelectionLength;
        int first = caret == 0 ? 0 : text.LastIndexOf('\n', caret - 1) + 1;
        if (first == 0 && page.Start > 0)
        {
            Flush();
            var preceding = ReadSide(page.Start, true).Text;
            if (!preceding.EndsWith('\n') && !preceding.EndsWith('\r')) return false;
        }
        var key = outdent ? Keys.Shift | Keys.Tab : Keys.Tab;
        if (SourceCodeKey(key, wholeLines: true) || SourceListKey(key)) return true;
        int last = text.IndexOf('\n', end > caret && text[end - 1] == '\n' ? end - 1 : end);
        IndentRows(text, first, last < 0 ? text.Length : last, caret, end, outdent, settings.Editor.Indent);
        return true;
    }

    private bool SourceCodeKey(Keys key, bool wholeLines = false)
    {
        var prefs = settings.Markdown;
        bool enter = key == Keys.Enter, less = key == (Keys.Shift | Keys.Tab);
        if (!enter && key != Keys.Tab && !less || less && !wholeLines && !prefs.CodeOutdent || HasWideSelection) return false;
        string language = prefs.FenceLanguage("typed");
        if (enter && language.Length == 0) return false;
        var text = editor.Text;
        int caret = editor.SelectionStart, end = caret + editor.SelectionLength;
        int first = caret == 0 ? 0 : text.LastIndexOf('\n', caret - 1) + 1;
        int last = text.IndexOf('\n', end > caret && text[end-1] == '\n' ? end - 1 : end);
        if (last < 0) last = text.Length;
        if (enter && (caret != end || caret != last || !Regex.IsMatch(text[first..last], @"(?:\x60{3,}|~{3,})[ \t]*$"))) return false;
        if (CurrentFencePrefix() is not string prefix) return false;
        var parsed = SidebarOutlinePreview.Parse(prefix + text);
        var code = parsed.Descendants<FencedCodeBlock>().FirstOrDefault(b => b.Span.Start <= prefix.Length + caret &&
            b.Span.End + 1 >= prefix.Length + end);
        if (code == null) return false;
        int openLineEnd = (prefix + text).IndexOf('\n', code.Span.Start) - prefix.Length;
        if (openLineEnd < -prefix.Length) openLineEnd = text.Length;
        if (enter)
        {
            if (!string.IsNullOrWhiteSpace(code.Info) || caret != openLineEnd) return false;
            editor.SelectedText = language + "\n";
            return true;
        }
        if (caret <= openLineEnd) return false;
        string indent = prefs.CodeIndent == 0 ? "\t" : new string(' ', prefs.CodeIndent is 2 or 4 or 8 ? prefs.CodeIndent : 4);
        if (!wholeLines && !less && (caret == end || !text.AsSpan(caret, end - caret).Contains('\n')))
        {
            editor.SelectedText = indent;
            return true;
        }
        IndentRows(text, first, last, caret, end, less, prefs.CodeIndent is 0 or 2 or 4 or 8 ? prefs.CodeIndent : 4);
        return true;
    }

    private void IndentRows(string text, int first, int last, int caret, int end, bool less, int width)
    {
        string indent = width == 0 ? "\t" : new string(' ', width);
        var rows = text[first..last].Split('\n');
        int original = first, newStart = caret, newEnd = end;
        for (int i = 0; i < rows.Length; i++)
        {
            string row = rows[i];
            int n = row.StartsWith('\t') ? 1 : Math.Min(row.Length - row.TrimStart(' ').Length, width == 0 ? 4 : indent.Length);
            rows[i] = less ? row[n..] : indent + row;
            int Shift(int pos) => pos < original ? 0 : less ? -Math.Min(n, pos - original) : indent.Length;
            newStart += Shift(caret);
            newEnd += Shift(end);
            original += row.Length + 1;
        }
        string replacement = page.WithOriginalEndings(page.RawRange(first, last), string.Join("\n", rows));
        ReplaceSourceRange(first, last, replacement, newStart, newEnd - newStart);
    }
}
