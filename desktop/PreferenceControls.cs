using System.Drawing.Drawing2D;

namespace Moji;

internal sealed class PreferenceChoice : Button
{
    readonly string[] labels;
    readonly EditorMenuDropDown menu = new() { ShowCheckMargin = true };
    int selected;
    bool hovered;
    internal ThemePalette Palette = EditorThemes.Get("meta", false);
    internal event Action<int>? Changed;
    internal bool IsOpen => menu.Visible;

    internal PreferenceChoice(string label, string[] labels, int initial)
    {
        this.labels = labels;
        AccessibleName = label;
        AccessibleRole = AccessibleRole.ComboBox;
        FlatStyle = FlatStyle.Flat;
        UseMnemonic = false;
        SetStyle(ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer, true);
        for (int i = 0; i < labels.Length; i++)
        {
            int index = i;
            var item = new EditorMenuItem(labels[i].Replace("&", "&&"));
            item.Click += (_, _) => SelectedIndex = index;
            menu.Items.Add(item);
        }
        selected = -1;
        SelectedIndex = Math.Clamp(initial, 0, labels.Length - 1);
    }

    [System.ComponentModel.DesignerSerializationVisibility(System.ComponentModel.DesignerSerializationVisibility.Hidden)]
    public int SelectedIndex
    {
        get => selected;
        set
        {
            if (value == selected || value < 0 || value >= labels.Length) return;
            selected = value;
            Text = labels[value];
            AccessibleDescription = Text;
            for (int i = 0; i < menu.Items.Count; i++) ((ToolStripMenuItem)menu.Items[i]).Checked = i == value;
            Invalidate();
            Changed?.Invoke(value);
        }
    }

    public override Size GetPreferredSize(Size proposedSize) => new(proposedSize.Width, Math.Max(LogicalToDeviceUnits(32), Font.Height + LogicalToDeviceUnits(10)));
    protected override void OnClick(EventArgs e)
    {
        base.OnClick(e);
        if (menu.Visible) { menu.Close(); return; }
        menu.Font = Font;
        menu.MinimumSize = new(Width, 0);
        menu.Show(this, new Point(0, Height));
        menu.Items[selected].Select();
    }
    protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
    {
        if (keyData is Keys.Down or Keys.Up or Keys.F4 || keyData == (Keys.Alt | Keys.Down))
        { PerformClick(); return true; }
        return base.ProcessCmdKey(ref msg, keyData);
    }
    protected override void OnMouseEnter(EventArgs e) { base.OnMouseEnter(e); hovered = true; Invalidate(); }
    protected override void OnMouseLeave(EventArgs e) { base.OnMouseLeave(e); hovered = false; Invalidate(); }
    protected override void OnPaint(PaintEventArgs e)
    {
        int pad = LogicalToDeviceUnits(10);
        var g = e.Graphics;
        if (Width < 3 || Height < 3) return;
        g.Clear(Parent?.BackColor ?? Palette.Surface);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        var bounds = new Rectangle(1, 1, Width - 3, Height - 3);
        using var shape = EditorMenuRenderer.Rounded(bounds, LogicalToDeviceUnits(6));
        using var fill = new SolidBrush(hovered && Enabled ? Palette.Hover : Palette.Paper);
        using var edge = new Pen(Focused ? Palette.Muted : Palette.Border, Focused ? LogicalToDeviceUnits(1) : 1);
        g.FillPath(fill, shape);
        g.DrawPath(edge, shape);
        Color ink = Enabled ? Palette.Text : Palette.Muted;
        TextRenderer.DrawText(g, Text, Font, new Rectangle(pad, 0, Math.Max(0, Width - 4 * pad), Height),
            ink, TextFormatFlags.VerticalCenter | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine);
        int x = Width - pad * 2, y = Height / 2, d = LogicalToDeviceUnits(4);
        using var chevron = new Pen(ink, Math.Max(1, DeviceDpi / 72f)) { LineJoin = LineJoin.Round };
        g.DrawLines(chevron, [new Point(x - d, y - d / 2), new Point(x, y + d / 2), new Point(x + d, y - d / 2)]);
    }
    protected override void Dispose(bool disposing) { if (disposing) menu.Dispose(); base.Dispose(disposing); }
}

internal sealed class PreferenceCheck : CheckBox
{
    internal ThemePalette Palette = EditorThemes.Get("meta", false);
    Size naturalTextSize, wrappedTextSize;
    int wrappedWidth;
    public PreferenceCheck()
    {
        AutoSize = true;
        SetStyle(ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer, true);
    }
    public override Size GetPreferredSize(Size proposedSize)
    {
        // Nested AutoSize tables ask for the same label at many candidate widths.
        // Only a label that actually wraps needs a width-specific GDI measurement.
        const TextFormatFlags flags = TextFormatFlags.WordBreak | TextFormatFlags.NoPrefix;
        int space = LogicalToDeviceUnits(28);
        int width = proposedSize.Width > space ? proposedSize.Width - space : int.MaxValue;
        if (naturalTextSize.IsEmpty)
            naturalTextSize = TextRenderer.MeasureText(Text, Font, new Size(int.MaxValue, int.MaxValue), flags);
        var text = naturalTextSize;
        if (width < naturalTextSize.Width) {
            if (wrappedWidth != width) {
                wrappedWidth = width;
                wrappedTextSize = TextRenderer.MeasureText(Text, Font, new Size(width, int.MaxValue), flags);
            }
            text = wrappedTextSize;
        }
        return new(text.Width + space, Math.Max(LogicalToDeviceUnits(26), text.Height + LogicalToDeviceUnits(4)));
    }

    void ForgetTextSize() { naturalTextSize = Size.Empty; wrappedWidth = 0; }
    protected override void OnTextChanged(EventArgs e) { ForgetTextSize(); base.OnTextChanged(e); }
    protected override void OnFontChanged(EventArgs e) { ForgetTextSize(); base.OnFontChanged(e); }
    protected override void OnDpiChangedAfterParent(EventArgs e) { ForgetTextSize(); base.OnDpiChangedAfterParent(e); }
    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.Clear(BackColor);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        int d = LogicalToDeviceUnits(15);
        int x = LogicalToDeviceUnits(2), y = Math.Max(1, (Height - d) / 2);
        Color ink = Enabled ? Palette.Text : Palette.Muted;
        using var frame = EditorMenuRenderer.Rounded(new(x, y, d, d), LogicalToDeviceUnits(3));
        using var fill = new SolidBrush(Checked ? Palette.Selected : Palette.Paper);
        using var edge = new Pen(Enabled && Checked ? Palette.Text : Palette.Muted, Math.Max(1, DeviceDpi / 96f));
        g.FillPath(fill, frame);
        g.DrawPath(edge, frame);
        if (Checked)
        {
            using var tick = new Pen(ink, d * .13f) { LineJoin = LineJoin.Round, StartCap = LineCap.Round, EndCap = LineCap.Round };
            g.DrawLines(tick, [new PointF(x + d * .22f, y + d * .51f), new PointF(x + d * .43f, y + d * .71f), new PointF(x + d * .80f, y + d * .28f)]);
        }
        int indent = LogicalToDeviceUnits(26);
        TextRenderer.DrawText(g, Text, Font, new Rectangle(indent, 0, Math.Max(0, Width - indent), Height), ink,
            TextFormatFlags.WordBreak | TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix);
        if (Focused && ShowFocusCues) ControlPaint.DrawFocusRectangle(g, ClientRectangle, ink, BackColor);
    }
}
