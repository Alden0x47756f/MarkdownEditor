namespace Moji;

// Keep native list selection, item drawing, keyboard navigation and UI Automation.
// The adjacent themed scrollbar owns the visible track for both sidebar modes.
internal sealed class SidebarListBox : ListBox
{
    const int VerticalScrollStyle=0x00200000;
    const int WmSize=0x0005, WmSetRedraw=0x000B, WmPaint=0x000F, WmKeyDown=0x0100, WmVScroll=0x0115;
    const int LbAddString=0x0180, LbInsertString=0x0181, LbDeleteString=0x0182, LbResetContent=0x0184,
              LbSetSelection=0x0186, LbSetTopIndex=0x0197, LbSetCaretIndex=0x019E, LbSetItemHeight=0x01A0;
    bool updatePosted;
    int wheelRemainder;
    public event Action? ViewportChanged;

    protected override CreateParams CreateParams
    {
        get {var parameters=base.CreateParams;parameters.Style&=~VerticalScrollStyle;return parameters;}
    }

    public int PageRows=>Math.Max(1,ClientSize.Height/Math.Max(1,ItemHeight));
    public int LastTop=>Math.Max(0,Items.Count-PageRows);

    public void ScrollWheel(int delta)
    {
        int step=SystemInformation.MouseWheelScrollLines;
        if(step<0)step=PageRows;
        long total=(long)wheelRemainder+(long)delta*step;
        int notch=SystemInformation.MouseWheelScrollDelta;
        long rows=total/notch;
        wheelRemainder=(int)(total%notch);
        if(rows!=0 && Items.Count>0)
            TopIndex=(int)Math.Clamp(TopIndex-rows,0,LastTop);
    }

    protected override void OnMouseWheel(MouseEventArgs e)
    {
        if(e is HandledMouseEventArgs args)args.Handled=true;
        ScrollWheel(e.Delta);
        base.OnMouseWheel(e);
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        PostViewportUpdate();
    }

    protected override void OnHandleDestroyed(EventArgs e)
    {
        updatePosted=false;
        base.OnHandleDestroyed(e);
    }

    protected override void WndProc(ref Message m)
    {
        base.WndProc(ref m);
        // A native End/PageDown, drag selection, or UIA scroll can change the top
        // row without setting the managed TopIndex property. Coalesce changes,
        // including thousands of LB_ADDSTRINGs during an outline refresh.
        if(m.Msg is WmSize or WmSetRedraw or WmPaint or WmKeyDown or WmVScroll or
           LbAddString or LbInsertString or LbDeleteString or LbResetContent or
           LbSetSelection or LbSetTopIndex or LbSetCaretIndex or LbSetItemHeight)
            PostViewportUpdate();
    }

    void PostViewportUpdate()
    {
        if(updatePosted || !IsHandleCreated || IsDisposed || Disposing)return;
        updatePosted=true;
        BeginInvoke((Action)(()=>{
            updatePosted=false;
            if(IsHandleCreated && !IsDisposed)ViewportChanged?.Invoke();
        }));
    }
}
