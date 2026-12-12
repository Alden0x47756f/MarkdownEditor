using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace Moji;

internal sealed record OutlineEntry(string Title, int Level, long Offset);

internal sealed partial class LargeDocumentView : UserControl
{
    private const int WindowBytes = 32 * 1024, WindowLines = 160;
    private const int OutlineMaximum = 3000;
    private readonly EngineClient engine;
    private readonly AppSettings settings;
    private readonly TextWindow page = new();
    private readonly ContinuousSourceBox editor = new()
    {
        BorderStyle = BorderStyle.None, DetectUrls = false,
        WordWrap = true, ScrollBars = RichTextBoxScrollBars.ForcedVertical, AcceptsTab = true, HideSelection = false, Font = new("Consolas", 11),
        ForeColor = Color.FromArgb(28, 30, 33), BackColor = Color.White,
        AccessibleName = "大文件源码", Name = "LargeSource", LanguageOption = RichTextBoxLanguageOptions.AutoFont
    };
    private readonly Panel content = new() { Dock = DockStyle.Fill, Padding = new(28, 18, 24, 12) };
    private readonly Panel sourceClip = new();
    private int sidebarInset, sourceInset;
    private bool movingSidebar;
    private const int ScrollScale = 1_000_000;
    private readonly VScrollBar position = new() { Minimum = 0, Maximum = ScrollScale, LargeChange = 1, Dock = DockStyle.Right, AccessibleName = "文档滚动位置", TabStop = false };
    private string themeId = "meta";
    private bool nightMode;
    private readonly LinkedList<TextWindow.Change> undo = new(), redo = new();
    private long historyBytes, size;
    // Signed distance from the saved revision. A new edit after undoing
    // past it discards that redo branch, so the saved revision is unreachable.
    private long? distanceFromSave;
    private bool changing, dirtyPage, disposed;
    private int scanVersion, viewVersion, taskPage;
    private long viewOffset;
    private (long Start, long End)? parkedSelection;
    private long? dragAnchor;
    private bool dragCrossedWindow, scrollPending;
    private int previewPixelY;
    private EditorBrowser? preview;
    private bool previewReady;
    private Dictionary<string,string> shortcuts = new();
    private string documentPath = "";
    public bool IsSource => preview == null;
    internal EditorBrowser? ActivePreview => previewReady ? preview : null;
    public event Action<bool>? Edited;
    public event Action? ModeChanged;
    public event Action<string>? StatusChanged;
    public event Action<List<OutlineEntry>>? OutlineChanged;
    public event Action<JsonElement>? HostMessage;
    public event Action<Point, bool>? SourceContextRequested;

