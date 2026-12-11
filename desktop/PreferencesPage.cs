namespace Moji;

internal sealed partial class PreferencesPage : UserControl
{
    readonly AppSettings settings;
    readonly Action shortcutsChanged;
    readonly Action<string, bool> setAppearance;
    readonly Action configureAssociation;
    readonly Action close;
    readonly Panel header = new(), rule = new(), navigation = new(), content = new();
    readonly Label title = new() { Text = "偏好设置", TextAlign = ContentAlignment.MiddleLeft };
    readonly Label heading = new() { TextAlign = ContentAlignment.MiddleLeft };
    readonly Button dismiss = new() { Text = "×", AccessibleName = "关闭偏好设置", FlatStyle = FlatStyle.Flat, TabIndex = 1 };
    readonly Label feedback = new() { AccessibleRole = AccessibleRole.Alert, TextAlign = ContentAlignment.MiddleLeft };
    readonly Label folderNote = Hint("用 . 表示文档所在目录，也可填写相对路径，如 images。");
    readonly Label lowMemoryNote = Hint("下次新建或打开文档时生效。");
    readonly Label shortcutNote = Hint("选中命令后按新的组合键，按 Delete 清除。");
    readonly TextBox image = new() { Dock = DockStyle.Fill, AccessibleName = "本地图片保存目录", Anchor = AnchorStyles.Left | AnchorStyles.Right };
    readonly PreferenceCheck lowMemory = new() { Text = "小文件也使用低内存模式", AutoSize = true };
    PreferenceCheck night = null!;
    PreferenceChoice themes = null!;
    readonly ShortcutGrid shortcuts = new() { Dock = DockStyle.Fill, AccessibleName = "快捷键列表" };
    readonly List<(Button Tab, Control View)> sections = [];
    readonly List<Button> actionButtons = [];
    readonly Font bodyFont, titleFont, headingFont, strongFont, closeFont;
    readonly Dictionary<string,int> bindings;
    ThemePalette palette;
    int selected = -1, shortcutDpi;
    bool ready, syncing;

    // WinForms double buffering on a UserControl only buffers that control.
    // Composite this preferences subtree so the native fields and category heading
    // appear together, without changing painting in the document editor.
    protected override CreateParams CreateParams
    {
        get {
            const int WsExComposited = 0x02000000;
            var parameters = base.CreateParams;
            parameters.ExStyle |= WsExComposited;
            return parameters;
        }
    }

    public PreferencesPage(AppSettings settings, ThemePalette palette, Action shortcutsChanged,
        Action<string, bool> setAppearance, Action configureAssociation, Action close)
    {
        this.settings = settings;
        this.palette = palette;
        this.shortcutsChanged = shortcutsChanged;
        this.setAppearance = setAppearance;
        this.configureAssociation = configureAssociation;
        this.close = close;
        bindings = new(settings.Shortcuts);
        Name = "Preferences";
        AccessibleName = "偏好设置";
        Dock = DockStyle.Fill;
        AutoScaleMode = AutoScaleMode.Inherit;
        SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        Font = bodyFont = new Font("Microsoft YaHei UI", 10.5f);
        titleFont = new Font(Font.FontFamily, 13, FontStyle.Bold);
        headingFont = new Font(Font.FontFamily, 22, FontStyle.Bold);
        strongFont = new Font(Font, FontStyle.Bold);
        closeFont = new Font("Segoe UI", 20);
        title.Font = titleFont;
        heading.Font = headingFont;
        dismiss.Font = closeFont;
        dismiss.FlatAppearance.BorderSize = 0;
        dismiss.Click += (_, _) => close();
        header.Controls.AddRange([title, dismiss, rule]);
        header.TabIndex = 2;
        navigation.TabIndex = 0;
        content.TabIndex = 1;
        Controls.AddRange([header, navigation, heading, content, feedback]);

        AddSection("编辑器", BuildEditorPage());
        AddSection("图像", BuildImagesSettings());
        AddSection("Markdown", BuildMarkdownPage());
        AddSection("快捷键", BuildShortcutsPage());
        AddSection("外观", BuildAppearancePage());
        ShowSection(0);
        ready = true;
        ApplyTheme(palette);
    }

    static Label Hint(string text) => new() { Text = text, Dock = DockStyle.Fill, AutoSize = true, Margin = Padding.Empty };

