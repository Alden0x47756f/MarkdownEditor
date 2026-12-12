"""Exercise the in-window settings page against an isolated native editor document."""
import ctypes
import json
from math import ceil
from pathlib import Path
from statistics import median
import subprocess
import sys
import tempfile
from time import perf_counter

import win32con
import win32gui
import win32api
from pywinauto.controls.hwndwrapper import HwndWrapper
from pywinauto import Desktop

from large_window import child, editor_environment, wait_for, wait_saved, windows
from appearance_window import choose, click_item, editor, webpage


def visible_children(parent):
    found = []
    win32gui.EnumChildWindows(parent, lambda h, _: found.append(h) if win32gui.IsWindowVisible(h) else None, None)
    return found


def check_category_switching(root, button, profile):
    pages = {"图像": "优先使用相对路径", "Markdown": "自动识别链接", "快捷键": "恢复默认快捷键",
             "外观": "夜间模式", "编辑器": "小文件也使用低内存模式"}
    tabs = {name: button(name) for name in pages}
    controls, first, warm = {}, [], []
    unchanged_since = profile.stat().st_mtime_ns
    for lap in range(9):
        for name, field in pages.items():
            start = perf_counter()
            win32gui.SendMessage(tabs[name], win32con.BM_CLICK, 0, 0)
            # Flush pending paints (including native children) without invalidating
            # the window or measuring the Python window lookup below.
            win32gui.RedrawWindow(root, None, None, win32con.RDW_UPDATENOW | win32con.RDW_ALLCHILDREN)
            (first if lap == 0 else warm).append(1000 * (perf_counter() - start))
            if lap == 0:
                controls[name] = button(field)
                assert controls[name], field
            assert all(bool(win32gui.IsWindowVisible(hwnd)) == (page == name) for page, hwnd in controls.items())
    assert profile.stat().st_mtime_ns == unchanged_since
    print(f"Category switch at {ctypes.windll.user32.GetDpiForWindow(root)} DPI, "
          f"first pass {[round(ms) for ms in first]} ms, "
          f"{len(warm)} warm switches: median {median(warm):.1f} ms, "
          f"P95 {sorted(warm)[ceil(.95 * len(warm)) - 1]:.1f} ms")


