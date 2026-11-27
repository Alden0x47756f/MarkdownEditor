using System.Drawing.Imaging;
using System.Net;
using System.Text.RegularExpressions;

namespace Moji;

internal sealed partial class MainForm
{
    static ImageInput RemoteInput(Uri url)
    {
        string filename = Path.GetFileName(Uri.UnescapeDataString(url.AbsolutePath));
        return new(filename.Length == 0 ? "图片" : filename, Remote: url);
    }

    async Task SelectNetworkImage()
    {
        var address = EditorDialog.Input(this, palette, "插入网络图片", "图片网址", "插入",
            text => ImageInsertion.IsWebUrl(text, out _), "https://…");
        if (address != null && ImageInsertion.IsWebUrl(address, out var url))
            await InsertImage(RemoteInput(url));
    }

    async Task<bool> InsertImage(ImageInput input)
    {
        bool yaml = false;
        if (settings.AllowYamlImageUpload && (input.Remote == null ? settings.ApplyLocalImageRule : settings.ApplyRemoteImageRule)) {
            string header;
            if (large == null) {
                await Snapshot();
                header = liveText;
            } else {
                large.Flush();
                header = engine.Call(new { op = "read", offset = 0, limit = 1024 * 1024 }).GetProperty("text").GetString() ?? "";
            }
            yaml = ImageInsertion.YamlRequestsUpload(header);
        }
        string action = ImageInsertion.ActionFor(settings, input, yaml);
        if (currentPath.Length == 0 && ImageInsertion.NeedsDocument(action, input) && !await Save(false)) return false;
        string contextPath = currentPath.Length > 0 || BaseDirectory.Length == 0 ? currentPath : Path.Combine(BaseDirectory, NameOfDocument());
        string url = await ImageInsertion.Resolve(settings, contextPath, input, action);
        if (large != null) large.InsertImage(url);
        else browser?.Send(new { type = "insertImage", url });
        return true;
    }

    async Task InsertLocalImages(IEnumerable<string> paths)
    {
        foreach (string path in paths)
            if (!await InsertImage(new(Path.GetFileName(path), Local: path))) return;
    }

    async Task PasteFromClipboard()
    {
        if (Clipboard.ContainsFileDropList()) {
            var images = Clipboard.GetFileDropList().Cast<string>().Where(p => EditorBrowser.IsImage(p) && File.Exists(p)).ToArray();
            if (images.Length > 0) { await InsertLocalImages(images); return; }
        }
        string plain = Clipboard.ContainsText() ? Clipboard.GetText() : "";
        if (Clipboard.TryGetData<string>(DataFormats.Html, out var html) &&
            ClipboardImageUrl(html) is { } uri) {
            await InsertImage(RemoteInput(uri)); return;
        }
        if (Clipboard.ContainsImage() && (plain.Length == 0 || ImageInsertion.IsWebUrl(plain.Trim(), out _))) {
            if (ImageInsertion.IsWebUrl(plain.Trim(), out var location)) { await InsertImage(RemoteInput(location)); return; }
            using var image = Clipboard.GetImage();
            if (image != null) {
                using var data = new MemoryStream();
                image.Save(data, ImageFormat.Png);
                await InsertImage(new("粘贴图片.png", Bytes: data.ToArray())); return;
            }
        }
        if (plain.Length > 0) InsertText(plain);
    }

    // Only treat a single-image HTML fragment as an image paste. Pasting a copied
    // article (which may contain an image) should retain its normal text behavior.
    static Uri? ClipboardImageUrl(string html)
    {
        if (html.Length > 512 * 1024) return null;
        const string start = "<!--StartFragment-->", end = "<!--EndFragment-->";
        int first = html.IndexOf(start, StringComparison.OrdinalIgnoreCase), last = html.IndexOf(end, StringComparison.OrdinalIgnoreCase);
        if (first >= 0 && last >= first + start.Length) html = html[(first + start.Length)..last];
        var image = SingleClipboardImage().Match(html);
        if (!image.Success) return null;
        var src = ClipboardImageSource().Match(image.Groups["attrs"].Value);
        return src.Success && ImageInsertion.IsWebUrl(WebUtility.HtmlDecode(src.Groups["url"].Value), out var uri) ? uri : null;
    }

    [GeneratedRegex("""^\s*(?:<a\b[^>]*>\s*)?<img\b(?<attrs>(?:[^>"']|"[^"]*"|'[^']*')*)>\s*(?:</a>\s*)?$""", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex SingleClipboardImage();
    [GeneratedRegex("""\ssrc\s*=\s*(?:"(?<url>[^"]*)"|'(?<url>[^']*)'|(?<url>[^\s"'<>]+))""", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex ClipboardImageSource();
}