    static TableLayoutPanel Rows(params RowStyle[] rows)
    {
        var table = new TableLayoutPanel { Dock = DockStyle.Fill, Margin = Padding.Empty, ColumnCount = 1, RowCount = rows.Length };
        table.ColumnStyles.Add(new(SizeType.Percent, 100));
        foreach (var row in rows) table.RowStyles.Add(row);
        return table;
    }

    Label Caption(string text) => new() { Text = text, AutoSize = true, Font = strongFont, Margin = new(0, 2, 0, 8) };

    Button ActionButton(string text)
    {
        var button = new Button { Text = text, FlatStyle = FlatStyle.Flat, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
            Padding = new(9, 3, 9, 3), Margin = Padding.Empty };
        actionButtons.Add(button);
        return button;
    }

    Control BuildShortcutsPage()
    {
        var rows = Rows(new(SizeType.AutoSize), new(SizeType.Percent, 100), new(SizeType.AutoSize));
        shortcutNote.Margin = new(0, 0, 0, 12);
        rows.Controls.Add(shortcutNote, 0, 0);
        shortcuts.Margin = Padding.Empty;
        shortcuts.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "菜单", FillWeight = 22 });
        shortcuts.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "命令", FillWeight = 43 });
        shortcuts.Columns.Add(new DataGridViewTextBoxColumn { HeaderText = "快捷键", FillWeight = 35 });
        foreach (var cmd in Commands.All.Where(c => c.Id != "recent")) {
            var index = shortcuts.Rows.Add(cmd.Group, cmd.Title, Commands.KeyText(settings.Shortcut(cmd)));
            shortcuts.Rows[index].Tag = cmd;
        }
        shortcuts.BindKey = BindKey;
        rows.Controls.Add(shortcuts, 0, 1);
        var reset = ActionButton("恢复默认快捷键");
        reset.Margin = new(0, 10, 0, 0);
        reset.Click += (_, _) => {
            bindings.Clear();
            foreach (DataGridViewRow row in shortcuts.Rows) row.Cells[2].Value = Commands.KeyText(((MenuAction)row.Tag!).Shortcut);
            TrySave();
        };
        rows.Controls.Add(reset, 0, 2);
        return rows;
    }

    void AddSection(string name, Control view)
    {
        int index = sections.Count;
        var tab = new Button { Text = name, TabIndex = index, TextAlign = ContentAlignment.MiddleLeft,
            AccessibleRole = AccessibleRole.PageTab, FlatStyle = FlatStyle.Flat, Padding = new(10, 0, 4, 0) };
        tab.FlatAppearance.BorderSize = 0;
        tab.Click += (_, _) => { if (index != selected && TrySave()) ShowSection(index); };
        sections.Add((tab, view));
        navigation.Controls.Add(tab);
        view.Visible = false;
        content.Controls.Add(view);
    }

    void ShowSection(int index)
    {
        content.SuspendLayout();
        try {
            if (selected >= 0) {
                sections[selected].View.Hide();
                StyleTab(sections[selected].Tab, false);
            }
            selected = index;
            var (tab, view) = sections[index];
            heading.Text = tab.Text;
            StyleTab(tab, true);
            if (view is PreferenceForm form) form.ShowAt(content.ClientRectangle);
            else {
                view.Bounds = content.ClientRectangle;
                view.Show();
            }
            feedback.Text = "";
        } finally { content.ResumeLayout(true); }
    }

    void StyleTab(Button tab, bool current)
    {
        tab.AccessibleDescription = current ? "当前分类" : null;
        tab.Font = current ? strongFont : Font;
        tab.ForeColor = palette.Text;
        tab.BackColor = current ? palette.Selected : palette.Surface;
        tab.FlatAppearance.MouseOverBackColor = current ? palette.Selected : palette.Hover;
        tab.FlatAppearance.MouseDownBackColor = palette.Selected;
    }

    public void FocusNavigation() => sections[selected].Tab.Focus();

    public void ApplyTheme(ThemePalette value)
    {
        palette = value;
        BackColor = value.Surface;
        ForeColor = value.Text;
        header.BackColor = value.Paper;
        rule.BackColor = value.Border;
        dismiss.ForeColor = value.Text;
        dismiss.BackColor = value.Paper;
        dismiss.FlatAppearance.MouseOverBackColor = value.Hover;
        dismiss.FlatAppearance.MouseDownBackColor = value.Selected;
        foreach (var (tab, _) in sections) StyleTab(tab, tab == sections[selected].Tab);
        foreach (var button in actionButtons) {
            button.ForeColor = value.Text;
            button.BackColor = value.Paper;
            button.FlatAppearance.BorderColor = value.Border;
            button.FlatAppearance.MouseOverBackColor = value.Hover;
            button.FlatAppearance.MouseDownBackColor = value.Selected;
        }
        title.ForeColor = heading.ForeColor = value.Heading;
        foreach (var (_, view) in sections) ThemeFields(view, value);
        shortcutNote.ForeColor = folderNote.ForeColor = lowMemoryNote.ForeColor = value.Muted;
        feedback.ForeColor = value.Text;
        shortcuts.BackgroundColor = shortcuts.GridColor = value.Border;
        shortcuts.DefaultCellStyle.BackColor = value.Paper;
        shortcuts.DefaultCellStyle.ForeColor = shortcuts.DefaultCellStyle.SelectionForeColor = value.Text;
        shortcuts.DefaultCellStyle.SelectionBackColor = value.Selected;
        shortcuts.ColumnHeadersDefaultCellStyle.BackColor = shortcuts.ColumnHeadersDefaultCellStyle.SelectionBackColor = value.Panel;
        shortcuts.ColumnHeadersDefaultCellStyle.ForeColor = shortcuts.ColumnHeadersDefaultCellStyle.SelectionForeColor = value.Muted;
        shortcuts.Invalidate();
        foreach (var control in shortcuts.Controls.OfType<ScrollBar>()) EditorThemes.ThemeScrollBar(control, settings.NightMode);

        syncing = true;
        try { themes.SelectedIndex = Array.IndexOf(EditorThemes.Ids, settings.Theme); night.Checked = settings.NightMode; }
        finally { syncing = false; }
    }

    bool BindKey(Keys keys)
    {
        if (shortcuts.CurrentRow is not { Tag: MenuAction cmd } row) return false;
        var key = keys & Keys.KeyCode;
        if (key is Keys.Tab or Keys.Escape ||
            ((keys & Keys.Modifiers) == 0 && key is Keys.Up or Keys.Down or Keys.Left or Keys.Right or Keys.PageDown or Keys.PageUp or Keys.Home or Keys.End))
            return false;
        if (key is Keys.ShiftKey or Keys.ControlKey or Keys.Menu) return true;
        if (keys == Keys.Delete) keys = Keys.None;
        else if ((keys & Keys.Modifiers) == 0 && (key < Keys.F1 || key > Keys.F24)) return true;
        var duplicate = Commands.All.FirstOrDefault(c => c.Id != cmd.Id && keys != Keys.None &&
            Commands.EffectiveShortcut(c, bindings) == keys);
        if (duplicate != null) {
            feedback.Text = $"这个快捷键已分配给「{duplicate.Title}」。请先清除该命令的快捷键。";
            return true;
        }
        if (keys == cmd.Shortcut) bindings.Remove(cmd.Id);
        else bindings[cmd.Id] = (int)keys;
        foreach (DataGridViewRow item in shortcuts.Rows)
            item.Cells[2].Value = Commands.KeyText(Commands.EffectiveShortcut((MenuAction)item.Tag!, bindings));
        TrySave();
        return true;
    }

    public bool TrySave()
    {
        if (!TrySaveImageEndpoint() || !CommitFontSize() || !WritePreferences()) return false;
        var folder = image.Text.Trim();
        if (folder.Length == 0) folder = ".";
        try {
            var full = Path.GetFullPath(folder);
            string tail = full[(Path.GetPathRoot(full)?.Length ?? 0)..];
            if (tail.Split(Path.DirectorySeparatorChar).Any(part => part.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0))
                throw new ArgumentException("目录名包含无效字符。");
        } catch (Exception e) when (e is ArgumentException or NotSupportedException or IOException) {
            feedback.Text = "图片目录无效：" + e.Message;
            return false;
        }

        bool keysChanged = settings.Shortcuts.Count != bindings.Count || bindings.Any(pair =>
            !settings.Shortcuts.TryGetValue(pair.Key, out var key) || key != pair.Value);
        if (folder != settings.ImageFolder || lowMemory.Checked != settings.LowMemory || keysChanged) {
            var previous = (settings.ImageFolder, settings.LowMemory, settings.Shortcuts);
            settings.ImageFolder = folder;
            settings.LowMemory = lowMemory.Checked;
            if (keysChanged) settings.Shortcuts = new(bindings);
            try { settings.Write(); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) {
                (settings.ImageFolder, settings.LowMemory, settings.Shortcuts) = previous;
                feedback.Text = "设置未能保存：" + e.Message;
                return false;
            }
            if (keysChanged) shortcutsChanged();
        }
        feedback.Text = "";
        return true;
    }

    protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
    {
        if (keyData == Keys.Escape && !choices.Any(choice => choice.IsOpen)) { close(); return true; }
        return base.ProcessCmdKey(ref msg, keyData);
    }

    protected override void OnLayout(LayoutEventArgs e)
    {
        base.OnLayout(e);
        if (!ready) return;
        int Px(int value) => LogicalToDeviceUnits(value);
        int w = ClientSize.Width, h = ClientSize.Height;
        int inset = Math.Max(Px(22), (w - Px(1024)) / 2);
        bool narrow = w < Px(800);
        int navWidth = narrow ? Px(122) : Px(177);
        int gap = narrow ? Px(22) : Px(48);
        int x = inset + navWidth + gap, width = Math.Max(1, w - inset - x);
        int barHeight = Px(55), top = barHeight + (h < Px(460) ? Px(16) : Px(35));
        header.SetBounds(0, 0, w, barHeight);
        title.SetBounds(inset, 0, Math.Min(Px(260), Math.Max(1,w - Px(80))), barHeight - 1);
        dismiss.SetBounds(w - Px(58), Px(4), Px(49), barHeight - Px(8));
        rule.SetBounds(0, barHeight - 1, w, 1);
        navigation.SetBounds(inset, top, navWidth, sections.Count * Px(42));
        for (int i = 0; i < sections.Count; i++)
            sections[i].Tab.SetBounds(0, i * Px(42), navWidth, Px(38));
        heading.SetBounds(x, top, width, Px(44));
        int contentTop = top + Px(58), bottom = Math.Max(contentTop, h - Px(39));
        content.SetBounds(x, contentTop, width, Math.Max(0, bottom - contentTop));
        feedback.SetBounds(x, bottom, width, Px(38));
        if (shortcutDpi == DeviceDpi) return;
        shortcutDpi = DeviceDpi;
        shortcuts.ColumnHeadersHeight = Px(36);
        shortcuts.RowTemplate.Height = Px(34);
        foreach (DataGridViewRow row in shortcuts.Rows) if (row.Height != shortcuts.RowTemplate.Height) row.Height = shortcuts.RowTemplate.Height;
    }

    protected override void Dispose(bool disposing)
    {
        ready = false;
        base.Dispose(disposing);
        if (disposing) { bodyFont.Dispose(); titleFont.Dispose(); headingFont.Dispose(); strongFont.Dispose(); closeFont.Dispose(); }
    }

    sealed class ShortcutGrid : DataGridView
    {
        public Func<Keys, bool>? BindKey;
        public ShortcutGrid()
        {
            DoubleBuffered = true;
            ReadOnly = true;
            AllowUserToAddRows = AllowUserToDeleteRows = AllowUserToResizeRows = AllowUserToResizeColumns = false;
            RowHeadersVisible = MultiSelect = EnableHeadersVisualStyles = false;
            BorderStyle = BorderStyle.None;
            CellBorderStyle = DataGridViewCellBorderStyle.SingleHorizontal;
            ColumnHeadersBorderStyle = DataGridViewHeaderBorderStyle.None;
            ColumnHeadersHeightSizeMode = DataGridViewColumnHeadersHeightSizeMode.DisableResizing;
            AutoSizeColumnsMode = DataGridViewAutoSizeColumnsMode.Fill;
            SelectionMode = DataGridViewSelectionMode.FullRowSelect;
            DefaultCellStyle.Padding = ColumnHeadersDefaultCellStyle.Padding = new(6, 0, 4, 0);
        }
        protected override bool ProcessCmdKey(ref Message msg, Keys keyData) => BindKey?.Invoke(keyData) == true || base.ProcessCmdKey(ref msg, keyData);
        protected override void OnKeyDown(KeyEventArgs e)
        {
            if (BindKey?.Invoke(e.KeyData) == true) e.Handled = e.SuppressKeyPress = true;
            else base.OnKeyDown(e);
        }
    }
}
