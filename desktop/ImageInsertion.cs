using System.Diagnostics.CodeAnalysis;
using System.Net.Http.Headers;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Moji;

internal sealed record ImageInput(string Name, string? Local = null, byte[]? Bytes = null, Uri? Remote = null);

internal static partial class ImageInsertion
{
    static readonly HttpClient Downloads = new();
    static readonly HttpClient Uploads = new(new HttpClientHandler { AllowAutoRedirect = false });
    static readonly Dictionary<string, string> Extensions = new(StringComparer.OrdinalIgnoreCase) {
        ["image/png"] = ".png", ["image/jpeg"] = ".jpg", ["image/gif"] = ".gif", ["image/webp"] = ".webp",
        ["image/svg+xml"] = ".svg", ["image/avif"] = ".avif", ["image/apng"] = ".apng", ["image/bmp"] = ".bmp",
        ["image/x-icon"] = ".ico", ["image/vnd.microsoft.icon"] = ".ico"
    };

    internal static bool IsWebUrl(string value, [NotNullWhen(true)] out Uri? uri)
    {
        return Uri.TryCreate(value, UriKind.Absolute, out uri) && uri.Scheme is "http" or "https" &&
               uri.Host.Length > 0 && !value.Any(char.IsControl);
    }

    internal static string ActionFor(AppSettings settings, ImageInput input, bool yamlUpload)
    {
        bool apply = input.Remote == null ? settings.ApplyLocalImageRule : settings.ApplyRemoteImageRule;
        if (!apply) return "keep";
        return settings.AllowYamlImageUpload && yamlUpload ? "upload" : settings.EffectiveImageAction;
    }

    [GeneratedRegex("""^markdowneditor-image-action[ \t]*:[ \t]*(?:upload|"upload"|'upload')(?:[ \t]+#.*)?[ \t]*$""", RegexOptions.CultureInvariant)]
    private static partial Regex YamlUploadProperty();

    internal static bool YamlRequestsUpload(string header)
    {
        using var lines = new StringReader(header);
        if (lines.ReadLine()?.TrimStart('\uFEFF').TrimEnd() != "---") return false;
        bool upload = false;
        while (lines.ReadLine() is { } line) {
            if (line.TrimEnd() is "---" or "...") return upload;
            if (!upload && line.StartsWith("markdowneditor-image-action", StringComparison.Ordinal)) upload = YamlUploadProperty().IsMatch(line);
        }
        return false;
    }

    internal static bool NeedsDocument(string action, ImageInput input) =>
        action is "current" or "assets" or "named" or "custom" || action == "keep" && input.Bytes != null;

