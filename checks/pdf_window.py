"""Export through the released program's real Save dialog; verify images, links and math."""
import argparse
import contextlib
import ctypes
import functools
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import subprocess
import tempfile
import threading
import pymupdf
import psutil
import win32gui
from pywinauto.controls.hwndwrapper import HwndWrapper

from large_window import dialog_button, editor_environment, wait_for, windows

THEMES = json.loads((Path(__file__).resolve().parents[1] / "web/src/themes.json").read_text(encoding="utf-8"))


def check_theme(doc, theme):
    palette = THEMES[theme]["light"]
    # A font fallback can put punctuation in a separate span in the PDF.
    lines = [line["spans"] for page in doc for block in page.get_text("dict", flags=pymupdf.TEXTFLAGS_TEXT)["blocks"]
             for line in block.get("lines", [])]
    for marker, key in [("BODY-FIRST", "text"), ("BODY-MIDDLE", "text"), ("END-CHECK", "text"),
                        ("TITLE-CHECK", "heading"), ("QUOTE-CHECK", "muted"), ("LINK-CHECK", "link")]:
        # The table of contents also contains the title, as a regular-sized link.
        matches = [line[0] for line in lines if "".join(s["text"] for s in line).startswith(marker)
                   and (key != "heading" or line[0]["size"] > 18)]
        assert matches, marker
        expected = bytes.fromhex(palette[key][1:])
        for span in matches:
            actual = span["color"].to_bytes(3, "big")
            assert all(abs(a - b) <= 1 for a, b in zip(actual, expected)), (theme, marker, actual.hex(), palette[key])
            if key == "text":
                assert abs(span["size"] - 12) < .1, (theme, marker, span["size"])
    print(f"PASS {theme} theme across headings, links, quotes and body text.", flush=True)


