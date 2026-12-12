using System.Net;
using System.Text;

namespace Moji;

// Keep at most one rendered section in memory and publish only a complete file.
internal sealed class HtmlExportFile : IDisposable
{
    readonly string destination, temporary;
    readonly OutputVersion version;
    readonly StreamWriter writer;

    public HtmlExportFile(string path, string title, OutputVersion version)
    {
        this.version = version;
        destination = Path.GetFullPath(path);
        temporary = Path.Combine(Path.GetDirectoryName(destination)!, $".markdowneditor-{Guid.NewGuid():N}.tmp");
        writer = new(new FileStream(temporary, FileMode.CreateNew, FileAccess.Write, FileShare.None, 65536, true), new UTF8Encoding(false));
        try {
            writer.WriteLine("<!doctype html>\n<html lang=\"zh-CN\">\n<head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>"
                + WebUtility.HtmlEncode(title) + "</title></head>\n<body>");
        } catch { Dispose(); throw; }
    }

    public async Task Append(EditorBrowser browser)
    {
        try {
            var message = await browser.RequestAsync("exportHtml", "htmlReady", ImageReferences.LocalUrl(destination));
            if (message.TryGetProperty("error", out var error)) throw new IOException("HTML 导出失败：" + error.GetString());
            await writer.WriteLineAsync(message.GetProperty("html").GetString());
        } finally { browser.Send(new { type = "exportEnd" }); }
    }

    public async Task Complete(CancellationToken cancel = default)
    {
        await writer.WriteLineAsync("</body>\n</html>");
        await writer.DisposeAsync();
        cancel.ThrowIfCancellationRequested();
        version.Publish(temporary, destination);
    }

    public void Dispose()
    {
        try { writer.Dispose(); }
        finally { File.Delete(temporary); }
    }
}
