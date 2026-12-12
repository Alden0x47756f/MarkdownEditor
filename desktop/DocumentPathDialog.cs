namespace Moji;

internal enum PathPurpose { Open, Save, Folder }

// Record the version the user agreed to replace, not the one that happens to
// exist after the document or a long export has been prepared.
internal readonly record struct OutputVersion(bool Exists, long Size = 0, long WriteTicks = 0)
{
    internal static OutputVersion Capture(string path)
    {
        var file = new FileInfo(path);
        return file.Exists ? new(true, file.Length, file.LastWriteTimeUtc.ToFileTimeUtc()) : default;
    }

    internal void Publish(string temporary, string path)
    {
        if (this != Capture(path))
            throw new IOException("导出期间目标文件已发生变化，为避免覆盖，请重新选择保存位置。");
        File.Move(temporary, path, Exists);
    }
}

internal sealed class DocumentPathDialog : EditorDialog
{
    readonly PathPurpose purpose;
    readonly string[] patterns;
    readonly string extension;
    readonly TextBox location, name;
    readonly ListView entries = new() { View = View.Details, HeaderStyle = ColumnHeaderStyle.None,
        VirtualMode = true, OwnerDraw = true, FullRowSelect = true, MultiSelect = false,
        HideSelection = false, Dock = DockStyle.Fill, AccessibleName = "文件和文件夹", BorderStyle = BorderStyle.None };
    readonly Label feedback = new() { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleLeft, AutoEllipsis = true };
    readonly PreferenceChoice? filter;
    readonly EditorMenuDropDown places = new();
    readonly ImageList lineHeight = new();
    List<(string Name, bool Folder)> rows = [];
    string directory;
    CancellationTokenSource? loading;
    internal string SelectedPath { get; private set; } = "";
    OutputVersion selectedVersion;

