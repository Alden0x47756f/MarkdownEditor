"""Measure sidebar transitions and verify editor selection in the Windows build."""
import ctypes
import json
from pathlib import Path
import sys
import tempfile
import time

import win32api
import win32con
import win32gui
from pywinauto import Desktop

from appearance_window import editor, webpage
from large_window import child, wait_for, wait_saved


def sample_motion(width, trigger, start, end):
    assert width() == start
    began = time.perf_counter()
    trigger()
    sizes = [start]
    while time.perf_counter() - began < 1.5:
        current = width()
        if current != sizes[-1]:
            sizes.append(current)
        if current == end:
            break
        time.sleep(.004)
    elapsed = time.perf_counter() - began
    assert len(sizes) >= 6 and sizes[-1] == end, sizes
    assert sizes == sorted(sizes, reverse=start > end), sizes
    # Allow a few Windows timer ticks and UI-thread scheduling jitter.
    assert .145 <= elapsed <= .37, (round(elapsed, 3), sizes)
    return elapsed, len(sizes) - 2


def sidebar_geometry(root, surface):
    workspace = surface
    while win32gui.GetParent(workspace) != root:
        workspace = win32gui.GetParent(workspace)
        assert workspace
    def find_rail():
        rail = child(workspace, "listbox")
        while rail and win32gui.GetParent(rail) != workspace:
            rail = win32gui.GetParent(rail)
        return rail
    rail = find_rail()
    divider = None
    if rail:
        children = []
        win32gui.EnumChildWindows(rail, lambda h, _: children.append(h), None)
        divider = next(h for h in children if win32gui.GetParent(h) == rail and
                       win32gui.GetWindowRect(h)[2] - win32gui.GetWindowRect(h)[0] <= 10)
    right = win32gui.GetWindowRect(surface)[2]
    def width():
        nonlocal rail
        if not rail:
            rail = find_rail()  # WinForms creates hidden children on the first expansion.
        assert win32gui.GetWindowRect(surface)[2] == right, "scroll surface moved horizontally"
        if not rail or not win32gui.IsWindowVisible(rail):
            return 0
        return max(0, win32gui.GetWindowRect(rail)[2] - win32gui.GetWindowRect(workspace)[0])
    return divider, width


def key(js, code, char, modifiers):
    vk = 0xBF if code == "Slash" else ord(code[-1])
    args = dict(code=code, key=char, windowsVirtualKeyCode=vk, modifiers=modifiers)
    for kind in ("rawKeyDown", "keyUp"):
        js.cdp("Input.dispatchKeyEvent", type=kind, **args)

