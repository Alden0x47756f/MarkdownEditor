namespace Moji;

internal sealed partial class MainForm
{
    ThemePalette palette = EditorThemes.Get("meta", false);
    readonly Dictionary<string, ToolStripMenuItem> themeChoices = [];
    readonly EditorMenuItem nightChoice = new("夜间模式");

    void AddThemeMenu()
    {
        var top = new EditorMenuItem("主题");
        menu.Items.Add(top);
        ((EditorMenuDropDown)top.DropDown).ShowCheckMargin = true;
        foreach (string id in EditorThemes.Ids)
        {
            var choice = new EditorMenuItem(id);
            themeChoices.Add(id, choice);
            top.DropDownItems.Add(choice);
            choice.Click += (_, _) => SetAppearance(id, settings.NightMode);
        }
        top.DropDownItems.Add(new ToolStripSeparator());
        top.DropDownItems.Add(nightChoice);
        nightChoice.Click += (_, _) => SetAppearance(settings.Theme, !settings.NightMode);
        HandleCreated += (_, _) => EditorThemes.ThemeCaption(this, settings.NightMode, palette.Surface);
    }

    void SetAppearance(string id, bool nightMode)
    {
        if (settings.Theme == id && settings.NightMode == nightMode) return;
        try
        {
            settings.SaveAppearance(id, nightMode);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            preferences?.ApplyTheme(palette);
            EditorDialog.Notice(this, palette, "无法保存外观设置", e.Message);
            return;
        }
        ApplyAppearance();
    }

    void ApplyAppearance()
    {
        palette = EditorThemes.Get(settings.Theme, settings.NightMode);
        foreach (var (id, choice) in themeChoices) choice.Checked = id == settings.Theme;
        nightChoice.Checked = settings.NightMode;
        BackColor = documentHost.BackColor = panes.BackColor = palette.Paper;
        ForeColor = listing.ForeColor = palette.Text;
        menu.BackColor = footer.BackColor = palette.Surface;
        divider.BackColor = palette.Border;
        nav.BackColor = tabs.BackColor = listing.BackColor = sidebar.BackColor = palette.Panel;
        details.ForeColor = palette.Muted;
        EditorMenuRenderer.Shared.ApplyTheme(palette);
        titleBar.ApplyTheme(palette);
        outlineTab.ApplyTheme(palette);
        filesTab.ApplyTheme(palette);
        foreach (var button in new[] { sideButton, sourceButton })
        {
            var old = button.Image;
            button.Image = Symbol(button == sourceButton, palette.Text);
            old?.Dispose();
        }
        EditorThemes.ThemeCaption(this, settings.NightMode, palette.Surface);
        sidebarScroll.ApplyTheme(palette);
        browser?.SetTheme(settings.Theme, settings.NightMode);
        large?.SetTheme(settings.Theme, settings.NightMode);
        preferences?.ApplyTheme(palette);
        Invalidate(true);
    }
}
