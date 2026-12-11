"""Exercise the released Windows executable. Requires psutil and pywinauto."""
import argparse
import ctypes
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import threading
import time

import psutil
import win32gui
import win32process
from pywinauto.controls.hwndwrapper import HwndWrapper


def editor_environment(profile, **extra):
    return {**os.environ, "MARKDOWNEDITOR_PROFILE_DIR": str(profile),
            "MARKDOWNEDITOR_DISABLE_SHELL_INTEGRATION": "1", **extra}


def windows(pid):
    found = []
    def visit(hwnd, _):
        if win32process.GetWindowThreadProcessId(hwnd)[1] == pid:
            found.append(hwnd)
    win32gui.EnumWindows(visit, None)
    return found


def child(parent, tag):
    found = []
    win32gui.EnumChildWindows(parent, lambda h, _: found.append(h) if tag in win32gui.GetClassName(h).lower() else None, None)
    return next(iter(found), 0)


def dialog_button(pid, title, caption):
    root = next((h for h in windows(pid) if win32gui.IsWindowVisible(h) and win32gui.GetWindowText(h) == title), 0)
    found = []
    if root:
        def visit(hwnd, _):
            if (".button." in win32gui.GetClassName(hwnd).lower() and win32gui.IsWindowVisible(hwnd)
                    and win32gui.IsWindowEnabled(hwnd) and win32gui.GetWindowText(hwnd) == caption):
                found.append(hwnd)
        win32gui.EnumChildWindows(root, visit, None)
    return next(iter(found), 0)


def read_control(hwnd):
    data = ctypes.create_unicode_buffer(100_000)
    ctypes.windll.user32.SendMessageW(hwnd, 0xD, len(data), ctypes.byref(data))
    return data.value


def wait_for(test, timeout=20):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = test()
        if result:
            return result
        time.sleep(0.012)
    raise TimeoutError(getattr(test, "__name__", "窗口响应"))


def wait_saved(path, expected):
    def matches():
        try:
            return path.read_bytes() == expected
        except PermissionError:
            return False  # Windows may deny a read while the save is committing.
    wait_for(matches)


def memory_tree(root):
    total = 0
    for proc in [root, *root.children(recursive=True)]:
        try:
            total += proc.memory_info().private
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            pass
    return total / 1048576


def create_sample(path, size, single):
    row = ("部门记录 · 本地文档🙂 abcdefghijklmnopqrstuvwxyz" + ("" if single else "\r\n")).encode()
    # Repeat whole UTF-8 sequences and pad the final gap with ASCII.
    head, tail = b"BEGIN_DOCUMENT ", b" END_DOCUMENT"
    n, remainder = divmod(size - len(head) - len(tail), len(row))
    count = max(1, 1048576 // len(row))
    block = row * count
    digest = hashlib.sha256()
    with path.open("wb") as out:
        def put(data):
            out.write(data)
            digest.update(data)
        put(head)
        for _ in range(n // count):
            put(block)
        put(row * (n % count) + b" " * remainder)
        put(tail)
    return digest.hexdigest()


def bench(executable, directory, mib, single):
    path = directory / ("single.md" if single else f"sample-{mib}.md")
    expected = create_sample(path, mib * 1048576, single)
    env = editor_environment(directory / "profile")
    startup = subprocess.STARTUPINFO()
    startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    startup.wShowWindow = 4  # SW_SHOWNOACTIVATE
    start = time.perf_counter()
    proc = subprocess.Popen([executable, path], env=env, startupinfo=startup)
    root = psutil.Process(proc.pid)
    samples = []
    stop = threading.Event()
    def sample():
        while not stop.is_set():
            try:
                samples.append(memory_tree(root))
            except psutil.NoSuchProcess:
                return
            stop.wait(0.05)
    watch = threading.Thread(target=sample)
    watch.start()
    try:
        def find_editor():
            for top in windows(proc.pid):
                edit = child(top, "richedit")
                if edit and read_control(edit).startswith("BEGIN_DOCUMENT"):
                    return top, edit
            return None
        top, edit = wait_for(find_editor)
        first = time.perf_counter() - start
        handle = HwndWrapper(edit)
        start = time.perf_counter()
        handle.send_keystrokes("^{END}")
        wait_for(lambda: read_control(edit).endswith("END_DOCUMENT"))
        jump = time.perf_counter() - start
        # Include several seconds of background outline work in the reading peak.
        time.sleep(4)
        idle = memory_tree(root)
        read_peak = max(samples)
        assert not any("msedgewebview" in p.name().lower() for p in root.children(recursive=True))
        # Replace the native selection at the actual end and save from the UI.
        marker = " 保存验证🙂"
        ctypes.windll.user32.SendMessageW(edit, 0xC2, 1, ctypes.c_wchar_p(marker))
        wait_for(lambda: marker in read_control(edit))
        start = time.perf_counter()
        handle.send_keystrokes("^s")
        wait_for(lambda: path.stat().st_size == mib * 1048576 + len(marker.encode()), timeout=120)
        saved = time.perf_counter() - start
        with path.open("rb") as data:
            digest = hashlib.sha256()
            left = mib * 1048576
            while left:
                section = data.read(min(left, 1048576))
                if not section: raise AssertionError("保存的文件提前结束")
                digest.update(section)
                left -= len(section)
            assert digest.hexdigest() == expected and data.read() == marker.encode()
        return dict(file=path.name, first_seconds=round(first, 3), end_seconds=round(jump, 3),
                    idle_private_MiB=round(idle, 1), reading_peak_private_MiB=round(read_peak, 1),
                    save_seconds=round(saved, 3), all_bytes_verified=True)
    finally:
        stop.set()
        watch.join()
        for hwnd in windows(proc.pid):
            win32gui.PostMessage(hwnd, 0x10, 0, 0)
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            for process in reversed(root.children(recursive=True)):
                process.kill()
            proc.kill()
            proc.wait()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("exe", type=Path)
    parser.add_argument("--scratch", type=Path)
    parser.add_argument("--sizes", default="100,1024,32s")
    parser.add_argument("--json", type=Path)
    args = parser.parse_args()
    results = []
    with tempfile.TemporaryDirectory(dir=args.scratch, prefix="moji-benchmark-") as scratch:
        for size in args.sizes.split(","):
            record = bench(args.exe.resolve(), Path(scratch), int(size.rstrip("s")), size.endswith("s"))
            print(json.dumps(record, ensure_ascii=False), flush=True)
            results.append(record)
    if args.json:
        args.json.write_text(json.dumps(results, ensure_ascii=False, indent=2), encoding="utf-8")
