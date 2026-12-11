namespace Moji;

internal sealed class QuickOpenDialog : EditorDialog
{
    readonly TextBox search = new() { AccessibleName = "搜索文件名或路径", PlaceholderText = "搜索文件名或路径", Dock = DockStyle.Fill };
    readonly ListBox results = new() { AccessibleName = "文件", Dock = DockStyle.Fill, BorderStyle = BorderStyle.None,
        DrawMode = DrawMode.OwnerDrawFixed, IntegralHeight = false };
    readonly Label empty = new() { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter, Text = "没有匹配的文件" };
    readonly List<string> paths;
    readonly CancellationTokenSource loading = new();
    readonly ThemePalette colors;
    readonly Keys toggleKey;
    public string? SelectedPath => results.SelectedItem as string;

    public QuickOpenDialog(Form owner, AppSettings settings, string directory, string current, Func<string,bool> isDocument)
        : base(owner, "快速打开", EditorThemes.Get(settings.Theme, settings.NightMode), new Size(480, 352))
    {
        Text = AccessibleName = "快速打开";
        Font = owner.Font;
        colors = EditorThemes.Get(settings.Theme, settings.NightMode);
        toggleKey = settings.Shortcut(Commands.All.First(c => c.Id == "quickOpen"));
        paths = settings.Recent.Where(path => !string.IsNullOrWhiteSpace(path)
            && !string.Equals(path, current, StringComparison.OrdinalIgnoreCase)).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        search.BackColor = results.BackColor = colors.Paper;
        search.ForeColor = results.ForeColor = colors.Text;
        empty.ForeColor = colors.Muted;
        var layout = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 2, Padding = new Padding(12) };
        layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
        layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        var body = new Panel { Dock = DockStyle.Fill, Margin = new Padding(3, 6, 3, 0) };
        body.Controls.AddRange([empty, results]);
        layout.Controls.Add(search, 0, 0);
        layout.Controls.Add(body, 0, 1);
        Body.Padding = Padding.Empty;
        Body.Controls.Add(layout);
        results.DrawItem += DrawResult;
        results.MouseDoubleClick += (_, e) => { if (results.IndexFromPoint(e.Location) != ListBox.NoMatches) OpenSelected(); };
        search.TextChanged += (_, _) => Filter();
        Shown += async (_, _) => {
            EditorThemes.ThemeCaption(this, settings.NightMode, colors.Border);
            EditorThemes.ThemeScrollBar(results, settings.NightMode);
            results.ItemHeight = Math.Max(Font.Height * 2 + LogicalToDeviceUnits(4), LogicalToDeviceUnits(38));
            search.Focus();
            Filter();
            await AddDirectory(directory, current, isDocument, loading.Token);
        };
    }

    async Task AddDirectory(string directory, string current, Func<string,bool> isDocument, CancellationToken token)
    {
        if (directory.Length == 0) return;
        try
        {
            var neighbours = await Task.Run(() => {
                var files = new List<string>();
                foreach (string path in Directory.EnumerateFiles(directory))
                {
                    token.ThrowIfCancellationRequested();
                    if (isDocument(path) && !string.Equals(path, current, StringComparison.OrdinalIgnoreCase)) files.Add(path);
                }
                files.Sort(StringComparer.CurrentCultureIgnoreCase);
                return files;
            }, token);
            if (token.IsCancellationRequested) return;
            var known = paths.ToHashSet(StringComparer.OrdinalIgnoreCase);
            paths.AddRange(neighbours.Where(known.Add));
            Filter(keepSelection: true);
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            if (!token.IsCancellationRequested && paths.Count == 0) empty.Text = "无法读取当前目录";
        }
    }

    static int Match(string path, string query)
    {
        if (query.Length == 0) return 0;
        var name = Path.GetFileName(path);
        if (name.StartsWith(query, StringComparison.OrdinalIgnoreCase)) return 0;
        if (name.Contains(query, StringComparison.OrdinalIgnoreCase)) return 1;
        if (Fuzzy(name, query)) return 2;
        return Fuzzy(path, query) ? 3 : -1;
    }

    static bool Fuzzy(string text, string query)
    {
        int position = 0;
        foreach (char letter in query)
        {
            if (char.IsWhiteSpace(letter)) continue;
            char target = char.ToUpperInvariant(letter);
            while (position < text.Length && char.ToUpperInvariant(text[position]) != target) position++;
            if (position == text.Length) return false;
            position++;
        }
        return true;
    }

    void Filter(bool keepSelection = false)
    {
        string? selected = keepSelection ? SelectedPath : null;
        string query = search.Text.Trim().Replace('/', Path.DirectorySeparatorChar);
        var matches = paths.Select(path => (path, rank: Match(path, query)))
            .Where(item => item.rank >= 0).OrderBy(item => item.rank).Take(150);
        results.BeginUpdate();
        try
        {
            results.Items.Clear();
            foreach (var item in matches) results.Items.Add(item.path);
            if (results.Items.Count > 0)
                results.SelectedIndex = selected == null ? 0 : Math.Max(0, results.Items.IndexOf(selected));
            empty.Visible = results.Items.Count == 0;
        }
        finally { results.EndUpdate(); }
    }

    void DrawResult(object? sender, DrawItemEventArgs e)
    {
        if (e.Index < 0) return;
        var path = (string)results.Items[e.Index];
        var row = e.Bounds;
        using var fill = new SolidBrush((e.State & DrawItemState.Selected) != 0 ? colors.Selected : colors.Paper);
        e.Graphics.FillRectangle(fill, row);
        int inset = LogicalToDeviceUnits(7);
        var line = new Rectangle(row.Left + inset, row.Top, Math.Max(1, row.Width - 2 * inset), row.Height / 2);
        const TextFormatFlags flags = TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix;
        TextRenderer.DrawText(e.Graphics, Path.GetFileName(path), Font, line, colors.Text, flags | TextFormatFlags.EndEllipsis);
        line.Y += line.Height;
        TextRenderer.DrawText(e.Graphics, Path.GetDirectoryName(path), Font, line, colors.Muted, flags | TextFormatFlags.PathEllipsis);
    }

    void OpenSelected()
    {
        if (SelectedPath != null) DialogResult = DialogResult.OK;
    }

    protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
    {
        if (keyData == Keys.Escape || keyData == toggleKey) { DialogResult = DialogResult.Cancel; return true; }
        if (keyData == Keys.Enter) { OpenSelected(); return true; }
        if (keyData is Keys.Up or Keys.Down && search.Focused && results.Items.Count > 0)
        {
            results.SelectedIndex = Math.Clamp(results.SelectedIndex + (keyData == Keys.Up ? -1 : 1), 0, results.Items.Count - 1);
            return true;
        }
        return base.ProcessCmdKey(ref msg, keyData);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && !IsDisposed) { loading.Cancel(); loading.Dispose(); }
        base.Dispose(disposing);
    }
}
