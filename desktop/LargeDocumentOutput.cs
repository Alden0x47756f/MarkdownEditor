using System.Text;
using Microsoft.Web.WebView2.Core;
using PdfSharp.Pdf;
using PdfSharp.Pdf.IO;

namespace Moji;

internal static class LargeDocumentOutput
{
    public static Task RunAsync(EngineClient engine, string currentPath, string? destination, IWin32Window owner,
        AppSettings settings, OutputVersion version, bool html = false, PrintSelection? printer = null)
    {
        var theme = settings.Theme;
        bool nightMode = settings.NightMode;
        var palette = EditorThemes.Get(theme, nightMode);
        using var window = new EditorDialog(owner, html ? "导出无格式 HTML" : destination == null ? "打印文档" : "正在导出 PDF",
            palette, new Size(560, 400));
        var browser = new EditorBrowser
        {
            Dock = DockStyle.Fill, BaseDirectory = Path.GetDirectoryName(currentPath) ?? "",
            DocumentUrl = Path.IsPathFullyQualified(currentPath) ? ImageReferences.LocalUrl(currentPath) : null
        };
        browser.SetTheme(theme, nightMode);
        browser.SetPreferences(settings, forPrint: true);
        var footer = new Panel { Height = 44, Dock = DockStyle.Bottom, Padding = new(8), BackColor = palette.Surface, ForeColor = palette.Text };
        var label = new Label { Text = "正在准备排版…", AutoSize = true, Location = new(14, 14) };
        var cancel = window.Button("取消"); cancel.Dock = DockStyle.Right;
        footer.Controls.Add(label); footer.Controls.Add(cancel);
        window.Body.Padding = Padding.Empty;
        window.Body.Controls.Add(browser); window.Body.Controls.Add(footer);
        Exception? error = null;
        bool active = true;
        using var stop = new CancellationTokenSource();
        cancel.Click += (_, _) => { stop.Cancel(); cancel.Enabled = false; label.Text = "正在结束当前分段…"; };
        window.FormClosing += (_, e) => { if (active) { e.Cancel = true; stop.Cancel(); } };
        window.Shown += async (_, _) =>
        {
            var tempDir = Directory.CreateTempSubdirectory("MarkdownEditor-");
            string? destinationTemp = destination == null || html ? null : Path.Combine(Path.GetDirectoryName(Path.GetFullPath(destination))!, $".markdowneditor-{Guid.NewGuid():N}.pdf");
            try
            {
                await browser.StartAsync();
                long length = engine.Call(new { op = "stat" }).GetProperty("size").GetInt64();
                label.Text = "正在整理全文目录与引用链接…";
                var index = await Task.Run(() => OutputIndex.Build(engine, length, stop.Token, settings.Markdown.Strict), stop.Token);
                browser.Send(new { type = "exportContext", segmented = true, referenceDefinitions = index.ReferenceDefinitions, tocItems = index.TocItems });
                int segment = 0;
                using var output = destination == null || html ? null : new PdfDocument();
                using var htmlFile = html ? new HtmlExportFile(destination!, Path.GetFileNameWithoutExtension(currentPath), version) : null;
                using var sections = Segments(engine, length, stop.Token).GetEnumerator();
                while (await Task.Run(sections.MoveNext, stop.Token))
                {
                    stop.Token.ThrowIfCancellationRequested();
                    var part = sections.Current;
                    segment++;
                    label.Text = $"正在排版第 {segment} 段   ·   {part.End * 100d / Math.Max(1, length):0.#}%";
                    browser.Send(new { type = "load", text = part.Text, source = false, readOnly = true });
                    if (htmlFile != null) await htmlFile.Append(browser);
                    else if (output != null)
                    {
                        var section = Path.Combine(tempDir.FullName, "part.pdf");
                        if (!await browser.ExportPdfAsync(section, printer)) continue;
                        await Task.Run(() =>
                        {
                            using var pages = PdfReader.Open(section, PdfDocumentOpenMode.Import);
                            foreach (var page in pages.Pages)
                            {
                                stop.Token.ThrowIfCancellationRequested();
                                output.AddPage(page);
                            }
                        }, stop.Token);
                        File.Delete(section);
                    }
                    else
                    {
                        var result = await browser.PrintDocumentAsync(printer!);
                        if (result != CoreWebView2PrintStatus.Succeeded) throw new IOException($"打印机未接受第 {segment} 段（{result}）。");
                    }
                }
                stop.Token.ThrowIfCancellationRequested();
                if (htmlFile != null) await htmlFile.Complete(stop.Token);
                if (output != null)
                {
                    label.Text = "正在合并 PDF 页面…";
                    if (output.PageCount == 0) {
                        var page = output.AddPage();
                        page.Size = PdfSharp.PageSize.A4;
                        if (printer?.Landscape == true) page.Orientation = PdfSharp.PageOrientation.Landscape;
                    }
                    await Task.Run(() => output.Save(destinationTemp!));
                    stop.Token.ThrowIfCancellationRequested();
                    version.Publish(destinationTemp!, destination!);
                }
            }
            catch (OperationCanceledException ex) { error = ex; }
            catch (Exception ex) { error = ex; }
            finally
            {
                active = false;
                try { tempDir.Delete(true); if (destinationTemp != null) File.Delete(destinationTemp); }
                catch (IOException) { }
                window.Close();
            }
        };
        window.ShowDialog(owner);
        return error == null ? Task.CompletedTask : Task.FromException(error);
    }

