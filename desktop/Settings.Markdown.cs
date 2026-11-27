using System.Text.Json.Serialization;

namespace Moji;

internal sealed partial class AppSettings
{
    private MarkdownOptions markdown = new();
    public MarkdownOptions Markdown { get => markdown; set => markdown = value ?? new(); }
}

internal sealed class MarkdownOptions
{
    [JsonPropertyName("strict")] public bool Strict { get; set; } = true;
    [JsonPropertyName("headingStyle")] public string HeadingStyle { get; set; } = "atx";
    [JsonPropertyName("bulletMarker")] public string BulletMarker { get; set; } = "-";
    [JsonPropertyName("orderedStyle")] public string OrderedStyle { get; set; } = "increment";
    [JsonPropertyName("autoLinks")] public bool AutoLinks { get; set; } = true;
    [JsonPropertyName("inlineMath")] public bool InlineMath { get; set; } = true;
    [JsonPropertyName("subscript")] public bool Subscript { get; set; } = false;
    [JsonPropertyName("superscript")] public bool Superscript { get; set; } = false;
    [JsonPropertyName("highlight")] public bool Highlight { get; set; } = false;
    [JsonPropertyName("alerts")] public bool Alerts { get; set; } = true;
    [JsonPropertyName("diagrams")] public bool Diagrams { get; set; } = true;
    [JsonPropertyName("diagramTheme")] public string DiagramTheme { get; set; } = "auto";
    [JsonPropertyName("codeNumbers")] public bool CodeNumbers { get; set; } = false;
    [JsonPropertyName("codeWrap")] public bool CodeWrap { get; set; } = false;
    [JsonPropertyName("codeOutdent")] public bool CodeOutdent { get; set; } = false;
    [JsonPropertyName("codeIndent")] public int CodeIndent { get; set; } = 4;
    [JsonPropertyName("codeLanguage")] public string CodeLanguage { get; set; } = "";
    [JsonPropertyName("languageWhen")] public string LanguageWhen { get; set; } = "typed";
    [JsonPropertyName("mathBrackets")] public bool MathBrackets { get; set; } = true;
    [JsonPropertyName("mathFence")] public bool MathFence { get; set; } = true;
    [JsonPropertyName("physics")] public bool Physics { get; set; } = false;
    [JsonPropertyName("legacyMath")] public bool LegacyMath { get; set; } = false;
    [JsonPropertyName("mathNumbers")] public string MathNumbers { get; set; } = "none";
    [JsonPropertyName("mathClipboard")] public string MathClipboard { get; set; } = "svg";
    [JsonPropertyName("firstLineIndent")] public bool FirstLineIndent { get; set; } = false;
    [JsonPropertyName("showBr")] public bool ShowBr { get; set; } = true;
    [JsonPropertyName("editWhitespace")] public string EditWhitespace { get; set; } = "preserve";
    [JsonPropertyName("printWhitespace")] public string PrintWhitespace { get; set; } = "preserve";

    internal string FenceLanguage(string origin) => (LanguageWhen == origin || LanguageWhen == "always")
        && !string.IsNullOrEmpty(CodeLanguage) && CodeLanguage.Length <= 64
        && CodeLanguage.All(c => char.IsLetterOrDigit(c) || c is '+' or '#' or '.' or '-' or '_') ? CodeLanguage : "";
}

