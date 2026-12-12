"""Exercise Save As, the selection and history in a disposable WebView2 profile."""
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from urllib.parse import quote

from pywinauto import Desktop
import win32con
import win32gui

from appearance_window import editor, webpage
from image_preferences import PNG
from large_window import dialog_button, wait_for, wait_saved, windows


def save_dialog(pid, title, target):
    dialog = wait_for(lambda: next((h for h in windows(pid) if win32gui.IsWindowVisible(h)
                                   and win32gui.GetWindowText(h) == title), 0))
    ui = Desktop(backend="uia").window(handle=dialog)
    field = wait_for(lambda: next((c.handle for c in ui.descendants(control_type="Edit")
                                  if c.element_info.name == "文件名"), 0))
    win32gui.SendMessage(field, win32con.WM_SETTEXT, 0, str(target))
    win32gui.PostMessage(wait_for(lambda: dialog_button(pid, title, "保存")), win32con.BM_CLICK, 0, 0)


def save_as(js, root, pid, target):
    js("chrome.webview.postMessage({type:'requestCommand',id:'saveAs'})")
    save_dialog(pid, "另存为", target)
    wait_for(lambda: target.name in win32gui.GetWindowText(root))


def check_shared_document(exe, folder):
    """After a save conflict the other window still owns its edits and history."""
    folder.mkdir()
    source, copy = folder / "同一文件.md", folder / "冲突另存.md"
    original = "正文\r\n\r\n**尾段**\r\n\r\n"
    source.write_bytes(original.encode())
    expected = [original.replace("正文", "正文" + word) for word in "甲乙"]

    def command(js, name):
        js("chrome.webview.postMessage({type:'requestCommand',id:'" + name + "'})")

    def dirty(instance):
        return win32gui.GetWindowText(instance[0]).startswith("●")

    with (editor(exe, source, folder / "one") as first, editor(exe, source, folder / "two") as second,
          webpage(first[2]) as left, webpage(second[2]) as right):
        windows_open, pages = [first, second], [left, right]
        for instance, js, word in zip(windows_open, pages, "甲乙"):
            wait_for(lambda: js("document.querySelector('#paper strong')?.textContent === '尾段'"))
            command(js, "source")
            wait_for(lambda: js("!document.querySelector('#source').hidden"))
            js("(() => { const s = document.querySelector('#source'); s.focus(); s.setSelectionRange(2, 2) })()")
            js.cdp("Input.insertText", text=word)
            wait_for(lambda: dirty(instance))

        ready = Barrier(2, timeout=5)

        def save(js):
            ready.wait()
            command(js, "save")

        with ThreadPoolExecutor(max_workers=2) as pool:
            list(pool.map(save, pages))
        wait_for(lambda: sum(map(dirty, windows_open)) == 1)
        pending = 0 if dirty(first) else 1
        root, pid, _ = windows_open[pending]
        button = wait_for(lambda: dialog_button(pid, "MarkdownEditor", "确定"))
        win32gui.PostMessage(button, win32con.BM_CLICK, 0, 0)
        wait_for(lambda: not win32gui.IsWindow(button))
        assert source.read_bytes() == expected[1 - pending].encode()
        assert not list(folder.glob(".mde-*.lck")) and not list(folder.glob(".mdeditor-save-*"))
        assert pages[pending]("document.querySelector('#source').value") == expected[pending].replace("\r\n", "\n")
        save_as(pages[pending], root, pid, copy)
        wait_saved(copy, expected[pending].encode())
        assert source.read_bytes() == expected[1 - pending].encode()
        for instance, js in zip(windows_open, pages):
            wait_for(lambda: not dirty(instance))
            command(js, "undo")
            wait_for(lambda: dirty(instance))
            assert js("document.querySelector('#source').value") == original.replace("\r\n", "\n")
            command(js, "redo")
            wait_for(lambda: not dirty(instance))
    print("PASS simultaneous saves, recovery to a separate file and independent undo in two windows.")


