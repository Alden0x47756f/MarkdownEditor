using System.Text.Json.Serialization;

namespace Moji;

internal sealed partial class AppSettings
{
    EditorPreferences editor = new();
    public EditorPreferences Editor { get => editor; set => editor = value ?? new(); }
}

internal sealed class EditorPreferences
{
    int indent = 2;
    string lineEnding = "CRLF";
    [JsonPropertyName("indent")] public int Indent { get => indent; set => indent = Math.Clamp(value, 2, 4); }
    [JsonPropertyName("alignIndent")] public bool AlignIndent { get; set; }
    [JsonPropertyName("revealMarkupOnFocus")] public bool RevealMarkupOnFocus { get; set; }
    [JsonPropertyName("pairBrackets")] public bool PairBrackets { get; set; } = true;
    [JsonPropertyName("pairMarkdown")] public bool PairMarkdown { get; set; }
    [JsonPropertyName("copyMarkdown")] public bool CopyMarkdown { get; set; } = true;
    [JsonPropertyName("copyLine")] public bool CopyLine { get; set; }
    [JsonPropertyName("lineEnding")] public string LineEnding { get => lineEnding; set => lineEnding = value == "LF" ? "LF" : "CRLF"; }
    [JsonIgnore] public string Newline => LineEnding == "LF" ? "\n" : "\r\n";

    public string Marker(string symbol)
    {
        int spaces = AlignIndent ? Indent - symbol.Length % Indent : 1;
        return symbol + new string(' ', spaces);
    }
}

internal sealed partial class PreferencesPage
{
    Control BuildEditorPage()
    {
        var options = settings.Editor;
        var form = FormPage();
        form.Group("排版编辑", Check("点击段落时显示 Markdown 源码", options.RevealMarkupOnFocus,
            value => SavePreference(() => options.RevealMarkupOnFocus = value)));
        var preview = Hint("");
        preview.AccessibleName = "缩进示例";
        var monospace = new Font("Consolas", Font.Size);
        preview.Font = monospace;
        preview.Disposed += (_, _) => monospace.Dispose();
        preview.Padding = new Padding(12, 8, 12, 8);
        preview.Paint += (_, e) => ControlPaint.DrawBorder(e.Graphics, preview.ClientRectangle,
            palette.Border, ButtonBorderStyle.Solid);
        void UpdatePreview()
        {
            string bullet = options.Marker("-");
            int depth = Math.Max(options.Indent, bullet.Length);
            preview.Text = options.Marker(">") + "引用\n" + bullet + "列表项\n"
                + new string(' ', depth) + options.Marker("1.") + "子列表项";
        }
        UpdatePreview();
        form.Group("默认缩进",
            Choice("缩进宽度", ["2 个空格", "3 个空格", "4 个空格"], options.Indent - 2,
                i => { SavePreference(() => options.Indent = i + 2); UpdatePreview(); }),
            Check("对齐缩进", options.AlignIndent, value => { SavePreference(() => options.AlignIndent = value); UpdatePreview(); }),
            preview);
        form.Group("使用成对的符号",
            Check("匹配括号和引号", options.PairBrackets, value => SavePreference(() => options.PairBrackets = value)),
            Check("匹配 Markdown 字符", options.PairMarkdown, value => SavePreference(() => options.PairMarkdown = value)));
        form.Group("默认复制行为",
            Check("复制纯文本时使用 Markdown 源码", options.CopyMarkdown, value => SavePreference(() => options.CopyMarkdown = value)),
            Check("未选中文字时，复制或剪切光标所在的整行", options.CopyLine, value => SavePreference(() => options.CopyLine = value)));
        var endings = new FlowLayoutPanel { AutoSize = true, WrapContents = true, Margin = Padding.Empty };
        foreach (var (id, caption) in new[] { ("LF", "LF（Unix）"), ("CRLF", "CRLF（Windows）") })
        {
            var radio = new RadioButton { Text = caption, AutoSize = true, FlatStyle = FlatStyle.Flat,
                Margin = new Padding(0, 4, 20, 4), Checked = options.LineEnding == id };
            radio.CheckedChanged += (_, _) => { if (ready && radio.Checked) SavePreference(() => options.LineEnding = id); };
            endings.Controls.Add(radio);
        }
        form.Group("新文件默认换行符", endings);
        lowMemory.Checked = settings.LowMemory;
        lowMemory.CheckedChanged += (_, _) => { if (ready) TrySave(); };
        form.Group("文档编辑模式", lowMemory, lowMemoryNote);
        var association = ActionButton("设置 .md 默认打开程序…");
        association.Click += (_, _) => configureAssociation();
        form.Group("文件关联", association);
        return form;
    }
}
