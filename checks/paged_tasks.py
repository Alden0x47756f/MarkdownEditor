"""Edit a task and a table in the paged preview and verify saved bytes and undo."""
import ctypes
import json
from pathlib import Path
import sys
import tempfile
import time

import win32con
import win32gui

from appearance_window import choose, editor, webpage
from large_window import child, read_control, wait_for, windows


def check(executable, directory):
    path = directory / "跨页任务.md"
    original = "前一页🙂\r\n" * 160 + "## 下一页🙂\r\n\n- [ ] 需要核对的任务\r\n- [X] 已经完成\n"
    original += "\n| 部门 | 项目 |\r\n| --- | ---: |\n| 甲 | a\\|b |\r\n\n尾部🙂"
    def file_bytes(value):
        return value.encode("utf-8-sig")
    path.write_bytes(file_bytes(original))
    profile = directory / "profile"
    profile.mkdir()
    (profile / "settings.json").write_text(json.dumps({"LowMemory": True}), encoding="utf-8")
    with editor(executable, path, profile) as (main, pid, port):
        def save(expected):
            wait_for(lambda: win32gui.GetWindowText(main).startswith("●"))
            choose(main, pid, "文件", "保存")
            # Wait for atomic replacement to finish before opening the target.
            wait_for(lambda: not win32gui.GetWindowText(main).startswith("●"))
            assert path.read_bytes() == file_bytes(expected)

        source = wait_for(lambda: child(main, "richedit"))
        wait_for(lambda: read_control(source).startswith("前一页"))
        for _ in range(200):
            win32gui.SendMessage(source, win32con.WM_MOUSEWHEEL, (-120 & 0xffff) << 16, 0)
            time.sleep(0.025)
            if "需要核对的任务" in read_control(source): break
        wait_for(lambda: "需要核对的任务" in read_control(source))
        choose(main, pid, "视图", "源代码模式")
        with webpage(port) as js:
            wait_for(lambda: js("document.querySelectorAll('#paper .check').length") == 2)
            js("document.querySelector('#paper .check').click()")
            wait_for(lambda: "- [x]" in read_control(source))
            save(original.replace("- [ ]", "- [x]"))
            choose(main, pid, "编辑", "撤销")
            wait_for(lambda: js("document.querySelectorAll('#paper .check').length") == 2 and "- [ ]" in read_control(source))
            save(original)
            # Use the same toolbar the user sees. The native host validates the
            # original table and records a single undo entry in byte offsets.
            js("document.querySelector('#paper td').dispatchEvent(new PointerEvent('pointerover',{bubbles:true}))")
            js("document.querySelector('.table-tools [data-action=center]').click()")
            wait_for(lambda: js("document.querySelector('#paper th')?.style.textAlign") == "center")
            save(original.replace("| --- | ---: |", "| :---: | ---: |"))
            choose(main, pid, "编辑", "撤销")
            wait_for(lambda: js("document.querySelector('#paper th')?.style.textAlign") == "")
            js("document.querySelector('#paper td').dispatchEvent(new PointerEvent('pointerover',{bubbles:true}))")
            js("document.querySelector('.table-tools [data-action=resize]').click()")
            dialog = wait_for(lambda: next((h for h in windows(pid)
                if win32gui.GetWindowText(h) == "调整表格大小" and win32gui.IsWindowVisible(h)), None))
            children = []
            win32gui.EnumChildWindows(dialog, lambda h, _: children.append(h), None)
            inputs = sorted((h for h in children if ".edit." in win32gui.GetClassName(h).lower()),
                            key=lambda h: win32gui.GetWindowRect(h)[0])
            assert [read_control(h) for h in inputs] == ["2", "2"]
            win32gui.SendMessage(inputs[1], win32con.WM_SETTEXT, 0, "3")
            confirm = next(h for h in children if win32gui.GetWindowText(h) == "确定")
            win32gui.SendMessage(confirm, win32con.BM_CLICK, 0, 0)
            wait_for(lambda: js("document.querySelector('#paper table')?.rows.length") == 3)
            save(original.replace("\r\n\n尾部🙂", "\r\n|  |  |\r\n\n尾部🙂"))
            choose(main, pid, "编辑", "撤销")
            save(original)
        print("PASS paged task and table operations, undo, and saved BOM/emoji/mixed line endings.")


if __name__ == "__main__":
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
    with tempfile.TemporaryDirectory(prefix="markdowneditor-page-tasks-", ignore_cleanup_errors=True) as temp:
        check(Path(sys.argv[1]).resolve(), Path(temp))