def check_references(exe, folder):
    source = folder / "原稿 (A) #%20" / "说明.md"
    target = folder / "新目录%41" / "新副本.md"
    source.parent.mkdir(parents=True)
    target.parent.mkdir()
    name = "插图 (1)#%.png"
    (source.parent / name).write_bytes(PNG)
    (source.parent / "a.png").write_bytes(PNG)
    path = "插图 (1)%23%25.png"
    prefix = "../" + quote(source.parent.name) + "/"

    def document(moved):
        image = prefix + quote(name) if moved else path
        simple = (prefix if moved else "") + "a.png"
        return ("---\ntitle: '![example](a.png)'\r\n---\r\n\r\n"
                "😀 ![图][ref] ![图][ref] ![pic][b]\n\n"
                f"[ref]:\r\n  <{image}> \"题注\"\r\n"
                f"[b]:\n   {simple}\n\n"
                f"> ![内嵌](<{image}> \"引用\")\r\n\r\n"
                f"<img src='{simple}' alt='图'>\r\n\r\n"
                f"![参数]({simple}\\?v=1\\)) ![锚点]({simple}&#35;pic) ![坏图](missing%00.png)\r\n\r\n"
                "[本地文档](file.txt)\n\n"
                "~~~markdown\n![示例](a.png)\n~~~\r\n\r\n"
                "行内示例 `![示例](a.png)` 保留。\r\n").encode("utf-8-sig")

    source.write_bytes(document(False))
    with editor(exe, source, folder / "profile") as (root, pid, port), webpage(port) as js:
        def loaded():
            return js("[...document.querySelectorAll('#paper img')].filter(i=>i.complete && i.naturalWidth===1).length") == 7

        wait_for(loaded)
        # Literal %20 in a folder name must survive conversion to a file URL.
        export = target.with_suffix(".html")
        js("chrome.webview.postMessage({type:'requestCommand',id:'html'})")
        save_dialog(pid, "导出 HTML", export)
        wait_for(lambda: export.exists() and export.stat().st_size)
        html = export.read_text(encoding="utf-8")
        assert f'src="{prefix}a.png"' in html and f'href="{prefix}file.txt"' in html, html
        save_as(js, root, pid, target)
        assert target.read_bytes() == document(True), target.read_bytes()
        assert source.read_bytes() == document(False)
        wait_for(lambda: js("document.querySelector('#paper img')?.dataset.originalSrc") == prefix + quote(name))
        wait_for(loaded)
    print("PASS Save As preserves multiline image references, code, BOM, mixed newlines and local image targets.")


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
        save_as(js, root, pid, target)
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


def check_moved_history(exe, folder):
    source = folder / "original" / "source.md"
    target = folder / "next" / "moved.md"
    source.parent.mkdir(parents=True)
    target.parent.mkdir()
    (source.parent / "a.png").write_bytes(PNG)
    (source.parent / "b.png").write_bytes(PNG)
    original = "![x](a.png)\r\n\r\n`![code](a.png)`\n\n尾"
    source.write_bytes(original.encode())
    with editor(exe, source, folder / "profile") as (root, pid, port), webpage(port) as js:
        def command(name):
            js(f"chrome.webview.postMessage({{type:'requestCommand',id:'{name}'}})")

        def text():
            return js("document.querySelector('#source').value")

        def replace(old, new):
            raw = text()
            at = raw.index(old)
            js("(()=>{const a=document.querySelector('#source');a.focus();"
               f"a.setSelectionRange({at},{at + len(old)})}})()")
            js.cdp("Input.insertText", text=new)
            wait_for(lambda: text() == raw.replace(old, new, 1))

        wait_for(lambda: js("document.querySelector('#paper img')?.naturalWidth===1"))
        command("source")
        wait_for(lambda: js("!document.querySelector('#source').hidden"))
        replace("![code](a.png)", "example")
        replace("![x](a.png)", "deleted")
        replace("尾", "尾 ![y](b.png)")
        command("undo")
        wait_for(lambda: text().endswith("尾"))
        save_as(js, root, pid, target)
        command("redo")
        wait_for(lambda: text().endswith("尾 ![y](../original/b.png)"))
        command("undo")
        wait_for(lambda: text().endswith("尾"))
        command("undo")
        wait_for(lambda: text().startswith("![x](../original/a.png)"))
        command("undo")
        wait_for(lambda: "`![code](a.png)`" in text())
        command("save")
        wait_saved(target, original.replace("a.png", "../original/a.png", 1).encode())
        command("source")
        wait_for(lambda: js("document.querySelector('#paper img')?.dataset.originalSrc === '../original/a.png'"
                            " && document.querySelector('#paper img').naturalWidth === 1"))
        assert source.read_bytes() == original.encode()
    print("PASS Save As keeps restored images reachable in both histories without editing code literals.")


