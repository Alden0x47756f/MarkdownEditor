"""Exercise the themed document menu through WebView2 and the native source surface."""
import ctypes
import json
from pathlib import Path
import sys
import tempfile

from pywinauto import Desktop
import win32con
import win32gui

from appearance_window import choose, click_item, editor, webpage
from large_window import child, read_control, wait_for, wait_saved, windows


def popup_item(root, pid, name):
    for hwnd in windows(pid):
        if hwnd == root or not win32gui.IsWindowVisible(hwnd) or not win32gui.GetClassName(hwnd).startswith("WindowsForms"):
            continue
        items = Desktop(backend="uia").window(handle=hwnd).children(control_type="MenuItem")
        for item in items:
            if item.window_text() == name:
                return hwnd, item


def check(exe, tmp):
    doc, profile = tmp / "右键编辑.md", tmp / "profile"
    profile.mkdir()
    prefs = profile / "settings.json"
    for native, theme, dark in [(False, "claude", True), (True, "apple", False)]:
        initial = "删去保留\n\n---" if native else "删去保留"
        expected = initial[2:]
        doc.write_bytes(initial.encode())
        prefs.write_text(json.dumps(dict(LowMemory=native, Theme=theme, NightMode=dark)), encoding="utf-8")
        with editor(exe, doc, profile) as (root, pid, port):
            if native:
                field = wait_for(lambda: child(root, "richedit"))
                def contents():
                    return read_control(field).replace("\r\n", "\n").replace("\r", "\n")
                wait_for(lambda: contents() == initial)
                win32gui.SendMessage(field, win32con.EM_SETSEL, 0, 2)
                win32gui.PostMessage(field, win32con.WM_CONTEXTMENU, field, -1)
                hwnd, delete = wait_for(lambda: popup_item(root, pid, "删除选中内容"))
                assert delete.is_enabled()
                click_item(hwnd, delete)
                wait_for(lambda: contents() == expected)
                # Insert with the caret inside the rule, through the real URL dialog.
                win32gui.SendMessage(field, win32con.EM_SETSEL, len(expected)-1, len(expected)-1)
                choose(root, pid, "格式", "插入网络图片…")
                dialog = wait_for(lambda: next((h for h in windows(pid) if win32gui.GetWindowText(h) == "插入网络图片"), 0))
                address = wait_for(lambda: child(dialog, ".edit."))
                url = "https://images.example/photo.png"
                win32gui.SendMessage(address, win32con.WM_SETTEXT, 0, url)
                insert = Desktop(backend="uia").window(handle=dialog).child_window(title="插入", control_type="Button").wrapper_object()
                win32gui.PostMessage(insert.handle, win32con.BM_CLICK, 0, 0)
                expected += "\n\n![](" + url + ")"
                wait_for(lambda: contents() == expected)
            else:
                with webpage(port) as js:
                    wait_for(lambda: js("document.querySelector('#paper p')?.textContent") == "删去保留")
                    x, y = js("""(() => {
                        const node = document.querySelector('#paper p').firstChild;
                        const range = document.createRange();
                        range.setStart(node, 0); range.setEnd(node, 2);
                        getSelection().removeAllRanges(); getSelection().addRange(range);
                        const box = range.getBoundingClientRect();
                        return [box.left + box.width/2, box.top + box.height/2];
                    })()""")
                    for kind in ("mousePressed", "mouseReleased"):
                        js.cdp("Input.dispatchMouseEvent", type=kind, x=x, y=y, button="right", clickCount=1)
                    hwnd, delete = wait_for(lambda: popup_item(root, pid, "删除选中内容"))
                    assert delete.is_enabled() and popup_item(root, pid, "插入")
                    click_item(hwnd, delete)
                    wait_for(lambda: js("document.querySelector('#paper p')?.textContent") == "保留")
            choose(root, pid, "文件", "保存")
            wait_saved(doc, expected.encode())
            print(f"PASS {theme}, night={dark}, native={native}: right-click menu edits and saves the intended selection.")


if __name__ == "__main__":
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
    with tempfile.TemporaryDirectory(prefix="mde-context-", ignore_cleanup_errors=True) as tmp:
        check(Path(sys.argv[1]).resolve(), Path(tmp))