def check_appearance_colors(checkbox, choice, palette):
    def colors(handle, points):
        width, height = win32gui.GetClientRect(handle)[2:]
        dc = win32gui.GetDC(handle)
        memory = win32gui.CreateCompatibleDC(dc)
        bitmap = win32gui.CreateCompatibleBitmap(dc, width, height)
        old = win32gui.SelectObject(memory, bitmap)
        try:
            assert ctypes.windll.user32.PrintWindow(handle, memory, 3)
            return {win32gui.GetPixel(memory, x, y) for x, y in points(width, height)}
        finally:
            win32gui.SelectObject(memory, old)
            win32gui.DeleteObject(bitmap)
            win32gui.DeleteDC(memory)
            win32gui.ReleaseDC(handle, dc)
    rgb = lambda key: win32api.RGB(*bytes.fromhex(palette[key][1:]))
    scale = ctypes.windll.user32.GetDpiForWindow(checkbox) / 96
    swatch = colors(checkbox, lambda w, h: ((x, y) for x in range(round(4*scale), round(15*scale))
                                            for y in range(h//2-round(5*scale), h//2+round(5*scale))))
    assert {rgb("text"), rgb("selected")} <= swatch, swatch
    face = colors(choice, lambda w, h: [(w//2, h//2)])
    assert face <= {rgb("paper"), rgb("hover")}, face


def check(executable, directory):
    document = directory / "设置回归.md"
    document.write_text("# 正在编辑的文档", encoding="utf-8")
    profile = directory / "settings.json"
    profile.write_text(json.dumps({"LowMemory": True}), encoding="utf-8")
    startup = subprocess.STARTUPINFO()
    startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    startup.wShowWindow = win32con.SW_SHOWNOACTIVATE
    proc = subprocess.Popen([executable, document], startupinfo=startup,
                            env=editor_environment(directory))
    try:
        root = wait_for(lambda: next((h for h in windows(proc.pid) if document.name in win32gui.GetWindowText(h)), None))
        edit = wait_for(lambda: child(root, "richedit"))
        win32gui.SendMessage(edit, win32con.EM_SETSEL, 1, 3)
        HwndWrapper(edit).send_keystrokes("^,")

        def button(text):
            return next((h for h in visible_children(root) if ".button." in win32gui.GetClassName(h).lower()
                         and win32gui.GetWindowText(h) == text), None)

        def click(text):
            win32gui.SendMessage(wait_for(lambda: button(text)), win32con.BM_CLICK, 0, 0)

        ui = Desktop(backend="uia")
        def choose_setting(current, value):
            existing = set(h for h in windows(proc.pid) if win32gui.IsWindowVisible(h))
            click(current)
            popup = wait_for(lambda: next((h for h in windows(proc.pid) if h not in existing and
                win32gui.IsWindowVisible(h) and win32gui.GetClassName(h).startswith("WindowsForms")), None))
            item = ui.window(handle=popup).child_window(title=value, control_type="MenuItem").wrapper_object()
            click_item(popup, item)
            wait_for(lambda: not win32gui.IsWindowVisible(popup))
            wait_for(lambda: button(value))

        def settings():
            return json.loads(profile.read_text(encoding="utf-8"))

        wait_for(lambda: button("小文件也使用低内存模式"))
        check_category_switching(root, button, profile)
        assert not win32gui.IsWindowVisible(edit)
        assert [h for h in windows(proc.pid) if win32gui.IsWindowVisible(h) and win32gui.GetWindowText(h)] == [root]
        click("图像")
        choose_setting("复制图片到当前文件夹（./）", "复制到指定路径")
        path = wait_for(lambda: next((h for h in visible_children(root) if ".edit." in win32gui.GetClassName(h).lower()), None))
        assert win32gui.GetClientRect(path)[2] >= 120 * ctypes.windll.user32.GetDpiForWindow(root) // 96
        win32gui.SendMessage(path, win32con.WM_SETTEXT, 0, "素材")
        click("快捷键")
        assert settings()["ImageFolder"] == "素材"
        # Invalid drafts must block leaving a visible field, but cannot trap
        # the user after switching to a rule which hides that field.
        click("图像")
        win32gui.SendMessage(path, win32con.WM_SETTEXT, 0, "素材|无效")
        click("外观")
        assert win32gui.IsWindowVisible(path) and settings()["ImageFolder"] == "素材"
        choose_setting("复制到指定路径", "上传图片")
        wait_for(lambda: not win32gui.IsWindowVisible(path))
        endpoint = wait_for(lambda: next((h for h in visible_children(root) if ".edit." in win32gui.GetClassName(h).lower()), None))
        win32gui.SendMessage(endpoint, win32con.WM_SETTEXT, 0, "incomplete-url")
        click("外观")
        assert win32gui.IsWindowVisible(endpoint)
        choose_setting("上传图片", "无特殊操作")
        wait_for(lambda: not win32gui.IsWindowVisible(endpoint))
        click("快捷键")
        assert button("恢复默认快捷键") and settings()["ImageFolder"] == "素材" and not settings()["ImageUploadEndpoint"]
        scroll = wait_for(lambda: next((h for h in visible_children(root) if ".scrollbar." in win32gui.GetClassName(h).lower()), None))
        grid = win32gui.GetParent(scroll)
        # The first real command row is immediately below the 36-DIP header.
        y = 50 * ctypes.windll.user32.GetDpiForWindow(grid) // 96
        point = (y << 16) | 20
        win32gui.SendMessage(grid, win32con.WM_LBUTTONDOWN, win32con.MK_LBUTTON, point)
        win32gui.SendMessage(grid, win32con.WM_LBUTTONUP, 0, point)
        keys = HwndWrapper(grid)
        keys.send_keystrokes("^s")
        wait_for(lambda: any("已分配给" in win32gui.GetWindowText(h) for h in visible_children(root)))
        # Another window commits a binding while this shortcut grid is open.
        other = settings()
        other["Shortcuts"]["open"] = win32con.VK_F7
        profile.write_text(json.dumps(other), encoding="utf-8")
        keys.send_keystrokes("{F7}")
        wait_for(lambda: any("已分配给「打开" in win32gui.GetWindowText(h) for h in visible_children(root)))
        assert settings()["Shortcuts"] == {"open": win32con.VK_F7}
        keys.send_keystrokes("{F8}")
        wait_for(lambda: settings()["Shortcuts"].get("new") == win32con.VK_F8)
        assert settings()["Shortcuts"]["open"] == win32con.VK_F7
        keys.send_keystrokes("{DELETE}")
        wait_for(lambda: settings()["Shortcuts"].get("new") == 0)
        click("恢复默认快捷键")
        assert not settings()["Shortcuts"]
        click("外观")
        choose_setting("meta", "claude")
        choose_setting("主题默认", "自定义（12–32 px）")
        choose_setting("100%", "125%")
        # The selection text updates before its settings write has committed.
        wait_for(lambda: settings().get("ZoomPercent") == 125 and settings().get("CustomFontSize") == 16)
        pixels = next(h for h in visible_children(root) if ".edit." in win32gui.GetClassName(h).lower())
        win32gui.SendMessage(pixels, win32con.WM_SETTEXT, 0, "23")
        def no_overlap():
            combo = button("claude")
            selector = win32gui.GetWindowRect(combo)
            checkbox = win32gui.GetWindowRect(button("夜间模式"))
            dpi = ctypes.windll.user32.GetDpiForWindow(combo)
            assert checkbox[1] > selector[3] and selector[2] - selector[0] > 100 * dpi // 96, (selector, checkbox)
        no_overlap()
        win32gui.PostMessage(root, win32con.WM_SYSCOMMAND, win32con.SC_MAXIMIZE, 0)
        wait_for(lambda: ctypes.windll.user32.IsZoomed(root))
        no_overlap()
        click("夜间模式")
        assert json.loads((directory / "settings.json").read_text(encoding="utf-8"))["NightMode"]
        no_overlap()
        palettes = json.loads((Path(__file__).resolve().parents[1] / "web/src/themes.json").read_text(encoding="utf-8"))
        check_appearance_colors(button("夜间模式"), button("claude"), palettes["claude"]["dark"])
        win32gui.PostMessage(root, win32con.WM_SYSCOMMAND, win32con.SC_RESTORE, 0)
        wait_for(lambda: not ctypes.windll.user32.IsZoomed(root))
        no_overlap()
        click("×")
        wait_for(lambda: win32gui.IsWindowVisible(edit))
        assert settings()["CustomFontSize"] == 23
        assert win32gui.SendMessage(edit, win32con.EM_GETSEL, 0, 0) == (3 << 16 | 1)
        print("PASS single-window preferences, image path, shortcut reassignment/conflict/reset, appearance and preserved selection.")
    finally:
        proc.terminate()
        proc.wait(timeout=10)
    # Reopen the same preferences using the normal editor and compare both
    # document modes with the measured DPI of this particular window.
    values = json.loads(profile.read_text(encoding="utf-8"))
    values["LowMemory"] = False
    profile.write_text(json.dumps(values), encoding="utf-8")
    with editor(executable, document, directory) as (root, pid, port), webpage(port) as js:
        def click_heading():
            # A DOM click() skips the normal mouse-down focus transition after WebView is shown.
            point = js("""(() => {
                const box = document.querySelector('#paper h1').getBoundingClientRect();
                return {x: box.left + 8, y: box.top + box.height / 2};
            })()""")
            for event in ("mousePressed", "mouseReleased"):
                js.cdp("Input.dispatchMouseEvent", type=event, button="left", clickCount=1, **point)
        wait_for(lambda: js("getComputedStyle(document.querySelector('#paper')).fontSize") == "23px")
        scale = ctypes.windll.user32.GetDpiForWindow(root) / 96
        wait_for(lambda: abs(js("window.devicePixelRatio") - 1.25 * scale) < .03)
        click_heading()
        wait_for(lambda: js("document.activeElement.isContentEditable && !!document.querySelector('#paper h1')"))
        for reveal in (True, False):
            choose(root, pid, "文件", "设置…")
            click("点击段落时显示 Markdown 源码")
            wait_for(lambda: settings()["Editor"]["revealMarkupOnFocus"] == reveal)
            click("×")
            if reveal:
                if js("!!document.querySelector('#paper h1')"):
                    click_heading()
                wait_for(lambda: js("document.querySelector('#paper textarea')?.value") == "# 正在编辑的文档")
            else:
                wait_for(lambda: js("!!document.querySelector('#paper h1')"))
                click_heading()
                wait_for(lambda: js("document.activeElement.isContentEditable && !document.querySelector('#paper textarea')"))
        assert document.read_text(encoding="utf-8") == "# 正在编辑的文档"
        js("""(() => {
            const heading = document.querySelector('#paper h1');
            const range = document.createRange();
            range.selectNodeContents(heading);
            getSelection().removeAllRanges();
            getSelection().addRange(range);
            document.activeElement.dispatchEvent(new InputEvent('beforeinput', {
                bubbles: true, cancelable: true, inputType: 'insertText', data: '部门周报'
            }));
        })()""")
        wait_for(lambda: js("document.querySelector('#paper h1')?.textContent") == "部门周报")
        choose(root, pid, "文件", "保存")
        wait_saved(document, "# 部门周报".encode("utf-8"))
        choose(root, pid, "视图", "源代码模式")
        wait_for(lambda: js("!document.querySelector('#source').hidden && getComputedStyle(document.querySelector('#source')).fontSize") == "23px")
        print("PASS custom font and zoom after restart, live editing-mode preference and saved Markdown heading.")


if __name__ == "__main__":
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
    with tempfile.TemporaryDirectory(prefix="markdowneditor-preferences-") as workspace:
        check(Path(sys.argv[1]).resolve(), Path(workspace))
