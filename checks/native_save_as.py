"""Cross-directory Save As in isolated native editor sessions."""
import ctypes
import sys
import time
from pathlib import Path

import win32gui
import win32process
import win32con
import win32file

from image_preferences import PNG
from large_window import dialog_button, read_control, wait_for
from native_roundtrip import native_document, save_from_editor
from save_as import save_dialog


def save_as(form, handle, target):
    _, pid = win32process.GetWindowThreadProcessId(form)
    handle.send_keystrokes("^+s")
    save_dialog(pid, "另存为", target)
    return pid


def press(pid, title, caption):
    button = wait_for(lambda: dialog_button(pid, title, caption), timeout=8)
    win32gui.PostMessage(button, win32con.BM_CLICK, 0, 0)
    wait_for(lambda: not win32gui.IsWindow(button))


def check_history(exe):
    images = "![一](a.png) ![二](b.png)"
    raw = "\ufeff首段🙂\r\n\r\n" + images + "\n\n末段"
    with native_document(exe, raw) as (path, form, edit, handle):
        target = path.parent / "sub" / "copy.md"
        target.parent.mkdir()
        at = len("首段🙂\n\n".encode("utf-16-le")) // 2
        win32gui.SendMessage(edit, 0xb1, at, at + len(images))
        ctypes.windll.user32.SendMessageW(edit, 0xc2, 1, ctypes.c_wchar_p("替换"))
        wait_for(lambda: "替换" in read_control(edit))
        save_as(form, handle, target)
        wait_for(lambda: target.name in win32gui.GetWindowText(form))
        assert target.read_bytes() == raw.replace(images, "替换").encode()
        handle.send_keystrokes("^z")
        wait_for(lambda: images.replace("](", "](../") in read_control(edit))
        save_from_editor(handle, form)
        assert target.read_bytes() == raw.replace("](", "](../").encode()
        handle.send_keystrokes("^y")
        wait_for(lambda: "替换" in read_control(edit))
        save_from_editor(handle, form)
        assert target.read_bytes() == raw.replace(images, "替换").encode()
    print("PASS undo restores deleted images relative to their original folder.")


def check_oversize(exe):
    large = ("正文" * 128 + "\r\n\r\n") * 11000
    for label, raw in [
        ("example", "\x60![例][x]\x60\n\n" + large + "普通文本\n\n[x]: a.png\n\n\x60![示例](a.png)\x60"),
        ("inline", large + "![图](a.png)"),
        ("reference", "![图][x]\r\n\r\n" + large + "[x]: a.png"),
        ("history", "![图](a.png)\r\n\r\n" + large),
    ]:
        with native_document(exe, raw, low_memory=False) as (path, form, edit, handle):
            target = path.parent / "sub" / "copy.md"
            target.parent.mkdir()
            time.sleep(0.15)
            expected = raw
            if label == "history":
                win32gui.SendMessage(edit, 0xb1, 0, len("![图](a.png)"))
                ctypes.windll.user32.SendMessageW(edit, 0xc2, 1, ctypes.c_wchar_p("已删除"))
                wait_for(lambda: read_control(edit).startswith("已删除"))
                expected = raw.replace("![图](a.png)", "已删除")
            pid = save_as(form, handle, target)
            if label != "example":
                press(pid, "图片路径", "取消")
                assert path.name in win32gui.GetWindowText(form) and not target.exists()
                save_as(form, handle, target)
                press(pid, "图片路径", "保留原文继续")
            wait_for(lambda: target.name in win32gui.GetWindowText(form))
            assert target.read_bytes() == expected.encode() and path.read_bytes() == raw.encode()
    print("PASS oversized documents ask before retaining local paths and leave code examples alone.")


def check_failed_write(exe):
    raw = "开头\r\n![图](a.png) ![图二](b.png)\n\n结尾"
    with native_document(exe, raw) as (path, form, edit, handle):
        target = path.parent / "sub" / "copy.md"
        target.parent.mkdir()
        target.write_bytes(b"existing")
        # Keep the destination readable but deny replacement until the save failed.
        lock = win32file.CreateFile(str(target), win32con.GENERIC_READ, win32con.FILE_SHARE_READ,
                                    None, win32con.OPEN_EXISTING, 0, None)
        try:
            time.sleep(0.12)
            pid = save_as(form, handle, target)
            press(pid, "替换文件", "替换")
            press(pid, "MarkdownEditor", "确定")
        finally:
            lock.Close()
        assert target.read_bytes() == b"existing"
        assert path.name in win32gui.GetWindowText(form)
        handle.send_keystrokes("^{END}")
        time.sleep(0.1)
        handle.send_keystrokes("x")
        save_from_editor(handle, form)
        assert path.read_bytes() == (raw + "x").encode()
    print("PASS failure to replace a locked destination preserves both files and the original editor buffer.")


def check_images(exe, paged):
    def content(prefix):
        return ("\ufeff开头🙂\r\n\r\n"
                f"![图]({prefix}a.png#top) ![引用][pic]\n\n"
                f"[pic]: <{prefix}a.png> \"题注\"\r\r"
                f"<img src='{prefix}a.png' alt='图片'>\n\n"
                "~~~markdown\n![示例](a.png)\n~~~\r\n\r\n"
                + ("正文\r\n" * 40000 if paged else "")
                + f"![尾图]({prefix}a.png)\n\n结尾")

    with native_document(exe, content(""), low_memory=not paged) as (path, form, edit, handle):
        (path.parent / "a.png").write_bytes(PNG)
        target = path.parent / "sub" / "copy.md"
        target.parent.mkdir()
        time.sleep(0.12)
        handle.send_keystrokes("^{END}")
        wait_for(lambda: read_control(edit).endswith("结尾"))
        end = len(read_control(edit).replace("\r\n", "\n").encode("utf-16-le")) // 2
        wait_for(lambda: win32gui.SendMessage(edit, 0xb0, 0, 0) == (end | (end << 16)))
        ctypes.windll.user32.SendMessageW(edit, 0xc2, 1, ctypes.c_wchar_p("新🙂"))
        wait_for(lambda: read_control(edit).endswith("结尾新🙂"))
        save_as(form, handle, target)
        wait_for(lambda: target.name in win32gui.GetWindowText(form))
        expected = content("../")
        assert target.read_bytes() == (expected + "新🙂").encode(), target.read_bytes()[:150]
        assert path.read_bytes() == content("").encode()
        assert "![尾图](../a.png)" in read_control(edit)
        handle.send_keystrokes("^z")
        wait_for(lambda: read_control(edit).endswith("结尾"))
        save_from_editor(handle, form)
        assert target.read_bytes() == expected.encode()
        handle.send_keystrokes("^y")
        wait_for(lambda: read_control(edit).endswith("结尾新🙂"))
        save_from_editor(handle, form)
        assert target.read_bytes() == (expected + "新🙂").encode()
    print("PASS cross-directory images, mixed line endings, undo and redo. Automatic paging:", paged)


if __name__ == "__main__":
    binary = Path(sys.argv[1]).resolve()
    check_images(binary, False)
    check_images(binary, True)
    check_history(binary)
    check_oversize(binary)
    check_failed_write(binary)
