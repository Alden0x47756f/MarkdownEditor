using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;

namespace Moji;

// Application-owned modal chrome keeps the active document's palette, including
// the caption, default action and keyboard focus indicator.
internal class EditorDialog : Form
{
    protected readonly ThemePalette Colors;
    readonly Panel body = new() { Dock = DockStyle.Fill };
    readonly FlowLayoutPanel actions = new() { Dock = DockStyle.Bottom, Height = 54,
        Padding = new(12, 7, 14, 7), FlowDirection = FlowDirection.RightToLeft, WrapContents = false, Visible = false };
    readonly Font headingFont;
    internal Panel Body => body;

    internal EditorDialog(IWin32Window? owner, string title, ThemePalette colors, Size size)
    {
        Colors = colors;
        Text = AccessibleName = title;
        Font = (owner as Control)?.Font ?? SystemFonts.MessageBoxFont!;
        ForeColor = colors.Text;
        BackColor = colors.Surface;
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = MaximizeBox = MinimizeBox = false;
        StartPosition = owner == null ? FormStartPosition.CenterScreen : FormStartPosition.CenterParent;
        // All subclasses construct their controls in 96-DPI units. Apply that
        // layout after the owner monitor (and its actual DPI) is known.
        AutoScaleMode = AutoScaleMode.None;
        ClientSize = size;
        Padding = new Padding(1);
        DoubleBuffered = true;
        var header = new Panel { Dock = DockStyle.Top, Height = 50, Padding = new(18, 5, 7, 5) };
        headingFont = new Font(Font.FontFamily, 13, FontStyle.Bold);
        var caption = new Label { Text = title, Font = headingFont, ForeColor = colors.Heading,
            TextAlign = ContentAlignment.MiddleLeft, AutoEllipsis = true, Dock = DockStyle.Fill };
        var dismiss = Button("×", quiet: true);
        dismiss.AccessibleName = "关闭";
        dismiss.Width = 34;
        dismiss.Dock = DockStyle.Right;
        dismiss.TabStop = false;
        dismiss.Click += (_, _) => Close();
        header.Controls.Add(caption);
        header.Controls.Add(dismiss);
        header.MouseDown += DragCaption;
        caption.MouseDown += DragCaption;
        Controls.Add(body);
        Controls.Add(actions);
        Controls.Add(header);
        body.Padding = new Padding(18, 2, 18, 8);
    }

    protected override void OnLoad(EventArgs e)
    {
        float factor = DeviceDpi / 96f;
        if (factor != 1) Scale(new SizeF(factor, factor));
        var work = Screen.FromControl(Owner ?? this).WorkingArea;
        Size = new Size(Math.Min(Width, work.Width), Math.Min(Height, work.Height));
        var bounds = Owner?.Bounds ?? work;
        Location = new(Math.Clamp(bounds.Left + (bounds.Width - Width) / 2, work.Left, work.Right - Width),
            Math.Clamp(bounds.Top + (bounds.Height - Height) / 2, work.Top, work.Bottom - Height));
        base.OnLoad(e);
    }

    void DragCaption(object? sender, MouseEventArgs e)
    {
        if (e.Button != MouseButtons.Left) return;
        ReleaseCapture();
        SendMessage(Handle, 0xA1, 2, 0); // WM_NCLBUTTONDOWN, HTCAPTION
    }

    internal Button Button(string text, bool primary = false, bool quiet = false) => new DialogButton(text, Colors, primary, quiet);

    internal Button Action(string text, DialogResult result = DialogResult.None, bool primary = false)
    {
        var button = Button(text, primary);
        button.Width = Math.Max(74, TextRenderer.MeasureText(text, Font).Width + 24);
        button.Height = 31;
        button.Margin = new Padding(5, 1, 0, 1);
        button.DialogResult = result;
        actions.Visible = true;
        actions.Controls.Add(button);
        if (primary) AcceptButton = button;
        if (result == DialogResult.Cancel) CancelButton = button;
        return button;
    }

    internal TextBox TextField(string name, string value = "") => new() { AccessibleName = name,
        Text = value, BackColor = Colors.Paper, ForeColor = Colors.Text, BorderStyle = BorderStyle.FixedSingle,
        Dock = DockStyle.Fill, Margin = new Padding(2) };

    internal Panel FieldFrame(TextBox input)
    {
        var frame = new TableLayoutPanel { Dock = DockStyle.Fill, BackColor = Colors.Surface, Margin = new(2, 3, 2, 3),
            RowCount = 1, ColumnCount = 1, Padding = new(9, 0, 9, 0) };
        frame.RowStyles.Add(new(SizeType.Percent, 100));
        frame.ColumnStyles.Add(new(SizeType.Percent, 100));
        input.Dock = DockStyle.None;
        input.Anchor = AnchorStyles.Left | AnchorStyles.Right;
        input.Margin = Padding.Empty;
        input.BorderStyle = BorderStyle.None;
        frame.Controls.Add(input, 0, 0);
        frame.Paint += (_, e) => {
            if (frame.Width < 4 || frame.Height < 4) return;
            using var outline = EditorMenuRenderer.Rounded(new Rectangle(1, 1, frame.Width - 3, frame.Height - 3), frame.LogicalToDeviceUnits(6));
            using var brush = new SolidBrush(Colors.Paper);
            using var edge = new Pen(input.Focused ? Colors.Link : Colors.Border);
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            e.Graphics.FillPath(brush, outline);
            e.Graphics.DrawPath(edge, outline);
        };
        frame.Click += (_, _) => input.Focus();
        input.Enter += (_, _) => frame.Invalidate();
        input.Leave += (_, _) => frame.Invalidate();
        return frame;
    }