    public LargeDocumentView(EngineClient engine, AppSettings settings)
    {
        this.engine = engine;
        this.settings = settings;
        Dock = DockStyle.Fill;
        BackColor = Color.White;
        // RichEdit disables its wheel handling if WS_VSCROLL is absent. Clip
        // its local thumb, keeping the native scrolling surface and IME intact.
        sourceClip.Controls.Add(editor);
        sourceClip.SizeChanged += (_, _) =>
        {
            // Keep a visible EOF caret in view when wrapping changes. A reader
            // who has scrolled back up with the caret parked must stay there.
            bool followEnd = IsSource && !changing && !disposed && editor.IsHandleCreated &&
                page.End == size && parkedSelection == null && editor.SelectionStart == editor.TextLength;
            if (followEnd)
            {
                int y = editor.GetPositionFromCharIndex(editor.TextLength).Y;
                followEnd = y >= 0 && y < editor.ClientSize.Height;
            }
            editor.Size = new(sourceClip.ClientSize.Width + SystemInformation.VerticalScrollBarWidth, sourceClip.ClientSize.Height);
            if (followEnd) { editor.ScrollToBottom(); UpdateSourcePosition(); }
        };
        content.Controls.Add(sourceClip);
        content.SizeChanged += (_, _) => PositionSource(sourceInset, movingSidebar);
        Controls.Add(content);
        Controls.Add(position);
        editor.HandleCreated += (_, _) => EditorThemes.ThemeScrollBar(editor, nightMode);
        position.Scroll += ScrollPosition;
        editor.Scrolled += ScrollSource;
        editor.ContextRequested += point => {
            var selection = SelectionBytes();
            SourceContextRequested?.Invoke(point, selection.Start != selection.End);
        };
        editor.MouseDown += (_, e) =>
        {
            if (e.Button == MouseButtons.Right) {
                int index = editor.GetCharIndexFromPosition(e.Location);
                long offset = page.ByteOffset(index);
                var selection = SelectionBytes();
                if (selection.Start == selection.End || offset < selection.Start || offset > selection.End) {
                    parkedSelection = null;
                    keyboardAnchor = null;
                    editor.Select(index, 0);
                }
            }
            if (e.Button != MouseButtons.Left) return;
            dragAnchor = page.ByteOffset(editor.GetCharIndexFromPosition(e.Location));
            dragCrossedWindow = false;
            parkedSelection = null;
            keyboardAnchor = null;
        };
        editor.MouseMove += (_, e) => { if (e.Button == MouseButtons.Left) ExtendDrag(e.Location); };
        editor.MouseUp += (_, e) => { ExtendDrag(e.Location); dragAnchor = null; dragCrossedWindow = false; };
        editor.VScroll += (_, _) => QueueNativeScroll();
        editor.KeyProcessed += FinishKeyboardSelection;
        editor.KeyPress += HandlePair;
        editor.TextChanged += (_, _) => { if (!changing) Apply(editor.Text); };
        editor.KeyDown += (_, e) =>
        {
            if (PrepareKeyboardSelection(e)) return;
            if (e.KeyData == (Keys.Control | Keys.End)) { Jump(long.MaxValue); e.SuppressKeyPress = true; }
            else if (e.KeyData == (Keys.Control | Keys.Home)) { Jump(0); e.SuppressKeyPress = true; }
            else
            {
                RestoreParkedCaret();
                int direction = e.KeyCode switch {
                    Keys.Down or Keys.PageDown or Keys.Right or Keys.Delete or Keys.End => 1,
                    Keys.Up or Keys.PageUp or Keys.Left or Keys.Back or Keys.Home => -1, _ => 0
                };
                if (direction != 0) ScrollSource(direction);
                if (EnterBeforeSourceHeading(e.KeyData) || SourceCodeKey(e.KeyData) || SourceListKey(e.KeyData))
                    e.SuppressKeyPress = true;
            }
        };
        editor.KeyUp += (_, _) => { if (!changing && IsSource) UpdateSourcePosition(); };
    }

    public void OpenDocument(long length)
    {
        scanVersion++;
        ClosePreview();
        size = length;
        documentPath = engine.Call(new { op = "stat" }).GetProperty("path").GetString() ?? "";
        page.SetDefaultNewline(documentPath.Length == 0 ? settings.Editor.Newline : Environment.NewLine);
        dirtyPage = false;
        undo.Clear(); redo.Clear(); historyBytes = 0;
        distanceFromSave = 0;
        Jump(0);
        BeginIndex();
    }

    public void MarkSaved(string path)
    {
        distanceFromSave = 0;
        documentPath = path;
        if (preview != null) preview.BaseDirectory = Path.GetDirectoryName(path) ?? "";
    }
    public void SetTheme(string id, bool night)
    {
        themeId = id;
        nightMode = night;
        var colors = EditorThemes.Get(id, night);
        BackColor = content.BackColor = editor.BackColor = colors.Paper;
        editor.ForeColor = colors.Text;
        EditorThemes.ThemeScrollBar(editor, night);
        EditorThemes.ThemeScrollBar(position, night);
        preview?.SetTheme(id, night);
    }

    internal void PositionSource(int inset, bool moving)
    {
        sourceInset = inset;
        movingSidebar = moving;
        var padding = content.Padding;
        // Slide the bounded text window under its clip. Rewrap once when the animation settles.
        int width = content.ClientSize.Width - padding.Horizontal - (moving ? 0 : inset);
        sourceClip.SetBounds(padding.Left + inset, padding.Top, Math.Max(1, width),
            Math.Max(1, content.ClientSize.Height - padding.Vertical));
    }

    internal void SetSidebarInset(int pixels, int duration)
    {
        sidebarInset = pixels;
        preview?.SetSidebarInset(pixels, duration);
    }
    public void SetShortcuts(Dictionary<string,string> bindings)
    {
        shortcuts = bindings;
        if (previewReady) preview!.Send(new { type = "settings", shortcuts });
    }