def footer_toggle(root):
    footer = Desktop(backend="uia").window(handle=root).child_window(control_type="StatusBar")
    button = footer.child_window(title="切换侧边栏").wrapper_object()
    bounds = button.rectangle()
    point = ((bounds.left + bounds.right) // 2, (bounds.top + bounds.bottom) // 2)
    hwnd = footer.wrapper_object().handle
    xy = win32api.MAKELONG(*win32gui.ScreenToClient(hwnd, point))
    def toggle():
        win32gui.PostMessage(hwnd, win32con.WM_LBUTTONDOWN, win32con.MK_LBUTTON, xy)
        win32gui.PostMessage(hwnd, win32con.WM_LBUTTONUP, 0, xy)
    return toggle


def check(exe, scratch):
    doc = scratch / "侧栏.md"
    original = "# 部门计划\r\n\r\n会议议题继续" + "\r\n\r\n后续段落" * 60
    doc.write_bytes(original.encode())
    profile = scratch / "profile"
    profile.mkdir()
    (profile / "settings.json").write_text(json.dumps({"Sidebar": True}), encoding="utf-8")
    with editor(exe, doc, profile) as (root, _, port), webpage(port) as js:
        wait_for(lambda: js("document.querySelector('#paper p')?.textContent") == "会议议题继续")
        listing = child(root, "listbox")
        splitter, width = sidebar_geometry(root, child(root, "chrome_widgetwin_0"))
        # Resize using the actual splitter so a reset to the default width fails.
        default = width()
        grip = 1
        for message, flags, offset in [(win32con.WM_LBUTTONDOWN, 1, 0), (win32con.WM_MOUSEMOVE, 1, 61),
                                        (win32con.WM_LBUTTONUP, 0, 61)]:
            win32gui.SendMessage(splitter, message, flags, win32api.MAKELONG(grip + offset, 30))
        expanded = wait_for(lambda: width() if width() > default + 30 else 0)

        def toggle():
            key(js, "KeyL", "L", 2 | 8)

        # Use a caret inside a paragraph. Splitting it on save detects focus and
        # range loss; the existing text on both sides also verifies the offset.
        pt = js("""(() => {
            const range = new Range();
            range.setStart(document.querySelector('#paper p').firstChild, 2); range.collapse(true);
            const box = range.getBoundingClientRect();
            return {x:box.left+.5, y:box.top+box.height/2};
        })()""")
        for kind in ("mousePressed", "mouseReleased"):
            js.cdp("Input.dispatchMouseEvent", type=kind, button="left", clickCount=1, **pt)
        wait_for(lambda: js("document.activeElement.isContentEditable && getSelection().focusOffset === 2"))

        js("""window.trackPaper = []; window.recordPaper = true; (function frame() {
            const paper = document.querySelector('#paper');
            trackPaper.push([paper.getBoundingClientRect().left, paper.offsetWidth, document.documentElement.clientWidth]);
            if (window.recordPaper) requestAnimationFrame(frame);
        })()""")
        closing = sample_motion(width, toggle, expanded, 0)
        js("window.recordPaper = false")
        points = js("trackPaper")
        assert len(set(round(p[0], 1) for p in points)) >= 4, points
        assert len({p[1] for p in points}) <= 2, points
        assert len({p[2] for p in points}) == 1, "browser viewport changed width"
        wait_for(lambda: not win32gui.IsWindowVisible(listing))
        opening = sample_motion(width, lambda: key(js, "Digit1", "!", 2 | 8), 0, expanded)
        wait_for(lambda: win32gui.IsWindowVisible(listing))
        # Reverse in flight, well away from both endpoints. An interrupted
        # transition may run for less than 200ms to return to its starting width.
        toggle()
        halfway = wait_for(lambda: width() if .28 * expanded < width() < .68 * expanded else 0)
        toggle()
        changes = [halfway]
        deadline = time.perf_counter() + 1
        while time.perf_counter() < deadline:
            value = width()
            if value != changes[-1]:
                changes.append(value)
            if value == expanded:
                break
            time.sleep(.004)
        assert len(changes) >= 4 and changes[-1] == expanded and min(changes) > 0, changes
        assert max(abs(a-b) for a, b in zip(changes, changes[1:])) < expanded/2, changes

        # Exercise the independent footer entry point without moving the system pointer.
        button_toggle = footer_toggle(root)
        sample_motion(width, button_toggle, expanded, 0)
        sample_motion(width, button_toggle, 0, expanded)
        assert js("getSelection().isCollapsed && getSelection().focusOffset === 2")
        js.cdp("Input.insertText", text="记录")
        key(js, "KeyS", "s", 2)
        wait_saved(doc, original.replace("会议", "会议记录").encode())
        key(js, "Slash", "/", 2)
        wait_for(lambda: js("!document.getElementById('source').hidden"))
        js("""window.sourceRights = []; window.recordSource = true; (function frame(){
            const s = document.getElementById('source');
            sourceRights.push([s.getBoundingClientRect().right, s.clientWidth]);
            if (window.recordSource) requestAnimationFrame(frame);
        })()""")
        sample_motion(width, toggle, expanded, 0)
        coords = js("window.recordSource = false; sourceRights")
        assert len(coords) >= 3 and len(set(map(tuple, coords))) == 1, coords
        assert json.loads((profile / "settings.json").read_text(encoding="utf-8-sig"))["Sidebar"] is False
        print(f"PASS close {closing[0]*1000:.0f} ms ({closing[1]} intermediate widths), "
              f"open {opening[0]*1000:.0f} ms ({opening[1]}), reverse in flight, footer, "
              f"outline shortcut, preserved custom width and exact saved caret.", flush=True)
    with editor(exe, doc, profile) as (root, _, port), webpage(port) as js:
        wait_for(lambda: js("document.querySelector('#paper p')?.textContent") == "会议记录议题继续")
        _, width = sidebar_geometry(root, child(root, "chrome_widgetwin_0"))
        assert width() == 0
        js("document.querySelector('#paper p').click()")
        opening = sample_motion(width, lambda: key(js, "Digit1", "!", 2 | 8), 0, default)
        print(f"PASS first expansion from a hidden startup, {opening[0]*1000:.0f} ms "
              f"({opening[1]} intermediate widths).", flush=True)

    (profile / "settings.json").write_text(json.dumps({"Sidebar": True, "LowMemory": True}), encoding="utf-8")
    with editor(exe, doc, profile) as (root, _, _):
        ui = Desktop(backend="uia").window(handle=root)
        scroll = ui.child_window(title="文档滚动位置", control_type="ScrollBar").wrapper_object().handle
        _, width = sidebar_geometry(root, scroll)
        expanded = width()
        toggle = footer_toggle(root)
        sample_motion(width, toggle, expanded, 0)
        sample_motion(width, toggle, 0, expanded)
        print("PASS native low-memory scrollbar stayed pinned through both transitions.", flush=True)


if __name__ == "__main__":
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
    with tempfile.TemporaryDirectory(prefix="mde-sidebar-motion-", ignore_cleanup_errors=True) as folder:
        check(Path(sys.argv[1]).resolve(), Path(folder))
