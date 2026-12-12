"""Send mouse and keyboard input to a released WebView2 editor on a private Windows desktop."""
from contextlib import closing
import json
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
from urllib.error import URLError
from urllib.request import urlopen
import uuid

import psutil
from websocket import create_connection
import win32con
import win32event
import win32gui
import win32process
import win32service

from large_window import child as find_control, editor_environment, wait_for, wait_saved as wait_saved_bytes


def exercise(exe, directory):
    doc = directory / "部门计划 (拖选).md"
    drag_list = "- 保留开头待删\r\n- **粗体** 和 `代码`\r\n- 删除到这里继续保留"
    original = "\r\n\r\n".join(("# 部门计划", "这里选择文字再继续", "- 第一项\r\n- 末项", "待删",
                                "> **重点** 与 `引用`", drag_list, "[内部资料](资料.md)", "末段"))
    linked = directory / "资料.md"
    navigation_doc = "\r\n\r\n".join(("# 跳转目标", "1. 21\r\n2. 22", "- [x] 123123", "下面",
                                       "| 甲 | 乙 |\r\n| --- | --- |\r\n|   | 尾字 |", "---",
                                       "> 引用末尾", "1. 新列表首项\r\n2. 保留次项"))
    linked.write_bytes(navigation_doc.encode())
    doc.write_bytes(original.encode())
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    env = editor_environment(directory / "profile", WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=
                             f"--remote-debugging-port={port} --remote-debugging-address=127.0.0.1")
    # Keep WebView2 visible to its renderer without switching the user's desktop.
    desktop_name = "MarkdownEditor-QA-" + uuid.uuid4().hex
    desktop = win32service.CreateDesktop(desktop_name, 0, win32con.MAXIMUM_ALLOWED, None)
    startup = win32process.STARTUPINFO()
    startup.lpDesktop = "WinSta0\\" + desktop_name
    owner, thread, pid, _ = win32process.CreateProcess(str(exe), subprocess.list2cmdline([exe, doc]),
        None, None, False, win32con.CREATE_UNICODE_ENVIRONMENT, env, str(exe.parent), startup)
    thread.Close()

    def target():
        try:
            with urlopen(f"http://127.0.0.1:{port}/json/list", timeout=1) as reply:
                return next((t["webSocketDebuggerUrl"] for t in json.load(reply)
                             if t["url"].startswith("https://editor.local/")), None)
        except (URLError, TimeoutError):
            return None

    try:
        with closing(create_connection(wait_for(target, timeout=30), suppress_origin=True, timeout=5)) as ws:
            serial = 0

            def call(method, **params):
                nonlocal serial
                serial += 1
                ws.send(json.dumps(dict(id=serial, method=method, params=params)))
                while True:
                    response = json.loads(ws.recv())
                    if response.get("id") == serial:
                        assert "error" not in response, response
                        return response["result"]

            def evaluate(expression):
                reply = call("Runtime.evaluate", expression=expression, returnByValue=True)
                assert "exceptionDetails" not in reply, reply
                return reply["result"].get("value")

            def key(code, key_name, vk, modifiers=0):
                args = dict(code=code, key=key_name, windowsVirtualKeyCode=vk, modifiers=modifiers)
                if key_name == "Enter":
                    call("Input.dispatchKeyEvent", type="keyDown", text="\r", **args)
                else:
                    call("Input.dispatchKeyEvent", type="rawKeyDown", **args)
                call("Input.dispatchKeyEvent", type="keyUp", **args)

            wait_for(lambda: evaluate("document.querySelector('#paper h1')?.innerText") == "部门计划")
            main = wait_for(lambda: next((h for h in desktop.EnumDesktopWindows()
                if win32process.GetWindowThreadProcessId(h)[1] == pid and doc.name in win32gui.GetWindowText(h)), 0))
            def wait_saved(path, expected):
                # The host restores input after committing the file and updating its title.
                def enabled():
                    if win32gui.GetWindowText(main).startswith("●"):
                        return False
                    control = find_control(main, "chrome_renderwidgethosthwnd")
                    while control:
                        if not win32gui.IsWindowEnabled(control):
                            return False
                        control = win32gui.GetParent(control)
                    return True
                wait_for(enabled)
                wait_saved_bytes(path, expected)
            def endpoints(selector, offsets):
                return evaluate(f"""(() => {{
                    const el = document.querySelector({json.dumps(selector)});
                    el.scrollIntoView({{block:'nearest'}});
                    return {offsets}.map(i => {{
                        const range = new Range();
                        range.setStart(el.firstChild, i); range.collapse(true);
                        const box = range.getBoundingClientRect();
                        return {{x:box.left, y:box.top+box.height/2}};
                    }});
                }})()""")
            def click_text(selector, index, modifiers=0):
                point, = endpoints(selector, [index])
                for kind in ("mousePressed", "mouseReleased"):
                    call("Input.dispatchMouseEvent", type=kind, button="left", clickCount=1, modifiers=modifiers, **point)
            def drag_text(first, start, last, end):
                evaluate("document.querySelector('#paper table').scrollIntoView({block:'center'})")
                a, = endpoints(first, [start])
                z, = endpoints(last, [end])
                call("Input.dispatchMouseEvent", type="mousePressed", button="left", buttons=1, clickCount=1, **a)
                call("Input.dispatchMouseEvent", type="mouseMoved", button="left", buttons=1, **z)
                call("Input.dispatchMouseEvent", type="mouseReleased", button="left", clickCount=1, **z)
                assert not evaluate("getSelection().isCollapsed"), (first, last)

            start, end = endpoints("#paper p", [2, 6])
            call("Input.dispatchMouseEvent", type="mousePressed", button="left", buttons=1, clickCount=1, **start)
            call("Input.dispatchMouseEvent", type="mouseMoved", button="left", buttons=1, **end)
            call("Input.dispatchMouseEvent", type="mouseReleased", button="left", clickCount=1, **end)
            assert evaluate("getSelection().toString()") == "选择文字"
            key("KeyI", "i", 73, 2)
            wait_for(lambda: evaluate("document.querySelector('#paper em')?.innerText") == "选择文字")
            key("KeyS", "s", 83, 2)
            styled = original.replace("选择文字", "*选择文字*")
            wait_saved(doc, styled.encode())
            click_text("#paper .block:last-child p", 1)
            key("End", "End", 35)
            key("KeyM", "M", 77, 2 | 8)
            wait_for(lambda: evaluate("document.activeElement.matches('.formula-input')"))
            call("Input.insertText", text="x^2+y")
            wait_for(lambda: evaluate("document.querySelector('#paper eqn')?.dataset.tex") == "x^2+y")
            key("KeyS", "s", 83, 2)
            expected = styled + "\r\n\r\n$$\r\nx^2+y\r\n$$"
            wait_saved(doc, expected.encode())
            print("PASS WebView2 mouse selection, Ctrl+I, Ctrl+Shift+M, live equation and byte-for-byte CRLF save.")
            click_text("#paper blockquote strong", 1)
            click_text("#paper blockquote code", 1)
            call("Input.insertText", text="内")
            key("KeyS", "s", 83, 2)
            expected = expected.replace("`引用`", "`引内用`")
            wait_saved(doc, expected.encode())
            click_text("#paper .block:has(ul) + .block p", 1)
            key("End", "End", 35)
            for _ in range(3):
                key("Backspace", "Backspace", 8)
            call("Input.insertText", text="续")
            key("KeyS", "s", 83, 2)
            expected = expected.replace("末项\r\n\r\n待删", "末项续")
            wait_saved(doc, expected.encode())
            print("PASS clicking from bold into quoted inline code and backspacing into the last list item in WebView2.")
            listing = "#paper .block:has(blockquote) + .block"
            for backward in (False, True):
                click_text("#paper h1", 1)
                evaluate(f"document.querySelector({json.dumps(listing)}).scrollIntoView({{block:'center'}})")
                start, = endpoints(listing + " li:first-child [data-list-part]", [4])
                end, = endpoints(listing + " li:last-child [data-list-part]", [5])
                if backward:
                    start, end = end, start
                call("Input.dispatchMouseEvent", type="mousePressed", button="left", buttons=1, clickCount=1, **start)
                call("Input.dispatchMouseEvent", type="mouseMoved", button="left", buttons=1, **end)
                call("Input.dispatchMouseEvent", type="mouseReleased", button="left", clickCount=1, **end)
                assert "代码" in evaluate("getSelection().toString()")
                key("Backspace", "Backspace", 8)
                key("KeyS", "s", 83, 2)
                wait_saved(doc, expected.replace(drag_list, "- 保留开头继续保留").encode())
                key("KeyZ", "z", 90, 2)
                key("KeyS", "s", 83, 2)
                wait_saved(doc, expected.encode())
            print("PASS forward and backward multiline list deletion and one-step undo with the original formatting and CRLF.")
            link = "#paper a"
            click_text(link, 2)
            call("Input.insertText", text="新")
            key("KeyS", "s", 83, 2)
            wait_saved(doc, expected.replace("[内部资料]", "[内部新资料]").encode())
            call("Input.dispatchKeyEvent", type="rawKeyDown", key="Control", code="ControlLeft", windowsVirtualKeyCode=17, modifiers=2)
            assert evaluate("getComputedStyle(document.querySelector('#paper a')).cursor") == "pointer"
            click_text(link, 1, modifiers=2)
            call("Input.dispatchKeyEvent", type="keyUp", key="Control", code="ControlLeft", windowsVirtualKeyCode=17)
            wait_for(lambda: evaluate("document.querySelector('#paper h1')?.textContent") == "跳转目标")
            print("PASS plain click edits the link label and Ctrl+left click opens the linked local document.")
            task = "#paper li.task [data-list-part]"
            point = evaluate(f"""(() => {{
                const rect = document.querySelector('{task}').getBoundingClientRect();
                return {{x:rect.right + 30, y:rect.top + rect.height / 2}};
            }})()""")
            for event in ("mousePressed", "mouseReleased"):
                call("Input.dispatchMouseEvent", type=event, button="left", clickCount=1, **point)
            call("Input.insertText", text="完")
            key("KeyS", "s", 83, 2)
            expected = navigation_doc.replace("123123", "123123完")
            wait_saved(linked, expected.encode())
            click_text("#paper .block:has(li.task) + .block p", 1)
            current_row = """(() => {
                const node = document.activeElement.closest('li') || getSelection().focusNode?.parentElement?.closest('li');
                return node?.dataset.listItem;
            })()"""
            for direction, vk, index in (("ArrowUp", 38, "2"), ("ArrowUp", 38, "1"),
                                          ("ArrowDown", 40, "2"), ("ArrowDown", 40, None)):
                key(direction, direction, vk)
                assert evaluate(current_row) == index, (direction, index, evaluate(current_row))
            call("Input.insertText", text="中")
            key("KeyS", "s", 83, 2)
            expected = expected.replace("下面", "下中面")
            wait_saved(linked, expected.encode())
            click_text("#paper tbody tr td:nth-child(2)", 1)
            key("ArrowUp", "ArrowUp", 38)
            key("ArrowDown", "ArrowDown", 40)
            key("Home", "Home", 36)
            key("ArrowLeft", "ArrowLeft", 37)
            call("Input.insertText", text="新格")
            key("KeyS", "s", 83, 2)
            before_select = expected.replace("|   | 尾字", "| 新格  | 尾字").encode()
            wait_saved(linked, before_select)
            key("KeyA", "a", 65, 2)
            wait_for(lambda: evaluate("getSelection().toString().includes('跳转目标') && getSelection().toString().includes('尾字')"))
            key("Backspace", "Backspace", 8)
            key("KeyS", "s", 83, 2)
            wait_saved(linked, b"")
            key("KeyZ", "z", 90, 2)
            key("KeyS", "s", 83, 2)
            wait_saved(linked, before_select)
            print("PASS list margin, two-way list traversal, table arrows, whole-document Ctrl+A, deletion and exact undo in WebView2.")
            click_text("#paper blockquote p", 1)
            key("End", "End", 35)
            key("Enter", "Enter", 13)
            key("Enter", "Enter", 13)
            key("ArrowDown", "ArrowDown", 40)
            call("Input.insertText", text="甲")
            saved = before_select.decode().replace("引用末尾\r\n\r\n1. 新列表首项", "引用末尾" + "\r\n" * 4 + "1. 甲新列表首项")
            assert evaluate("document.activeElement.value") == "甲新列表首项"
            key("ArrowUp", "ArrowUp", 38)
            assert evaluate("getSelection().focusOffset") == 1
            key("ArrowUp", "ArrowUp", 38)
            assert evaluate("getSelection().focusOffset") == 0
            call("Input.insertText", text="独立")
            key("KeyS", "s", 83, 2)
            complete = saved.replace("\r\n" * 4, "\r\n\r\n独立\r\n\r\n").encode()
            wait_saved(linked, complete)
            print("PASS two blank rows after a quote, Down into the first list item, Up into the first blank row and exact CRLF save.")
            before_table = "#paper .block:has(+ .block table) p"
            header = "#paper thead th:first-child"
            tail = "#paper tbody tr:last-child td:last-child"
            for first, start, last, end, key_name, vk in [
                (tail, 1, "#paper blockquote p", 2, "Backspace", 8),
                (before_table, 1, tail, 1, "Backspace", 8),
                ("#paper blockquote p", 2, tail, 1, "Delete", 46),
            ]:
                drag_text(first, start, last, end)
                key(key_name, key_name, vk)
                assert evaluate("document.querySelector('#paper tbody td:last-child')?.textContent") == "尾字"
                key("KeyS", "s", 83, 2)
                wait_saved(linked, complete)
            drag_text(header, 0, tail, 2)
            key("Backspace", "Backspace", 8)
            assert evaluate("document.querySelectorAll('#paper table').length") == 0
            key("KeyS", "s", 83, 2)
            table = "| 甲 | 乙 |\r\n| --- | --- |\r\n| 新格  | 尾字 |\r\n".encode()
            wait_saved(linked, complete.replace(table, b""))
            key("KeyZ", "z", 90, 2)
            key("KeyS", "s", 83, 2)
            wait_saved(linked, complete)
            print("PASS native mouse selections across part of a table, whole-table deletion, save and byte-exact undo.")
            key("KeyA", "a", 65, 2)
            key("Backspace", "Backspace", 8)
            call("Input.insertText", text="末段")
            for _ in range(5):
                key("Enter", "Enter", 13)
            point = evaluate("""(() => {
                const box = document.querySelector('#paper > :last-child').getBoundingClientRect();
                return {x:box.x + box.width / 2, y:box.bottom + 8};
            })()""")
            for kind in ("mousePressed", "mouseReleased"):
                call("Input.dispatchMouseEvent", type=kind, button="left", clickCount=1, **point)
            key("KeyB", "b", 66, 2)
            key("KeyS", "s", 83, 2)
            blank_tail = "末段" + "\r\n" * 5
            wait_saved(linked, blank_tail.encode())
            key("KeyB", "b", 66, 2)
            call("Input.insertText", text="继续")
            key("KeyB", "b", 66, 2)
            call("Input.insertText", text="输入")
            key("KeyS", "s", 83, 2)
            wait_saved(linked, (blank_tail + "**继续**输入").encode())
            print("PASS five trailing blank lines, a click below the document, unused Ctrl+B and subsequent styled input.")
            # Let CDP reply before the host closes this WebView and its socket.
            evaluate("setTimeout(() => window.chrome.webview.postMessage({type:'requestCommand',id:'exit'}), 50)")
    finally:
        if win32event.WaitForSingleObject(owner, 2000) == win32con.WAIT_TIMEOUT:
            children = psutil.Process(pid).children(recursive=True)
            win32process.TerminateProcess(owner, 1)
            for child in children:
                try:
                    child.terminate()
                except psutil.NoSuchProcess:
                    pass
        owner.Close()
        desktop.CloseDesktop()


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="markdowneditor-inline-", ignore_cleanup_errors=True) as name:
        exercise(Path(sys.argv[1]).resolve(), Path(name))
