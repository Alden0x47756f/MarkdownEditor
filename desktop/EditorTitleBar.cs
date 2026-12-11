using System.Drawing.Drawing2D;

namespace Moji;

// The real MenuStrip remains part of the window chrome so its keyboard and
// accessibility behavior stays the same when it shares a row with the title.
internal sealed class EditorTitleBar : Panel
{
    readonly Form owner;
    readonly EditorMenuStrip menu;
    readonly WindowButton minimize, maximize, close;
    ThemePalette colors = EditorThemes.Get("meta", false);

    public EditorTitleBar(Form owner, EditorMenuStrip menu)
    {
        this.owner = owner;
        this.menu = menu;
        Name = "EditorTitleBar";
        AccessibleName = "窗口标题栏";
        AccessibleRole = AccessibleRole.Grouping;
        SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        Dock = DockStyle.Top;
        Height = 42;
        menu.Dock = DockStyle.None;
        menu.AutoSize = false;
        menu.GripStyle = ToolStripGripStyle.Hidden;
        menu.Padding = new Padding(5, 4, 0, 4);
        minimize = new WindowButton("最小化窗口", WindowGlyph.Minimize, () => owner.WindowState = FormWindowState.Minimized);
        maximize = new WindowButton("最大化窗口", WindowGlyph.Maximize, ToggleMaximized);
        close = new WindowButton("关闭窗口", WindowGlyph.Close, owner.Close);
        Controls.AddRange([menu, minimize, maximize, close]);
        owner.TextChanged += (_, _) => Invalidate();
        owner.SizeChanged += (_, _) => {
            maximize.Glyph = owner.WindowState == FormWindowState.Maximized ? WindowGlyph.Restore : WindowGlyph.Maximize;
            maximize.AccessibleName = owner.WindowState == FormWindowState.Maximized ? "还原窗口" : "最大化窗口";
            maximize.Invalidate();
            PerformLayout();
        };
        menu.ItemAdded += (_, _) => PerformLayout();
    }

    public bool OverMaximize(Point point) => maximize.Bounds.Contains(point);
    public int ResizeInset => owner.WindowState == FormWindowState.Normal ? LogicalToDeviceUnits(5) : 0;
    public bool OverCaption(Point point) => ClientRectangle.Contains(point) && !menu.Bounds.Contains(point)
        && !minimize.Bounds.Contains(point) && !close.Bounds.Contains(point);
    public void ShowMaximizeHover(bool hovered) => maximize.ShowNativeHover(hovered);
    public void ToggleMaximized() => owner.WindowState = owner.WindowState == FormWindowState.Maximized
        ? FormWindowState.Normal : FormWindowState.Maximized;

    public void ApplyTheme(ThemePalette theme)
    {
        colors = theme;
        BackColor = theme.Surface;
        foreach (var button in new[] { minimize, maximize, close }) button.ApplyTheme(theme);
        Invalidate();
    }

    protected override void OnLayout(LayoutEventArgs e)
    {
        base.OnLayout(e);
        if (close == null) return;
        int width = LogicalToDeviceUnits(44);
        int top = ResizeInset, height = Height - top;
        close.SetBounds(Width - width, top, width, height - 1);
        maximize.SetBounds(close.Left - width, top, width, height - 1);
        minimize.SetBounds(maximize.Left - width, top, width, height - 1);
        int itemWidth = menu.Items.Cast<ToolStripItem>().Sum(i => i.GetPreferredSize(Size.Empty).Width + i.Margin.Horizontal);
        int inset = LogicalToDeviceUnits(7);
        menu.SetBounds(inset, top, Math.Min(Math.Max(1, minimize.Left - inset), itemWidth + menu.Padding.Horizontal + 1), height);
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        using var rule = new Pen(colors.Border);
        e.Graphics.DrawLine(rule, 0, Height - 1, Width, Height - 1);
        int gap = LogicalToDeviceUnits(10);
        int left = menu.Right + gap, right = minimize.Left - gap;
        if (right <= left) return;
        string caption = owner.Text;
        string suffix = "  ·  " + Program.ProductName;
        if (caption.EndsWith(suffix, StringComparison.Ordinal)) caption = caption[..^suffix.Length];
        const TextFormatFlags flags = TextFormatFlags.SingleLine | TextFormatFlags.VerticalCenter |
            TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.NoPadding;
        int half = Math.Min(Width / 2 - left, right - Width / 2);
        if (half > LogicalToDeviceUnits(96)) { left = Width / 2 - half; right = Width / 2 + half; }
        TextRenderer.DrawText(e.Graphics, caption, Font, new Rectangle(left, ResizeInset, right - left, Height - ResizeInset - 1),
            colors.Text, flags | TextFormatFlags.HorizontalCenter);
    }

