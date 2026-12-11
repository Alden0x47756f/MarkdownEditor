using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;

namespace Moji;

internal sealed class EditorMenuStrip : MenuStrip, IMessageFilter
{
    ToolStripDropDownItem? openGroup;
    long session;

    internal long OpenSession => openGroup == null ? 0 : session;

    protected override void OnItemAdded(ToolStripItemEventArgs e)
    {
        base.OnItemAdded(e);
        if (e.Item is not ToolStripDropDownItem group) return;
        group.DropDownOpened += GroupOpened;
        group.DropDownClosed += GroupClosed;
    }

    void GroupOpened(object? sender, EventArgs e)
    {
        if (sender is not ToolStripDropDownItem group) return;
        if (openGroup == null) Application.AddMessageFilter(this);
        openGroup = group;
        session++;
        if (FindForm() is { } form) WatchBrowserInput(form);
    }

    void WatchBrowserInput(Control control)
    {
        if (control is EditorBrowser browser) browser.WatchMenu(session);
        else if (control.HasChildren)
            foreach (Control child in control.Controls) WatchBrowserInput(child);
    }

    void GroupClosed(object? sender, EventArgs e)
    {
        if (sender != openGroup) return;
        openGroup = null;
        Application.RemoveMessageFilter(this);
    }

    internal void DismissFromBrowser(long browserSession)
    {
        if (browserSession == OpenSession) Dismiss();
    }

    void Dismiss() => openGroup?.DropDown.Close(ToolStripDropDownCloseReason.AppClicked);

    public bool PreFilterMessage(ref Message m)
    {
        // WebView2's document receives input in a separate process. Native controls,
        // non-client areas and the menu's unused space are handled on the UI thread.
        bool screenCoordinates = m.Msg is 0x020A or 0x020E or 0x00A1 or 0x00A4 or 0x00A7 or 0x00AB;
        if (!screenCoordinates && m.Msg is not (0x0201 or 0x0204 or 0x0207 or 0x020B)) return false;
        if (openGroup == null) return false;
        int coords = unchecked((int)m.LParam);
        Point point = new((short)coords, (short)(coords >> 16));
        if (!screenCoordinates && !ClientToScreen(m.HWnd, ref point)) return false;
        if (GetItemAt(PointToClient(point)) != null) return false;
        var popup = openGroup.DropDown;
        while (popup.Visible)
        {
            if (popup.Bounds.Contains(point)) return false;
            var next = popup.Items.OfType<ToolStripDropDownItem>().FirstOrDefault(i => i.HasDropDownItems && i.DropDown.Visible);
            if (next == null) break;
            popup = next.DropDown;
        }
        Dismiss();
        return false; // Preserve the first click or scroll at its destination.
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && openGroup != null)
        {
            openGroup = null;
            Application.RemoveMessageFilter(this);
        }
        base.Dispose(disposing);
    }

    [DllImport("user32.dll")]
    static extern bool ClientToScreen(nint hwnd, ref Point point);
}

internal sealed class EditorMenuItem(string title) : ToolStripMenuItem(title)
{
    protected override ToolStripDropDown CreateDefaultDropDown() => new EditorMenuDropDown();

    public override Size GetPreferredSize(Size constrainingSize)
    {
        Size size=base.GetPreferredSize(constrainingSize);
        if(Owner is not ToolStrip owner)return size;
        if(owner is MenuStrip)
            return new Size(Math.Max(size.Width,owner.LogicalToDeviceUnits(53)),
                            Math.Max(size.Height,owner.LogicalToDeviceUnits(29)));
        return new Size(size.Width+owner.LogicalToDeviceUnits(8),Math.Max(size.Height,owner.LogicalToDeviceUnits(29)));
    }
}

internal sealed class EditorMenuDropDown : ToolStripDropDownMenu
{
    const int CornerPreference=33, Round=2;
    bool needsRegion;

    public EditorMenuDropDown()
    {
        ShowImageMargin=false;
        Renderer=EditorMenuRenderer.Shared;
        BackColor=EditorMenuRenderer.Shared.Background;
        DropShadowEnabled=true;
    }

    protected override void OnOpening(System.ComponentModel.CancelEventArgs e)
    {
        BackColor = EditorMenuRenderer.Shared.Background;
        base.OnOpening(e);
    }

