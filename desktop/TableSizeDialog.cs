using System.Drawing.Drawing2D;
using Microsoft.Web.WebView2.Core;

namespace Moji;

internal sealed class TableSizeDialog : Form
{
    readonly Panel card = new();
    readonly Panel columnField, rowField;
    readonly Label heading = new() { Text = "插入表格", AutoSize = true };
    readonly Label columnLabel = new() { Text = "列", AutoSize = true }, rowLabel = new() { Text = "行", AutoSize = true };
    readonly TextBox columns = new() { Text = "3", AccessibleName = "列", TabIndex = 0 };
    readonly TextBox rows = new() { Text = "4", AccessibleName = "行", TabIndex = 1 };
    readonly Label validation = new() { AutoEllipsis = true, AccessibleRole = AccessibleRole.Alert };
    readonly Button confirm = new() { Text = "确定", TabIndex = 2, FlatStyle = FlatStyle.Flat };
    readonly Button cancel = new() { Text = "取消", DialogResult = DialogResult.Cancel, TabIndex = 3, FlatStyle = FlatStyle.Flat };
    readonly Bitmap backdrop;
    readonly bool night;
    readonly Font headingFont;
    bool ready;
    public int Columns { get; private set; }
    public int Rows { get; private set; }

    TableSizeDialog(Form owner, Bitmap backdrop, ThemePalette colors, bool night, (int Columns, int Rows)? current)
    {
        this.backdrop = backdrop;
        this.night = night;
        Text = AccessibleName = heading.Text = current.HasValue ? "调整表格大小" : "插入表格";
        if (current is { } size)
        {
            columns.Text = size.Columns.ToString();
            rows.Text = size.Rows.ToString();
        }
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        AutoScaleMode = AutoScaleMode.None;
        StartPosition = FormStartPosition.Manual;
        Bounds = owner.RectangleToScreen(owner.ClientRectangle);
        Font = owner.Font;
        ForeColor = colors.Text;
        BackColor = colors.Panel;
        DoubleBuffered = true;
        heading.Font = headingFont = new Font(Font.FontFamily, 15f, FontStyle.Bold);
        card.BackColor = colors.Surface;
        columns.BackColor = rows.BackColor = colors.Paper;
        columns.ForeColor = rows.ForeColor = colors.Text;
        columnField = NumberField(columns, colors);
        rowField = NumberField(rows, colors);
        cancel.BackColor = colors.Panel;
        cancel.FlatAppearance.BorderColor = colors.Border;
        confirm.FlatAppearance.BorderSize = 0;
        confirm.BackColor = colors.Link;
        confirm.ForeColor = confirm.BackColor.GetBrightness() > .6f ? Color.Black : Color.White;
        confirm.Click += (_, _) => Confirm();
        card.Controls.AddRange([heading, columnLabel, columnField, rowLabel, rowField, validation, cancel, confirm]);
        card.Paint += (_, e) => ControlPaint.DrawBorder(e.Graphics, card.ClientRectangle, colors.Border, ButtonBorderStyle.Solid);
        Controls.Add(card);
        AcceptButton = confirm;
        CancelButton = cancel;
        Shown += (_, _) => { columns.Focus(); columns.SelectAll(); };
        ready = true;
        PerformLayout();
    }

    static Panel NumberField(TextBox input, ThemePalette colors)
    {
        var frame = new Panel { BackColor = colors.Paper, TabIndex = input.TabIndex };
        input.BorderStyle = BorderStyle.None;
        frame.Controls.Add(input);
        frame.SizeChanged += (_, _) => {
            int inset = frame.LogicalToDeviceUnits(9);
            input.SetBounds(inset, (frame.Height - input.PreferredHeight) / 2,
                Math.Max(1, frame.Width - inset * 2), input.PreferredHeight);
        };
        frame.Paint += (_, e) => {
            int penWidth = frame.LogicalToDeviceUnits(input.Focused ? 2 : 1);
            var rect = new Rectangle(0, 0, frame.Width - 1, frame.Height - 1);
            using var path = EditorMenuRenderer.Rounded(rect, frame.LogicalToDeviceUnits(4));
            using var pen = new Pen(input.Focused ? colors.Link : colors.Border, penWidth);
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            e.Graphics.DrawPath(pen, path);
        };
        frame.Click += (_, _) => input.Focus();
        input.Enter += (_, _) => frame.Invalidate();
        input.Leave += (_, _) => frame.Invalidate();
        return frame;
    }

    void Confirm()
    {
        if (!int.TryParse(columns.Text, out int c) || !int.TryParse(rows.Text, out int r)
            || c < 1 || r < 1 || (long)c * r > 16384)
        {
            validation.Text = "列数和行数须为正整数，最多 16,384 个单元格。";
            return;
        }
        Columns = c; Rows = r;
        DialogResult = DialogResult.OK;
    }