    internal sealed record Part(string Text, long End);

    // Keep adjacent Markdown blocks together. A giant single block can exceed a
    // renderer's layout budget by itself; print that block in bounded literal sections.
    internal static IEnumerable<Part> Segments(EngineClient engine, long length, CancellationToken cancel = default,
        bool inspectImages = false, object? archive = null)
    {
        const int target = 64 * 1024, maximum = 192 * 1024;
        var batch = new StringBuilder();
        var block = new StringBuilder();
        var line = new StringBuilder();
        var context = new BlockContext();
        bool giant = false, longLine = false, firstLine = true, hasHeader = false;
        long offset = 0;
        Part NextPart(string value)
        {
            // The HTML, print and outline parsers each receive a stand-alone
            // string. A later thematic break cannot open YAML front matter.
            if (!hasHeader && value.StartsWith("---", StringComparison.Ordinal)) value = "\n" + value;
            hasHeader = false;
            return new(value, offset);
        }
        while (offset < length)
        {
            cancel.ThrowIfCancellationRequested();
            var read = engine.Call(new { op = "read", offset, limit = 64 * 1024, archive });
            var text = read.GetProperty("text").GetString()!;
            long next = read.GetProperty("end").GetInt64();
            if (next <= offset) throw new IOException("分段读取未返回新内容。");
            offset = next;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if (c == '\r' && i + 1 < text.Length && text[i + 1] == '\n') continue;
                line.Append(c == '\r' ? '\n' : c);
                bool complete = c is '\r' or '\n';
                if (!complete && (line.Length < target || char.IsHighSurrogate(c))) continue;
                var fragment = line.ToString();
                line.Clear();
                if (!complete) longLine = true;
                if (firstLine && complete && !longLine && fragment.TrimEnd() == "---")
                    hasHeader = HasHeaderEnd(engine, text, length, offset, maximum, archive);
                bool boundary = complete && !longLine && context.AfterLine(fragment.AsSpan().TrimEnd('\n'), firstLine && hasHeader);
                if (complete) { firstLine = false; longLine = false; }
                block.Append(fragment);
                if (block.Length >= maximum)
                {
                    if (batch.Length > 0) { yield return NextPart(batch.ToString()); batch.Clear(); }
                    yield return NextPart(inspectImages ? block.ToString() : Literal(block));
                    block.Clear();
                    giant = true;
                }
                if (!boundary) continue;
                if (giant)
                {
                    if (block.Length > 0) yield return NextPart(inspectImages ? block.ToString() : Literal(block));
                    giant = false;
                }
                else batch.Append(block);
                block.Clear();
                if (batch.Length >= target)
                {
                    var value = batch.ToString();
                    if (!string.IsNullOrWhiteSpace(value)) yield return NextPart(value);
                    batch.Clear();
                }
            }
        }
        block.Append(line);
        if (giant && block.Length > 0 && !inspectImages) batch.Append(Literal(block));
        else batch.Append(block);
        if (batch.Length > 0 && !string.IsNullOrWhiteSpace(batch.ToString())) yield return NextPart(batch.ToString());
    }

    private static bool HasHeaderEnd(EngineClient engine, string first, long length, long end, int maximum, object? archive)
    {
        // A lone opening rule must not disable every paragraph boundary in
        // a large file. Only look ahead as far as a single renderable block.
        var prefix = end == length ? first : engine.Call(new { op = "read", offset = 0, limit = 3 * maximum, archive })
            .GetProperty("text").GetString()!;
        using var lines = new StringReader(prefix);
        var count = lines.ReadLine()!.Length + 1;
        while (lines.ReadLine() is { } row && (count += row.Length + 1) < maximum)
            if (row.TrimEnd() is "---" or "...") return true;
        return false;
    }

    private static string Literal(StringBuilder block) => "    " + block.ToString().Replace("\n", "\n    ") + "\n";

    private sealed class BlockContext
    {
        char fence;
        int count;
        bool math, yaml;

        public bool AfterLine(ReadOnlySpan<char> line, bool opensHeader)
        {
            var trim = line.Trim();
            if (opensHeader) { yaml = true; return false; }
            if (yaml) { if (line.TrimEnd() is "---" or "...") yaml = false; return false; }
            if (fence != '\0')
            {
                if (trim.Length >= count && trim.IndexOfAnyExcept(fence) < 0) fence = '\0';
                return false;
            }
            if (trim.SequenceEqual("$$")) { math = !math; return false; }
            if (math) return false;
            if (trim.Length >= 3 && trim[0] is '~' or '\u0060')
            {
                int run = 1;
                while (run < trim.Length && trim[run] == trim[0]) run++;
                if (run >= 3) { fence = trim[0]; count = run; }
            }
            return trim.IsEmpty;
        }
    }
}
