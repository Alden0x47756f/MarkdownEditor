"""Check paging, undo/redo and mixed newline preservation through the actual native window."""
import ctypes
from contextlib import contextmanager
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import time

import win32gui
import win32process
from pywinauto.controls.hwndwrapper import HwndWrapper

from large_window import child, editor_environment, read_control, wait_for, windows


def save_from_editor(handle, form):
    # A read handle without FILE_SHARE_DELETE can make Windows reject the
    # atomic rename during save. Read the fixture after the UI signals completion.
    wait_for(lambda: win32gui.GetWindowText(form).startswith("●"))
    handle.send_keystrokes("^s")
    wait_for(lambda: not win32gui.GetWindowText(form).startswith("●"))


@contextmanager
def native_document(executable, content, low_memory=True):
    with tempfile.TemporaryDirectory(prefix="markdowneditor-native-") as directory:
        path = Path(directory) / "原文.md"
        path.write_bytes(content.encode())
        (path.parent / "settings.json").write_text(json.dumps({"LowMemory": low_memory}), encoding="utf-8")
        proc = subprocess.Popen([executable, path], env=editor_environment(directory))
        try:
            def mounted():
                for form in windows(proc.pid):
                    if path.name in win32gui.GetWindowText(form) and (edit := child(form, "richedit")):
                        return form, edit
            form, edit = wait_for(mounted)
            yield path, form, edit, HwndWrapper(edit)
        finally:
            proc.terminate()
            proc.wait(timeout=10)


def check_byte_boundaries(executable):
    special = "甲\0乙\a\u2028\u2029\ufdd0\ufffc\ufffd尾"
    # Positions in the native editor count UTF-16 units and use one unit per EOL.
    for original, start, end, key, expected, undo_caret in [
        (special, 0, 0, "X", "X" + special, 0),
        ("甲🙂🙂乙", 3, 3, "{BACKSPACE}", "甲🙂乙", 3),
        ("a\r\n\nb", 1, 2, "{DELETE}", "a\nb", 2),
        ("A\rB\nC", 2, 3, "{DELETE}", "A\r\n\nC", 3),
        ("A\nB\rC", 4, 4, "{ENTER}", "A\nB\r\r\nC", 4),
        ("A\rB\nC", 3, 3, "{ENTER}", "A\rB\r\n\nC", 3),
    ]:
        with native_document(executable, original) as (path, form, edit, handle):
            if original == special:
                assert read_control(edit).endswith("尾"), "NUL truncated the editor buffer"
            win32gui.SendMessage(edit, 0xb1, start, end)
            handle.send_keystrokes(key)
            for command, target in [("", expected), ("^z", original), ("^y", expected)]:
                if command:
                    handle.send_keystrokes(command)
                save_from_editor(handle, form)
                actual = path.read_bytes().decode()
                assert actual == target, (original, command, target, actual)
                if command == "^z":
                    pos = win32gui.SendMessage(edit, 0xb0, 0, 0)
                    assert (pos & 0xffff, pos >> 16) == (undo_caret, undo_caret), (original, pos)
    print("PASS native Unicode, repeated characters and mixed EOL edits survive save, undo and redo.")


def check_wide_boundaries(executable):
    original = "A\r" + "abc🙂\n" * 11000 + "qqq\nC"
    with native_document(executable, original) as (path, form, edit, handle):
        for key, expected in [("{DELETE}", b"A\r\n\nC"), ("{ENTER}", b"A\r\r\n\nC")]:
            win32gui.SendMessage(edit, 0xb1, 2, 2)
            for shortcut in ("^+{END}", "+{LEFT}", "+{LEFT}", key):
                handle.send_keystrokes(shortcut)
            save_from_editor(handle, form)
            assert path.read_bytes() == expected, (key, path.read_bytes()[:15])
            handle.send_keystrokes("^z")
            save_from_editor(handle, form)
            assert path.read_bytes() == original.encode()
            handle.send_keystrokes("^{HOME}")
            wait_for(lambda: read_control(edit).startswith("A"))
    print("PASS archived selections preserve both adjacent line breaks and undo boundaries.")