    internal static async Task<string> Resolve(AppSettings settings, string docPath, ImageInput input, string action)
    {
        string directory = Path.GetDirectoryName(docPath) ?? "";
        if (action == "keep") {
            if (input.Remote != null) return WebDestination(input.Remote, settings.EscapeImageUrls);
            if (input.Local != null) return LocalDestination(input.Local, directory, settings);
            action = "current"; // A bitmap on the clipboard has no original file to reference.
        }
        Uri? endpoint = null;
        if (action == "upload" && !IsWebUrl(settings.ImageUploadEndpoint, out endpoint))
            throw new IOException("请先在「偏好设置 → 图像」填写图片上传接口。");

        using var timeout = new CancellationTokenSource();
        if (input.Remote != null || endpoint != null) timeout.CancelAfter(TimeSpan.FromSeconds(60));
        HttpResponseMessage? download = null;
        try {
            string name = input.Name;
            Stream source;
            if (input.Remote != null) {
                download = await Downloads.GetAsync(input.Remote, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
                download.EnsureSuccessStatusCode();
                var type = download.Content.Headers.ContentType?.MediaType;
                string? extension = null;
                if (type == null || type.Equals("application/octet-stream", StringComparison.OrdinalIgnoreCase)) {
                    if (!EditorBrowser.IsImage(name)) throw new IOException("网络地址未返回支持的图片格式。");
                } else if (!Extensions.TryGetValue(type, out extension)) throw new IOException("网络地址未返回支持的图片格式。");
                if (extension != null && (!EditorBrowser.IsImage(name) ||
                    !EditorBrowser.ImageMediaType(name).Equals(type, StringComparison.OrdinalIgnoreCase) &&
                    !string.Equals(Path.GetExtension(name), extension, StringComparison.OrdinalIgnoreCase)))
                    name = Path.GetFileNameWithoutExtension(name) + extension;
                source = await download.Content.ReadAsStreamAsync(timeout.Token);
            } else if (input.Local != null) source = File.OpenRead(input.Local);
            else source = new MemoryStream(input.Bytes ?? throw new IOException("未读取到图片。"), false);

            await using (source) {
                name = SafeName(name);
                if (endpoint != null) return WebDestination(await Upload(endpoint, source, name, timeout.Token), settings.EscapeImageUrls);
                string folder = action switch {
                    "assets" => "assets",
                    "named" => Path.GetFileNameWithoutExtension(docPath) + ".assets",
                    "custom" => settings.ImageFolder,
                    _ => "."
                };
                string targetDirectory = Path.GetFullPath(folder, directory);
                Directory.CreateDirectory(targetDirectory);
                string target = Path.Combine(targetDirectory, name);
                if (!string.Equals(target, input.Local, StringComparison.OrdinalIgnoreCase))
                    target = await CopyUnique(targetDirectory, name, source, timeout.Token);
                return LocalDestination(target, directory, settings);
            }
        } catch (OperationCanceledException) when (timeout.IsCancellationRequested) {
            throw new IOException("处理图片超时，请检查网络或目标目录后重试。");
        } finally { download?.Dispose(); }
    }

    static string SafeName(string value)
    {
        string name = string.Concat(Path.GetFileName(value).Select(c => Path.GetInvalidFileNameChars().Contains(c) ? '_' : c));
        if (!EditorBrowser.IsImage(name)) name = "图片.png";
        string stem = Path.GetFileNameWithoutExtension(name).TrimEnd(' ', '.');
        if (stem.Length == 0) stem = "图片";
        if (ReservedFileName().IsMatch(stem)) stem = "_" + stem;
        return stem + Path.GetExtension(name);
    }

    [GeneratedRegex(@"^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex ReservedFileName();

    static async Task<string> CopyUnique(string directory, string name, Stream source, CancellationToken token)
    {
        string stem = Path.GetFileNameWithoutExtension(name), extension = Path.GetExtension(name);
        for (int i = 0; ; i++) {
            string path = Path.Combine(directory, i == 0 ? name : $"{stem}-{i}{extension}");
            FileStream target;
            try { target = new(path, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536, true); }
            catch (IOException) when (File.Exists(path)) { continue; }
            try { await using (target) await source.CopyToAsync(target, token); }
            catch { File.Delete(path); throw; }
            return path;
        }
    }

    static async Task<Uri> Upload(Uri endpoint, Stream image, string filename, CancellationToken token)
    {
        using var form = new MultipartFormDataContent();
        using var content = new StreamContent(image);
        content.Headers.ContentType = new MediaTypeHeaderValue(EditorBrowser.ImageMediaType(filename));
        form.Add(content, "file", filename);
        using var request = new HttpRequestMessage(HttpMethod.Post, endpoint) { Content = form };
        using var response = await Uploads.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token);
        response.EnsureSuccessStatusCode();
        await response.Content.LoadIntoBufferAsync(64 * 1024, token);
        string value = (await response.Content.ReadAsStringAsync(token)).Trim();
        if (value.StartsWith('{')) {
            using var json = JsonDocument.Parse(value);
            value = json.RootElement.TryGetProperty("url", out var url) && url.ValueKind == JsonValueKind.String ? url.GetString()! : "";
        }
        if (!IsWebUrl(value, out var uri)) throw new IOException("上传接口未返回有效的 HTTP 或 HTTPS 图片网址。");
        return uri;
    }

    static string WebDestination(Uri url, bool escape)
    {
        string value = escape ? url.AbsoluteUri.Replace("(", "%28").Replace(")", "%29") : url.OriginalString;
        return MarkdownDestination(value.Replace("<", "%3C").Replace(">", "%3E"));
    }

    static string LocalDestination(string filename, string directory, AppSettings settings)
    {
        string full = Path.GetFullPath(filename);
        string path = settings.RelativeImagePaths && directory.Length > 0 ? Path.GetRelativePath(directory, full) : full;
        string FormatSegment(string s) => settings.EscapeImageUrls ? Uri.EscapeDataString(s) : s.Replace("%", "%25").Replace("#", "%23");
        bool absolute = Path.IsPathFullyQualified(path);
        string[] parts = path.Replace('\\', '/').Split('/');
        // URI path segments and the drive letter have different escaping rules.
        string formatted = string.Join("/", parts.Select((part, i) => absolute && i == 0 && part.EndsWith(':') ? part : FormatSegment(part)));
        if (absolute) formatted = formatted.StartsWith("//", StringComparison.Ordinal) ? "file:" + formatted : "file:///" + formatted;
        else if (settings.DotImagePaths && !formatted.StartsWith("../", StringComparison.Ordinal)) formatted = "./" + formatted;
        return MarkdownDestination(formatted);
    }

    static string MarkdownDestination(string value) => value.Any(c => char.IsWhiteSpace(c) || c is '(' or ')') ? "<" + value + ">" : value;
}