class StaticFiles(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def export(executable, directory, port, segmented):
    profile = directory / ("native-profile" if segmented else "rich-profile")
    profile.mkdir()
    theme = "opencode" if segmented else "claude"
    (profile / "settings.json").write_text(json.dumps({"Theme": theme, "NightMode": True, "LowMemory": segmented, "Markdown": {
        "alerts": True, "diagrams": True, "highlight": True, "mathNumbers": "all",
        "codeNumbers": True, "codeWrap": False}}), encoding="utf-8")
    path = directory / ("分段.md" if segmented else "排版.md")
    first = ("# TITLE-CHECK 导出首段\n\n[TOC]\n\nBODY-FIRST\n\n> QUOTE-CHECK\n\n[LINK-CHECK][首链地址]\n\n"
             "![本地图][本地插图]\n\n| TABLE-FIRST | 数量 |\n| --- | --- |\n| 甲 | 3 |\n\n")
    middle = ("## 导出中段\n\nBODY-MIDDLE\n\n[次章外链](https://example.org/second)\n\n"
              f"![网络图](http://127.0.0.1:{port}/remote.png)\n\n| TABLE-SECOND | 数量 |\n| --- | --- |\n| 乙 | 4 |\n\n")
    middle += "$$\n" + "+".join(f"x_{{{i}}}" for i in range(40)) + "+\\text{MATH-END}\n$$\n\n"
    middle += "~~~\n" + "W" * 240 + "\nCODE-UNIQUE\n~~~\n\n"
    # Put a pair of rules at the beginning of a later batch, with a whole
    # invisible batch between chapters. Only the real file header is metadata.
    padding = ("<!-- " + "x" * 65536 + " -->\n\n") * 2 if segmented else ""
    if segmented:
        first = "---\ntitle: HIDDEN-HEADER\n---\n\n" + first
        middle = "---\n\n" + middle + "---\n\n"
    definitions = '\n\n[本地插图]: <本地 图片.png> "图片标题"\n[首链地址]: https://example.org/first\n'
    graphic = "\n\n> [!NOTE]\n> ==CHECK-ALERT==\n\n```mermaid\nflowchart LR\nA[Draft] --> B[Sent]\n```\n\n"
    path.write_text(first + padding + middle + padding + "## 尾章\n\n$$\nx^2+y^2=z^2\n$$" + graphic + "END-CHECK" + definitions, encoding="utf-8")
    proc = subprocess.Popen([executable, path], env=editor_environment(profile))
    try:
        root = wait_for(lambda: next((h for h in windows(proc.pid) if path.name in win32gui.GetWindowText(h)), None))
        HwndWrapper(root).send_keystrokes("^%p")
        win32gui.PostMessage(wait_for(lambda: dialog_button(proc.pid, "导出 PDF", "保存")), 0xF5, 0, 0)
        target = path.with_suffix(".pdf")
        wait_for(lambda: target.is_file() and target.stat().st_size > 500, timeout=70)
        with pymupdf.open(target) as doc:
            text = "\n".join(p.get_text() for p in doc)
            assert all(item in text for item in ["导出首段", "TABLE-FIRST", "TABLE-SECOND", "尾章", "END-CHECK"])
            assert "HIDDEN-HEADER" not in text and "BODY-MIDDLE" in text and "MATH-END" in text
            assert text.count("CODE-UNIQUE") == 1, "line number measurement text leaked into the PDF"
            assert all(p.get_text().strip() for p in doc), "invisible segments must not produce empty pages"
            assert all(item in text for item in ["CHECK-ALERT", "Draft", "Sent"]), text
            assert all(mark not in text for mark in ["[!NOTE]", "==", "flowchart LR"]), text
            assert "尾章" in doc[0].get_text(), "第一页目录缺少最后一段的标题"
            links = {link.get("uri") for p in doc for link in p.get_links()}
            assert {"https://example.org/first", "https://example.org/second"}.issubset(links)
            assert sum(len(p.get_images()) for p in doc) >= 2
            if segmented: assert len(doc) >= 3
            check_theme(doc, theme)
            assert any("备注" in p.get_text() and "CHECK-ALERT" in p.get_text() for p in doc)
            for page in doc:
                assert abs(page.rect.width - 595.28) < 1 and abs(page.rect.height - 841.89) < 1, page.rect
                image = page.get_pixmap()
                for x, y in [(5, 5), (image.width - 6, image.height - 6)]:
                    assert image.pixel(x, y) == (255, 255, 255), (page.number, image.pixel(x, y))
            doc[0].get_pixmap(matrix=pymupdf.Matrix(1.2, 1.2)).save(directory / (path.stem + ".png"))
            print(f"PASS {path.stem}, {len(doc)} white PDF pages in night mode, both images, Unicode text and hyperlink annotations.", flush=True)
    finally:
        children = psutil.Process(proc.pid).children(recursive=True) if proc.poll() is None else []
        for hwnd in windows(proc.pid):
            if "MarkdownEditor" in win32gui.GetWindowText(hwnd):
                win32gui.PostMessage(hwnd, 0x10, 0, 0)
        try: proc.wait(timeout=4)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait()
        psutil.wait_procs(children, timeout=8)


def run(executable, directory):
    with pymupdf.open() as art:
        for filename, center in [("本地 图片.png", 43), ("remote.png", 96)]:
            page = art.new_page(width=140, height=48)
            page.draw_rect(page.rect, fill=(0.22, 0.35, 0.85))
            page.draw_circle((center, 24), 16, color=None, fill=(1, 0.83, 0))
            page.get_pixmap().save(directory / filename)
    server = ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(StaticFiles, directory=directory))
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        for segmented in [False, True]:
            export(executable, directory, server.server_port, segmented)
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("exe", type=Path)
    parser.add_argument("--keep", type=Path)
    args = parser.parse_args()
    if args.keep:
        args.keep.mkdir(parents=True, exist_ok=False)
    with (contextlib.nullcontext(str(args.keep)) if args.keep else tempfile.TemporaryDirectory(prefix="moji-pdf-")) as folder:
        run(args.exe.resolve(), Path(folder).resolve())
