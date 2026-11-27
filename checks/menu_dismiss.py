"""Check menu dismissal in the released WinForms/WebView2 app without moving the user's mouse."""
import ctypes
import json
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
from urllib.request import urlopen

from pywinauto import Desktop
import win32api
import win32con
import win32gui
from websocket import create_connection

from large_window import child, editor_environment, wait_for, windows


def click_at(hwnd, point):
    x, y = win32gui.ScreenToClient(hwnd, point)
    position = win32api.MAKELONG(x, y)
    for message, buttons in [(win32con.WM_MOUSEMOVE, 0), (win32con.WM_LBUTTONDOWN, 1), (win32con.WM_LBUTTONUP, 0)]:
        win32gui.PostMessage(hwnd, message, buttons, position)


def click_item(hwnd, item):
    box = item.rectangle()
    click_at(hwnd, ((box.left + box.right) // 2, (box.top + box.bottom) // 2))


def native_button(parent, caption):
    buttons = []
    def visit(hwnd, _):
        if win32gui.GetWindowText(hwnd) == caption and ".Button." in win32gui.GetClassName(hwnd) and win32gui.IsWindowVisible(hwnd):
            buttons.append(hwnd)
    win32gui.EnumChildWindows(parent, visit, None)
    return next(iter(buttons), None)


def check(exe, directory):
    document = directory / "菜单检查.md"
    document.write_text("# 首段\n\n" + "用于检查滚动的段落。\n\n" * 150, encoding="utf-8")
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    env = editor_environment(directory, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=
                             f"--remote-debugging-port={port} --remote-debugging-address=127.0.0.1")
    app = subprocess.Popen([exe, document], env=env)
    try:
        main = wait_for(lambda: next((h for h in windows(app.pid) if document.name in win32gui.GetWindowText(h)), None))
        ui = Desktop(backend="uia")
        form = ui.window(handle=main)
        bar = form.child_window(control_type="MenuBar", found_index=0).wrapper_object()
        file_item = bar.children()[0]

        def popup(excluding=()):
            # An IME can have its own visible status window in this process.
            return next((h for h in windows(app.pid) if h != main and h not in excluding and win32gui.IsWindowVisible(h)
                         and win32gui.GetClassName(h).startswith("WindowsForms")), None)

        def open_file_menu():
            click_item(bar.handle, file_item)
            return wait_for(popup)

        def open_recent(menu):
            entries = ui.window(handle=menu).children()
            click_item(menu, next(item for item in entries if item.window_text() == "最近文件"))
            return wait_for(lambda: popup((menu,)))

        def page_socket():
            with urlopen(f"http://127.0.0.1:{port}/json/list", timeout=2) as stream:
                return next((p["webSocketDebuggerUrl"] for p in json.load(stream) if p["url"].startswith("https://editor.local/")), None)

        ws = create_connection(wait_for(page_socket), suppress_origin=True, timeout=5)
        try:
            request_id = 0

            def send(method, **params):
                nonlocal request_id
                request_id += 1
                ws.send(json.dumps(dict(id=request_id, method=method, params=params)))
                while True:
                    reply = json.loads(ws.recv())
                    if reply.get("id") == request_id:
                        return reply["result"]

            def evaluate(expression):
                return send("Runtime.evaluate", expression=expression, returnByValue=True)["result"].get("value")

            menu = open_file_menu()
            sub = open_recent(menu)
            win32gui.PostMessage(sub, win32con.WM_KEYDOWN, win32con.VK_ESCAPE, 0)
            wait_for(lambda: not win32gui.IsWindowVisible(sub))
            assert win32gui.IsWindowVisible(menu), "Escape should dismiss just the submenu"
            sub = open_recent(menu)
            point = wait_for(lambda: evaluate("""(() => {
                const box = document.querySelector('#paper h1')?.getBoundingClientRect();
                return box && [box.left + 10, box.top + 5];
            })()"""))
            for kind in ("mousePressed", "mouseReleased"):
                send("Input.dispatchMouseEvent", type=kind, x=point[0], y=point[1], button="left", clickCount=1)
            wait_for(lambda: not win32gui.IsWindowVisible(menu) and not win32gui.IsWindowVisible(sub))
            assert evaluate("document.activeElement.isContentEditable && !!document.querySelector('#paper h1')"), "First outside click must edit the rendered heading"

            menu = open_file_menu()
            send("Input.dispatchMouseEvent", type="mouseWheel", x=point[0], y=point[1], deltaX=0, deltaY=250)
            wait_for(lambda: not win32gui.IsWindowVisible(menu))
            wait_for(lambda: evaluate("window.scrollY > 0"))

            menu = open_file_menu()
            tab = wait_for(lambda: native_button(main, "文件"))
            click_at(tab, win32gui.ClientToScreen(tab, (8, 12)))
            wait_for(lambda: not win32gui.IsWindowVisible(menu))
            listing = child(main, "listbox")
            wait_for(lambda: ui.window(handle=listing).element_info.name == "所在目录的文件")

            menu = open_file_menu()
            x, y = win32gui.ClientToScreen(listing, (8, 12))
            win32gui.PostMessage(listing, win32con.WM_MOUSEWHEEL, win32api.MAKELONG(0, -120), win32api.MAKELONG(x, y))
            wait_for(lambda: not win32gui.IsWindowVisible(menu))
            print("PASS nested menus and Escape, WebView2 click and scroll, native sidebar click and wheel")

            menu = open_file_menu()
            settings = next(i for i in ui.window(handle=menu).children() if i.window_text().startswith("设置"))
            click_item(menu, settings)
            images = wait_for(lambda: native_button(main, "图像"))
            theme = next(i for i in bar.children() if i.window_text() == "主题")
            click_item(bar.handle, theme)
            menu = wait_for(popup)
            click_at(images, win32gui.ClientToScreen(images, (8, 12)))
            wait_for(lambda: not win32gui.IsWindowVisible(menu))
            wait_for(lambda: ui.window(handle=main).child_window(title="对本地位置的图片应用上述规则",
                                                                 control_type="CheckBox").is_visible())
            print("PASS clicking a preferences category closes the theme menu and opens its settings")
        finally:
            ws.close()
    finally:
        app.terminate()
        app.wait(timeout=12)


if __name__ == "__main__":
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
    with tempfile.TemporaryDirectory(prefix="markdowneditor-menu-", ignore_cleanup_errors=True) as temp:
        check(str(Path(sys.argv[1]).resolve()), Path(temp))
