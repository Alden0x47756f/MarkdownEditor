using System.Runtime.InteropServices;
using System.Text.Json;

namespace Moji;

internal sealed record ThemePalette(Color Paper, Color Surface, Color Panel, Color Text,
    Color Muted, Color Border, Color Accent, Color Hover, Color Selected, Color Heading, Color Link);

internal static class EditorThemes
{
    // The web bundler and the desktop assembly both consume the same checked-in design tokens.
    private static readonly Dictionary<string, ThemePalette[]> Palettes = Load();
    public static readonly string[] Ids = ["meta", "apple", "claude", "cursor", "opencode", "mercury"];
    public static string Normalize(string? id) =>
        id is not null && Palettes.ContainsKey(id) ? id.ToLowerInvariant() : "meta";
    public static ThemePalette Get(string id, bool night) => Palettes[Normalize(id)][night ? 1 : 0];

    private static Dictionary<string, ThemePalette[]> Load()
    {
        using var stream = typeof(EditorThemes).Assembly.GetManifestResourceStream("EditorThemes.json")!;
        using var json = JsonDocument.Parse(stream);
        var result = new Dictionary<string, ThemePalette[]>(StringComparer.OrdinalIgnoreCase);
        foreach (var item in json.RootElement.EnumerateObject())
            result.Add(item.Name, [Read(item.Value.GetProperty("light")), Read(item.Value.GetProperty("dark"))]);
        return result;
    }

    private static ThemePalette Read(JsonElement tokens)
    {
        Color Field(string key) => ColorTranslator.FromHtml(tokens.GetProperty(key).GetString()!);
        return new(Field("paper"), Field("surface"), Field("panel"), Field("text"),
            Field("muted"), Field("border"), Field("accent"), Field("hover"), Field("selected"),
            Field("heading"), Field("link"));
    }

    internal static void ThemeScrollBar(Control control, bool night)
    {
        if (control.IsHandleCreated)
            SetWindowTheme(control.Handle, night ? "DarkMode_Explorer" : "Explorer", null);
    }

    internal static void ThemeCaption(Control window, bool night, Color? frameColor = null)
    {
        if (!window.IsHandleCreated || !OperatingSystem.IsWindowsVersionAtLeast(10, 0, 17763)) return;
        int dark = night ? 1 : 0;
        int attribute = OperatingSystem.IsWindowsVersionAtLeast(10, 0, 18985) ? 20 : 19;
        DwmSetWindowAttribute(window.Handle, attribute, ref dark, sizeof(int));
        if (frameColor is Color color && OperatingSystem.IsWindowsVersionAtLeast(10, 0, 22000))
        {
            int border = SystemInformation.HighContrast ? -1 : ColorTranslator.ToWin32(color);
            DwmSetWindowAttribute(window.Handle, 34, ref border, sizeof(int)); // DWMWA_BORDER_COLOR
        }
    }

    [DllImport("uxtheme.dll", CharSet = CharSet.Unicode)]
    private static extern int SetWindowTheme(nint hwnd, string? subApp, string? subId);
    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(nint hwnd, int attribute, ref int value, int size);
}