    DocumentPathDialog(IWin32Window owner, ThemePalette colors, string title, PathPurpose purpose,
        string start, string fileName, string filters, string extension) : base(owner, title, colors, new Size(568, 405))
    {
        this.purpose = purpose;
        this.extension = extension;
        directory = Directory.Exists(start) ? Path.GetFullPath(start) : Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);
        if (!Directory.Exists(directory)) directory = AppContext.BaseDirectory;
        string[] parts = filters.Split('|');
        patterns = parts.Where((_, i) => i % 2 != 0).ToArray();
        if (purpose != PathPurpose.Folder) {
            filter = new PreferenceChoice("文件类型", parts.Where((_, i) => i % 2 == 0).ToArray(), 0) { Palette = colors, Dock = DockStyle.Fill };
            filter.Changed += _ => Browse(directory);
        }
        var grid = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 4, Margin = Padding.Empty };
        grid.ColumnStyles.Add(new(SizeType.Percent, 100));
        grid.RowStyles.Add(new(SizeType.Absolute, 38));
        grid.RowStyles.Add(new(SizeType.Percent, 100));
        grid.RowStyles.Add(new(SizeType.Absolute, 39));
        grid.RowStyles.Add(new(SizeType.Absolute, 22));
        Body.Padding = new Padding(16, 0, 16, 0);
        Body.Controls.Add(grid);
        var tools = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 4, RowCount = 1, Margin = Padding.Empty };
        tools.RowStyles.Add(new(SizeType.Percent, 100));
        tools.ColumnStyles.Add(new(SizeType.Absolute, 62));
        tools.ColumnStyles.Add(new(SizeType.Absolute, 72));
        tools.ColumnStyles.Add(new(SizeType.Percent, 100));
        tools.ColumnStyles.Add(new(SizeType.Absolute, 92));
        var shortcuts = Button("位置 ▾", quiet: true);
        void AddPlace(string title, string path) {
            if (path.Length == 0) return;
            var item = new EditorMenuItem(title);
            item.Click += (_, _) => Browse(path);
            places.Items.Add(item);
        }
        AddPlace("桌面", Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory));
        AddPlace("文档", Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments));
        AddPlace("用户目录", Environment.GetFolderPath(Environment.SpecialFolder.UserProfile));
        places.Items.Add(new ToolStripSeparator());
        foreach (string drive in Environment.GetLogicalDrives()) AddPlace(drive, drive);
        shortcuts.Click += (_, _) => places.Show(shortcuts, new Point(0, shortcuts.Height));
        var up = Button("上一级", quiet: true);
        up.Click += (_, _) => Up();
        var create = Button("新建文件夹", quiet: true);
        create.Click += (_, _) => CreateFolder();
        location = TextField("目录路径", directory);
        location.KeyDown += (_, e) => { if (e.KeyData == Keys.Enter) { e.SuppressKeyPress = true; UsePath(location.Text, true); } };
        int column = 0;
        foreach (var tool in new Control[] { shortcuts, up, FieldFrame(location), create }) {
            tool.Dock = DockStyle.Fill; tools.Controls.Add(tool, column++, 0);
        }
        grid.Controls.Add(tools, 0, 0);
        entries.Columns.Add("名称");
        entries.BackColor = colors.Paper; entries.ForeColor = colors.Text;
        entries.Columns[0].Width = 360;
        entries.Resize += (_, _) => entries.Columns[0].Width = Math.Max(1, entries.ClientSize.Width - SystemInformation.VerticalScrollBarWidth - 2);
        entries.RetrieveVirtualItem += (_, e) => e.Item = new ListViewItem(rows[e.ItemIndex].Name);
        entries.DrawColumnHeader += (_, e) => e.DrawDefault = true;
        entries.DrawSubItem += (_, e) => {
            if (e.ItemIndex < 0 || e.ItemIndex >= rows.Count) return;
            var row = rows[e.ItemIndex];
            Color bg = e.Item!.Selected ? colors.Selected : colors.Paper;
            using var brush = new SolidBrush(bg);
            e.Graphics.FillRectangle(brush, e.Bounds);
            var label = Rectangle.Inflate(e.Bounds, -6, 0);
            int icon = LogicalToDeviceUnits(14), y = label.Y + (label.Height - icon) / 2;
            using var pen = new Pen(row.Folder ? colors.Link : colors.Muted, Math.Max(1, DeviceDpi / 96f));
            e.Graphics.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            int x = label.X, t = icon / 4;
            if (row.Folder)
                e.Graphics.DrawPolygon(pen, [new Point(x,y+t),new Point(x+2*t,y+t),new Point(x+2*t+2,y+2*t),
                    new Point(x+icon,y+2*t),new Point(x+icon,y+icon),new Point(x,y+icon)]);
            else {
                e.Graphics.DrawPolygon(pen, [new Point(x+2,y),new Point(x+2*t,y),new Point(x+3*t,y+t),
                    new Point(x+3*t,y+icon),new Point(x+2,y+icon)]);
                e.Graphics.DrawLines(pen, [new Point(x+2*t,y),new Point(x+2*t,y+t),new Point(x+3*t,y+t)]);
            }
            label.X += icon + LogicalToDeviceUnits(9); label.Width -= icon + LogicalToDeviceUnits(9);
            TextRenderer.DrawText(e.Graphics, row.Name, Font, label, colors.Text, bg,
                TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis);
        };
        var fileRow = new TableLayoutPanel { ColumnCount = filter == null ? 2 : 3, RowCount = 1, Dock = DockStyle.Fill, Margin = Padding.Empty };
        fileRow.RowStyles.Add(new(SizeType.Percent, 100));
        fileRow.ColumnStyles.Add(new(SizeType.Absolute, 53));
        fileRow.ColumnStyles.Add(new(SizeType.Percent, 100));
        name = TextField(purpose == PathPurpose.Folder ? "文件夹" : "文件名", fileName);
        name.PlaceholderText = name.AccessibleName;
        fileRow.Controls.Add(new Label { Text = name.AccessibleName, ForeColor = colors.Muted, TextAlign = ContentAlignment.MiddleLeft, Dock = DockStyle.Fill }, 0, 0);
        fileRow.Controls.Add(FieldFrame(name), 1, 0);
        if (filter != null) { fileRow.ColumnStyles.Add(new(SizeType.Absolute, 194)); fileRow.Controls.Add(filter, 2, 0); }
        entries.SelectedIndexChanged += (_, _) => {
            if (Selected() is { } entry && (purpose != PathPurpose.Save || !entry.Folder)) name.Text = entry.Name;
        };
        entries.DoubleClick += (_, _) => ActivateSelected();
        entries.KeyDown += (_, e) => {
            if (e.KeyData == Keys.Enter) { e.SuppressKeyPress = true; ActivateSelected(); }
        };
        grid.Controls.Add(entries, 0, 1);
        grid.Controls.Add(fileRow, 0, 2);
        feedback.ForeColor = colors.Muted;
        grid.Controls.Add(feedback, 0, 3);
        var confirm = Action(purpose switch { PathPurpose.Open => "打开", PathPurpose.Save => "保存", _ => "选择文件夹" }, primary: true);
        confirm.Click += (_, _) => UsePath(name.Text, false);
        Action("取消", DialogResult.Cancel);
        Shown += (_, _) => {
            lineHeight.ImageSize = new Size(1, Math.Min(256, LogicalToDeviceUnits(26)));
            entries.SmallImageList = lineHeight;
            Browse(directory); name.Focus(); name.SelectAll();
        };
    }

    internal static string? Pick(IWin32Window owner, ThemePalette colors, string title, PathPurpose purpose,
        string start, string fileName = "", string filters = "所有文件|*.*", string extension = "")
    {
        using var dialog = new DocumentPathDialog(owner, colors, title, purpose, start, fileName, filters, extension);
        return dialog.ShowDialog(owner) == DialogResult.OK ? dialog.SelectedPath : null;
    }

    internal static string? PickSave(IWin32Window owner, ThemePalette colors, string title,
        string start, string fileName, string filters, string extension, out OutputVersion version)
    {
        using var dialog = new DocumentPathDialog(owner, colors, title, PathPurpose.Save, start, fileName, filters, extension);
        var result = dialog.ShowDialog(owner);
        version = dialog.selectedVersion;
        return result == DialogResult.OK ? dialog.SelectedPath : null;
    }

    (string Name, bool Folder)? Selected() => entries.SelectedIndices.Count > 0 && entries.SelectedIndices[0] < rows.Count
        ? rows[entries.SelectedIndices[0]] : null;
    void ActivateSelected()
    {
        if (Selected() is not { } entry) return;
        if (entry.Folder) Browse(Path.Combine(directory, entry.Name)); else UsePath(entry.Name, false);
    }
    void Up()
    {
        if (Directory.GetParent(directory) is { } parent) Browse(parent.FullName);
    }
    protected override bool ProcessCmdKey(ref Message msg, Keys keys)
    {
        if (keys == (Keys.Alt | Keys.Up)) { Up(); return true; }
        if (keys == (Keys.Control | Keys.L)) { location.Focus(); location.SelectAll(); return true; }
        if (keys == Keys.Enter && location.Focused) { UsePath(location.Text, true); return true; }
        if (keys == Keys.Enter && entries.Focused) { ActivateSelected(); return true; }
        return base.ProcessCmdKey(ref msg, keys);
    }
    static bool PathError(Exception e) => e is IOException or UnauthorizedAccessException or ArgumentException or NotSupportedException or System.Security.SecurityException;
    async void Browse(string path)
    {
        loading?.Cancel();
        using var request = new CancellationTokenSource();
        loading = request;
        string pattern = filter == null ? "" : patterns[filter.SelectedIndex];
        bool foldersOnly = purpose == PathPurpose.Folder;
        feedback.Text = "正在读取目录…";
        try {
            string next = Path.GetFullPath(path, directory);
            var loaded = await Task.Run(() => {
                var extensions = pattern.Split(';').Select(p => p.TrimStart('*')).ToHashSet(StringComparer.OrdinalIgnoreCase);
                bool all = extensions.Contains(".*");
                var found = new List<(string Name, bool Folder)>();
                foreach (var entry in new DirectoryInfo(next).EnumerateFileSystemInfos()) {
                    request.Token.ThrowIfCancellationRequested();
                    bool folder = entry is DirectoryInfo;
                    if (folder || !foldersOnly && (all || extensions.Contains(entry.Extension))) found.Add((entry.Name, folder));
                }
                found.Sort((a, b) => a.Folder == b.Folder ? StringComparer.CurrentCultureIgnoreCase.Compare(a.Name, b.Name) : a.Folder ? -1 : 1);
                return found;
            }, request.Token);
            if (request.IsCancellationRequested || IsDisposed) return;
            if (!string.Equals(directory, next, StringComparison.OrdinalIgnoreCase) && purpose != PathPurpose.Save) name.Clear();
            directory = location.Text = next;
            location.SelectionStart = location.TextLength;
            location.ScrollToCaret();
            entries.BeginUpdate();
            try {
                entries.SelectedIndices.Clear();
                entries.VirtualListSize = 0;
                rows = loaded;
                entries.VirtualListSize = rows.Count;
            } finally { entries.EndUpdate(); }
            feedback.Text = loaded.Count == 0 ? "当前目录没有匹配的项目" : "";
        } catch (OperationCanceledException) when (request.IsCancellationRequested) { }
        catch (Exception e) when (PathError(e)) { if (!request.IsCancellationRequested && !IsDisposed) feedback.Text = e.Message; }
        finally { if (loading == request) loading = null; }
    }

    void UsePath(string input, bool fromAddress)
    {
        try {
            string value = input.Trim().Trim('"');
            if (value.Length == 0 && purpose != PathPurpose.Folder) { name.Focus(); return; }
            string path = value.Length == 0 ? directory : Path.GetFullPath(value, directory);
            if (Directory.Exists(path)) {
                if (!fromAddress && purpose == PathPurpose.Folder) { Finish(path); return; }
                if (value.Length > 0) Browse(path);
                return;
            }
            if (purpose == PathPurpose.Folder) { feedback.Text = "找不到此文件夹。"; return; }
            if (purpose == PathPurpose.Open) {
                if (!File.Exists(path)) { feedback.Text = "找不到此文件。"; return; }
            } else {
                if (!Path.HasExtension(path) && extension.Length > 0 && patterns[filter!.SelectedIndex] != "*.*") path += "." + extension;
                if (Path.GetFileName(path).IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || !Directory.Exists(Path.GetDirectoryName(path))) {
                    feedback.Text = "请检查文件名和所在目录。"; return;
                }
                selectedVersion = OutputVersion.Capture(path);
                if (selectedVersion.Exists && Ask(this, Colors, "替换文件", $"「{Path.GetFileName(path)}」已存在，替换该文件？",
                    ("替换", DialogResult.Yes), ("取消", DialogResult.Cancel)) != DialogResult.Yes) return;
            }
            Finish(path);
        } catch (Exception e) when (PathError(e)) { feedback.Text = e.Message; }
    }

    void Finish(string path) { SelectedPath = path; DialogResult = DialogResult.OK; }
    void CreateFolder()
    {
        var value = Input(this, Colors, "新建文件夹", "文件夹名称", "创建", s => s.Length > 0 && s != "." && s != ".." &&
            s.IndexOfAny(Path.GetInvalidFileNameChars()) < 0);
        if (value == null) return;
        try { var next = Directory.CreateDirectory(Path.Combine(directory, value)); Browse(next.FullName); }
        catch (Exception e) when (PathError(e)) { feedback.Text = e.Message; }
    }
    protected override void Dispose(bool disposing)
    {
        if (disposing) { loading?.Cancel(); places.Dispose(); lineHeight.Dispose(); }
        base.Dispose(disposing);
    }
}
