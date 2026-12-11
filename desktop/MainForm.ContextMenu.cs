using System.Text.Json;

namespace Moji;

internal sealed partial class MainForm
{
    EditorMenuDropDown? documentMenu;
    long documentMenuSession;

    void ShowBrowserContextMenu(JsonElement message)
    {
        var view = browser ?? large?.ActivePreview;
        if (view == null || !view.Visible || preferences != null ||
            !message.TryGetProperty("session", out var session) || !session.TryGetInt64(out long ticket) ||
            !message.TryGetProperty("x", out var x) || !x.TryGetDouble(out double px) ||
            !message.TryGetProperty("y", out var y) || !y.TryGetDouble(out double py) ||
            !double.IsFinite(px) || !double.IsFinite(py)) return;
        double scale = view.DeviceDpi / 96d * view.ZoomFactor;
        var point = new Point((int)Math.Clamp(px * scale, 0, view.ClientSize.Width),
            (int)Math.Clamp(py * scale, 0, view.ClientSize.Height));
        ShowDocumentMenu(view.PointToScreen(point),
            message.TryGetProperty("selection", out var selected) && selected.ValueKind == JsonValueKind.True,
            large?.ActivePreview == view, view, ticket);
    }

    void ShowDocumentMenu(Point point, bool selection, bool previewOnly, EditorBrowser? view = null, long ticket = 0)
    {
        documentMenu?.Close();
        var popup = new EditorMenuDropDown { Font = menu.Font, AccessibleName = "文档右键菜单" };
        documentMenu = popup;
        documentMenuSession = ticket;
        popup.Closed += (_, _) => {
            if (documentMenu == popup) documentMenu = null;
            // Let the item-click event finish before disposing its menu.
            if (!IsDisposed && IsHandleCreated) BeginInvoke(popup.Dispose);
            else popup.Dispose();
            if (view is { IsDisposed: false }) view.Send(new { type = "contextClosed", session = ticket });
        };
        EditorMenuItem Action(string id, bool enabled = true)
        {
            var command = Commands.All.FirstOrDefault(c => c.Id == id);
            var item = new EditorMenuItem(command?.Title ?? "删除选中内容") {
                Enabled = enabled, ShortcutKeyDisplayString = command == null ? "" : Commands.KeyText(settings.Shortcut(command))
            };
            item.Click += (_, _) => Queue(id);
            return item;
        }
        void Group(string title, params string[] ids)
        {
            var group = new EditorMenuItem(title);
            foreach (string id in ids) group.DropDownItems.Add(Action(id));
            popup.Items.Add(group);
        }
        if (!previewOnly) popup.Items.Add(Action("cut", selection || settings.Editor.CopyLine));
        popup.Items.Add(Action("copy", selection || (!previewOnly && settings.Editor.CopyLine)));
        popup.Items.Add(Action("copyMarkdown", selection || (!previewOnly && settings.Editor.CopyLine)));
        if (!previewOnly) {
            popup.Items.Add(Action("paste"));
            popup.Items.Add(Action("pastePlain"));
            popup.Items.Add(Action("deleteSelection", selection));
        }
        popup.Items.Add(Action("selectAll"));
        if (!previewOnly) {
            popup.Items.Add(new ToolStripSeparator());
            Group("格式", "bold", "italic", "underline", "strike", "inlineCode", "link");
            Group("段落", "paragraph", "h1", "h2", "h3", "h4", "h5", "h6", "quote", "orderedList", "bulletList", "taskList");
            Group("插入", "image", "imageUrl", "hr", "table", "codeBlock", "mathBlock", "toc");
            popup.Items.Add(new ToolStripSeparator());
            popup.Items.Add(Action("undo"));
            popup.Items.Add(Action("redo"));
        }
        popup.Show(point);
    }
}
