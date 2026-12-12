"""Exercise Save As, the selection and history in a disposable WebView2 profile."""
import sys
import tempfile
from pathlib import Path

from pywinauto import Desktop
import win32con
import win32gui

from appearance_window import editor, webpage
from image_preferences import PNG
from large_window import dialog_button, wait_for, wait_saved, windows


def check(exe, folder, with_image):
    source, target = folder / "初始.md", folder / "新目录" / "副本.md"
    target.parent.mkdir(parents=True)
    (folder / "a.png").write_bytes(PNG)
    prefix = "![本地](a.png)\r\n\r\n" if with_image else ""
    original = (prefix + "甲乙\r\n\r\n后文").encode()
    source.write_bytes(original)
    with editor(exe, source, folder / "profile") as (root, pid, port), webpage(port) as js:
        def command(name):
            js(f"chrome.webview.postMessage({{type:'requestCommand',id:'{name}'}})")

        def caret(text, offset):
            return js("[getSelection().focusNode?.data,getSelection().focusOffset]") == [text, offset]

        def modified():
            return win32gui.GetWindowText(root).startswith("●")

        wait_for(lambda: js("document.querySelector('#paper')?.innerText.includes('甲乙')"))
        js("""(() => {
            const paragraph = () => [...document.querySelectorAll('#paper p')].find(p => p.textContent === '甲乙');
            const rect = paragraph().getBoundingClientRect();
            paragraph().dispatchEvent(new MouseEvent('click', {
                clientX:rect.left + 5, clientY:rect.top + 8, bubbles:true
            }));
            getSelection().collapse(paragraph().firstChild, 1);
        })()""")
        js.cdp("Input.insertText", text="编辑")
        wait_for(lambda: caret("甲编辑乙", 3))
        wait_for(modified)
        if with_image:
            # An external rename + replacement makes Save fail. Its snapshot
            # must never become the clean revision, even after undo/redo.
            source.rename(folder / "original.md")
            source.write_bytes(b"external edit")
            command("save")
            notice = wait_for(lambda: dialog_button(pid, "MarkdownEditor", "确定"))
            win32gui.PostMessage(notice, win32con.BM_CLICK, 0, 0)
            wait_for(lambda: not win32gui.IsWindow(notice))
            assert modified() and source.read_bytes() == b"external edit"
            command("undo")
            wait_for(lambda: caret("甲乙", 1) and not modified())
            command("redo")
            wait_for(lambda: caret("甲编辑乙", 3) and modified())
        command("saveAs")
        dialog = wait_for(lambda: next((h for h in windows(pid) if win32gui.IsWindowVisible(h)
                                       and win32gui.GetWindowText(h) == "另存为"), 0))
        ui = Desktop(backend="uia").window(handle=dialog)
        field = wait_for(lambda: next((c.handle for c in ui.descendants(control_type="Edit")
                                      if c.element_info.name == "文件名"), 0))
        win32gui.SendMessage(field, win32con.WM_SETTEXT, 0, str(target))
        win32gui.PostMessage(wait_for(lambda: dialog_button(pid, "另存为", "保存")), win32con.BM_CLICK, 0, 0)
        wait_for(lambda: target.name in win32gui.GetWindowText(root))
        adjusted = prefix.replace("a.png", "../a.png")
        assert target.read_bytes() == (adjusted + "甲编辑乙\r\n\r\n后文").encode()
        if with_image:
            wait_for(lambda: js("document.querySelector('#paper img')?.dataset.originalSrc") == "../a.png")
        wait_for(lambda: caret("甲编辑乙", 3))
        assert not modified()
        command("undo")
        wait_for(lambda: caret("甲乙", 1))
        wait_for(modified)
        command("redo")
        wait_for(lambda: caret("甲编辑乙", 3) and not modified())
        command("undo")
        wait_for(lambda: caret("甲乙", 1) and modified())
        command("save")
        wait_saved(target, (adjusted + "甲乙\r\n\r\n后文").encode())
        command("redo")
        wait_for(lambda: caret("甲编辑乙", 3))
        command("save")
        wait_saved(target, (adjusted + "甲编辑乙\r\n\r\n后文").encode())
        if with_image:
            assert source.read_bytes() == b"external edit"
            assert (folder / "original.md").read_bytes() == original
        else:
            assert source.read_bytes() == original
    print("PASS Save As keeps the caret, undo, redo and original bytes, with image:", with_image)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="markdowneditor-save-as-", ignore_cleanup_errors=True) as tmp:
        for images in (False, True):
            check(Path(sys.argv[1]).resolve(), Path(tmp) / str(images), images)
