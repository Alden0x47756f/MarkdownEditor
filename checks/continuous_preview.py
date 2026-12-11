"""Check the exact line threshold and scroll across native/WebView preview windows."""
import ctypes
from pathlib import Path
import sys
import tempfile

import win32con
import win32gui
from pywinauto.controls.hwndwrapper import HwndWrapper

from appearance_window import choose, click_item, editor, webpage
from document_context import popup_item
from large_window import child, read_control, wait_for
from native_roundtrip import save_from_editor


def check(exe, directory):
    profile = directory / "profile"
    path = directory / "边界检查.md"
    path.write_bytes(("# 首页" + "\r\n" * 39999 + "尾行").encode("utf-8-sig"))
    with editor(exe, path, profile) as (main, _, port), webpage(port) as js:
        wait_for(lambda: js("document.querySelector('#paper p')?.textContent") == "尾行")
        assert not child(main, "richedit")

    rows = [f"- 记录{i:05d}🙂" for i in range(40001)]
    original = "\r\n".join(rows).encode("utf-8-sig")
    path.write_bytes(original)
    # Both preview entry points must select beyond the loaded slice. Saving
    # the replacement and undo proves both ends include the unseen rows.
    for keyboard in (True, False):
        with editor(exe, path, profile) as (main, pid, port):
            source = wait_for(lambda: child(main, "richedit"))
            wait_for(lambda: "记录00000" in read_control(source))
            choose(main, pid, "视图", "源代码模式")
            with webpage(port) as js:
                wait_for(lambda: js("document.documentElement?.classList.contains('paged-preview')"))
                if keyboard:
                    for label in ["记录00300", "记录00460"]:
                        js("window.scrollTo(0, document.documentElement.scrollHeight - innerHeight - 30)")
                        wait_for(lambda: js(f"document.querySelector('#paper').textContent.includes('{label}')"))
                    assert js("scrollY > 0") and "记录00460" in read_control(source)
                    js("window.scrollTo(0, 0)")
                    wait_for(lambda: js("document.querySelector('#paper').textContent.includes('记录00042')"))
                    assert js("scrollY > 0")
                    js.cdp("Input.dispatchKeyEvent", type="rawKeyDown", key="a", code="KeyA",
                           modifiers=2, windowsVirtualKeyCode=65)
                else:
                    point = js("""(() => { const r = document.querySelector('#paper').getBoundingClientRect();
                        return {x:r.left + 20, y:innerHeight / 2}; })()""")
                    for event in ("mousePressed", "mouseReleased"):
                        js.cdp("Input.dispatchMouseEvent", type=event, button="right", clickCount=1, **point)
                    menu, select_all = wait_for(lambda: popup_item(main, pid, "全选"))
                    click_item(menu, select_all)
            wait_for(lambda: not child(main, "chrome_widgetwin_0") and
                     win32gui.SendMessage(source, win32con.EM_GETSEL, 0, 0) >> 16 > 0)
            ctypes.windll.user32.SendMessageW(source, win32con.EM_REPLACESEL, 1, ctypes.c_wchar_p("全文替换"))
            handle = HwndWrapper(source)
            save_from_editor(handle, main)
            assert path.read_bytes() == "全文替换".encode("utf-8-sig")
            handle.send_keystrokes("^z")
            save_from_editor(handle, main)
            assert path.read_bytes() == original
    print("PASS Ctrl+A and context-menu Select All across 40,001 rows, replacement, save and undo.")
    print("PASS 40,000 / 40,001 threshold, two forward and one backward rendered window transitions, saved bytes.")

    path.write_text("~~~js\n" + "".join(f"- [ ] source-{i:04}\n" for i in range(500)) +
                    "~~~\n\n- [ ] 真实任务" + "\n" * 40000, encoding="utf-8")
    with editor(exe, path, profile) as (main, pid, port):
        wait_for(lambda: child(main, "richedit"))
        choose(main, pid, "视图", "源代码模式")
        with webpage(port) as js:
            wait_for(lambda: js("document.querySelector('#paper pre code')?.textContent.includes('source-0050')"))
            for index in [300, 460]:
                js("window.scrollTo(0, document.documentElement.scrollHeight - innerHeight - 20)")
                wait_for(lambda: js(f"document.querySelector('#paper pre code')?.textContent.includes('source-{index:04}')"))
                assert js("document.querySelectorAll('#paper .check').length") == 0
            js("window.scrollTo(0, document.documentElement.scrollHeight - innerHeight - 20)")
            wait_for(lambda: js("document.querySelector('#paper .check')?.closest('li').textContent.includes('真实任务')"))
            assert js("document.querySelectorAll('#paper .check').length") == 1
    print("PASS fenced code retains its context across three native preview loads; only the actual task is interactive.")


if __name__ == "__main__":
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
    with tempfile.TemporaryDirectory(prefix="markdowneditor-scroll-", ignore_cleanup_errors=True) as scratch:
        check(Path(sys.argv[1]).resolve(), Path(scratch))
