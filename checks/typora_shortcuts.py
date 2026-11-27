"""Exercise Typora-style default shortcuts in both Windows editor surfaces."""
import ctypes
import json
from pathlib import Path
import sys
import tempfile

from pywinauto import Desktop
from pywinauto.controls.hwndwrapper import HwndWrapper
import win32con
import win32gui

from appearance_window import editor, webpage
from large_window import child, dialog_button, read_control, wait_for, wait_saved, windows


def dialog(pid, title):
    return next((h for h in windows(pid) if win32gui.IsWindowVisible(h) and win32gui.GetWindowText(h) == title), 0)


def check_browser(exe, scratch):
    source = scratch / "first.md"
    target = scratch / "search-result.md"
    source.write_text("Alpha", encoding="utf-8")
    target.write_text("Target", encoding="utf-8")
    (scratch / "unrelated.md").write_text("Other", encoding="utf-8")
    with editor(exe, source, scratch / "browser-profile") as (root, pid, port), webpage(port) as js:
        def press(code, key, vk, shift=False):
            # Exercise the actual page key handler and Windows command bridge.
            # Include the physical key for punctuation on shifted layouts.
            options = json.dumps(dict(code=code, key=key, keyCode=vk, ctrlKey=True,
                                      shiftKey=shift, bubbles=True, cancelable=True))
            js(f"document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {options}))")
        wait_for(lambda: js("document.querySelector('#paper p')?.textContent") == "Alpha")
        js("document.querySelector('#paper p').click()")
        wait_for(lambda: js("document.hasFocus() && document.activeElement.isContentEditable"))
        press("BracketLeft", "{", 0xDB, shift=True)
        wait_for(lambda: js("!!document.querySelector('#paper ol li')"))
        press("BracketRight", "}", 0xDD, shift=True)
        wait_for(lambda: js("!!document.querySelector('#paper ul li')"))

        ui = Desktop(backend="uia")
        listing = child(root, "listbox")
        press("Digit2", "@", 0x32, shift=True)
        wait_for(lambda: ui.window(handle=listing).element_info.name == "所在目录的文件")
        press("Digit1", "!", 0x31, shift=True)
        wait_for(lambda: ui.window(handle=listing).element_info.name == "文档大纲")

        base = js("window.devicePixelRatio")
        def expect_zoom(factor):
            wait_for(lambda: abs(js("window.devicePixelRatio") - base * factor) < 0.03)
        press("Equal", "+", 0xBB, shift=True)
        expect_zoom(1.10)
        press("Minus", "_", 0xBD, shift=True)
        expect_zoom(1.00)
        press("Minus", "_", 0xBD, shift=True)
        expect_zoom(0.90)
        press("Digit0", ")", 0x30, shift=True)
        expect_zoom(1.00)

        press("KeyW", "w", 0x57)
        dirty = wait_for(lambda: dialog(pid, "未保存的更改"))
        win32gui.PostMessage(wait_for(lambda: dialog_button(pid, "未保存的更改", "取消")), win32con.BM_CLICK, 0, 0)
        wait_for(lambda: not win32gui.IsWindow(dirty))
        assert win32gui.IsWindow(root) and source.read_text(encoding="utf-8") == "Alpha"
        press("KeyS", "s", 0x53)
        wait_for(lambda: source.read_text(encoding="utf-8").strip() == "- Alpha")

        press("KeyP", "p", 0x50)
        picker = wait_for(lambda: dialog(pid, "快速打开"))
        search = child(picker, ".edit.")
        results = Desktop(backend="win32").window(handle=child(picker, "listbox")).wrapper_object()
        wait_for(lambda: results.item_count() == 2)
        win32gui.SendMessage(search, win32con.WM_SETTEXT, 0, "srch-rslt")
        wait_for(lambda: results.item_count() == 1)
        HwndWrapper(search).send_keystrokes("{ENTER}")
        wait_for(lambda: target.name in win32gui.GetWindowText(root))
        wait_for(lambda: js("document.querySelector('#paper p')?.textContent") == "Target")
        print("PASS WebView2 list/outline/files shortcuts, zoom steps/reset, cancel close and filtered quick open.")


