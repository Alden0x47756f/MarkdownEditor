using System.Runtime.InteropServices;

namespace Moji;

// RichEdit lays out only a moving window. The scrollbar beside it belongs to
// the complete document, so native scrolling must also report wheel/key moves.
internal sealed class ContinuousSourceBox : RichTextBox
{
    private const int WmVScroll = 0x115, WmMouseWheel = 0x20a;
    private const int EmGetScrollPos = 0x4dd, EmSetScrollPos = 0x4de;
    private const int WmImeStartComposition = 0x10d, WmImeEndComposition = 0x10e;
    private const int WmImeRequest = 0x288, ImrQueryCharPosition = 6;
    private bool composing;
    [DllImport("user32.dll", EntryPoint = "SendMessageW")]
    private static extern nint Send(nint hwnd, int message, nint wParam, nint lParam);
    [DllImport("user32.dll", EntryPoint = "SendMessageW")]
    private static extern nint SendPoint(nint hwnd, int message, nint wParam, ref Point point);

    public event Action<int>? Scrolled;
    public event Action? KeyProcessed;
    public event Action<Point>? ContextRequested;

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WmImeStartComposition) composing = true;
        if (m.Msg == WmImeEndComposition) composing = false;
        // On focus restoration RichEdit scrolls to an offscreen caret even
        // for a passive IME position query. Keep the native response and the
        // user's reading position, without interfering with active input.
        if (m.Msg == WmImeRequest && m.WParam == ImrQueryCharPosition && !composing)
        {
            Point before = default, after = default;
            SendPoint(Handle, EmGetScrollPos, 0, ref before);
            base.WndProc(ref m);
            SendPoint(Handle, EmGetScrollPos, 0, ref after);
            if (before != after) SendPoint(Handle, EmSetScrollPos, 0, ref before);
            return;
        }
        if (m.Msg == 0x007B && ContextRequested != null) { // WM_CONTEXTMENU, including Shift+F10
            var packed = (long)m.LParam;
            Point screen = packed == -1 ? PointToScreen(GetPositionFromCharIndex(SelectionStart))
                : new Point((short)packed, (short)(packed >> 16));
            ContextRequested(screen);
            return;
        }
        base.WndProc(ref m);
        if (m.Msg == 0x100) KeyProcessed?.Invoke();  // WM_KEYDOWN
        if (m.Msg == WmMouseWheel)
            Scrolled?.Invoke(-Math.Sign((short)(m.WParam.ToInt64() >> 16)));
        if (m.Msg == WmVScroll)
        {
            int code = (int)m.WParam & 0xffff;
            if (code is >= 0 and <= 3) Scrolled?.Invoke(code % 2 == 0 ? -1 : 1);
        }
    }

    public void ScrollDocument(int direction, bool wholePage) =>
        Send(Handle, WmVScroll, (wholePage ? 2 : 0) + (direction > 0 ? 1 : 0), 0);

    public void ScrollToBottom() => Send(Handle, WmVScroll, 7, 0);  // SB_BOTTOM

    public void SelectTo(int anchor, int caret) => Send(Handle, 0xb1, anchor, caret);  // EM_SETSEL

    public void Freeze(bool freeze)
    {
        Send(Handle, 0x000b, freeze ? 0 : 1, 0);  // WM_SETREDRAW
        if (!freeze) Invalidate();
    }

    public void PositionAnchor(int index, int pixelY)
    {
        Point scroll = default;
        SendPoint(Handle, EmGetScrollPos, 0, ref scroll);
        scroll.Y = Math.Max(0, scroll.Y + GetPositionFromCharIndex(index).Y - pixelY);
        SendPoint(Handle, EmSetScrollPos, 0, ref scroll);
    }
}