    private bool strictOutline = true, bracketEquations = true;
    internal void ApplyPreferences()
    {
        float fontScale = settings.CustomFontSize == 0 ? 1 : settings.CustomFontSize / (editor.Font.SizeInPoints * 96f / 72f);
        float factor = fontScale * settings.ZoomPercent / 100f;
        if (Math.Abs(editor.ZoomFactor - factor) > .001f) editor.ZoomFactor = factor;
        preview?.SetPreferences(settings);
        if (strictOutline != settings.Markdown.Strict || bracketEquations != settings.Markdown.MathBrackets)
        {
            strictOutline = settings.Markdown.Strict;
            if (bracketEquations != settings.Markdown.MathBrackets)
            {
                bracketEquations = settings.Markdown.MathBrackets;
                if (previewReady) LoadPreview();
            }
            BeginIndex();
        }
    }

    private void Apply(string value)
    {
        if (parkedSelection is { } selection && selection.End > selection.Start && ReplaceVisibleSelection(value)) return;
        RecordChange(page.Update(value, editor.SelectionStart));
    }

    private void RecordChange(TextWindow.Change? change, bool buffered = true)
    {
        if (change == null) return;
        dirtyPage = buffered;
        undo.AddLast(change);
        distanceFromSave = distanceFromSave < 0 ? null : distanceFromSave + 1;
        historyBytes += Cost(change);
        foreach (var item in redo) historyBytes -= Cost(item);
        redo.Clear();
        while (historyBytes > 8 * 1024 * 1024 && undo.First != null)
        {
            historyBytes -= Cost(undo.First.Value);
            undo.RemoveFirst();
        }
        Edited?.Invoke(true);
    }

    private static long Cost(TextWindow.Change change) => 80L + 2L * (change.Before.Length + change.After.Length);

    public void Flush()
    {
        if (!dirtyPage) return;
        var state = engine.Call(new { op = "edit", start = page.Start, end = page.End, text = page.Raw });
        size = state.GetProperty("size").GetInt64();
        page.Reset(page.Start, page.Start + Encoding.UTF8.GetByteCount(page.Raw), page.Raw);
        dirtyPage = false;
        UpdateNavigation();
        BeginIndex();
    }

    private readonly record struct Buffer(long Start, string Text)
    {
        public long End => Start + Encoding.UTF8.GetByteCount(Text);
    }

    private Buffer ReadSide(long edge, bool before)
    {
        if (before && edge == 0 || !before && edge == size) return new(edge, "");
        long offset = before ? Math.Max(0, edge - WindowBytes) : edge;
        var reply = engine.Call(new { op = "read", offset, limit = before ? edge - offset : WindowBytes });
        string raw = reply.GetProperty("text").GetString()!;
        long start = reply.GetProperty("start").GetInt64();
        int lines = 0;
        if (!before)
        {
            for (int i = 0; i < raw.Length; i++)
                if ((raw[i] == '\n' || raw[i] == '\r' && (i + 1 == raw.Length || raw[i + 1] != '\n')) && ++lines == WindowLines)
                    return new(start, raw[..(i + 1)]);
            return new(start, raw);
        }
        // 'edge' is aligned by the previous forward read. Exclude the final
        // newline when counting backwards so both sides cover complete lines.
        for (int i = raw.Length - 2; i >= 0; i--)
        {
            if ((raw[i] == '\n' || raw[i] == '\r' && raw[i + 1] != '\n') && ++lines == WindowLines)
            {
                string tail = raw[(i + 1)..];
                return new(edge - Encoding.UTF8.GetByteCount(tail), tail);
            }
        }
        return new(start, raw);
    }

    private Buffer WindowAround(long offset)
    {
        // Reading forward also aligns a scrollbar target to a UTF-8 / CRLF boundary.
        var right = ReadSide(Math.Clamp(offset, 0, size), false);
        var left = ReadSide(right.Start, true);
        return new(left.Start, left.Text + right.Text);
    }

    public void Jump(long offset)
    {
        Flush();
        long target = Math.Clamp(offset, 0, size);
        var buffer = WindowAround(target);
        ShowBuffer(buffer, target, target, target, 0);
    }

    private (long Start, long End) SelectionBytes() => parkedSelection ??
        (page.ByteOffset(editor.SelectionStart), page.ByteOffset(editor.SelectionStart + editor.SelectionLength));

    private void RestoreParkedCaret()
    {
        if (parkedSelection is not { } selection) return;
        if (HasWideSelection) return;
        Flush();
        var buffer = WindowAround(selection.Start);
        if (selection.End > buffer.End)
        {
            var suffix = engine.Call(new { op = "read", offset = buffer.End, limit = selection.End - buffer.End });
            buffer = new(buffer.Start, buffer.Text + suffix.GetProperty("text").GetString());
        }
        ShowBuffer(buffer, selection.Start, selection.End, selection.Start, 0);
    }

