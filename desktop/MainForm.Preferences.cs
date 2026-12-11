namespace Moji;

internal sealed partial class MainForm
{
    PreferencesPage? preferences;
    Control? previousEditorFocus;
    readonly List<ToolStripItem> pausedMenuItems = [];

    void ShowPreferences()
    {
        if (preferences != null) { preferences.FocusNavigation(); return; }
        previousEditorFocus = documentHost.ContainsFocus && large != null ? large.ActiveControl : null;
        previousEditorFocus ??= (Control?)browser ?? large?.ActiveControl ?? large;
        var page = new PreferencesPage(settings, palette, ApplySettings, SetAppearance, ConfigureMarkdownAssociation, () => ClosePreferences());
        preferences = page;
        SuspendLayout();
        try {
            panes.Hide();
            footer.Hide();
            Controls.Add(page);
            page.BringToFront();
            foreach (var action in Commands.All) {
                if (action.Group == "主题" || action.Id is "settings" or "exit") continue;
                var entry = menuItems[action.Id];
                if (entry.Enabled) { entry.Enabled = false; pausedMenuItems.Add(entry); }
            }
            foreach (ToolStripMenuItem group in menu.Items) {
                if (group.Text is "编辑" or "段落" or "格式" or "视图") {
                    group.Enabled = false;
                    pausedMenuItems.Add(group);
                }
            }
        } finally { ResumeLayout(true); }
        page.FocusNavigation();
    }

    bool ClosePreferences()
    {
        if (preferences == null) return true;
        if (!preferences.TrySave()) return false;
        var page = preferences;
        preferences = null;
        SuspendLayout();
        try {
            Controls.Remove(page);
            page.Dispose();
            foreach (var item in pausedMenuItems) item.Enabled = true;
            pausedMenuItems.Clear();
            panes.Show();
            footer.Show();
        } finally { ResumeLayout(true); }
        if (previousEditorFocus?.CanFocus == true) previousEditorFocus.Focus();
        previousEditorFocus = null;
        return true;
    }
}
