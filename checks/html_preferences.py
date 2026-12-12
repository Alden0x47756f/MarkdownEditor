"""Exercise the three portable formula formats through the native HTML export menu."""
import ctypes
from html.parser import HTMLParser
import json
from pathlib import Path
import sys
import tempfile
from urllib.parse import unquote, urlparse
from urllib.request import url2pathname

import win32gui

from appearance_window import choose, editor
from image_preferences import PNG
from large_window import dialog_button, wait_for


class Article(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags = []
        self.text = []

    def handle_starttag(self, tag, attrs):
        self.tags.append((tag, dict(attrs)))

    def handle_data(self, text):
        self.text.append(text)


def check(exe, scratch, fmt, segmented):
    directory = scratch / fmt
    directory.mkdir()
    profile = directory / "profile"
    profile.mkdir()
    (profile / "settings.json").write_text(json.dumps({"LowMemory": segmented, "Markdown": {
        "mathClipboard": fmt, "inlineMath": True}}), encoding="utf-8")
    picture = directory / "本地 图.png"
    picture.write_bytes(PNG)
    doc = directory / "公式测试.md"
    # An opening thematic break without a YAML terminator must not swallow
    # all the following headings or force the document into literal code.
    padding = ("<!-- " + "a" * 350 + " -->\n\n") * 600 if segmented else ""
    doc.write_text("---\n\n# START-CHECK\n\n$x^2$\n\n[外链](https://example.org/guide)\n\n" + padding
                   + "![图](<本地 图.png>)\n\n## END-CHECK\n", encoding="utf-8")
    with editor(exe, doc, profile) as (root, pid, _):
        choose(root, pid, "文件", "导出无格式 HTML…")
        win32gui.PostMessage(wait_for(lambda: dialog_button(pid, "导出 HTML", "保存")), 0xF5, 0, 0)
        target = doc.with_suffix(".html")
        wait_for(lambda: target.exists() and target.stat().st_size, timeout=60)
        article = Article()
        article.feed(target.read_text(encoding="utf-8-sig"))
        tags = [tag for tag, _ in article.tags]
        assert "START-CHECK" in article.text and "END-CHECK" in article.text
        assert tags.count("hr") == 1 and "h1" in tags and "h2" in tags and "pre" not in tags
        assert "script" not in tags and not any(a.get("rel") == "stylesheet" for tag, a in article.tags)
        assert any(a.get("href") == "https://example.org/guide" for tag, a in article.tags if tag == "a")
        src = next(a["src"] for tag, a in article.tags if tag == "img" and a.get("alt") == "图")
        parts = urlparse(src)
        if parts.scheme == "file":
            assert Path(url2pathname(parts.path)).resolve() == picture.resolve()
        elif not src.startswith("data:image/"):
            assert (target.parent / unquote(src)).resolve() == picture.resolve(), src
        if fmt == "svg":
            assert "svg" in tags and "path" in tags
        elif fmt == "mathml":
            assert "math" in tags and "svg" not in tags
        else:
            assert "$x^2$" in "".join(article.text) and "math" not in tags and "svg" not in tags
    print(f"PASS {fmt} HTML, {'segmented' if segmented else 'normal'} document, local image and link.", flush=True)


if __name__ == "__main__":
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
    with tempfile.TemporaryDirectory(prefix="markdowneditor-html-", ignore_cleanup_errors=True) as tmp:
        for option in ("svg", "mathml", "tex"):
            check(Path(sys.argv[1]).resolve(), Path(tmp), option, option == "tex")
