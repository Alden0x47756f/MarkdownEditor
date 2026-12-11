using System.Runtime.InteropServices;

namespace Moji;

internal sealed partial class MainForm
{
    bool maximizePressed;
    bool trackingCaption;
    // Keep the taskbar, system commands and native resizable frame. Only the
    // stock caption is replaced by the app's themed title/menu row.
    protected override CreateParams CreateParams
    {
        get { var cp = base.CreateParams; cp.Style &= ~0x00C00000; return cp; } // WS_CAPTION
    }

    protected override void WndProc(ref Message m)
    {
        const int WmNcHitTest = 0x84, WmNcMouseMove = 0xA0, WmNcMouseLeave = 0x2A2;
        const int HtCaption = 2, HtMaxButton = 9;
        if (m.Msg == 0x86 && WindowState != FormWindowState.Minimized) // WM_NCACTIVATE
        {
            // Update native activation without painting a stock frame over the
            // top resize area now owned by the themed title bar.
            m.LParam = -1;
        }
        if (m.Msg == 0x83 && !IsZoomed(m.HWnd)) // WM_NCCALCSIZE
        {
            // Paint the restored window's top resize border with the title bar.
            // The other edges retain their native frame. In a maximized window
            // the native insets already place the client exactly in the work area.
            int top = Marshal.ReadInt32(m.LParam, sizeof(int)); // RECT.top, also first in NCCALCSIZE_PARAMS
            base.WndProc(ref m);
            Marshal.WriteInt32(m.LParam, sizeof(int), top);
            m.Result = 0;
            return;
        }
        if (m.Msg == 0x24) // WM_GETMINMAXINFO
        {
            base.WndProc(ref m); // Keep WinForms' DPI-aware minimum track size.
            var screen = Screen.FromHandle(m.HWnd);
            var work = screen.WorkingArea;
            // Windows places the resize border outside the monitor when zoomed.
            // With WS_CAPTION removed it otherwise ignores the taskbar's work area.
            var frame = new NativeRect();
            var cp = CreateParams;
            if (AdjustWindowRectExForDpi(ref frame, cp.Style, false, cp.ExStyle, GetDpiForWindow(m.HWnd)))
            {
                var info = Marshal.PtrToStructure<MinMaxInfo>(m.LParam);
                info.MaxPosition = new(work.X - screen.Bounds.X + frame.Left, work.Y - screen.Bounds.Y + frame.Top);
                info.MaxSize = new(work.Width + frame.Right - frame.Left, work.Height + frame.Bottom - frame.Top);
                Marshal.StructureToPtr(info, m.LParam, false);
            }
            return;
        }
        if (titleBar?.IsHandleCreated == true)
        {
            if (m.Msg == WmNcHitTest)
            {
                int coords = unchecked((int)m.LParam);
                var point = titleBar.PointToClient(new Point((short)coords, (short)(coords >> 16)));
                if (point.Y >= 0 && point.Y < titleBar.ResizeInset)
                {
                    int corner = titleBar.LogicalToDeviceUnits(12);
                    m.Result = point.X < corner ? 13 : point.X >= titleBar.Width - corner ? 14 : 12; // HTTOPLEFT / HTTOPRIGHT / HTTOP
                    return;
                }
                if (titleBar.OverMaximize(point)) { m.Result = HtMaxButton; return; }
                if (titleBar.OverCaption(point)) { m.Result = HtCaption; return; }
            }
            if (m.Msg == WmNcMouseMove)
            {
                titleBar.ShowMaximizeHover(m.WParam == HtMaxButton);
                if (!trackingCaption && m.WParam == HtMaxButton)
                {
                    var track = new MouseTrack { Size = Marshal.SizeOf<MouseTrack>(), Flags = 0x12, Window = m.HWnd };
                    trackingCaption = TrackMouseEvent(ref track); // TME_NONCLIENT | TME_LEAVE
                }
            }
            if (m.Msg == WmNcMouseLeave)
            {
                trackingCaption = false;
                titleBar.ShowMaximizeHover(false);
            }
            if (m.Msg == 0xA1 && m.WParam == HtMaxButton) // WM_NCLBUTTONDOWN
            {
                maximizePressed = true;
                Capture = true;
                m.Result = 0;
                return;
            }
            if (maximizePressed && m.Msg is 0x202 or 0xA2) // WM_LBUTTONUP or WM_NCLBUTTONUP
            {
                bool inside = titleBar.OverMaximize(titleBar.PointToClient(Cursor.Position));
                maximizePressed = false;
                Capture = false;
                if (inside) titleBar.ToggleMaximized();
                m.Result = 0;
                return;
            }
            if (m.Msg == 0x215) maximizePressed = false; // WM_CAPTURECHANGED
        }
        base.WndProc(ref m);
    }

    [StructLayout(LayoutKind.Sequential)]
    struct MinMaxInfo { public Point Reserved, MaxSize, MaxPosition, MinTrackSize, MaxTrackSize; }
    [StructLayout(LayoutKind.Sequential)]
    struct NativeRect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)]
    struct MouseTrack { public int Size, Flags; public nint Window; public uint HoverTime; }
    [DllImport("user32.dll")]
    static extern bool TrackMouseEvent(ref MouseTrack tracking);
    [DllImport("user32.dll")]
    static extern uint GetDpiForWindow(nint window);
    [DllImport("user32.dll")]
    static extern bool IsZoomed(nint window);
    [DllImport("user32.dll")]
    static extern bool AdjustWindowRectExForDpi(ref NativeRect rect, int style, bool menu, int extendedStyle, uint dpi);
}