def check_format_boundaries(executable):
    mixed = "甲🙂\n乙\r\n丙\r丁"
    with native_document(executable, mixed) as (path, form, edit, handle):
        for key, end, expected in [
            ("^+q", 4, "> 甲🙂\n乙\r\n丙\r丁"),
            ("^2", 8, "## 甲🙂\n## 乙\r\n## 丙\r丁"),
            ("^+]", 8, "- 甲🙂\n- 乙\r\n- 丙\r丁"),
            ("^+x", 8, "- [ ] 甲🙂\n- [ ] 乙\r\n- [ ] 丙\r丁"),
            ("^+k", 9, "\n~~~\n" + mixed + "\n~~~\n"),
            ("^b", 9, "**" + mixed + "**"),
        ]:
            win32gui.SendMessage(edit, 0xb1, 0, end)
            handle.send_keystrokes(key)
            save_from_editor(handle, form)
            assert path.read_bytes() == expected.encode(), (key, path.read_bytes())
            handle.send_keystrokes("^z")
            save_from_editor(handle, form)
            assert path.read_bytes() == mixed.encode()
    items = "1. first\n2. second\r\n3. third\r4. last"
    with native_document(executable, items) as (path, form, edit, handle):
        win32gui.SendMessage(edit, 0xb1, 8, 8)
        handle.send_keystrokes("{ENTER}")
        save_from_editor(handle, form)
        assert path.read_bytes() == b"1. first\n2. \n3. second\r\n4. third\r5. last"
    with native_document(executable, " 甲🙂 ") as (_, _, edit, handle):
        for shortcut, expected in [("^b", " **甲🙂** "), ("^i", " *甲🙂* "), ("^u", " <u>甲🙂</u> ")]:
            win32gui.SendMessage(edit, 0xb1, 0, 5)
            handle.send_keystrokes(shortcut)
            wait_for(lambda: read_control(edit) == expected)
            handle.send_keystrokes(shortcut)
            wait_for(lambda: read_control(edit) == " 甲🙂 ")
    with native_document(executable, "`word`") as (_, _, edit, handle):
        win32gui.SendMessage(edit, 0xb1, 0, 6)
        handle.send_keystrokes("^+`")
        wait_for(lambda: read_control(edit) == "`` `word` ``")
        handle.send_keystrokes("^+`")
        wait_for(lambda: read_control(edit) == "`word`")
    print("PASS native formatting respects exclusive selection ends and keeps original line separators.")


def check_clipped_fence(executable):
    code = "~~~js\n" + "x=1;\n" * 240 + "- command\n- second\n~~~\n\n- list"
    with native_document(executable, code) as (path, form, edit, handle):
        for word, suffix in [("command", "\n"), ("list", "\n- ")]:
            handle.send_keystrokes("^{END}")
            wait_for(lambda: read_control(edit).endswith("- list"))
            text = read_control(edit).replace("\r\n", "\n").replace("\r", "\n")
            assert "~~~js" not in text
            pos = text.index(word) + len(word)
            win32gui.SendMessage(edit, 0xb1, pos, pos)
            handle.send_keystrokes("{ENTER}")
            save_from_editor(handle, form)
            code = code.replace(word, word + suffix)
            assert path.read_bytes() == code.encode(), (word, path.read_bytes()[-80:])
    print("PASS list editing respects a code block opened before the native window.")


