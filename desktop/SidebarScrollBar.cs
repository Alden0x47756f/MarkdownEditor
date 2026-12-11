using System.Drawing.Drawing2D;

namespace Moji;

// VScrollBar supplies the standard accessible range and HWND. Its mouse hit
// testing is replaced alongside its painting so the thumb has no hidden arrows.
internal sealed class SidebarScrollBar : VScrollBar
{
    readonly System.Windows.Forms.Timer repeat=new();
    SidebarListBox? list;
    ThemePalette palette=EditorThemes.Get("meta",false);
    bool syncing,hovered;
    int grab=-1,pageDirection,pointerY;

    public SidebarScrollBar()
    {
        Name="SidebarScrollBar";
        AccessibleName="侧栏滚动条";
        AccessibleRole=AccessibleRole.ScrollBar;
        TabStop=true;
        Dock=DockStyle.Right;
        Margin=Padding.Empty;
        Visible=false;
        BackColor=palette.Panel;
        SetStyle(ControlStyles.UserPaint|ControlStyles.AllPaintingInWmPaint|
                 ControlStyles.OptimizedDoubleBuffer|ControlStyles.ResizeRedraw,true);
        repeat.Tick+=(_,_)=>{repeat.Interval=65;PageTowardPointer();};
    }

    public void Attach(SidebarListBox target)
    {
        list=target;
        list.ViewportChanged+=Sync;
        Width=LogicalToDeviceUnits(12);
        Sync();
    }

    public void ApplyTheme(ThemePalette value)
    {
        palette=value;
        BackColor=value.Panel;
        Invalidate();
    }

    protected override void OnDpiChangedAfterParent(EventArgs e)
    {
        base.OnDpiChangedAfterParent(e);
        Width=LogicalToDeviceUnits(12);
        Invalidate();
    }

    void Sync()
    {
        if(list==null || !list.IsHandleCreated || list.IsDisposed || IsDisposed)return;
        int maximum=Math.Max(0,list.Items.Count-1);
        int page=Math.Min(list.PageRows,maximum+1);
        int position=Math.Clamp(list.TopIndex,0,list.LastTop);
        bool changed=Maximum!=maximum || LargeChange!=page || Value!=position;
        syncing=true;
        try
        {
            if(Maximum!=maximum)Maximum=maximum;
            if(LargeChange!=page)LargeChange=page;
            if(Value!=position)Value=position;
            Visible=list.LastTop>0;
        }
        finally{syncing=false;}
        if(changed)Invalidate();
    }

    protected override void OnValueChanged(EventArgs e)
    {
        base.OnValueChanged(e);
        if(!syncing && list is {IsHandleCreated:true,IsDisposed:false} && list.Items.Count>0)
        {
            int top=Math.Min(Value,list.LastTop);
            if(list.TopIndex!=top)list.TopIndex=top;
            Sync();
        }
        Invalidate();
    }

    int Last=>Math.Max(0,Maximum-LargeChange+1);
    int Edge=>Math.Min(Height/2,LogicalToDeviceUnits(2));
    int TrackHeight=>Math.Max(0,Height-2*Edge);
    int ThumbHeight=>Math.Clamp((int)Math.Round(TrackHeight*(double)LargeChange/(Maximum+1d)),
                                Math.Min(LogicalToDeviceUnits(22),TrackHeight),TrackHeight);
    int Travel=>TrackHeight-ThumbHeight;
    int ThumbTop=>Edge+(int)Math.Round(Travel*(double)Math.Min(Last,Value)/Math.Max(1,Last));
    internal Rectangle ThumbBounds
    {
        get
        {
            int width=Math.Min(Width,LogicalToDeviceUnits(grab>=0 || hovered || Focused?6:4));
            return new((Width-width)/2,ThumbTop,width,ThumbHeight);
        }
    }