    private void ShowBuffer(Buffer buffer, long selectionStart, long selectionEnd, long anchor, int pixelY)
    {
        changing = true;
        editor.Freeze(true);
        try
        {
            page.Reset(buffer.Start, buffer.End, buffer.Text);
            UpdateFencePrefix(buffer.Start);
            editor.Text = page.Display;
            editor.ClearUndo();
            int first = page.DisplayIndex(selectionStart);
            editor.Select(first, page.DisplayIndex(selectionEnd) - first);
            parkedSelection = selectionStart < page.Start || selectionEnd > page.End
                ? (selectionStart, selectionEnd) : null;
            if (IsSource && anchor == size)
            {
                // EM_SETSCROLLPOS can put a trailing empty line at the very
                // top, hiding the document. Let RichEdit lay out its last page.
                editor.ScrollToBottom();
                int top = editor.GetCharIndexFromPosition(new Point(1, 1));
                anchor = page.ByteOffset(top);
                pixelY = editor.GetPositionFromCharIndex(top).Y;
            }
            else editor.PositionAnchor(page.DisplayIndex(anchor), pixelY);
            viewOffset = Math.Clamp(anchor, page.Start, page.End);
            previewPixelY = pixelY;
            if (preview != null) LoadPreview();
        }
        finally { editor.Freeze(false); changing = false; }
        UpdateNavigation();
    }

    private void ScrollPosition(object? sender, ScrollEventArgs e)
    {
        if (changing || e.Type == ScrollEventType.EndScroll) return;
        switch (e.Type)
        {
            case ScrollEventType.SmallDecrement:
            case ScrollEventType.SmallIncrement:
            case ScrollEventType.LargeDecrement:
            case ScrollEventType.LargeIncrement:
                int direction = e.Type is ScrollEventType.SmallDecrement or ScrollEventType.LargeDecrement ? -1 : 1;
                bool wholePage = e.Type is ScrollEventType.LargeIncrement or ScrollEventType.LargeDecrement;
                if (previewReady) preview!.Send(new { type = "pageScroll", direction, page = wholePage });
                else editor.ScrollDocument(direction, wholePage);
                e.NewValue = position.Value;
                break;
            default:
                int effectiveMax = position.Maximum - position.LargeChange + 1;
                Jump(e.NewValue >= effectiveMax ? size : (long)((decimal)e.NewValue * size / ScrollScale));
                break;
        }
    }

    private void ScrollSource(int direction)
    {
        if (changing || !IsSource || !editor.IsHandleCreated || disposed) return;
        int top = editor.GetCharIndexFromPosition(new Point(1, 1));
        int bottom = editor.GetCharIndexFromPosition(new Point(1, Math.Max(1, editor.ClientSize.Height - 1)));
        int lastLine = editor.GetLineFromCharIndex(editor.TextLength);
        bool extend = direction > 0 ? page.End < size && lastLine - editor.GetLineFromCharIndex(bottom) <= 12
            : direction < 0 && page.Start > 0 && editor.GetLineFromCharIndex(top) <= 12;
        if (!extend) { UpdateSourcePosition(); return; }
        long anchor = page.ByteOffset(top);
        int pixelY = editor.GetPositionFromCharIndex(top).Y;
        var selection = SelectionBytes();
        if (dragAnchor is long dragStart && MouseButtons.HasFlag(MouseButtons.Left))
        {
            long dragEnd = page.ByteOffset(editor.GetCharIndexFromPosition(editor.PointToClient(MousePosition)));
            selection = (Math.Min(dragStart, dragEnd), Math.Max(dragStart, dragEnd));
            dragCrossedWindow = true;
        }
        Flush();
        Slide(direction, anchor, pixelY, selection.Start, selection.End);
    }

    private void ExtendDrag(Point point)
    {
        if (dragCrossedWindow && dragAnchor is long anchor)
            SelectLogical(anchor, page.ByteOffset(editor.GetCharIndexFromPosition(point)));
    }

    private void QueueNativeScroll()
    {
        if (scrollPending || changing || disposed || !IsSource || !editor.IsHandleCreated) return;
        scrollPending = true;
        BeginInvoke(() =>
        {
            scrollPending = false;
            if (disposed || changing || !IsSource) return;
            long top = page.ByteOffset(editor.GetCharIndexFromPosition(new Point(1, 1)));
            if (top != viewOffset) ScrollSource(top.CompareTo(viewOffset));
        });
    }

