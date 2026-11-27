namespace Moji;

internal sealed partial class PreferencesPage
{
    readonly List<PreferenceChoice> choices = [];
    bool pendingWrite;
    NumericUpDown fontPixels = null!;
    PreferenceChoice fontMode = null!;

    PreferenceForm FormPage() => new(strongFont);

    PreferenceChoice Choice(string label, string[] labels, int selected, Action<int> changed)
    {
        var choice = new PreferenceChoice(label, labels, selected) { AutoSize = true };
        choices.Add(choice);
        choice.Changed += value => { if (ready && !syncing) changed(value); };
        return choice;
    }

    PreferenceCheck Check(string label, bool value, Action<bool> changed)
    {
        var check = new PreferenceCheck { Text = label, Checked = value };
        check.CheckedChanged += (_, _) => { if (ready && !syncing) changed(check.Checked); };
        return check;
    }

    void SavePreference(Action change)
    {
        if (!ready || syncing) return;
        change();
        pendingWrite = true;
        WritePreferences();
        shortcutsChanged();
    }

    bool WritePreferences()
    {
        if (!pendingWrite) return true;
        try { settings.Write(); pendingWrite = false; feedback.Text = ""; return true; }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        { feedback.Text = "设置未能保存：" + ex.Message; return false; }
    }

    Control BuildAppearancePage()
    {
        var form = FormPage();
        themes = Choice("主题", EditorThemes.Ids, Array.IndexOf(EditorThemes.Ids, settings.Theme),
            index => setAppearance(EditorThemes.Ids[index], settings.NightMode));
        night = Check("夜间模式", settings.NightMode, enabled => setAppearance(settings.Theme, enabled));
        form.Group("主题", themes, night);

        fontPixels = new NumericUpDown { AccessibleName = "自定义字号（像素）", Minimum = AppSettings.MinFontSize,
            Maximum = AppSettings.MaxFontSize, Value = settings.CustomFontSize == 0 ? 16 : settings.CustomFontSize,
            ThousandsSeparator = false };
        fontMode = Choice("正文字号", ["主题默认", "自定义（12–32 px）"], settings.CustomFontSize == 0 ? 0 : 1, mode => {
            fontPixels.Visible = mode == 1;
            SavePreference(() => settings.CustomFontSize = mode == 1 ? (int)fontPixels.Value : 0);
        });
        fontPixels.ValueChanged += (_, _) => {
            if (fontMode.SelectedIndex == 1 && settings.CustomFontSize != (int)fontPixels.Value)
                SavePreference(() => settings.CustomFontSize = (int)fontPixels.Value);
        };
        form.Group("正文字号", fontMode, fontPixels);
        fontPixels.Visible = settings.CustomFontSize != 0;
        var zooms = AppSettings.ZoomLevels;
        var zoom = Choice("文档缩放", zooms.Select(value => value + "%").ToArray(),
            Array.IndexOf(zooms, settings.ZoomPercent), index => SavePreference(() => settings.ZoomPercent = zooms[index]));
        form.Group("文档缩放", zoom);
        return form;
    }

    bool CommitFontSize()
    {
        if (!ready || fontMode.SelectedIndex == 0) return true;
        if (!int.TryParse(fontPixels.Text, out int size) || size < AppSettings.MinFontSize || size > AppSettings.MaxFontSize)
        {
            feedback.Text = "请输入 12 到 32 之间的整数字号。";
            fontPixels.Focus();
            return false;
        }
        if (fontPixels.Value != size) fontPixels.Value = size;
        return true;
    }

    void ThemeFields(Control field, ThemePalette value)
    {
        switch (field)
        {
            case PreferenceChoice choice: choice.Palette = value; choice.Invalidate(); break;
            case PreferenceCheck check: check.Palette = value; check.Invalidate(); break;
            case NumericUpDown or TextBoxBase: field.BackColor = value.Paper; field.ForeColor = value.Text; break;
            case PreferenceForm form: EditorThemes.ThemeScrollBar(form, settings.NightMode); break;
        }
        if (field is DataGridView) return;
        foreach (Control child in field.Controls) ThemeFields(child, value);
    }
}