    protected override void OnPaint(PaintEventArgs e)
    {
        e.Graphics.Clear(palette.Panel);
        var rect=ThumbBounds;
        if(Last==0 || rect.Width<1 || rect.Height<1)return;
        Color color=SystemInformation.HighContrast?SystemColors.WindowText:
            Color.FromArgb(grab>=0?255:hovered || Focused?224:194,palette.Muted);
        using var brush=new SolidBrush(color);
        e.Graphics.SmoothingMode=SmoothingMode.AntiAlias;
        e.Graphics.FillRoundedRectangle(brush,rect,new Size(rect.Width/2,rect.Width/2));
    }

    protected override void OnMouseEnter(EventArgs e){base.OnMouseEnter(e);hovered=true;Invalidate();}
    protected override void OnMouseLeave(EventArgs e){base.OnMouseLeave(e);hovered=false;Invalidate();}
    protected override void OnGotFocus(EventArgs e){base.OnGotFocus(e);Invalidate();}
    protected override void OnLostFocus(EventArgs e){base.OnLostFocus(e);Invalidate();}

    protected override void OnMouseMove(MouseEventArgs e)
    {
        base.OnMouseMove(e);
        pointerY=e.Y;
        if(grab>=0)DragThumb(e.Y);
    }

    protected override void OnMouseCaptureChanged(EventArgs e)
    {
        base.OnMouseCaptureChanged(e);
        if(!Capture){grab=-1;pageDirection=0;repeat.Stop();Invalidate();}
    }

    void DragThumb(int y)
    {
        if(Travel>0)Value=(int)Math.Round(Math.Clamp((y-Edge-grab)/(double)Travel,0,1)*Last);
    }

    void PageTowardPointer()
    {
        if((pageDirection<0 && pointerY<ThumbTop) || (pageDirection>0 && pointerY>=ThumbTop+ThumbHeight))
            Value=(int)Math.Clamp((long)Value+pageDirection*LargeChange,0,Last);
    }

    protected override void WndProc(ref Message m)
    {
        switch(m.Msg)
        {
            case 0x0201: // WM_LBUTTONDOWN
            case 0x0203: // WM_LBUTTONDBLCLK
                pointerY=(short)(m.LParam.ToInt64()>>16);
                Focus();Capture=true;
                if(pointerY>=ThumbTop && pointerY<ThumbTop+ThumbHeight)grab=pointerY-ThumbTop;
                else
                {
                    pageDirection=pointerY<ThumbTop?-1:1;
                    PageTowardPointer();repeat.Interval=350;repeat.Start();
                }
                Invalidate();return;
            case 0x0202 when Capture: // WM_LBUTTONUP
                if(grab>=0)DragThumb((short)(m.LParam.ToInt64()>>16));
                Capture=false;return;
            case 0x020A: // WM_MOUSEWHEEL over the track follows the list settings.
                list?.ScrollWheel((short)(m.WParam.ToInt64()>>16));return;
        }
        base.WndProc(ref m);
    }

    protected override bool IsInputKey(Keys keyData)=>(keyData&Keys.KeyCode) is
        Keys.Up or Keys.Down or Keys.PageUp or Keys.PageDown or Keys.Home or Keys.End || base.IsInputKey(keyData);

    protected override void OnKeyDown(KeyEventArgs e)
    {
        int next=e.KeyCode switch
        {
            Keys.Up=>Value-1,Keys.Down=>Value+1,Keys.PageUp=>Value-LargeChange,
            Keys.PageDown=>Value+LargeChange,Keys.Home=>0,Keys.End=>Last,_=>-1
        };
        if(e.KeyCode is Keys.Up or Keys.Down or Keys.PageUp or Keys.PageDown or Keys.Home or Keys.End)
        {
            Value=Math.Clamp(next,0,Last);
            e.Handled=e.SuppressKeyPress=true;
        }
        base.OnKeyDown(e);
    }

    protected override void Dispose(bool disposing)
    {
        if(disposing)
        {
            if(list!=null)list.ViewportChanged-=Sync;
            repeat.Dispose();
        }
        base.Dispose(disposing);
    }
}