def check_overwrite_prompt(exe, folder):
    folder.mkdir()
    source = folder / "原始.md"
    source.write_text("正文", encoding="utf-8")
    with editor(exe, source, folder / "profile") as (root, pid, port), webpage(port) as js:
        wait_for(lambda: js("document.querySelector('#paper p')?.textContent === '正文'"))
        js("chrome.webview.postMessage({type:'requestCommand',id:'source'})")
        wait_for(lambda: js("!document.querySelector('#source').hidden"))
        js("document.querySelector('#source').setSelectionRange(2,2)")
        js.cdp("Input.insertText", text="新字")
        wait_for(lambda: win32gui.GetWindowText(root).startswith("●"))
        for action, title, ext in (("html", "导出 HTML", ".html"), ("pdf", "导出 PDF", ".pdf"),
                                   ("saveAs", "另存为", ".md")):
            target = folder / ("已存在" + ext)
            target.write_bytes(b"previous")
            for changed in (True, False):
                js(f"chrome.webview.postMessage({{type:'requestCommand',id:'{action}'}})")
                save_dialog(pid, title, target)
                button = wait_for(lambda: dialog_button(pid, "替换文件", "替换"))
                if changed:
                    target.write_bytes(b"updated by another process")
                win32gui.PostMessage(button, win32con.BM_CLICK, 0, 0)
                if changed:
                    ok = wait_for(lambda: dialog_button(pid, "MarkdownEditor", "确定"))
                    win32gui.PostMessage(ok, win32con.BM_CLICK, 0, 0)
                    wait_for(lambda: not win32gui.IsWindow(ok))
                    assert target.read_bytes() == b"updated by another process"
                    assert win32gui.GetWindowText(root).startswith("●")
                else:
                    wait_for(lambda: target.read_bytes() != b"updated by another process")
                    if action == "saveAs":
                        wait_for(lambda: target.name in win32gui.GetWindowText(root))
                        assert target.read_text(encoding="utf-8") == "正文新字"
                    elif action == "html":
                        assert "正文新字" in target.read_text(encoding="utf-8")
                    else:
                        assert target.read_bytes().startswith(b"%PDF-")
        assert source.read_text(encoding="utf-8") == "正文"
    print("PASS Save As, PDF and HTML detect a changed overwrite target and allow a fresh confirmation.")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="markdowneditor-save-as-", ignore_cleanup_errors=True) as tmp:
        check_references(Path(sys.argv[1]).resolve(), Path(tmp) / "references")
        check_moved_history(Path(sys.argv[1]).resolve(), Path(tmp) / "history")
        check_overwrite_prompt(Path(sys.argv[1]).resolve(), Path(tmp) / "conflict")
        check_shared_document(Path(sys.argv[1]).resolve(), Path(tmp) / "shared")
        for images in (False, True):
            check(Path(sys.argv[1]).resolve(), Path(tmp) / str(images), images)