def check_document_end(executable):
    for low_memory, text in [
        (True, "第一段\r\n**末段**\r\n\r\n"),
        (False, "行🙂\r\n" * 40000 + "**末段**"),
        (False, "长行" * 66000 + "🙂**末段**"),
    ]:
        with native_document(executable, text, low_memory) as (path, form, edit, handle):
            def at_bottom():
                wait_for(lambda: "**末段**" in read_control(edit), timeout=4)
                raw = read_control(edit).replace("\r\n", "\n")
                assert raw.endswith("**末段**" + ("\n\n" if low_memory else "")), raw[-30:]
                caret = len(raw.encode("utf-16-le")) // 2
                wait_for(lambda: win32gui.SendMessage(edit, 0xb0, 0, 0) == (caret | (caret << 16)), timeout=4)
                # Ctrl+End and a resize must leave the same context above the
                # caret as a normal scroll to the bottom, even on wrapped lines.
                first = win32gui.SendMessage(edit, 0xce, 0, 0)
                win32gui.SendMessage(edit, 0x115, 7, 0)  # SB_BOTTOM
                bottom = win32gui.SendMessage(edit, 0xce, 0, 0)
                assert first == bottom, (first, bottom)

            def jump_to_end():
                # Let the wrapped paragraph finish repainting before pywinauto
                # presses and releases the next chord's modifier.
                wait_for(lambda: read_control(edit).startswith(text[:2]))
                time.sleep(0.12)
                handle.send_keystrokes("^{END}")
                at_bottom()

            jump_to_end()
            x, y, right, lower = win32gui.GetWindowRect(form)
            width, height = right - x, lower - y
            for w, h in [(width * 2 // 3, height * 2 // 3), (width, height)]:
                win32gui.MoveWindow(form, x, y, w, h, True)
                at_bottom()
            handle.send_keystrokes("^{HOME}")
            wait_for(lambda: win32gui.SendMessage(edit, 0xb0, 0, 0) == 0, timeout=4)
            assert win32gui.SendMessage(edit, 0xce, 0, 0) == 0
            jump_to_end()
            handle.send_keystrokes("{ENTER 4}")
            wait_for(lambda: read_control(edit).replace("\r\n", "\n").endswith("\n" * 4), timeout=4)
            if low_memory:
                width, height = win32gui.GetClientRect(edit)[2:]
                for x, y in [(3, 4), (width // 2, height - 5)]:
                    win32gui.SendMessage(edit, 0x201, 1, x | (y << 16))
                    win32gui.SendMessage(edit, 0x202, 0, x | (y << 16))
                end = len(text.replace("\r\n", "\n")) + 4
                assert win32gui.SendMessage(edit, 0xb0, 0, 0) == (end | (end << 16))
            save_from_editor(handle, form)
            assert path.read_bytes() == (text + "\r\n" * 4).encode()
    print("PASS Ctrl+End retains visible context and trailing blank lines across resizing, wrapping and Ctrl+Home.")


def check_focus_scroll(executable):
    with native_document(executable, "正文🙂\r\n" * 400) as (_, form, edit, handle):
        win32gui.SendMessage(edit, 0xb1, 2, 2)
        win32gui.SendMessage(edit, 0xb6, 0, 65)  # EM_LINESCROLL without moving the caret
        top = win32gui.SendMessage(edit, 0xce, 0, 0)
        assert top > 0
        handle.send_keystrokes("^p")
        _, pid = win32process.GetWindowThreadProcessId(form)
        picker = wait_for(lambda: next((h for h in windows(pid) if win32gui.GetWindowText(h) == "快速打开"), None))
        HwndWrapper(child(picker, ".edit.")).send_keystrokes("{ESC}")
        wait_for(lambda: not win32gui.IsWindow(picker))
        time.sleep(0.15)  # IME position requests arrive after WM_SETFOCUS.
        assert win32gui.SendMessage(edit, 0xce, 0, 0) == top
        assert win32gui.SendMessage(edit, 0xb0, 0, 0) == (2 << 16) | 2
    print("PASS restoring focus keeps the viewport and offscreen caret independent.")


def check_save_point(executable):
    with tempfile.TemporaryDirectory(prefix="markdowneditor-history-") as directory:
        path = Path(directory) / "保存位置.md"
        path.write_bytes(b"AB")
        (path.parent / "settings.json").write_text(json.dumps({"LowMemory": True}), encoding="utf-8")
        proc = subprocess.Popen([executable, path], env=editor_environment(directory))
        try:
            def mounted():
                for form in windows(proc.pid):
                    edit = child(form, "richedit")
                    if edit and read_control(edit) == "AB":
                        return form, edit
            form, edit = wait_for(mounted)
            handle = HwndWrapper(edit)

            def verify(text, modified, caret):
                wait_for(lambda: read_control(edit) == text)
                title = win32gui.GetWindowText(form)
                assert title.startswith("●") == modified, (text, title)
                pos = win32gui.SendMessage(edit, 0xb0, 0, 0)  # EM_GETSEL
                assert (pos & 0xffff, pos >> 16) == (caret, caret), (text, pos, caret)

            def insert(text):
                ctypes.windll.user32.SendMessageW(edit, 0xc2, 1, ctypes.c_wchar_p(text))

            win32gui.SendMessage(edit, 0xb1, 1, 1)
            insert("甲🙂")
            verify("A甲🙂B", True, 4)
            handle.send_keystrokes("^z")
            verify("AB", False, 1)
            handle.send_keystrokes("^y")
            verify("A甲🙂B", True, 4)
            save_from_editor(handle, form)
            handle.send_keystrokes("^z")
            verify("AB", True, 1)
            handle.send_keystrokes("^y")
            verify("A甲🙂B", False, 4)
            handle.send_keystrokes("^z")
            verify("AB", True, 1)
            insert("乙")
            verify("A乙B", True, 2)
            handle.send_keystrokes("^y")
            verify("A乙B", True, 2)
            save_from_editor(handle, form)
            assert path.read_bytes() == "A乙B".encode()
            print("PASS native save points, new undo branches and Unicode history carets.")
        finally:
            proc.terminate()
            proc.wait(timeout=10)


def check(executable):
    raw = bytearray(b"\xef\xbb\xbf")
    for i in range(40000):
        raw.extend(f"ROW-{i:05d} 中文🙂".encode())
        raw.extend([b"\r", b"\n", b"\r\n"][i % 3])
    raw.extend(b"TAIL")
    with tempfile.TemporaryDirectory(prefix="moji-native-") as directory:
        path = Path(directory) / "混合换行.md"
        path.write_bytes(raw)
        proc = subprocess.Popen([executable, path], env=editor_environment(directory))
        try:
            def mounted():
                for form in windows(proc.pid):
                    edit = child(form, "richedit")
                    if edit and read_control(edit).startswith("ROW-00000"):
                        return form, edit
                return None
            form, edit = wait_for(mounted)
            handle = HwndWrapper(edit)
            def insert(text):
                ctypes.windll.user32.SendMessageW(edit, 0xC2, 1, ctypes.c_wchar_p(text))
                wait_for(lambda: text in read_control(edit))

            first, middle, last = "首🙂", "中🙂", "尾🙂"
            insert(first)
            raw[3:3] = first.encode()
            # Standard wheel movement spans several internal buffer edges. Each
            # viewport must continue from the last, without moving the caret.
            def top_row():
                # Native wheel animation can slide the window between these
                # messages. Match the relative index to the same text buffer.
                for _ in range(4):
                    visible = read_control(edit)
                    line = win32gui.SendMessage(edit, 0xce, 0, 0)  # EM_GETFIRSTVISIBLELINE
                    if read_control(edit) == visible:
                        return int(visible.splitlines()[line].split("ROW-")[1][:5])
                raise AssertionError("Could not read a stable native buffer")
            previous = top_row()
            for _ in range(360):
                win32gui.SendMessage(edit, 0x20a, (-120 & 0xffff) << 16, 0)
                time.sleep(0.025)  # RichEdit animates wheel movement between messages.
                current = top_row()
                assert previous <= current <= previous + 15, (previous, current)
                previous = current
                if current > 340: break
            assert current > 340, current

            # Move the selection across a former 160-line boundary, replace it
            # and verify that undo/redo preserve the original mixed endings.
            visible = read_control(edit).replace("\r\n", "\n").replace("\r", "\n")
            start_row = int(visible.split("ROW-")[1][:5])
            boundary = next(row for row in range(start_row+1, start_row+300) if row % 160 == 0)
            from_text, to_text = f"ROW-{boundary - 1:05d}", f"ROW-{boundary + 1:05d}"
            left = len(visible[:visible.index(from_text)].encode("utf-16-le")) // 2
            right = len(visible[:visible.index(to_text)].encode("utf-16-le")) // 2
            win32gui.SendMessage(edit, 0xb1, left, right)
            insert(middle)
            lo, hi = raw.index(from_text.encode()), raw.index(to_text.encode())
            raw[lo:hi] = middle.encode()
            handle.send_keystrokes("^{END}")
            wait_for(lambda: read_control(edit).endswith("TAIL"))
            insert(last)
            raw.extend(last.encode())
            handle.send_keystrokes("^{HOME}")
            wait_for(lambda: read_control(edit).startswith(first))
            handle.send_keystrokes("^z")
            wait_for(lambda: last not in read_control(edit) and "TAIL" in read_control(edit))
            handle.send_keystrokes("^y")
            wait_for(lambda: last in read_control(edit))
            save_from_editor(handle, form)
            assert path.read_bytes() == raw
            # Move the *viewport* away from a deliberately parked selection.
            # Formatting still wraps the selected bytes at the document head.
            handle.send_keystrokes("^{HOME}")
            lead = len(first.encode("utf-16-le")) // 2
            win32gui.SendMessage(edit, 0xb1, lead, lead + 9)
            for _ in range(25):
                win32gui.SendMessage(edit, 0x115, 3, 0)  # SB_PAGEDOWN
                time.sleep(0.02)
                if "ROW-00000" not in read_control(edit): break
            assert "ROW-00000" not in read_control(edit)
            handle.send_keystrokes("^b")
            save_from_editor(handle, form)
            assert path.read_bytes() == raw.replace(b"ROW-00000", b"**ROW-00000**", 1)
            handle.send_keystrokes("^z")
            save_from_editor(handle, form)
            assert path.read_bytes() == raw
            # Selecting through several virtual edges must retain the original
            # endpoint even when it has scrolled outside the native buffer.
            handle.send_keystrokes("^{HOME}")
            for _ in range(11):
                handle.send_keystrokes("+{PGDN}")
            handle.send_keystrokes("{DEL}")
            save_from_editor(handle, form)
            remaining = path.read_bytes()[3:]
            assert raw.find(remaining) > raw.index(b"ROW-00200")
            handle.send_keystrokes("^z")
            save_from_editor(handle, form)
            assert path.read_bytes() == raw

            # Select all from the middle of a large document, replace, save and
            # undo across the save operation, including BOM and mixed newlines.
            handle.send_keystrokes("^a")
            handle.send_keystrokes("^b")
            save_from_editor(handle, form)
            assert path.read_bytes() == raw[:3] + b"**" + raw[3:] + b"**"
            handle.send_keystrokes("^z")
            save_from_editor(handle, form)
            assert path.read_bytes() == raw
            handle.send_keystrokes("^a")
            insert("全文替换🙂")
            save_from_editor(handle, form)
            assert path.read_bytes() == "全文替换🙂".encode("utf-8-sig")
            handle.send_keystrokes("^z")
            save_from_editor(handle, form)
            assert path.read_bytes() == raw
            print("PASS native head/middle/tail edits, cross-page undo/redo, BOM and mixed EOL byte equality.")
        finally:
            for hwnd in windows(proc.pid):
                win32gui.PostMessage(hwnd, 0x10, 0, 0)
            try:
                proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


def check_format_insertion(executable):
    with tempfile.TemporaryDirectory(prefix="markdowneditor-format-") as directory:
        path = Path(directory) / "格式测试.md"
        path.write_bytes(b"")
        (Path(directory) / "settings.json").write_text(json.dumps({"LowMemory": True}), encoding="utf-8")
        proc = subprocess.Popen([executable, path], env=editor_environment(directory))
        try:
            def editor_handle():
                for form in windows(proc.pid):
                    if path.name in win32gui.GetWindowText(form):
                        return child(form, "richedit")
                return None
            edit = wait_for(editor_handle)
            handle = HwndWrapper(edit)
            def text():
                return read_control(edit).replace("\r\n", "\n").replace("\r", "\n")
            for keys, expected, value in [
                ("^+k", "\n~~~\n|\n~~~\n", "return 42"),
                ("^+m", "\n$$\n|\n$$\n", "a+b"),
                ("^%m", "$|$", "v"),
                ("^k", "[|]()", "来源"),
                ("^b", "**|**", "部门"),
                ("^t", "| @ |  |  |\n| --- | --- | --- |\n|  |  |  |\n\n", "负责人"),
            ]:
                # A direct selection models the user clearing the previous fixture.
                win32gui.SendMessage(edit, 0xB1, 0, -1)
                ctypes.windll.user32.SendMessageW(edit, 0xC2, 1, ctypes.c_wchar_p(""))
                marker = "@" if keys == "^t" else "|"
                handle.send_keystrokes(keys)
                if keys == "^t":
                    def picker():
                        return wait_for(lambda: next((h for h in windows(proc.pid)
                            if win32gui.GetWindowText(h) == "插入表格" and win32gui.IsWindowVisible(h)), None))
                    def inputs_and_button(dialog, label):
                        children = []
                        win32gui.EnumChildWindows(dialog, lambda h, _: children.append(h), None)
                        inputs = sorted((h for h in children if ".edit." in win32gui.GetClassName(h).lower()),
                                        key=lambda h: win32gui.GetWindowRect(h)[0])
                        button = next(h for h in children if win32gui.GetWindowText(h) == label)
                        return inputs, button
                    dialog = picker()
                    inputs, cancel = inputs_and_button(dialog, "取消")
                    assert [read_control(h) for h in inputs] == ["3", "4"]
                    win32gui.SendMessage(cancel, 0xF5, 0, 0)
                    wait_for(lambda: not win32gui.IsWindowVisible(dialog))
                    assert text() == ""
                    handle.send_keystrokes(keys)
                    inputs, confirm = inputs_and_button(picker(), "确定")
                    win32gui.SendMessage(inputs[1], 0xC, 0, "2")
                    win32gui.SendMessage(confirm, 0xF5, 0, 0)
                wait_for(lambda: text() == expected.replace(marker, ""))
                ctypes.windll.user32.SendMessageW(edit, 0xC2, 1, ctypes.c_wchar_p(value))
                assert text() == expected.replace(marker, value), (keys, text())
            save_from_editor(handle, win32gui.GetAncestor(edit, 2))
            assert path.read_text(encoding="utf-8") == text()
            print("PASS native formatting inserts empty syntax and places the caret in the editable part.")
        finally:
            for hwnd in windows(proc.pid):
                win32gui.PostMessage(hwnd, 0x10, 0, 0)
            try: proc.wait(timeout=2)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


def check_native_lists(executable):
    with tempfile.TemporaryDirectory(prefix="markdowneditor-source-lists-") as directory:
        path = Path(directory) / "源码列表.md"
        path.write_text("列表", encoding="utf-8")
        (Path(directory) / "settings.json").write_text('{"LowMemory":true}', encoding="utf-8")
        proc = subprocess.Popen([executable, path], env=editor_environment(directory))
        try:
            edit = wait_for(lambda: next((c for h in windows(proc.pid) if (c := child(h, "richedit"))), None))
            handle = HwndWrapper(edit)
            def content():
                return read_control(edit).replace("\r\n", "\n").replace("\r", "\n")

            def replace_all(value):
                win32gui.SendMessage(edit, 0xB1, 0, -1)
                ctypes.windll.user32.SendMessageW(edit, 0xC2, 1, ctypes.c_wchar_p(value.replace("\n", "\r")))
                wait_for(lambda: content() == value)

            for initial, suffix in [("- 一项", "- "), ("8. 下一项", "9. "), ("- [x] 完成", "- [ ] ")]:
                replace_all(initial)
                handle.send_keystrokes("{ENTER}")
                wait_for(lambda: content() == initial + "\n" + suffix)
                handle.send_keystrokes("{ENTER}")
                wait_for(lambda: content() == initial + "\n\n")
            for marker in ("- ", "1. ", "- [ ] "):
                replace_all(marker + "正文")
                win32gui.SendMessage(edit, 0xB1, len(marker), len(marker))
                handle.send_keystrokes("{BACKSPACE}")
                wait_for(lambda: content() == "正文")
            replace_all("1. 甲\n2. 乙\n3. 丙")
            win32gui.SendMessage(edit, 0xB1, 8, 8)
            handle.send_keystrokes("{BACKSPACE}")
            wait_for(lambda: content() == "1. 甲\n\n乙\n\n3. 丙")
            for line, caret, expected in [
                    ("# 标题", 2, "\n# 标题"),
                    ("~~~\n# 字面值\n~~~", 6, "~~~\n# \n字面值\n~~~")]:
                replace_all(line)
                win32gui.SendMessage(edit, 0xB1, caret, caret)
                handle.send_keystrokes("{ENTER}")
                wait_for(lambda: content() == expected)
            for key, gap in [("+{ENTER}", "\n"), ("^{ENTER}", "\n\n")]:
                replace_all("1. 甲")
                handle.send_keystrokes(key)
                wait_for(lambda: content() == "1. 甲" + gap + "   ")
                handle.send_keystrokes("B")
                handle.send_keystrokes("{ENTER}")
                wait_for(lambda: content() == "1. 甲" + gap + "   B\n2. ")
            replace_all("- 一级\n- 二级")
            handle.send_keystrokes("{TAB}")
            wait_for(lambda: content() == "- 一级\n  - 二级")
            handle.send_keystrokes("+{TAB}")
            wait_for(lambda: content() == "- 一级\n- 二级")
            replace_all("~~~text\n- literal")
            handle.send_keystrokes("{ENTER}")
            wait_for(lambda: content() == "~~~text\n- literal\n")
            print("PASS native source list continuation, indentation, empty-item exit and literal fenced lines.")
        finally:
            proc.terminate()
            proc.wait(timeout=10)


if __name__ == "__main__":
    binary = Path(sys.argv[1]).resolve()
    check_byte_boundaries(binary)
    check_wide_boundaries(binary)
    check_format_boundaries(binary)
    check_clipped_fence(binary)
    check_document_end(binary)
    check_focus_scroll(binary)
    check_save_point(binary)
    check(binary)
    check_format_insertion(binary)
    check_native_lists(binary)