def check_native(exe, scratch):
    doc = scratch / "native.md"
    doc.write_text("Line", encoding="utf-8")
    profile = scratch / "native-profile"
    profile.mkdir()
    # A pre-existing custom binding takes priority over the newly introduced
    # ordered-list default even though quote comes first in the command menu.
    custom = {"quote": 0x20000 | 0x10000 | 0xDB}
    settings_file = profile / "settings.json"
    settings_file.write_text(json.dumps({"LowMemory": True, "Shortcuts": custom}), encoding="utf-8")
    with editor(exe, doc, profile) as (root, pid, _):
        edit = wait_for(lambda: child(root, "richedit"))
        wait_for(lambda: read_control(edit) == "Line")
        keys = HwndWrapper(edit)
        keys.send_keystrokes("^+[")
        wait_for(lambda: read_control(edit) == "> Line")
        keys.send_keystrokes("^z")
        wait_for(lambda: read_control(edit) == "Line")
        keys.send_keystrokes("^+]")
        wait_for(lambda: read_control(edit) == "- Line")
        keys.send_keystrokes("^s")
        wait_for(lambda: doc.read_text(encoding="utf-8") == "- Line")
        keys.send_keystrokes("^p")
        picker = wait_for(lambda: dialog(pid, "快速打开"))
        HwndWrapper(child(picker, ".edit.")).send_keystrokes("{ESC}")
        wait_for(lambda: not win32gui.IsWindow(picker))
        assert json.loads(settings_file.read_text(encoding="utf-8"))["Shortcuts"] == custom
        print("PASS native RichEdit custom binding precedence, unchanged profile overrides, default list and quick open.")

    # Markdig reports the Setext delimiter's line. Changing the heading from
    # its text line must replace that delimiter exactly once.
    source = "Title\n---\n\nBody"
    doc.write_bytes(source.encode("utf-8"))
    options = json.loads(settings_file.read_text(encoding="utf-8"))
    options.setdefault("Markdown", {})["headingStyle"] = "setext"
    settings_file.write_text(json.dumps(options), encoding="utf-8")
    with editor(exe, doc, profile) as (root, _, _):
        edit = wait_for(lambda: child(root, "richedit"))
        keys = HwndWrapper(edit)
        def contents():
            return read_control(edit).replace("\r\n", "\n").replace("\r", "\n")
        wait_for(lambda: contents() == source)
        for shortcut, expected in [("^=", "Title\n===\n\nBody"), ("^-", source)]:
            win32gui.SendMessage(edit, win32con.EM_SETSEL, 1, 1)
            keys.send_keystrokes(shortcut)
            wait_for(lambda: contents() == expected)
        keys.send_keystrokes("^s")
        wait_for(lambda: doc.read_bytes() == source.encode("utf-8"))
        print("PASS native Setext heading level shortcuts preserve the delimiter, following paragraph and LF.")

    lines = ["1. Root", "   1. Group", *(f"      {n}. item-{n}" for n in range(1, 27)), "   2. Following"]
    source = "\n".join(lines)
    doc.write_bytes(source.replace("\n", "\r\n").encode())
    with editor(exe, doc, profile) as (root, _, _):
        edit = wait_for(lambda: child(root, "richedit"))
        keys = HwndWrapper(edit)
        def contents():
            return read_control(edit).replace("\r\n", "\n").replace("\r", "\n")
        wait_for(lambda: contents() == source)
        for n, replacement in [(26, "      26. item-26\n   2. "), (25, "      26. \n   2. item-26")]:
            target = "item-" + str(n)
            pos = source.index(target) + len(target)
            win32gui.SendMessage(edit, win32con.EM_SETSEL, pos, pos)
            keys.send_keystrokes("{ENTER}")
            expected = source.replace("      26. item-26", replacement).replace("   2. Following", "   3. Following")
            wait_for(lambda: contents() == expected)
            keys.send_keystrokes("^s")
            wait_for(lambda: not win32gui.GetWindowText(root).startswith("●"))
            wait_saved(doc, expected.replace("\n", "\r\n").encode())
            keys.send_keystrokes("^z")
            wait_for(lambda: contents() == source)
        keys.send_keystrokes("^s")
        wait_for(lambda: not win32gui.GetWindowText(root).startswith("●"))
        wait_saved(doc, source.replace("\n", "\r\n").encode())
        print("PASS native full alphabet, promotion, following ordinals, CRLF save and single undo.")

    doc.write_bytes(b"1. First\r\n2. \r\n3. Last")
    with editor(exe, doc, profile) as (root, _, _):
        edit = wait_for(lambda: child(root, "richedit"))
        keys = HwndWrapper(edit)
        wait_for(lambda: "3. Last" in read_control(edit))
        pos = len("1. First\n2. ")
        win32gui.SendMessage(edit, win32con.EM_SETSEL, pos, pos)
        keys.send_keystrokes("{TAB}")
        keys.send_keystrokes("child")
        keys.send_keystrokes("^s")
        wait_for(lambda: not win32gui.GetWindowText(root).startswith("●"))
        wait_saved(doc, b"1. First\r\n   1. child\r\n2. Last")
        print("PASS native indent and type in an empty numbered child between existing siblings.")


if __name__ == "__main__":
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
    with tempfile.TemporaryDirectory(prefix="markdowneditor-shortcuts-", ignore_cleanup_errors=True) as temp:
        binary, workspace = Path(sys.argv[1]).resolve(), Path(temp)
        check_browser(binary, workspace)
        check_native(binary, workspace)