    protected override void WndProc(ref Message m)
    {
        // Let Windows start native move/resize loops on the form, including
        // double-click to zoom and drag-to-restore on a maximized window.
        if (m.Msg == 0x84) { m.Result = -1; return; } // WM_NCHITTEST, HTTRANSPARENT
        base.WndProc(ref m);
    }

    enum WindowGlyph { Minimize, Maximize, Restore, Close }
    sealed class WindowButton : Button
    {
        bool nativeHover, pointerHover;
        ThemePalette colors = EditorThemes.Get("meta", false);
        public WindowGlyph Glyph;

        public WindowButton(string label, WindowGlyph glyph, Action invoke)
        {
            AccessibleName = label;
            AccessibleRole = AccessibleRole.PushButton;
            TabStop = false;
            SetStyle(ControlStyles.Selectable, false);
            SetStyle(ControlStyles.OptimizedDoubleBuffer | ControlStyles.UserPaint, true);
            FlatStyle = FlatStyle.Flat;
            FlatAppearance.BorderSize = 0;
            Glyph = glyph;
            Click += (_, _) => invoke();
        }

        public void ApplyTheme(ThemePalette value) { colors = value; BackColor = value.Surface; Invalidate(); }
        public void ShowNativeHover(bool value)
        {
            if (value == nativeHover) return;
            nativeHover = value;
            Invalidate();
        }
        protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); pointerHover = true; Invalidate(); }
        protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); pointerHover = false; Invalidate(); }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x84 && Glyph is WindowGlyph.Maximize or WindowGlyph.Restore)
            { m.Result = -1; return; }
            base.WndProc(ref m);
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            bool hover = nativeHover || pointerHover;
            Color fill = hover ? Glyph == WindowGlyph.Close ? Color.FromArgb(186, 43, 52) : colors.Hover : colors.Surface;
            e.Graphics.Clear(fill);
            var state = e.Graphics.Save();
            e.Graphics.TranslateTransform(Width / 2f, Height / 2f);
            float scale = DeviceDpi / 96f;
            e.Graphics.ScaleTransform(scale, scale);
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            using var pen = new Pen(hover && Glyph == WindowGlyph.Close ? Color.White : colors.Text, 1.15f);
            switch (Glyph)
            {
                case WindowGlyph.Minimize: e.Graphics.DrawLine(pen, -5, 0, 5, 0); break;
                case WindowGlyph.Maximize: e.Graphics.DrawRectangle(pen, -4.5f, -4.5f, 9, 9); break;
                case WindowGlyph.Restore:
                    e.Graphics.DrawLines(pen, [new PointF(-2.5f,-3f), new(-2.5f,-5f), new(5f,-5f), new(5f,2.5f), new(3f,2.5f)]);
                    e.Graphics.DrawRectangle(pen,-5f,-2.5f,7.5f,7.5f);
                    break;
                case WindowGlyph.Close:
                    e.Graphics.DrawLine(pen,-4.5f,-4.5f,4.5f,4.5f);
                    e.Graphics.DrawLine(pen,4.5f,-4.5f,-4.5f,4.5f);
                    break;
            }
            e.Graphics.Restore(state);
        }
    }
}
