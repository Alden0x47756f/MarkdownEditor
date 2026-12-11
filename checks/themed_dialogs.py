"""Check the application-owned dialogs using isolated files and owner-window messages."""
import ctypes
import json
from pathlib import Path
import sys
import tempfile

from pywinauto import Desktop
from pywinauto.controls.hwndwrapper import HwndWrapper
import win32api
import win32con
import win32gui

from appearance_window import choose, editor
from large_window import dialog_button, wait_for, windows


def check(binary, workspace, theme, dark):
    place = workspace / theme
    place.mkdir()
    profile = place / "profile"
    profile.mkdir()
    (profile / "settings.json").write_text(json.dumps({"Theme": theme, "NightMode": dark, "LowMemory": True}), encoding="utf-8")
    first, second = place / "first.md", place / "后续 文档.md"
    first.write_text("first", encoding="utf-8")
    second.write_text("second", encoding="utf-8")
    ui = Desktop(backend="uia")
    palette = json.loads((Path(__file__).resolve().parents[1] / "web/src/themes.json").read_text(encoding="utf-8"))[theme]["dark" if dark else "light"]
    with editor(binary, first, profile) as (root, pid, _):
        def window(title):
            return next((hwnd for hwnd in windows(pid) if win32gui.IsWindowVisible(hwnd) and win32gui.GetWindowText(hwnd) == title), 0)

        def painted(title):
            hwnd = window(title)
            if not hwnd or not dialog_button(pid, title, "×"):
                return 0
            assert not (win32gui.GetWindowLong(hwnd, win32con.GWL_STYLE) & win32con.WS_CAPTION), title
            all_children = []
            win32gui.EnumChildWindows(hwnd, lambda item, _: all_children.append(item), None)
            caption = next((h for h in all_children if ".static." in win32gui.GetClassName(h).lower() and win32gui.GetWindowText(h) == title), 0)
            if not caption or not win32gui.IsWindowVisible(caption):
                return 0
            width, height = win32gui.GetClientRect(caption)[2:]
            dc = win32gui.GetDC(caption)
            copy = win32gui.CreateCompatibleDC(dc)
            image = win32gui.CreateCompatibleBitmap(dc, width, height)
            old = win32gui.SelectObject(copy, image)
            try:
                assert ctypes.windll.user32.PrintWindow(caption, copy, 3)
                color = tuple(bytes.fromhex(palette["surface"][1:]))
                if win32gui.GetPixel(copy, width - 4, 2) != win32api.RGB(*color):
                    return 0
            finally:
                win32gui.SelectObject(copy, old)
                win32gui.DeleteObject(image)
                win32gui.DeleteDC(copy)
                win32gui.ReleaseDC(caption, dc)
            return hwnd

        def inspect(title):
            return wait_for(lambda: painted(title))

        def press(title, label):
            win32gui.PostMessage(wait_for(lambda: dialog_button(pid, title, label)), win32con.BM_CLICK, 0, 0)

        def set_text(hwnd, label, text):
            edit = wait_for(lambda: next((control.handle for control in ui.window(handle=hwnd).descendants(control_type="Edit")
                                          if control.element_info.name == label), 0))
            win32gui.SendMessage(edit, win32con.WM_SETTEXT, 0, str(text))
            return edit

        choose(root, pid, "文件", "打开…")
        picker = inspect("打开文档")
        address = set_text(picker, "目录路径", str(profile))
        HwndWrapper(address).send_keystrokes("{ENTER}")
        press("打开文档", "上一级")
        set_text(picker, "文件名", second)
        press("打开文档", "打开")
        wait_for(lambda: second.name in win32gui.GetWindowText(root))
        choose(root, pid, "文件", "另存为…")
        picker = inspect("另存为")
        set_text(picker, "文件名", first)
        press("另存为", "保存")
        inspect("替换文件")
        press("替换文件", "取消")
        wait_for(lambda: not window("替换文件"))
        assert window("另存为") and first.read_text(encoding="utf-8") == "first"
        dest = place / "副本 名"
        set_text(picker, "文件名", dest)
        press("另存为", "保存")
        wait_for(lambda: dest.with_suffix(".md").is_file())
        assert dest.with_suffix(".md").read_text(encoding="utf-8") == "second"
        for group, item, title in [("格式", "插入网络图片…", "插入网络图片"), ("文件", "打印…", "打印")]:
            choose(root, pid, group, item)
            inspect(title)
            press(title, "取消")
            wait_for(lambda: not window(title))
        print(f"PASS {theme} {'night' if dark else 'light'} custom modal frame/colors, Unicode open/save, "
              "extension handling, overwrite cancellation, image prompt and print cancellation.", flush=True)


if __name__ == "__main__":
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
    with tempfile.TemporaryDirectory(prefix="mdeditor-dialogs-", ignore_cleanup_errors=True) as scratch:
        for theme, dark in [("claude", False), ("opencode", True)]:
            check(Path(sys.argv[1]).resolve(), Path(scratch), theme, dark)