    private void Slide(int direction, long anchor, int pixelY, long selectionStart, long selectionEnd)
    {
        // Retain an overlapping chunk on the side already visible. Growing the
        // new edge first also makes progress when a large paragraph fills the viewport.
        long edge = direction > 0 ? page.End : page.Start;
        var moved = WindowAround(edge);
        ShowBuffer(moved, selectionStart, selectionEnd, anchor, pixelY);
    }

    private void UpdateSourcePosition()
    {
        if (!editor.IsHandleCreated) return;
        int top = editor.GetCharIndexFromPosition(new Point(1, 1));
        viewOffset = page.ByteOffset(top);
        previewPixelY = editor.GetPositionFromCharIndex(top).Y;
        UpdateNavigation();
    }

    private void UpdateNavigation()
    {
        long total = size + (dirtyPage ? Encoding.UTF8.GetByteCount(page.Raw) - (page.End - page.Start) : 0);
        // Win32 allows the thumb to reach Maximum - LargeChange + 1. Estimate
        // the visible fraction by actual bytes so a short document gets a useful thumb.
        int bottom = editor.IsHandleCreated ? editor.GetCharIndexFromPosition(new Point(1, Math.Max(1, editor.ClientSize.Height - 1))) : 0;
        long visible = Math.Max(1, page.ByteOffset(bottom) - viewOffset);
        position.LargeChange = total == 0 ? ScrollScale : (int)Math.Clamp((decimal)visible * ScrollScale / total, 1, ScrollScale);
        int max = position.Maximum - position.LargeChange + 1;
        position.Value = total == 0 ? 0 : (int)Math.Clamp((decimal)viewOffset * ScrollScale / total, 0, max);
        StatusChanged?.Invoke($"Markdown   ·   UTF-8   ·   {total / 1048576d:0.##} MiB");
    }

    private async void BeginIndex()
    {
        int version = ++scanVersion;
        await Task.Delay(400);
        // The preferences page can temporarily cover this document. Its outline still
        // belongs to the same session until an edit, disposal or replacement supersedes it.
        if (disposed || version != scanVersion) return;
        var entries = new List<OutlineEntry>();
        var clock = Stopwatch.StartNew();
        try
        {
            long cursor = 0;
            while (version == scanVersion && !disposed)
            {
                long current = cursor;
                var reply = await Task.Run(() => engine.Call(new { op = "outline", cursor = current, relaxedHeaders = !strictOutline,
                    noMathBrackets = !settings.Markdown.MathBrackets, limit = Math.Min(128, OutlineMaximum - entries.Count) }));
                if (disposed || version != scanVersion) return;
                foreach (var item in reply.GetProperty("items").EnumerateArray())
                    entries.Add(new(item.GetProperty("title").GetString()!, item.GetProperty("level").GetInt32(), item.GetProperty("offset").GetInt64()));
                bool finished = reply.GetProperty("done").GetBoolean() || entries.Count >= OutlineMaximum;
                if (clock.ElapsedMilliseconds >= 450 || finished)
                {
                    OutlineChanged?.Invoke([..entries]);
                    clock.Restart();
                }
                if (finished)
                {
                    if (entries.Count >= OutlineMaximum) StatusChanged?.Invoke($"大纲已显示前 {OutlineMaximum:N0} 项，可滚动浏览全文");
                    break;
                }
                cursor = reply.GetProperty("next").GetInt64();
                await Task.Yield();
            }
        }
        catch (Exception e) when (e is IOException or ObjectDisposedException)
        { if (version == scanVersion && !disposed) StatusChanged?.Invoke("大纲：" + e.Message); }
    }