    protected override Padding DefaultPadding
    {
        get
        {
            Padding original=base.DefaultPadding;
            // Match the extra width reserved by EditorMenuItem for breathing room
            // between the caption and its accelerator. The nested popup then opens
            // at this popup's edge, with no dead strip between the two windows.
            return new Padding(original.Left,LogicalToDeviceUnits(6),
                               original.Right+LogicalToDeviceUnits(8),LogicalToDeviceUnits(6));
        }
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        // The compositor clips the actual popup and casts its shadow over adjacent
        // windows. Older Windows versions use a rounded region with the native shadow.
        int preference=Round;
        needsRegion=!OperatingSystem.IsWindowsVersionAtLeast(10,0,22000) ||
                    DwmSetWindowAttribute(Handle,CornerPreference,ref preference,sizeof(int))!=0;
        UpdatePopupRegion();
    }

    protected override void OnSizeChanged(EventArgs e)
    {
        base.OnSizeChanged(e);
        UpdatePopupRegion();
    }

    void UpdatePopupRegion()
    {
        if(!needsRegion || ClientSize.Width<2 || ClientSize.Height<2)return;
        using var path=EditorMenuRenderer.Rounded(ClientRectangle,LogicalToDeviceUnits(8));
        var old=Region;
        Region=new Region(path);
        old?.Dispose();
    }

    [DllImport("dwmapi.dll")]
    static extern int DwmSetWindowAttribute(nint hwnd,int attribute,ref int value,int size);
}

internal sealed class EditorMenuRenderer : ToolStripProfessionalRenderer
{
    internal static readonly EditorMenuRenderer Shared=new();
    ThemePalette palette = EditorThemes.Get("meta",false);
    internal Color Background => SystemInformation.HighContrast ? SystemColors.Menu : palette.Surface;
    internal void ApplyTheme(ThemePalette theme) => palette = theme;
    EditorMenuRenderer(){RoundedEdges=false;}

    internal static GraphicsPath Rounded(Rectangle rectangle,int radius)
    {
        var path=new GraphicsPath();
        int diameter=Math.Min(2*radius,Math.Min(rectangle.Width,rectangle.Height));
        if(diameter<2){path.AddRectangle(rectangle);return path;}
        path.AddArc(rectangle.X,rectangle.Y,diameter,diameter,180,90);
        path.AddArc(rectangle.Right-diameter,rectangle.Y,diameter,diameter,270,90);
        path.AddArc(rectangle.Right-diameter,rectangle.Bottom-diameter,diameter,diameter,0,90);
        path.AddArc(rectangle.X,rectangle.Bottom-diameter,diameter,diameter,90,90);
        path.CloseFigure();
        return path;
    }

    protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e)
    {
        if(SystemInformation.HighContrast){base.OnRenderToolStripBackground(e);return;}
        e.Graphics.Clear(palette.Surface);
    }

    protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e)
    {
        if(SystemInformation.HighContrast){base.OnRenderToolStripBorder(e);return;}
        Rectangle rect=e.ToolStrip.ClientRectangle;
        if(rect.Width<2 || rect.Height<2)return;
        if(e.ToolStrip is ToolStripDropDown)
        {
            rect.Width--;rect.Height--;
            using var path=Rounded(rect,e.ToolStrip.LogicalToDeviceUnits(8));
            using var pen=new Pen(palette.Border);
            var state=e.Graphics.Save();
            e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
            e.Graphics.DrawPath(pen,path);e.Graphics.Restore(state);
        }
        else
        {
            using var pen=new Pen(palette.Border);
            e.Graphics.DrawLine(pen,0,rect.Bottom-1,rect.Right,rect.Bottom-1);
        }
    }

    protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e)
    {
        if(SystemInformation.HighContrast){base.OnRenderMenuItemBackground(e);return;}
        if(e.ToolStrip is not ToolStrip strip || !e.Item.Enabled || !(e.Item.Selected || e.Item.Pressed))return;
        int horizontal=strip.LogicalToDeviceUnits(strip is MenuStrip?2:3);
        int vertical=strip.LogicalToDeviceUnits(strip is MenuStrip?1:2);
        var rect=Rectangle.Inflate(new Rectangle(Point.Empty,e.Item.Size),-horizontal,-vertical);
        if(rect.Width<2 || rect.Height<2)return;
        using var path=Rounded(rect,strip.LogicalToDeviceUnits(6));
        using var brush=new SolidBrush(e.Item.Pressed?palette.Selected:palette.Hover);
        var state=e.Graphics.Save();e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
        e.Graphics.FillPath(brush,path);e.Graphics.Restore(state);
    }

    protected override void OnRenderButtonBackground(ToolStripItemRenderEventArgs e)
    {
        if (SystemInformation.HighContrast || e.Item is not ToolStripButton button || e.ToolStrip is not StatusStrip strip)
        { base.OnRenderButtonBackground(e); return; }
        if (!(button.Checked || button.Selected || button.Pressed)) return;
        var bounds = Rectangle.Inflate(new Rectangle(Point.Empty,button.Size),-1,-1);
        if (bounds.Width <= 0 || bounds.Height <= 0) return;
        using var path = Rounded(bounds,strip.LogicalToDeviceUnits(4));
        using var fill = new SolidBrush(button.Checked || button.Pressed ? palette.Selected : palette.Hover);
        var state = e.Graphics.Save();
        e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
        e.Graphics.FillPath(fill,path);
        e.Graphics.Restore(state);
    }

    protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
    {
        if(!SystemInformation.HighContrast && e.Item.Enabled)
        {
            bool shortcut=e.Item is ToolStripMenuItem item && !string.IsNullOrEmpty(item.ShortcutKeyDisplayString)
                          && e.Text==item.ShortcutKeyDisplayString;
            e.TextColor=shortcut || e.Item is ToolStripStatusLabel ? palette.Muted : palette.Text;
            var text=e.TextRectangle;
            int offset=e.ToolStrip is ToolStripDropDown dropDown && !shortcut?dropDown.LogicalToDeviceUnits(6):0;
            e.TextRectangle=new Rectangle(text.Left+offset,0,text.Width,e.Item.Height);
            e.TextFormat|=TextFormatFlags.VerticalCenter;
        }
        base.OnRenderItemText(e);
    }

    protected override void OnRenderImageMargin(ToolStripRenderEventArgs e)
    {
        if(SystemInformation.HighContrast)base.OnRenderImageMargin(e);
    }

    protected override void OnRenderItemCheck(ToolStripItemImageRenderEventArgs e)
    {
        if(e.ToolStrip is not ToolStrip strip || SystemInformation.HighContrast){base.OnRenderItemCheck(e);return;}
        float unit=strip.DeviceDpi/96f,x=strip.LogicalToDeviceUnits(9),y=e.Item.Height/2f;
        using var pen=new Pen(palette.Link,1.65f*unit)
            {StartCap=LineCap.Round,EndCap=LineCap.Round,LineJoin=LineJoin.Round};
        var state=e.Graphics.Save();e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
        e.Graphics.DrawLines(pen,new[]{new PointF(x-4.5f*unit,y),new PointF(x-1.4f*unit,y+3.2f*unit),
                                      new PointF(x+4.8f*unit,y-3.5f*unit)});
        e.Graphics.Restore(state);
    }

    protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e)
    {
        if(e.ToolStrip is not ToolStrip strip || e.Vertical || SystemInformation.HighContrast){base.OnRenderSeparator(e);return;}
        int inset=strip.LogicalToDeviceUnits(10),y=e.Item.Height/2;
        using var pen=new Pen(palette.Border);
        e.Graphics.DrawLine(pen,inset,y,Math.Max(inset,e.Item.Width-inset),y);
    }

    protected override void OnRenderArrow(ToolStripArrowRenderEventArgs e)
    {
        if(SystemInformation.HighContrast || e.Direction is not (ArrowDirection.Right or ArrowDirection.Left))
        {base.OnRenderArrow(e);return;}
        float unit=e.Graphics.DpiX/96f;
        float x=e.ArrowRectangle.Left+e.ArrowRectangle.Width/2f,y=e.ArrowRectangle.Top+e.ArrowRectangle.Height/2f;
        float dx=(e.Direction==ArrowDirection.Right?1:-1)*1.7f*unit;
        using var pen=new Pen(palette.Muted,1.35f*unit){StartCap=LineCap.Round,EndCap=LineCap.Round,LineJoin=LineJoin.Round};
        var state=e.Graphics.Save();e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
        e.Graphics.DrawLines(pen,new[]{new PointF(x-dx,y-3.4f*unit),new PointF(x+dx,y),new PointF(x-dx,y+3.4f*unit)});
        e.Graphics.Restore(state);
    }
}
