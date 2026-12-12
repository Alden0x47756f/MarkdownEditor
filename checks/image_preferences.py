"""Verify actual clipboard/drop image insertion using a private profile and a loopback image host."""
import base64
from contextlib import contextmanager
from email import policy
from email.parser import BytesParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sys
import tempfile
import threading
from urllib.parse import quote
import win32gui

from appearance_window import editor, webpage
from large_window import wait_for


PNG = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNoAAAAggCBd81ytgAAAABJRU5ErkJggg==")


@contextmanager
def host():
    sent = []
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_): pass
        def reply(self, mime, data):
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        def do_GET(self):
            self.reply("image/png", PNG)
        def do_POST(self):
            assert self.path == "/upload"
            if self.headers.get("Transfer-Encoding", "").lower() == "chunked":
                chunks = []
                while True:
                    size = int(self.rfile.readline().split(b";")[0].strip(), 16)
                    if not size: break
                    chunks.append(self.rfile.read(size))
                    assert self.rfile.readline() == b"\r\n"
                body = b"".join(chunks)
            else:
                body = self.rfile.read(int(self.headers["Content-Length"]))
            form = BytesParser(policy=policy.default).parsebytes(
                b"Content-Type: " + self.headers["Content-Type"].encode() + b"\r\n\r\n" + body)
            part, = form.iter_parts()
            assert part.get_param("name", header="Content-Disposition") == "file"
            sent.append(part.get_payload(decode=True))
            self.reply("application/json", json.dumps({"url": f"{origin}/result{len(sent)}.png"}).encode())
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    origin = f"http://127.0.0.1:{server.server_port}"
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try: yield origin, sent
    finally: server.shutdown(); server.server_close()


@contextmanager
def session(exe, directory, settings, initial=""):
    directory.mkdir()
    doc = directory / "设计.md"
    doc.write_text(initial, encoding="utf-8")
    profile = directory / "profile"
    profile.mkdir()
    (profile / "settings.json").write_text(json.dumps(settings), encoding="utf-8")
    with editor(exe, doc, profile) as (window, _, port), webpage(port) as js:
        js("window.inserted = []; chrome.webview.addEventListener('message', e => {if(e.data.type==='insertImage') inserted.push(e.data.url)})")
        js.window = window
        yield doc, js


def bitmap(js, name, expected):
    count = js("inserted.length")
    js("""(() => {const dt=new DataTransfer();dt.items.add(new File([Uint8Array.from(atob(%s),c=>c.charCodeAt(0))],
        %s,{type:'image/png'})); document.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}))})()"""
       % (json.dumps(base64.b64encode(PNG).decode()), json.dumps(name)))
    wait_for(lambda: js("inserted.length") == count + 1)
    assert js("inserted.at(-1)") == expected, js("inserted.at(-1)")


def remote(js, url, expected):
    count = js("inserted.length")
    js("""(() => {const dt=new DataTransfer();dt.setData('text/uri-list',%s);
        window.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,cancelable:true}))})()""" % json.dumps(url))
    wait_for(lambda: js("inserted.length") == count + 1)
    assert js("inserted.at(-1)") == expected, js("inserted.at(-1)")


def save(doc, js, expected):
    wait_for(lambda: win32gui.GetWindowText(js.window).startswith("●"))
    js("chrome.webview.postMessage({type:'requestCommand',id:'save'})")
    wait_for(lambda: not win32gui.GetWindowText(js.window).startswith("●"))
    actual = doc.read_text(encoding="utf-8-sig")
    assert expected in actual, (expected, actual)


def rendered(js, count):
    js("chrome.webview.postMessage({type:'requestCommand',id:'source'})")
    wait_for(lambda: js("document.querySelector('#source').offsetHeight > 0"))
    js("chrome.webview.postMessage({type:'requestCommand',id:'source'})")
    wait_for(lambda: js("Array.from(document.querySelectorAll('#paper img')).filter(i=>i.complete && i.naturalWidth===1).length") == count)


def run(exe, root):
    with host() as (origin, sent):
        with session(exe, root / "named", {"ImageAction":"named", "DotImagePaths":True}) as (doc, js):
            bitmap(js, "图 (1)%20.png", "<./设计.assets/图 (1)%2520.png>")
            bitmap(js, "图 (1)%20.png", "<./设计.assets/图 (1)%2520-1.png>")
            bitmap(js, "图&copy;.png", "./设计.assets/图&amp;copy;.png")
            remote(js, origin + "/ref.png", origin + "/ref.png")
            url = origin + "/A%20B&copy;.png?x=%23&y=%25"
            remote(js, url, url.replace("&copy;", "&amp;copy;"))
            save(doc, js, "![](" + origin + "/ref.png)")
            rendered(js, 5)
            assert js("[...document.querySelectorAll('#paper img')].at(-1)?.dataset.originalSrc") == url
            assert (doc.parent / "设计.assets/图 (1)%20.png").read_bytes() == PNG
            assert (doc.parent / "设计.assets/图 (1)%20-1.png").read_bytes() == PNG
            assert (doc.parent / "设计.assets/图&copy;.png").read_bytes() == PNG
            assert not (doc.parent / "设计.assets/ref.png").exists()
        with session(exe, root / "legacy", {"ImageFolder":"媒体", "ApplyRemoteImageRule":True,
                                            "RelativeImagePaths":False, "EscapeImageUrls":True}) as (doc, js):
            url = (doc.parent / "媒体/net%20#.png").as_uri()
            remote(js, origin + "/net%2520%23.png", url)
            save(doc, js, "![](" + url + ")")
            rendered(js, 1)
            assert (doc.parent / "媒体/net%20#.png").read_bytes() == PNG
        yaml = "---\nmarkdowneditor-image-action: upload\n---\n\n"
        with session(exe, root / "yaml", {"ImageAction":"assets", "AllowYamlImageUpload":True,
                "ApplyRemoteImageRule":True, "ImageUploadEndpoint":origin + "/upload"}, yaml) as (doc, js):
            # Put the insertion point after the metadata block.
            js("chrome.webview.postMessage({type:'requestCommand',id:'source'})")
            wait_for(lambda: js("document.querySelector('#source').offsetHeight > 0"))
            js("let field=document.querySelector('#source');field.focus();field.setSelectionRange(field.value.length,field.value.length)")
            bitmap(js, "上传.png", origin + "/result1.png")
            remote(js, origin + "/net.png", origin + "/result2.png")
            save(doc, js, "![](" + origin + "/result2.png)")
            assert sent == [PNG, PNG]
            assert not (doc.parent / "assets").exists()
        with session(exe, root / "yaml-off", {"ImageAction":"assets", "EscapeImageUrls":True,
                "ImageUploadEndpoint":origin + "/upload"}, yaml) as (doc, js):
            encoded = "assets/" + quote("本地图.png")
            bitmap(js, "本地图.png", encoded)
            save(doc, js, "![](" + encoded + ")")
            assert sent == [PNG, PNG]
            assert (doc.parent / "assets/本地图.png").read_bytes() == PNG
    print("PASS real clipboard and drop insertion, file collisions, URL syntax, migrated custom path, remote opt-in, local/remote multipart and YAML opt-in.")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="markdowneditor-images-", ignore_cleanup_errors=True) as temp:
        run(Path(sys.argv[1]).resolve(), Path(temp).resolve())
