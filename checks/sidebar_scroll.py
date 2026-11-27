"""Exercise the flat sidebar scrollbar in the packaged Windows editor."""
import ctypes
import json
from pathlib import Path
import sys
import tempfile

import win32api
import win32con as wc
import win32gui as gui
from pywinauto import Desktop

from appearance_window import choose, editor
from large_window import child, wait_for


def sample_thumb(bar, background):
    # Sample the actual desktop: this catches any native track or arrows drawn
    # over the control, which inspecting the control's BackColor would miss.
    _, _, width, height = gui.GetClientRect(bar)
    x, y = gui.ClientToScreen(bar, (0, 0))
    ctypes.windll.dwmapi.DwmFlush()
    screen = gui.GetDC(0)
    memory = gui.CreateCompatibleDC(screen)
    bitmap = gui.CreateCompatibleBitmap(screen, width, height)
    old = gui.SelectObject(memory, bitmap)
    try:
        gui.BitBlt(memory, 0, 0, width, height, screen, x, y, wc.SRCCOPY)
        for edge in [0, width - 1]:
            samples = [gui.GetPixel(memory, edge, row) for row in (1, height // 2, height - 2)]
            assert samples == [background] * 3, (edge, samples, background)
        thumb = [row for row in range(height) if gui.GetPixel(memory, width // 2, row) != background]
        assert thumb and len(thumb) < height // 2, (width, height, len(thumb))
        assert thumb[-1] - thumb[0] + 1 == len(thumb), "track or arrows appeared outside the thumb"
        return thumb[0], thumb[-1]
    finally:
        gui.SelectObject(memory, old)
        gui.DeleteObject(bitmap)
        gui.DeleteDC(memory)
        gui.ReleaseDC(0, screen)


def thumb_extent(bar, background, expected=lambda start, end: True):
    # Menu dismissal and native list messages can precede the composed frame.
    def presented():
        try:
            extent = sample_thumb(bar, background)
        except AssertionError:
            return None
        return extent if expected(*extent) else None
    try:
        return wait_for(presented, timeout=3)
    except TimeoutError:
        raise AssertionError(("scrollbar did not settle", sample_thumb(bar, background))) from None


def exercise(bar, listing, background):
    top = lambda: gui.SendMessage(listing, wc.LB_GETTOPINDEX, 0, 0)
    width, height = gui.GetClientRect(bar)[2:]
    point = lambda y: win32api.MAKELONG(width // 2, y)
    gui.SendMessage(listing, wc.WM_MOUSEWHEEL, (-120 & 0xffff) << 16, 0)
    wait_for(lambda: top() > 0)
    start, end = thumb_extent(bar, background)
    gui.SendMessage(bar, wc.WM_LBUTTONDOWN, wc.MK_LBUTTON, point((start + end) // 2))
    gui.SendMessage(bar, wc.WM_MOUSEMOVE, wc.MK_LBUTTON, point(height - 1))
    gui.SendMessage(bar, wc.WM_LBUTTONUP, 0, point(height - 1))
    count = gui.SendMessage(listing, wc.LB_GETCOUNT, 0, 0)
    wait_for(lambda: top() > count // 2)
    thumb_extent(bar, background, lambda start, end: end > height * .9)
    at_end = top()
    gui.SendMessage(bar, wc.WM_LBUTTONDOWN, wc.MK_LBUTTON, point(height // 3))
    gui.SendMessage(bar, wc.WM_LBUTTONUP, 0, point(height // 3))
    wait_for(lambda: top() < at_end)
    gui.SendMessage(listing, wc.WM_KEYDOWN, wc.VK_HOME, 0)
    gui.SendMessage(listing, wc.WM_KEYUP, wc.VK_HOME, 0)
    wait_for(lambda: top() == 0)
    thumb_extent(bar, background, lambda start, end: start < height // 20)


def check(executable, scratch):
    doc = scratch / "001-长大纲.md"
    doc.write_text("\n\n".join(f"## 标题 {i}" for i in range(180)), encoding="utf-8")
    (scratch / "000-短大纲.md").write_text("# 单个标题", encoding="utf-8")
    for i in range(60):
        (scratch / f"笔记{i:02}.md").write_text("# 记录", encoding="utf-8")
    profile = scratch / "profile"
    profile.mkdir()
    (profile / "settings.json").write_text('{"LowMemory":true,"Sidebar":true}', encoding="utf-8")
    palettes = json.loads((Path(__file__).resolve().parents[1] / "web/src/themes.json").read_text())
    with editor(executable, doc, profile) as (root, pid, _):
        listing = wait_for(lambda: child(root, "listbox"))
        count = lambda: gui.SendMessage(listing, wc.LB_GETCOUNT, 0, 0)
        wait_for(lambda: count() == 180)
        form = Desktop(backend="uia").window(handle=root)
        bar = form.child_window(title="侧栏滚动条", control_type="ScrollBar").wrapper_object().handle
        for mode in ("light", "dark"):
            if mode == "dark":
                choose(root, pid, "主题", "夜间模式")
            for theme, palette in palettes.items():
                choose(root, pid, "主题", theme)
                background = win32api.RGB(*bytes.fromhex(palette[mode]["panel"][1:]))
                thumb_extent(bar, background)
        exercise(bar, listing, background)
        choose(root, pid, "视图", "所在目录")
        wait_for(lambda: count() == 62)
        exercise(bar, listing, background)
        # Home selected the first file. Open it and verify a one-item outline
        # no longer allocates space to the scrollbar.
        gui.SendMessage(listing, wc.WM_KEYDOWN, wc.VK_RETURN, 0)
        gui.SendMessage(listing, wc.WM_KEYUP, wc.VK_RETURN, 0)
        wait_for(lambda: "000-短大纲.md" in gui.GetWindowText(root))
        choose(root, pid, "视图", "文档大纲")
        wait_for(lambda: count() == 1 and not gui.IsWindowVisible(bar))
    print("PASS sidebar track and thumb in 12 palettes, file and outline wheel/drag/track/keyboard, navigation and overflow.")


if __name__ == "__main__":
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
    with tempfile.TemporaryDirectory(prefix="markdowneditor-sidebar-", ignore_cleanup_errors=True) as scratch:
        check(Path(sys.argv[1]).resolve(), Path(scratch))