    private void History(bool backwards)
    {
        Flush();
        var from = backwards ? undo : redo;
        var to = backwards ? redo : undo;
        if (from.Last == null) return;
        var change = from.Last.Value;
        string after = backwards ? change.Before : change.After;
        long inserted = Encoding.UTF8.GetByteCount(change.After) + (change.Suffix is string suffix
            ? change.ArchivedBytes + Encoding.UTF8.GetByteCount(suffix) : 0);
        long removed = change.ArchiveOffset >= 0 ? change.ArchivedBytes : Encoding.UTF8.GetByteCount(change.Before);
        long end = change.Offset + (backwards ? inserted : removed);
        object request = change.ArchiveOffset >= 0 && (backwards || change.Suffix != null)
            ? new { op = "restore", start = change.Offset, end, offset = change.ArchiveOffset, limit = change.ArchivedBytes,
                    prefix = backwards ? "" : change.After, suffix = backwards ? "" : change.Suffix }
            : new { op = "edit", start = change.Offset, end, text = after };
        var reply = engine.Call(request);
        from.RemoveLast(); to.AddLast(change);
        distanceFromSave += backwards ? -1 : 1;
        size = reply.GetProperty("size").GetInt64();
        Edited?.Invoke(distanceFromSave != 0);
        Jump(change.Offset + (backwards ? removed : inserted));
        BeginIndex();
    }

    public void InsertText(string text)
    {
        if (preview != null) ClosePreview();
        RestoreParkedCaret();
        if (HasWideSelection) ReplaceWideSelection(text);
        else editor.SelectedText = text;
        editor.Focus();
    }

    // Programmatic edits already know their source range. Record it directly
    // instead of inferring it from RichEdit's normalized, sometimes lossy text.
    private void ReplaceSourceRange(int first, int last, string raw, int caret, int selection = 0)
    {
        int start = page.RawIndex(first);
        string before = page.Raw[start..page.RawIndex(last)];
        if (before != raw)
        {
            changing = true;
            try
            {
                editor.Select(first, last - first);
                editor.SelectedText = TextWindow.ToDisplay(raw);
            }
            finally { changing = false; }
            RecordChange(page.ReplaceRaw(start, before, raw));
        }
        editor.Select(caret, selection);
        editor.Focus();
    }

    public void InsertImage(string url)
    {
        if (preview != null) ClosePreview();
        RestoreParkedCaret();
        string alt = SelectedSource().Replace('\n', ' ').Replace("\\", "\\\\").Replace("[", "\\[").Replace("]", "\\]");
        string image = "![" + alt + "](" + url + ")";
        if (alt.Length == 0) InsertImageAtCaret(image);
        else InsertText(image);
    }

    public void InsertTable(int columns, int rows)
    {
        if (preview != null) ClosePreview();
        RestoreParkedCaret();
        if (HasWideSelection) Jump(SelectionBytes().End);
        string Line(string text) => "| " + string.Join(" | ", Enumerable.Repeat(text, columns)) + " |";
        string row = Line("");
        string body = string.Join("\n", new[] { row, Line("---") }.Concat(Enumerable.Repeat(row, rows - 1)));
        int pos = editor.SelectionStart + editor.SelectionLength;
        editor.Select(pos, 0);
        string left = pos == 0 && page.Start == 0 ? "" : "\n\n";
        InsertText(left + body + "\n\n");
        editor.Select(pos + left.Length + 2, 0);
    }

