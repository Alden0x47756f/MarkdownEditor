namespace Moji;

internal sealed class SidebarTab : Button
{
    Font? emphasis;
    bool selected;
    Color dim;
    public void ApplyTheme(ThemePalette theme)
    {
        BackColor=theme.Panel;
        ForeColor=theme.Heading;
        dim=theme.Muted;
        Invalidate();
    }
    public SidebarTab(string title)
    {
        Text=title;
        AccessibleRole=AccessibleRole.PageTab;
        Dock=DockStyle.Fill;
        Margin=Padding.Empty;
        FlatStyle=FlatStyle.Flat;
        FlatAppearance.BorderSize=0;
        BackColor=Color.FromArgb(250,250,250);
        UseVisualStyleBackColor=false;
        Cursor=Cursors.Hand;
        SetStyle(ControlStyles.OptimizedDoubleBuffer|ControlStyles.ResizeRedraw,true);
    }

    public void SetSelected(bool value)
    {
        if(selected==value)return;
        selected=value;
        AccessibleDescription=selected?"当前标签":null;
        AccessibilityNotifyClients(AccessibleEvents.StateChange,-1);
        Invalidate();
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        e.Graphics.Clear(BackColor);
        var bounds=ClientRectangle;
        int inset=LogicalToDeviceUnits(3);
        var caption=new Rectangle(0,0,bounds.Width,Math.Max(0,bounds.Height-inset));
        Font face=selected ? emphasis??=new Font(Font,FontStyle.Bold) : Font;
        var color=selected?ForeColor:dim;
        TextRenderer.DrawText(e.Graphics,Text,face,caption,color,TextFormatFlags.HorizontalCenter|
            TextFormatFlags.VerticalCenter|TextFormatFlags.NoPrefix|TextFormatFlags.SingleLine|TextFormatFlags.NoPadding);
        if(selected)
        {
            int width=(int)Math.Round(bounds.Width*.68);
            int thickness=LogicalToDeviceUnits(2);
            using var brush=new SolidBrush(ForeColor);
            e.Graphics.FillRectangle(brush,(bounds.Width-width)/2,bounds.Height-thickness,width,thickness);
        }
        if(Focused && ShowFocusCues)
            ControlPaint.DrawFocusRectangle(e.Graphics,Rectangle.Inflate(caption,-inset,-inset),color,BackColor);
    }

    protected override void OnFontChanged(EventArgs e)
    {
        emphasis?.Dispose();emphasis=null;
        base.OnFontChanged(e);
    }

    protected override void Dispose(bool disposing)
    {
        if(disposing)emphasis?.Dispose();
        base.Dispose(disposing);
    }
}
