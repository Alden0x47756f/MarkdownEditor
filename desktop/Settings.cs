using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using System.Security.Cryptography;
using System.Text;

namespace Moji;

internal sealed record MenuAction(string Group, string Id, string Title, Keys Shortcut = Keys.None);

internal static class Commands
{
    const Keys C = Keys.Control, S = Keys.Shift, A = Keys.Alt;
    public static readonly MenuAction[] All =
    [
        new("文件","new","新建",C|Keys.N), new("文件","newWindow","新建窗口",C|S|Keys.N), new("文件","open","打开…",C|Keys.O),
        new("文件","quickOpen","快速打开…",C|Keys.P), new("文件","recent","最近文件"), new("文件","import","导入…",C|S|Keys.O),
        new("文件","save","保存",C|Keys.S), new("文件","saveAs","另存为…",C|S|Keys.S),
        new("文件","pdf","导出为 PDF…",C|A|Keys.P), new("文件","html","导出无格式 HTML…"),
        new("文件","print","打印…",A|S|Keys.P),
        new("文件","settings","设置…",C|Keys.Oemcomma), new("文件","exit","关闭窗口",C|Keys.W),
        new("编辑","undo","撤销",C|Keys.Z), new("编辑","redo","重做",C|Keys.Y),
        new("编辑","cut","剪切",C|Keys.X), new("编辑","copy","复制",C|Keys.C),
        new("编辑","paste","粘贴",C|Keys.V), new("编辑","copyMarkdown","复制为 Markdown",C|S|Keys.C),
        new("编辑","pastePlain","粘贴为纯文本",C|S|Keys.V), new("编辑","selectAll","全选",C|Keys.A),
        new("段落","paragraph","正文",C|Keys.D0),
        .. Enumerable.Range(1,6).Select(i=>new MenuAction("段落","h"+i, i+" 级标题", C|(Keys)((int)Keys.D0+i))),
        new("段落","headingUp","提升标题级别",C|Keys.Oemplus), new("段落","headingDown","降低标题级别",C|Keys.OemMinus),
        new("段落","quote","引用",C|S|Keys.Q), new("段落","bulletList","无序列表",C|S|Keys.OemCloseBrackets),
        new("段落","orderedList","有序列表",C|S|Keys.OemOpenBrackets), new("段落","taskList","任务列表",C|S|Keys.X),
        new("段落","indent","增加缩进",C|Keys.OemOpenBrackets), new("段落","outdent","减少缩进",C|Keys.OemCloseBrackets),
        new("段落","codeBlock","代码块",C|S|Keys.K), new("段落","mathBlock","公式块",C|S|Keys.M),
        new("段落","table","表格",C|Keys.T), new("段落","toc","目录",C|A|Keys.T),
        new("段落","tableDeleteRow","删除当前表格行",C|S|Keys.Back), new("段落","hr","水平分隔线"),
        new("格式","bold","加粗",C|Keys.B), new("格式","italic","斜体",C|Keys.I),
        new("格式","underline","下划线",C|Keys.U),
        new("格式","strike","删除线",A|S|Keys.D5), new("格式","inlineCode","行内代码（`文本`）",C|S|Keys.Oemtilde),
        new("格式","mathInline","行内公式",C|A|Keys.M), new("格式","link","链接",C|Keys.K),
        new("格式","image","插入本地图片…",C|S|Keys.I),
        new("格式","imageUrl","插入网络图片…"),
        new("视图","sidebar","显示侧边栏",C|S|Keys.L), new("视图","source","源代码模式",C|Keys.Oem2),
        new("视图","outline","文档大纲",C|S|Keys.D1), new("视图","files","所在目录",C|S|Keys.D2),
        new("视图","zoomReset","实际大小",C|S|Keys.D0), new("视图","zoomIn","放大",C|S|Keys.Oemplus),
        new("视图","zoomOut","缩小",C|S|Keys.OemMinus)
    ];

    public static string KeyText(Keys keys)
    {
        if (keys == Keys.None) return "";
        var parts = new List<string>();
        if ((keys & C) != 0) parts.Add("Ctrl");
        if ((keys & A) != 0) parts.Add("Alt");
        if ((keys & S) != 0) parts.Add("Shift");
        Keys key = keys & Keys.KeyCode;
        parts.Add(key switch {
            >= Keys.D0 and <= Keys.D9 => ((int)key-(int)Keys.D0).ToString(),
            Keys.Oemcomma => ",", Keys.Oem2 => "/", Keys.OemMinus => "-", Keys.OemPeriod => ".",
            Keys.Oemtilde => "`", Keys.OemOpenBrackets => "[", Keys.OemCloseBrackets => "]",
            Keys.Oemplus => "=", Keys.OemPipe => "\\", Keys.OemQuotes => "'", Keys.OemSemicolon => ";",
            Keys.Back => "Backspace", Keys.Return => "Enter", Keys.Escape => "Esc", _ => key.ToString()
        });
        return string.Join("+", parts);
    }