    protected override void OnLayout(LayoutEventArgs e)
    {
        base.OnLayout(e);
        if (!ready) return;
        int P(int n) => LogicalToDeviceUnits(n);
        int w = Math.Min(P(440), ClientSize.Width), h = Math.Min(P(200), ClientSize.Height);
        card.SetBounds((ClientSize.Width - w) / 2, (ClientSize.Height - h) / 2, w, h);
        int inset = P(20), mid = w / 2, y = P(74), field = mid - inset - P(36);
        heading.Location = new(inset, P(17));
        int height = Math.Max(P(34), columns.PreferredHeight + P(8));
        columnLabel.Location = new(inset, y + (height - columnLabel.PreferredHeight) / 2);
        columnField.SetBounds(inset + P(24), y, field, height);
        rowLabel.Location = new(mid + P(3), y + (height - rowLabel.PreferredHeight) / 2);
        rowField.SetBounds(mid + P(27), y, w - mid - inset - P(27), height);
        validation.SetBounds(inset, y + height + P(5), w - inset * 2, P(28));
        confirm.SetBounds(w - inset - P(72), h - inset - P(32), P(72), P(32));
        cancel.SetBounds(confirm.Left - P(80), confirm.Top, P(72), P(32));
    }

    protected override void OnPaintBackground(PaintEventArgs e)
    {
        if (!ready) { base.OnPaintBackground(e); return; }
        e.Graphics.InterpolationMode = InterpolationMode.HighQualityBilinear;
        e.Graphics.PixelOffsetMode = PixelOffsetMode.Half;
        e.Graphics.DrawImage(backdrop, ClientRectangle);
        using var tint = new SolidBrush(Color.FromArgb(80, night ? Color.Black : Color.FromArgb(79, 85, 94)));
        e.Graphics.FillRectangle(tint, ClientRectangle);
        var shadow = card.Bounds;
        shadow.Offset(0, LogicalToDeviceUnits(3));
        for (int radius = LogicalToDeviceUnits(10); radius >= 1; radius -= 2)
        {
            using var brush = new SolidBrush(Color.FromArgb(6, Color.Black));
            e.Graphics.FillRectangle(brush, Rectangle.Inflate(shadow, radius, radius));
        }
    }

    internal static async Task<(int Columns, int Rows)?> Choose(Form owner, EditorBrowser? browser, ThemePalette colors, bool night,
        (int Columns, int Rows)? current = null)
    {
        using var backdrop = await CaptureBackdrop(owner, browser, colors);
        using var picker = new TableSizeDialog(owner, backdrop, colors, night, current);
        return picker.ShowDialog(owner) == DialogResult.OK ? (picker.Columns, picker.Rows) : null;
    }

    static async Task<Bitmap> CaptureBackdrop(Form owner, EditorBrowser? browser, ThemePalette colors)
    {
        // Composite just our window. WebView2 renders in another process and is
        // captured using its own surface. The reduced bitmap exists only while the picker is open.
        using var scene = new Bitmap(Math.Max(1, owner.Width), Math.Max(1, owner.Height));
        using (var background = Graphics.FromImage(scene)) background.Clear(colors.Panel);
        try { owner.DrawToBitmap(scene, new Rectangle(Point.Empty, owner.Size)); }
        catch (Exception e) when (e is ArgumentException or InvalidOperationException or System.Runtime.InteropServices.ExternalException) { }
        var client = owner.RectangleToScreen(owner.ClientRectangle);
        if (browser?.CoreWebView2 != null && browser.Visible)
        {
            try
            {
                using var stream = new MemoryStream();
                await browser.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Jpeg, stream);
                stream.Position = 0;
                using var capture = Image.FromStream(stream);
                using var graphics = Graphics.FromImage(scene);
                var rect = browser.RectangleToScreen(browser.ClientRectangle);
                rect.Offset(-owner.Left, -owner.Top);
                graphics.DrawImage(capture, rect);
            }
            catch (Exception e) when (e is ArgumentException or InvalidOperationException or System.Runtime.InteropServices.ExternalException) { }
        }
        var offset = new Rectangle(client.X - owner.Left, client.Y - owner.Top, client.Width, client.Height);
        var backdrop = new Bitmap(Math.Max(1, client.Width / 9), Math.Max(1, client.Height / 9));
        using (var g = Graphics.FromImage(backdrop))
        {
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.DrawImage(scene, new Rectangle(Point.Empty, backdrop.Size), offset, GraphicsUnit.Pixel);
        }
        return backdrop;
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (disposing) headingFont.Dispose();
    }
}
