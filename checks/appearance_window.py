"""Verify theme changes from the real Windows menu in a private editor profile."""
import ctypes
from contextlib import contextmanager
import json
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
from urllib.error import URLError
from urllib.request import urlopen

from pywinauto import Desktop
import psutil
import win32api
import win32con
import win32gui
from websocket import create_connection

from large_window import child, editor_environment, read_control, wait_for, windows


@contextmanager
def editor(exe, document, profile):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    env = editor_environment(profile, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=
                             f"--remote-debugging-port={port} --remote-debugging-address=127.0.0.1")
    proc = subprocess.Popen([exe, document], env=env)
    root = None
    try:
        root = wait_for(lambda: next((h for h in windows(proc.pid) if document.name in win32gui.GetWindowText(h)), 0))
        yield root, proc.pid, port
    finally:
        children = psutil.Process(proc.pid).children(recursive=True) if proc.poll() is None else []
        if root and win32gui.IsWindow(root):
            win32gui.PostMessage(root, win32con.WM_CLOSE, 0, 0)
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        psutil.wait_procs(children, timeout=6)


def click_item(owner, item):
    rect = item.rectangle()
    x, y = win32gui.ScreenToClient(owner, ((rect.left + rect.right) // 2, (rect.top + rect.bottom) // 2))
    packed = win32api.MAKELONG(x, y)
    for code, flags in [(win32con.WM_MOUSEMOVE, 0), (win32con.WM_LBUTTONDOWN, 1), (win32con.WM_LBUTTONUP, 0)]:
        win32gui.PostMessage(owner, code, flags, packed)


def choose(root, pid, group, title):
    ui = Desktop(backend="uia")
    bar = ui.window(handle=root).child_window(control_type="MenuBar", found_index=0).wrapper_object()
    top = next(item for item in bar.children() if item.window_text() == group)
    existing = {h for h in windows(pid) if win32gui.IsWindowVisible(h)}
    click_item(bar.handle, top)
    popup = wait_for(lambda: next((h for h in windows(pid) if h not in existing and win32gui.IsWindowVisible(h)
                                   and win32gui.GetClassName(h).startswith("WindowsForms")), 0))
    items = ui.window(handle=popup).children(control_type="MenuItem")
    if group == "主题":
        names = [item.window_text() for item in items]
        assert names == ["meta", "apple", "claude", "cursor", "opencode", "mercury", "夜间模式"], (names, win32gui.GetClassName(popup))
    match = next(item for item in items if item.window_text() == title)
    click_item(popup, match)
    wait_for(lambda: not win32gui.IsWindowVisible(popup))


@contextmanager
def webpage(port):
    def target():
        try:
            with urlopen(f"http://127.0.0.1:{port}/json/list", timeout=1) as response:
                return next((t for t in json.load(response) if t["url"].startswith("https://editor.local/")), None)
        except (URLError, TimeoutError):
            return None
    ws = create_connection(wait_for(target)["webSocketDebuggerUrl"], suppress_origin=True, timeout=3)
    count = 0

    def cdp(method, **params):
        nonlocal count
        count += 1
        ws.send(json.dumps({"id": count, "method": method, "params": params}))
        while True:
            packet = json.loads(ws.recv())
            if packet.get("id") == count:
                reply = packet["result"]
                assert "exceptionDetails" not in reply, reply.get("exceptionDetails")
                return reply

    def evaluate(expression):
        return cdp("Runtime.evaluate", expression=expression, returnByValue=True)["result"].get("value")

    evaluate.cdp = cdp

    try:
        yield evaluate
    finally:
        ws.close()


def wait_colors(evaluate, theme, night, paper):
    desired = [theme, str(night).lower(), paper]
    wait_for(lambda: evaluate("(()=>{const e=document.documentElement;return e && [e.dataset.theme, e.dataset.night,"
                              "getComputedStyle(e).backgroundColor]})()") == desired)


def native_matches(hwnd, rgb):
    # RichEdit's EM_SETBKGNDCOLOR returns its previous COLORREF. Restore that
    # value on a mismatch so a later retry always observes the application's color.
    expected = win32api.RGB(*rgb)
    message = win32con.WM_USER + 67
    previous = win32gui.SendMessage(hwnd, message, 0, expected)
    if previous == expected:
        return True
    win32gui.SendMessage(hwnd, message, 0, previous)
    return False


def check(exe, directory):
    doc = directory / "外观检查.md"
    original = "# 外观检查\n\n切换主题，保留文本和选区。"
    updated = original + "未保存的修改"
    doc.write_text(original, encoding="utf-8")
    profile = directory / "profile"
    with editor(exe, doc, profile) as (root, pid, port), webpage(port) as js:
        wait_colors(js, "meta", False, "rgb(255, 255, 255)")
        wait_for(lambda: js("document.querySelector('#paper h1')?.textContent") == "外观检查")
        choose(root, pid, "视图", "源代码模式")
        wait_for(lambda: js("document.getElementById('source').hidden === false"))
        js("(()=>{const el=document.getElementById('source'); el.value += '未保存的修改';"
           "el.dispatchEvent(new Event('input',{bubbles:true}));el.setSelectionRange(9,14)})()")
        choose(root, pid, "主题", "apple")
        wait_colors(js, "apple", False, "rgb(255, 255, 255)")
        choose(root, pid, "主题", "夜间模式")
        wait_colors(js, "apple", True, "rgb(0, 0, 0)")
        assert js("(()=>{const e=document.querySelector('#source');return [e.value,e.selectionStart,e.selectionEnd]})()") == [updated, 9, 14]
        choose(root, pid, "文件", "保存")
        wait_for(lambda: doc.read_text(encoding="utf-8") == updated)
    with editor(exe, doc, profile) as (_, _, port), webpage(port) as js:
        wait_colors(js, "apple", True, "rgb(0, 0, 0)")
        wait_for(lambda: js("document.getElementById('paper').textContent.includes('未保存的修改')"))
    print("PASS menu choices, default meta, apple/night restart and unsaved text/selection preservation.", flush=True)

    large = directory / "分段外观.md"
    large.write_text("# 第 1 段\n\n" + "分页阅读\n" * 40001, encoding="utf-8")
    with editor(exe, large, profile) as (root, pid, port):
        edit = wait_for(lambda: child(root, "richedit"))
        wait_for(lambda: read_control(edit).startswith("# 第 1 段"))
        assert native_matches(edit, (0, 0, 0))
        win32gui.SendMessage(edit, win32con.EM_SETSEL, 2, 5)
        choose(root, pid, "主题", "cursor")
        wait_for(lambda: native_matches(edit, (28, 27, 24)))
        assert win32gui.SendMessage(edit, win32con.EM_GETSEL, 0, 0) == win32api.MAKELONG(2, 5)
        choose(root, pid, "视图", "源代码模式")
        with webpage(port) as js:
            wait_colors(js, "cursor", True, "rgb(28, 27, 24)")
            wait_for(lambda: js("document.querySelector('#paper h1')?.textContent") == "第 1 段")
            choose(root, pid, "主题", "夜间模式")
            wait_colors(js, "cursor", False, "rgb(247, 247, 244)")
        choose(root, pid, "视图", "源代码模式")
        wait_for(lambda: win32gui.IsWindowVisible(edit) and native_matches(edit, (247, 247, 244)))
    print("PASS native RichEdit palette and selection, themed paged preview and return to source.", flush=True)


if __name__ == "__main__":
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
    with tempfile.TemporaryDirectory(prefix="markdowneditor-appearance-") as scratch:
        check(Path(sys.argv[1]).resolve(), Path(scratch))