    public static Keys EffectiveShortcut(MenuAction command, IReadOnlyDictionary<string,int> overrides)
    {
        if (overrides.TryGetValue(command.Id, out var key)) return (Keys)key;
        // An existing personal binding wins if an upgrade introduces the same default.
        if (command.Shortcut != Keys.None && All.Any(other => other.Id != "recent" &&
            overrides.TryGetValue(other.Id, out int value) && value == (int)command.Shortcut))
            return Keys.None;
        return command.Shortcut;
    }
}

internal sealed partial class AppSettings
{
    internal const int MinFontSize = 12, MaxFontSize = 32;
    internal static readonly int[] ZoomLevels = [75, 90, 100, 110, 125, 150, 175, 200];
    int fontSize, zoomPercent = 100;
    public int CustomFontSize { get => fontSize; set => fontSize = value == 0 ? 0 : Math.Clamp(value, MinFontSize, MaxFontSize); }
    public int ZoomPercent { get => zoomPercent; set => zoomPercent = ZoomLevels.Contains(value) ? value : 100; }
    static readonly string AppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    static readonly string? ProfileOverride = Environment.GetEnvironmentVariable("MARKDOWNEDITOR_PROFILE_DIR")
        ?? Environment.GetEnvironmentVariable("MOJI_PROFILE_DIR");
    internal static readonly string Folder = string.IsNullOrWhiteSpace(ProfileOverride)
        ? Path.Combine(AppData, Program.ProductName) : Path.GetFullPath(ProfileOverride);
    static readonly string FileName = Path.Combine(Folder,"settings.json");
    static readonly string AppearanceFile = Path.Combine(Folder,"appearance.json");
    static readonly string MutexName = @"Global\MarkdownEditor.Settings." + Convert.ToHexString(SHA256.HashData(
        Encoding.UTF8.GetBytes(Path.TrimEndingDirectorySeparator(Path.GetFullPath(Folder)).ToUpperInvariant())));
    static readonly Lazy<JsonObject> Defaults = new(() => Snapshot(new AppSettings()));
    JsonObject? lastSaved, legacyProfile;
    sealed record Appearance(string Theme = "meta", bool NightMode = false);
    [JsonInclude] public string Theme {get; private set;} = "meta";
    [JsonInclude] public bool NightMode {get; private set;}
    public string ImageFolder {get;set;} = ".";
    public List<string> Recent {get;set;} = [];
    public Dictionary<string,int> Shortcuts {get;set;} = [];
    public bool Sidebar {get;set;} = true;
    public bool LowMemory {get;set;}
    public Keys Shortcut(MenuAction item) => Commands.EffectiveShortcut(item, Shortcuts);
    public static AppSettings Read()
    {
        string path = FileName;
        if (string.IsNullOrWhiteSpace(ProfileOverride) && !File.Exists(path))
            path = Path.Combine(AppData, "Moji", "settings.json");
        var profile = ReadForStartup(path);
        var settings = Decode<AppSettings>(profile) ?? new();
        if (profile?.ContainsKey(nameof(Theme)) != true || profile?.ContainsKey(nameof(NightMode)) != true)
        {
            var old = ReadForStartup(AppearanceFile);
            if (old == null && path != FileName)
                old = ReadForStartup(Path.Combine(Path.GetDirectoryName(path)!, "appearance.json"));
            if (Decode<Appearance>(old) is { } appearance) {
                if (profile?.ContainsKey(nameof(Theme)) != true) settings.Theme = appearance.Theme;
                if (profile?.ContainsKey(nameof(NightMode)) != true) settings.NightMode = appearance.NightMode;
            }
        }
        settings.Theme = EditorThemes.Normalize(settings.Theme);
        settings.lastSaved = Snapshot(settings);
        settings.legacyProfile = path != FileName ? profile : null;
        return settings;
    }
    static JsonObject? ReadForStartup(string path)
    {
        try { return ReadObject(path); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException) { return null; }
    }
    static JsonObject? ReadObject(string path)
    {
        // Readers hold the old file open across an atomic replacement.
        try {
            using var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            using var document = JsonDocument.Parse(input);
            return document.RootElement.ValueKind == JsonValueKind.Object
                ? ReadValues(document.RootElement, Defaults.Value) : null;
        } catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException or JsonException) { return null; }
    }

    // An incompatible field should not reset every option on startup. Check the
    // types of known fields independently and retain extensions from other versions.
    static JsonObject ReadValues(JsonElement source, JsonObject defaults)
    {
        var result = new JsonObject();
        foreach (var field in source.EnumerateObject()) {
            string key = field.Name;
            var value = field.Value;
            if (defaults.TryGetPropertyValue(key, out var sample)) {
                if (key == nameof(Shortcuts)) {
                    if (value.ValueKind != JsonValueKind.Object) continue;
                    var keys = new JsonObject();
                    foreach (var binding in value.EnumerateObject())
                        if (binding.Value.ValueKind == JsonValueKind.Number && binding.Value.TryGetInt32(out int code))
                            keys[binding.Name] = code;
                    // Older windows could save two actions with the same key.
                    // Preserve the action the menu actually dispatched (last wins).
                    var assigned = new HashSet<int>();
                    foreach (var command in Commands.All.Reverse())
                        if (keys[command.Id] is JsonValue item && item.TryGetValue<int>(out var code)
                            && code != 0 && !assigned.Add(code)) keys.Remove(command.Id);
                    result[key] = keys;
                    continue;
                }
                if (key == nameof(Recent)) {
                    if (value.ValueKind == JsonValueKind.Array)
                        result[key] = JsonSerializer.SerializeToNode(value.EnumerateArray()
                            .Where(item => item.ValueKind == JsonValueKind.String).Select(item => item.GetString()));
                    continue;
                }
                if (sample is JsonObject nested) {
                    if (value.ValueKind == JsonValueKind.Object) result[key] = ReadValues(value, nested);
                    continue;
                }
                bool valid = sample?.GetValueKind() switch {
                    JsonValueKind.Number => value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out _),
                    JsonValueKind.True or JsonValueKind.False => value.ValueKind is JsonValueKind.True or JsonValueKind.False,
                    JsonValueKind.String => value.ValueKind == JsonValueKind.String,
                    _ => value.ValueKind is JsonValueKind.String or JsonValueKind.Null
                };
                if (!valid) continue;
            }
            result[key] = JsonSerializer.SerializeToNode(value);
        }
        return result;
    }
    static T? Decode<T>(JsonObject? value) where T : class
    {
        try { return value?.Deserialize<T>(); }
        catch (JsonException) { return null; }
    }
    static JsonObject Snapshot<T>(T value) => JsonSerializer.SerializeToNode(value)!.AsObject();

    static void WithProfileLock(Action update)
    {
        using var mutex = new Mutex(false, MutexName);
        try {
            if (!mutex.WaitOne(TimeSpan.FromSeconds(5))) throw new IOException("其他窗口正在保存偏好设置，请重试。");
        } catch (AbandonedMutexException) { /* This thread now owns the mutex. */ }
        try { update(); }
        finally { mutex.ReleaseMutex(); }
    }

    // Apply only this instance's edits, down to individual settings and shortcut keys.
    // The destination can also contain newer values and unrecognized properties.
    static void ApplyChanges(JsonObject destination, JsonObject before, JsonObject after)
    {
        foreach (var (key, _) in before)
            if (!after.ContainsKey(key)) destination.Remove(key);
        foreach (var (key, value) in after)
        {
            if (JsonNode.DeepEquals(before[key], value)) continue;
            if (value is JsonObject next && destination[key] is JsonObject child)
                ApplyChanges(child, before[key] as JsonObject ?? new(), next);
            else destination[key] = value?.DeepClone();
        }
    }

    static void FillMissing(JsonObject destination, JsonObject defaults)
    {
        foreach (var (key, value) in defaults)
        {
            if (!destination.ContainsKey(key)) destination[key] = value?.DeepClone();
            else if (destination[key] is JsonObject child && value is JsonObject nested) FillMissing(child, nested);
        }
    }

    public void SaveAppearance(string id, bool night) => WithProfileLock(() =>
    {
        var previous = new Appearance(Theme, NightMode);
        Theme = EditorThemes.Normalize(id);
        NightMode = night;
        try {
            var saved = Decode<Appearance>(WriteLocked()) ?? new(Theme, NightMode);
            Theme = EditorThemes.Normalize(saved.Theme);
            NightMode = saved.NightMode;
            lastSaved![nameof(Theme)] = Theme;
            lastSaved[nameof(NightMode)] = NightMode;
        } catch {
            Theme = previous.Theme;
            NightMode = previous.NightMode;
            throw;
        }
    });

    public void Write() => WithProfileLock(() => WriteLocked());

    // A second window may have assigned this key since the grid opened. Read,
    // check and commit under one lock, including when resetting all shortcuts.
    internal MenuAction? ChangeShortcut(MenuAction? command, Keys keys)
    {
        MenuAction? conflict = null;
        WithProfileLock(() => {
            var disk = ReadObject(FileName);
            if (disk != null) {
                Shortcuts = Decode<Dictionary<string,int>>(disk[nameof(Shortcuts)] as JsonObject) ?? [];
                if (lastSaved != null) lastSaved[nameof(Shortcuts)] = Snapshot(Shortcuts);
            }
            if (command != null && keys != Keys.None) {
                conflict = Commands.All.FirstOrDefault(c => c.Id != command.Id && Shortcut(c) == keys);
                if (conflict != null) return;
            }
            var previous = Shortcuts;
            Shortcuts = new(previous);
            if (command == null) Shortcuts.Clear();
            else if (command.Shortcut == keys) Shortcuts.Remove(command.Id);
            else Shortcuts[command.Id] = (int)keys;
            try { WriteLocked(disk); }
            catch { Shortcuts = previous; throw; }
        });
        return conflict;
    }

    JsonObject WriteLocked(JsonObject? existing = null)
    {
        var before = lastSaved ?? Defaults.Value;
        var current = Snapshot(this);
        var disk = existing ?? ReadObject(FileName) ?? legacyProfile?.DeepClone().AsObject() ?? before.DeepClone().AsObject();
        // Seed appearance from this window's migrated baseline on the first unified save.
        if (!disk.ContainsKey(nameof(Theme))) disk[nameof(Theme)] = before[nameof(Theme)]?.DeepClone();
        if (!disk.ContainsKey(nameof(NightMode))) disk[nameof(NightMode)] = before[nameof(NightMode)]?.DeepClone();
        FillMissing(disk, Defaults.Value);
        // Remember() promotes a path to the front. Replay promotions on the latest
        // history so two simultaneous opens keep both paths, in completion order.
        var history = disk[nameof(Recent)]?.DeepClone();
        ApplyChanges(disk, before, current);
        if (!JsonNode.DeepEquals(before[nameof(Recent)], current[nameof(Recent)]) && history is JsonArray stored)
            MergeRecent(disk, before[nameof(Recent)] as JsonArray, stored);
        WriteProfile(FileName, disk);
        // On failure, keep the original baseline so a retry includes every pending edit.
        if (disk[nameof(Recent)] is JsonArray recent) {
            Recent = recent.OfType<JsonValue>().Where(v => v.TryGetValue<string>(out _)).Select(v => v.GetValue<string>()).ToList();
            current[nameof(Recent)] = JsonSerializer.SerializeToNode(Recent);
        }
        lastSaved = current;
        legacyProfile = null;
        return disk;
    }

    void MergeRecent(JsonObject target, JsonArray? previous, JsonArray stored)
    {
        if (previous == null || Recent.Count == 0) return;
        var comparer = StringComparer.OrdinalIgnoreCase;
        string[] old = previous.Select(v => v?.ToString() ?? "").ToArray();
        var promoted = new HashSet<string>(comparer);
        for (int count = 1; count <= Recent.Count; count++) {
            promoted.Add(Recent[count - 1]);
            if (!Recent.Skip(count).SequenceEqual(old.Where(path => !promoted.Contains(path)).Take(12 - count), comparer)) continue;
            var merged = Recent.Take(count).Concat(stored.Select(v => v?.ToString() ?? ""))
                .Where(path => path.Length > 0).Distinct(comparer).Take(12);
            target[nameof(Recent)] = JsonSerializer.SerializeToNode(merged);
            return;
        }
    }
    static void WriteProfile<T>(string path, T value)
    {
        Directory.CreateDirectory(Folder);
        var temp = Path.Combine(Folder,Guid.NewGuid()+".tmp");
        try { File.WriteAllText(temp,JsonSerializer.Serialize(value)); File.Move(temp,path,true); }
        finally { File.Delete(temp); }
    }
}