    internal static DialogResult Ask(IWin32Window? owner, ThemePalette colors, string title, string message,
        params (string Text, DialogResult Result)[] options)
    {
        using var window = new EditorDialog(owner, title, colors, new Size(430, 184));
        var label = new Label { Text = message, UseMnemonic = false, AutoSize = true,
            MaximumSize = new Size(384, 0), Margin = Padding.Empty };
        window.Body.AutoScroll = true;
        window.Body.Controls.Add(label);
        window.Shown += (_, _) => {
            label.Location = new(window.Body.Padding.Left, window.Body.Padding.Top);
            label.MaximumSize = new(Math.Max(80, window.Body.ClientSize.Width - window.Body.Padding.Horizontal -
                SystemInformation.VerticalScrollBarWidth), 0);
        };
        foreach (var option in options)
            window.Action(option.Text, option.Result, option == options[0]);
        return owner == null ? window.ShowDialog() : window.ShowDialog(owner);
    }

    internal static void Notice(IWin32Window? owner, ThemePalette colors, string title, string message) =>
        Ask(owner, colors, title, message, ("确定", DialogResult.OK));

    internal static string? Input(IWin32Window owner, ThemePalette colors, string title, string label, string action,
        Func<string, bool> valid, string placeholder = "")
    {
        using var window = new EditorDialog(owner, title, colors, new Size(440, 175));
        var input = window.TextField(label);
        input.PlaceholderText = placeholder;
        var frame = window.FieldFrame(input);
        frame.Dock = DockStyle.Top;
        frame.Height = 35;
        var caption = new Label { Text = label, Dock = DockStyle.Top, Height = 25, ForeColor = colors.Muted };
        window.Body.Controls.Add(frame);
        window.Body.Controls.Add(caption);
        var ok = window.Action(action, DialogResult.OK, true);
        ok.Enabled = valid(input.Text);
        input.TextChanged += (_, _) => ok.Enabled = valid(input.Text.Trim());
        window.Action("取消", DialogResult.Cancel);
        window.Shown += (_, _) => input.Focus();
        return window.ShowDialog(owner) == DialogResult.OK ? input.Text.Trim() : null;
    }

    protected override bool ProcessCmdKey(ref Message msg, Keys keys)
    {
        if (keys == Keys.Escape && !HasOpenChoice(Body)) { Close(); return true; }
        return base.ProcessCmdKey(ref msg, keys);
    }

    static bool HasOpenChoice(Control parent)
    {
        if (parent is PreferenceChoice choice) return choice.IsOpen;
        foreach (Control c in parent.Controls) if (HasOpenChoice(c)) return true;
        return false;
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        if (OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000)) {
            int rounded = 2;
            DwmSetWindowAttribute(Handle, 33, ref rounded, sizeof(int));
        }
    }
    protected override void OnPaint(PaintEventArgs e)
    {
        base.OnPaint(e);
        ControlPaint.DrawBorder(e.Graphics, ClientRectangle, Colors.Border, ButtonBorderStyle.Solid);
    }
    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (disposing) headingFont.Dispose();
    }

    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern IntPtr SendMessage(IntPtr window, uint message, nint w, nint l);
    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(nint window, int attr, ref int value, int bytes);

    sealed class DialogButton : Button
    {
        readonly ThemePalette palette;
        readonly bool primary, quiet;
        bool over, pressed;
        public DialogButton(string text, ThemePalette colors, bool primary, bool quiet)
        {
            Text = text; palette = colors; this.primary = primary; this.quiet = quiet;
            UseMnemonic = false; FlatStyle = FlatStyle.Flat; FlatAppearance.BorderSize = 0;
            SetStyle(ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.ResizeRedraw, true);
        }
        protected override void OnMouseEnter(EventArgs e) { over = true; base.OnMouseEnter(e); Invalidate(); }
        protected override void OnMouseLeave(EventArgs e) { over = pressed = false; base.OnMouseLeave(e); Invalidate(); }
        protected override void OnMouseDown(MouseEventArgs e) { pressed = true; base.OnMouseDown(e); Invalidate(); }
        protected override void OnMouseUp(MouseEventArgs e) { pressed = false; base.OnMouseUp(e); Invalidate(); }
        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics;
            g.Clear(Parent?.BackColor ?? palette.Surface);
            if (Width < 4 || Height < 4) return;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            var bounds = new Rectangle(1, 1, Width - 3, Height - 3);
            using var shape = EditorMenuRenderer.Rounded(bounds, LogicalToDeviceUnits(6));
            Color fill = primary && Enabled ? palette.Link : pressed ? palette.Selected : over && Enabled ? palette.Hover : quiet ? palette.Surface : palette.Panel;
            if (primary && over && Enabled) fill = ControlPaint.Dark(fill, .08f);
            using var brush = new SolidBrush(fill);
            g.FillPath(brush, shape);
            using var border = new Pen(Focused ? palette.Text : primary || quiet ? fill : palette.Border);
            g.DrawPath(border, shape);
            Color ink = !Enabled ? palette.Muted : primary ? (fill.GetBrightness() < .58f ? Color.White : Color.Black) : palette.Text;
            TextRenderer.DrawText(g, Text, Font, bounds, ink, TextFormatFlags.HorizontalCenter |
                TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix | TextFormatFlags.EndEllipsis);
        }
    }
}