    public bool RunCommand(string id)
    {
        if (id == "source") { TogglePreview(); return true; }
        if (id == "tableDeleteRow")
        {
            if (previewReady) preview!.Send(new { type = "command", id });
            return previewReady;
        }
        keyboardAnchor = null;
        if (id is "undo" or "redo") { History(id == "undo"); return true; }
        if (preview != null)
        {
            if (id is "copy" or "copyMarkdown" && previewReady) { preview.Send(new { type = "command", id }); return true; }
            ClosePreview();
        }
        if (id == "selectAll")
        {
            Flush();
            editor.SelectAll();
            parkedSelection = page.Start == 0 && page.End == size ? null : (0, size);
            return true;
        }
        RestoreParkedCaret();
        switch (id)
        {
            case "deleteSelection":
                if (SelectionBytes() is var rangeToDelete && rangeToDelete.Start != rangeToDelete.End) InsertText("");
                return true;
            case "indent": case "outdent":
                return IndentSelection(id == "outdent");
            case "cut":
            case "copy":
            case "copyMarkdown":
                if (settings.Editor.CopyLine && SelectionBytes() is var range && range.Start == range.End)
                {
                    Flush();
                    var line = LogicalLine(range.Start);
                    if (line.End == line.Start) return true;
                    DocumentClipboard.Copy(Handle, () => RangeChunks(line.Start, line.End));
                    if (id == "cut")
                    {
                        parkedSelection = line;
                        ReplaceWideSelection("");
                    }
                    return true;
                }
                if (id == "copyMarkdown" && !HasWideSelection)
                {
                    if (editor.SelectionLength > 0)
                    {
                        Flush();
                        DocumentClipboard.Copy(Handle, SelectionChunks);
                    }
                    return true;
                }
                if (HasWideSelection)
                {
                    DocumentClipboard.Copy(Handle, SelectionChunks);
                    if (id == "cut") ReplaceWideSelection("");
                }
                else if (id == "cut") editor.Cut(); else editor.Copy();
                return true;
            case "paste": if (Clipboard.ContainsText() && Clipboard.GetText() is { Length: > 0 } plain) InsertText(plain); return true;
        }
        // Insertion after a selection does not require copying its text.
        if (id is "toc" or "hr")
        {
            if (HasWideSelection) Jump(SelectionBytes().End);
            editor.Select(editor.SelectionStart + editor.SelectionLength, 0);
            InsertText(id == "toc" ? "\n[TOC]\n" : "\n---\n");
            return true;
        }
        (string Before, string After)? delimiters = id switch
        {
            "bold" => ("**", "**"), "italic" => ("*", "*"), "strike" => ("~~", "~~"),
            "underline" => ("<u>", "</u>"),
            "mathInline" => ("$", "$"),
            "mathBlock" => ("\n$$\n", "\n$$\n"), "link" => ("[", "]()"),
            _ => null
        };
        if (id is "codeBlock" or "inlineCode")
        {
            char marker = id == "codeBlock" ? '~' : '\u0060';
            int longest = 0, run = 0;
            IEnumerable<string> chunks = HasWideSelection ? SelectionChunks() : [editor.SelectedText];
            foreach (string chunk in chunks)
            foreach (char ch in chunk)
            {
                run = ch == marker ? run + 1 : 0;
                longest = Math.Max(longest, run);
            }
            string fence = new(marker, Math.Max(id == "codeBlock" ? 3 : 1, longest + 1));
            delimiters = id == "codeBlock" ? ("\n" + fence + settings.Markdown.FenceLanguage("command") + "\n", "\n" + fence + "\n") : (fence, fence);
        }
        if (delimiters is { } pair)
        {
            if (HasWideSelection) { WrapWideSelection(id, pair.Before, pair.After); return true; }
            WrapSourceSelection(id, pair.Before, pair.After);
            return true;
        }
        if (id is not ("paragraph" or "headingUp" or "headingDown" or "quote" or "bulletList" or "orderedList" or "taskList" or ['h', >= '1' and <= '6'])) return false;
        if (HasWideSelection)
        {
            string raw = SelectedSource(), selection = TextWindow.Normalize(raw);
            int start = 0, stop = selection.EndsWith('\n') ? selection.Length - 1 : selection.Length;
            string result = FormatParagraphs(id, ParagraphSelection(selection, id, ref start, ref stop));
            ReplaceWideSelection(page.WithOriginalEndings(raw, result + selection[stop..]), raw: true);
            return true;
        }
        var source = TextWindow.Normalize(page.Raw);
        int first = editor.SelectionStart == 0 ? 0 : source.LastIndexOf('\n', editor.SelectionStart - 1) + 1;
        int end = editor.SelectionStart + editor.SelectionLength;
        int last = source.IndexOf('\n', editor.SelectionLength > 0 && source[end - 1] == '\n' ? end - 1 : end);
        if (last < 0) last = source.Length;
        string original = ParagraphSelection(source, id, ref first, ref last);
        string formatted = FormatParagraphs(id, original);
        int caret = first + formatted.Length;
        if (id is "h1" or "h2" && settings.Markdown.HeadingStyle == "setext") caret -= 4;
        ReplaceSourceRange(first, last, page.WithOriginalEndings(page.RawRange(first, last), formatted), caret);
        return true;
    }

    private async void TogglePreview()
    {
        if (preview != null) { ClosePreview(); return; }
        Flush();
        UpdateSourcePosition();
        int version = ++viewVersion;
        var box = new EditorBrowser { Dock = DockStyle.Fill, BaseDirectory = Path.GetDirectoryName(documentPath) ?? "" };
        box.SetSidebarInset(sidebarInset, 0);
        box.SetTheme(themeId, nightMode);
        box.SetPreferences(settings);
        preview = box;
        content.Controls.Add(box);
        box.BringToFront();
        try
        {
            await box.StartAsync();
            if (disposed || version != viewVersion) return;
            previewReady = true;
            box.Message += PreviewMessage;
            box.Send(new { type = "settings", shortcuts });
            LoadPreview();
            ModeChanged?.Invoke();
            UpdateNavigation();
        }
        catch (Exception e)
        { if (version == viewVersion && !disposed) { ClosePreview(); StatusChanged?.Invoke(e.Message); } }
    }

