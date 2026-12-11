namespace Moji;

internal sealed partial class PreferencesPage
{
    Control BuildMarkdownPage()
    {
        var form = FormPage();
        var options = settings.Markdown;
        PreferenceCheck Toggle(string label, bool initial, Action<bool> set) =>
            Check(label, initial, value => SavePreference(() => set(value)));
        PreferenceChoice Select(string label, string[] labels, string[] values, string current, Action<string> set) =>
            Choice(label, labels, Math.Max(0, Array.IndexOf(values, current)), i => SavePreference(() => set(values[i])));

        form.Group("Markdown 语法偏好",
            Toggle("严格模式（标题标记后留空格，列表续段与正文对齐）", options.Strict, v => options.Strict = v),
            Hint("标题样式"),
            Select("标题样式", ["ATX（#）", "Setext（一级、二级使用下划线）"], ["atx", "setext"], options.HeadingStyle, v => options.HeadingStyle = v),
            Hint("无序列表标记"),
            Select("无序列表标记", ["-", "*", "+"], ["-", "*", "+"], options.BulletMarker, v => options.BulletMarker = v),
            Hint("有序列表编号"),
            Select("有序列表编号", ["1.　2.　3.", "1.　1.　1."], ["increment", "one"], options.OrderedStyle, v => options.OrderedStyle = v));

        var inline = Toggle("内联公式（$LaTeX$）", options.InlineMath, v => options.InlineMath = v);
        var diagrams = Toggle("图表（序列图、流程图和 Mermaid 图）", options.Diagrams, v => options.Diagrams = v);
        var chartTheme = Select("图表主题", ["跟随应用", "默认", "森林", "中性", "深色"], ["auto","default","forest","neutral","dark"],
            options.DiagramTheme, v => options.DiagramTheme = v);
        var chartLabel = Hint("图表主题");
        var chartButton = ActionButton("图表选项");
        chartLabel.Visible = chartTheme.Visible = false;
        chartButton.Click += (_, _) => chartLabel.Visible = chartTheme.Visible = !chartTheme.Visible;
        diagrams.CheckedChanged += (_, _) => chartButton.Enabled = chartTheme.Enabled = diagrams.Checked;
        chartButton.Enabled = chartTheme.Enabled = diagrams.Checked;
        form.Group("Markdown 扩展语法",
            Toggle("自动识别链接", options.AutoLinks, v => options.AutoLinks = v), inline,
            Toggle("下标（H~2~O）", options.Subscript, v => options.Subscript = v),
            Toggle("上标（X^2^）", options.Superscript, v => options.Superscript = v),
            Toggle("高亮（==文字==）", options.Highlight, v => options.Highlight = v),
            Toggle("GitHub 风格警报框", options.Alerts, v => options.Alerts = v), diagrams, chartButton, chartLabel, chartTheme);

        var language = new TextBox { Text = options.CodeLanguage, AccessibleName = "默认的代码块语言", MaxLength = 64 };
        void CommitLanguage()
        {
            var value = language.Text.Trim();
            if (value.Any(c => !char.IsLetterOrDigit(c) && c is not ('+' or '#' or '.' or '-' or '_'))) {
                feedback.Text = "代码语言可包含字母、数字、加号、井号、点、连字符和下划线。";
                language.Text = options.CodeLanguage;
                return;
            }
            if (value != options.CodeLanguage) SavePreference(() => options.CodeLanguage = value);
        }
        language.Leave += (_, _) => CommitLanguage();
        language.KeyDown += (_, e) => { if (e.KeyCode == Keys.Enter) { CommitLanguage(); e.SuppressKeyPress = true; } };
        form.Group("代码块",
            Toggle("显示行号", options.CodeNumbers, v => options.CodeNumbers = v),
            Toggle("代码块自动换行", options.CodeWrap, v => options.CodeWrap = v),
            Toggle("使用 Shift+Tab 减少所选代码的缩进", options.CodeOutdent, v => options.CodeOutdent = v),
            Hint("代码缩进"),
            Select("代码缩进", ["2 个空格", "4 个空格", "8 个空格", "制表符"], ["2","4","8","0"],
                options.CodeIndent.ToString(), v => options.CodeIndent = int.Parse(v)),
            Hint("默认的代码块语言"), language, Hint("自动添加代码块语言"),
            Select("自动添加代码块语言", ["手动输入围栏时", "通过菜单或快捷键插入时", "总是", "从不"], ["typed","command","always","never"],
                options.LanguageWhen, v => options.LanguageWhen = v));

        var mathFence = Toggle("将 math 代码块渲染为公式", options.MathFence, v => options.MathFence = v);
        var enable = ActionButton("开启内联公式和代码块公式");
        enable.Click += (_, _) => { inline.Checked = true; mathFence.Checked = true; };
        form.Group("公式",
            Toggle(@"LaTeX 定界符 \( \) 与 \[ \]", options.MathBrackets, v => options.MathBrackets = v), mathFence,
            Toggle("启用 physics 包", options.Physics, v => options.Physics = v),
            Toggle("使用宽松的行内公式解析（兼容模式）", options.LegacyMath, v => options.LegacyMath = v),
            Hint("自动添加序号"),
            Select("自动添加序号", ["不自动编号", "为块级公式编号"], ["none","all"], options.MathNumbers, v => options.MathNumbers = v),
            Hint("复制或导出无格式 HTML 时的公式格式"),
            Select("复制或导出无格式 HTML 时的公式格式", ["SVG", "MathML", "LaTeX 源码"], ["svg","mathml","tex"], options.MathClipboard, v => options.MathClipboard = v), enable);

        string[] spaces = ["preserve", "lines", "collapse"];
        string[] spaceLabels = ["保留连续空格与单个换行", "仅保留单个换行", "合并连续空格与单个换行"];
        form.Group("空格与换行",
            Toggle("首行缩进", options.FirstLineIndent, v => options.FirstLineIndent = v),
            Toggle("编辑时显示 <br/> 标记", options.ShowBr, v => options.ShowBr = v),
            Hint("编辑时"), Select("编辑时的空格与换行", spaceLabels, spaces, options.EditWhitespace, v => options.EditWhitespace = v),
            Hint("导出与打印"), Select("导出与打印的空格与换行", spaceLabels, spaces, options.PrintWhitespace, v => options.PrintWhitespace = v));
        return form;
    }
}
