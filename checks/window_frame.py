"""Verify the editor's themed window frame using only its private test window."""
import ctypes
import json
from pathlib import Path
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

import pythoncom
import win32api
import win32con
import win32gui
from pywinauto import Desktop

from appearance_window import choose, editor
from large_window import child, dialog_button, wait_for, windows


def chrome_color(header):
    dc = win32gui.GetDC(header)
    _, _, width, height = win32gui.GetClientRect(header)
    memory = win32gui.CreateCompatibleDC(dc)
    bitmap = win32gui.CreateCompatibleBitmap(dc, width, height)
    old = win32gui.SelectObject(memory, bitmap)
    try:
        assert ctypes.windll.user32.PrintWindow(header, memory, 3)
        return win32gui.GetPixel(memory, width // 2, 3)
    finally:
        win32gui.SelectObject(memory, old)
        win32gui.DeleteObject(bitmap)
        win32gui.DeleteDC(memory)
        win32gui.ReleaseDC(header, dc)


def center(rect):
    return (rect.left + rect.right) // 2, (rect.top + rect.bottom) // 2


def check_activation(root, menu, maximize, surface):
    """Sample the composed screen, including the system frame over child windows."""
    x, y = win32gui.ClientToScreen(root, (80, 160))
    other = win32gui.CreateWindowEx(0, "STATIC", "Activation test", win32con.WS_POPUP | win32con.WS_VISIBLE,
                                    x, y, 120, 50, 0, 0, 0, None)
    try:
        for zoomed in (False, True):
            win32gui.ShowWindow(root, win32con.SW_MAXIMIZE if zoomed else win32con.SW_RESTORE)
            wait_for(lambda: bool(ctypes.windll.user32.IsZoomed(root)) == zoomed)
            origin_x, origin_y = win32gui.ClientToScreen(root, (0, 0))
            width = win32gui.GetClientRect(root)[2]
            dpi = ctypes.windll.user32.GetDpiForWindow(root)
            rows = (6 * dpi + 95) // 96 + 1
            # On older Windows the outermost physical outline belongs to the system.
            first = 0 if sys.getwindowsversion().build >= 22000 else (dpi + 95) // 96
            columns = (center(menu.rectangle())[0] - origin_x, width // 2,
                       center(maximize.rectangle())[0] - origin_x)
            for target in (root, other, root):
                Desktop(backend="win32").window(handle=target).set_focus()
                wait_for(lambda: win32gui.GetForegroundWindow() == target)
                def pixels():
                    ctypes.windll.dwmapi.DwmFlush()
                    screen = win32gui.GetDC(0)
                    memory = win32gui.CreateCompatibleDC(screen)
                    bitmap = win32gui.CreateCompatibleBitmap(screen, width, rows)
                    old = win32gui.SelectObject(memory, bitmap)
                    try:
                        win32gui.BitBlt(memory, 0, 0, width, rows, screen, origin_x, origin_y, win32con.SRCCOPY)
                        return {(col, row): value for col in columns for row in range(first, rows)
                                if (value := win32gui.GetPixel(memory, col, row)) != surface}
                    finally:
                        win32gui.SelectObject(memory, old)
                        win32gui.DeleteObject(bitmap)
                        win32gui.DeleteDC(memory)
                        win32gui.ReleaseDC(0, screen)
                try:
                    wait_for(lambda: not pixels(), timeout=2)
                except TimeoutError:
                    raise AssertionError((zoomed, target == root, hex(surface), pixels())) from None
    finally:
        win32gui.DestroyWindow(other)
        win32gui.ShowWindow(root, win32con.SW_RESTORE)


def check(exe, directory):
    directory.joinpath("settings.json").write_text('{"LowMemory":true}', encoding="utf-8")
    document = directory / "窗口测试.md"
    document.write_text("初稿", encoding="utf-8")
    colors = json.loads((Path(__file__).resolve().parents[1] / "web/src/themes.json").read_text())
    with editor(exe, document, directory) as (root, pid, _):
        form = Desktop(backend="uia").window(handle=root)
        edit = wait_for(lambda: child(root, "richedit"))
        menu = form.child_window(control_type="MenuBar", found_index=0).wrapper_object()
        header = win32gui.GetParent(menu.handle)
        button = lambda label: form.child_window(title=label, control_type="Button").wrapper_object()
        maximize, minimize, close = (button(label) for label in ("最大化窗口", "最小化窗口", "关闭窗口"))

        style = win32gui.GetWindowLong(root, win32con.GWL_STYLE)
        assert not (style & win32con.WS_CAPTION) and style & win32con.WS_THICKFRAME
        gap = (menu.rectangle().right + minimize.rectangle().left) // 2, center(menu.rectangle())[1]
        hit = lambda pos: win32gui.SendMessage(root, win32con.WM_NCHITTEST, 0, win32api.MAKELONG(*pos))
        assert hit(gap) == win32con.HTCAPTION
        assert hit(center(maximize.rectangle())) == win32con.HTMAXBUTTON
        normal = win32gui.GetWindowRect(root)
        # The title bar paints all the way to the top of the restored frame.
        assert win32gui.ClientToScreen(header, (0, 0))[1] == normal[1]
        assert hit((center(menu.rectangle())[0], normal[1] + 2)) == win32con.HTTOP
        assert hit((center(close.rectangle())[0], normal[1] + 2)) == win32con.HTTOP
        assert hit((normal[2] - 2, (normal[1] + normal[3]) // 2)) == win32con.HTRIGHT
        assert hit((normal[0] + 4, normal[1] + 4)) == win32con.HTTOPLEFT
        win32gui.PostMessage(root, win32con.WM_NCLBUTTONDBLCLK, win32con.HTCAPTION, win32api.MAKELONG(*gap))
        wait_for(lambda: ctypes.windll.user32.IsZoomed(root))
        left, top = win32gui.ClientToScreen(root, (0, 0))
        _, _, width, height = win32gui.GetClientRect(root)
        work = win32api.GetMonitorInfo(win32api.MonitorFromWindow(root))["Work"]
        assert (left, top, left + width, top + height) == work
        button("还原窗口").invoke()
        wait_for(lambda: win32gui.GetWindowRect(root) == normal)
        minimize.invoke()
        wait_for(lambda: win32gui.IsIconic(root))
        win32gui.PostMessage(root, win32con.WM_SYSCOMMAND, win32con.SC_RESTORE, 0)
        wait_for(lambda: win32gui.GetWindowRect(root) == normal and not win32gui.IsIconic(root))
        win32gui.PostMessage(root, win32con.WM_SYSCOMMAND, win32con.SC_KEYMENU, ord(" "))
        wait_for(lambda: any(win32gui.IsWindowVisible(h) and win32gui.GetClassName(h) == "#32768" for h in windows(pid)))
        win32gui.PostMessage(root, win32con.WM_CANCELMODE, 0, 0)

        for mode in ("light", "dark"):
            if mode == "dark":
                choose(root, pid, "主题", "夜间模式")
            for name, palette in colors.items():
                choose(root, pid, "主题", name)
                rgb = bytes.fromhex(palette[mode]["surface"].lstrip("#"))
                assert chrome_color(header) == win32api.RGB(*rgb)
                if name == "claude":
                    check_activation(root, menu, maximize, win32api.RGB(*rgb))

        win32gui.SendMessage(edit, win32con.EM_REPLACESEL, 1, "修改")
        wait_for(lambda: win32gui.GetWindowText(root).startswith("● "))
        def invoke_close(hwnd):
            # UI Automation can wait for the modal prompt during Invoke.
            pythoncom.CoInitialize()
            try:
                Desktop(backend="uia").window(handle=hwnd).wrapper_object().invoke()
            finally:
                pythoncom.CoUninitialize()

        with ThreadPoolExecutor(max_workers=1) as pool:
            for choice in (win32con.IDCANCEL, win32con.IDNO):
                invoked = pool.submit(invoke_close, close.handle)
                prompt = wait_for(lambda: next((h for h in windows(pid) if win32gui.GetWindowText(h) == "未保存的更改"), None))
                caption = "取消" if choice == win32con.IDCANCEL else "不保存"
                win32gui.PostMessage(wait_for(lambda: dialog_button(pid, "未保存的更改", caption)), win32con.BM_CLICK, 0, 0)
                wait_for(lambda: not win32gui.IsWindow(prompt))
                invoked.result(timeout=5)
                if choice == win32con.IDCANCEL:
                    assert win32gui.IsWindow(root) and document.read_text(encoding="utf-8") == "初稿"
        wait_for(lambda: not win32gui.IsWindow(root))
        print("PASS themed title/menu in all palettes, inactive/reactivated desktop pixels in light/dark and normal/maximized windows, resize hit tests, snap target, maximize, restore, minimize, system menu and unsaved close.")


if __name__ == "__main__":
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
    with tempfile.TemporaryDirectory(prefix="markdowneditor-frame-") as workspace:
        check(Path(sys.argv[1]).resolve(), Path(workspace))