    private void PreviewMessage(JsonElement msg)
    {
        string? type = msg.GetProperty("type").GetString();
        if (type == "pageViewport")
        {
            if (!previewReady || !msg.TryGetProperty("taskPage", out var id) || !id.TryGetInt32(out int generationId) || generationId != taskPage ||
                !msg.TryGetProperty("direction", out var dir) || !dir.TryGetInt32(out int direction) || direction is < -1 or > 1 ||
                !msg.TryGetProperty("offset", out var source) || !source.TryGetInt32(out int rawIndex) || (uint)rawIndex > page.Raw.Length ||
                !msg.TryGetProperty("pixelY", out var y) || !y.TryGetDouble(out double pixel) || !double.IsFinite(pixel)) return;
            viewOffset = page.RawByteOffset(rawIndex);
            previewPixelY = (int)Math.Clamp(pixel, -1_000_000, 1_000_000);
            if (direction > 0 && page.End < size || direction < 0 && page.Start > 0)
            {
                long anchor = viewOffset;
                int pixelY = previewPixelY;
                Flush();
                Slide(direction, anchor, pixelY, anchor, anchor);
            }
            else UpdateNavigation();
            return;
        }
        if (type == "editPageTable") { EditPageTable(msg); return; }
        if (type is "contextMenu" or "dismissContext" or "link" or "requestCommand" or "pasteImage" or "pasteImageUrl" or "resizeTable" or "copyTable") HostMessage?.Invoke(msg);
        if (type != "togglePageTask" || !previewReady ||
            !msg.TryGetProperty("taskPage", out var pageId) || !pageId.TryGetInt32(out int generation) || generation != taskPage ||
            !msg.TryGetProperty("offset", out var index) || !index.TryGetInt32(out int offset) ||
            !msg.TryGetProperty("expected", out var prior) || prior.ValueKind != JsonValueKind.String) return;

        string? expected = prior.GetString();
        string raw = page.Raw;
        if (expected is not (" " or "x" or "X") || offset < 1 || offset >= raw.Length - 1 ||
            raw[offset - 1] != '[' || raw[offset + 1] != ']' || raw[offset] != expected[0])
        {
            LoadPreview();
            return;
        }
        int displayOffset = offset - raw.AsSpan(0, offset).Count("\r\n");
        int caret = editor.SelectionStart, length = editor.SelectionLength;
        editor.Select(displayOffset, 1);
        editor.SelectedText = expected == " " ? "x" : " ";
        editor.Select(caret, length);
    }

    private async void LoadPreview()
    {
        if (!previewReady) return;
        int generation = ++taskPage;
        long start = page.Start;
        JsonElement? syntax = null;
        try
        {
            if (start > 0)
            {
                // After a distant jump the first scan can take several turns.
                // A later scroll, close or edit supersedes this request.
                do
                {
                    syntax = await Task.Run(() => engine.Call(new { op = "previewContext", offset = start, noMathBrackets = !settings.Markdown.MathBrackets }));
                    if (disposed || !previewReady || generation != taskPage) return;
                } while (!syntax.Value.GetProperty("done").GetBoolean());
            }
            preview!.Send(new {
                type = "load", text = page.Raw, source = false, readOnly = true, taskPage = generation,
                pageStart = start.ToString(), pageEnd = page.End.ToString(), documentSize = size.ToString(), syntax,
                anchor = new { offset = page.RawIndexAt(viewOffset), pixelY = previewPixelY }
            });
        }
        catch (Exception e) when (e is IOException or ObjectDisposedException)
        {
            if (!disposed && previewReady && generation == taskPage) StatusChanged?.Invoke(e.Message);
        }
    }

    private void ClosePreview()
    {
        viewVersion++;
        if (preview == null) return;
        previewReady = false; preview.Dispose(); preview = null;
        int caret = page.DisplayIndex(viewOffset);
        editor.Select(caret, 0);
        parkedSelection = null;
        editor.PositionAnchor(caret, previewPixelY);
        editor.BringToFront(); editor.Focus(); ModeChanged?.Invoke();
    }

    protected override void Dispose(bool disposing)
    {
        disposed = true;
        scanVersion++; viewVersion++;
        base.Dispose(disposing);
    }
}
