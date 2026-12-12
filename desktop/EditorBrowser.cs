using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System.Text.Json;

namespace Moji;

internal sealed class EditorBrowser : WebView2
{
    const string Origin = "https://editor.local";
    static readonly Dictionary<string,string> ImageTypes = new(StringComparer.OrdinalIgnoreCase) {
        [".png"]="image/png", [".jpg"]="image/jpeg", [".jpeg"]="image/jpeg",
        [".gif"]="image/gif", [".webp"]="image/webp", [".svg"]="image/svg+xml",
        [".bmp"]="image/bmp", [".ico"]="image/x-icon", [".avif"]="image/avif",
        [".apng"]="image/apng", [".jfif"]="image/jpeg"
    };
    static Task<CoreWebView2Environment>? environment;
    readonly TaskCompletionSource ready = new(TaskCreationOptions.RunContinuationsAsynchronously);
    readonly Dictionary<string,(string Kind,TaskCompletionSource<JsonElement> Task)> requests = [];
    Task? startup;
    string themeId = "meta";
    bool nightMode;
    AppSettings? documentSettings;
    bool outputOnly;
    int sidebarPixels;

    internal void SetSidebarInset(int pixels, int duration)
    {
        sidebarPixels = pixels;
        if (ready.Task.IsCompletedSuccessfully)
            Send(new { type = "sidebarInset", pixels, duration });
    }

    internal void SetPreferences(AppSettings value, bool forPrint = false)
    {
        documentSettings = value;
        outputOnly = forPrint;
        if (ready.Task.IsCompletedSuccessfully) SendPreferences();
    }

    void SendPreferences()
    {
        if (documentSettings is not { } prefs) return;
        ZoomFactor = outputOnly ? 1 : prefs.ZoomPercent / 100d;
        Send(new { type = "preferences", editor = prefs.Editor, markdown = prefs.Markdown, fontSize = prefs.CustomFontSize });
    }
    public void SetTheme(string id, bool night)
    {
        themeId = EditorThemes.Normalize(id);
        nightMode = night;
        DefaultBackgroundColor = EditorThemes.Get(themeId, night).Paper;
        if (ready.Task.IsCompletedSuccessfully) Send(new { type = "theme", theme = themeId, nightMode });
    }
    public event Action<JsonElement>? Message;
    public event Action<IEnumerable<string>>? FilesDropped;
    [System.ComponentModel.DesignerSerializationVisibility(System.ComponentModel.DesignerSerializationVisibility.Hidden)]
    public string BaseDirectory {get;set;} = "";
    [System.ComponentModel.DesignerSerializationVisibility(System.ComponentModel.DesignerSerializationVisibility.Hidden)]
    public string? DocumentUrl {get;set;}
    public static bool IsImage(string path) => ImageTypes.ContainsKey(Path.GetExtension(path));
    internal static string ImageMediaType(string path) => ImageTypes[Path.GetExtension(path)];
    public Task StartAsync() => startup ??= InitializeBrowser();

    internal void WatchMenu(long session)
    {
        if (session != 0 && ready.Task.IsCompletedSuccessfully)
            Send(new { type = "watchMenu", session });
    }

    async Task InitializeBrowser()
    {
        environment ??= CoreWebView2Environment.CreateAsync(null,Path.Combine(AppSettings.Folder,"WebView"));
        await EnsureCoreWebView2Async(await environment);
        var core = CoreWebView2;
        var settings = core.Settings;
        settings.AreDevToolsEnabled = false;
        settings.AreBrowserAcceleratorKeysEnabled = false;
        settings.AreDefaultContextMenusEnabled = false;
        settings.IsStatusBarEnabled = false;
        settings.IsZoomControlEnabled = false;
        core.SetVirtualHostNameToFolderMapping("editor.local",Path.Combine(AppContext.BaseDirectory,"web"),CoreWebView2HostResourceAccessKind.DenyCors);
        core.AddWebResourceRequestedFilter("https://document.local/*",CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += ServeImage;
        core.WebMessageReceived += (_,e) => {
            if (new Uri(e.Source).GetLeftPart(UriPartial.Authority) != Origin) return;
            using var json = JsonDocument.Parse(e.WebMessageAsJson);
            var msg = json.RootElement.Clone();
            string? type = msg.GetProperty("type").GetString();
            if (type=="documentDrop") {
                if (e.AdditionalObjects is {Count: >0} dropped)
                    FilesDropped?.Invoke(dropped.OfType<CoreWebView2File>().Select(file=>file.Path).ToArray());
                return;
            }
            if (type=="dismissMenu")
            {
                if (FindForm()?.MainMenuStrip is EditorMenuStrip menu &&
                    msg.TryGetProperty("session",out var value) && value.TryGetInt64(out long session))
                    menu.DismissFromBrowser(session);
                return;
            }
            if (type=="ready")
            {
                Send(new { type = "theme", theme = themeId, nightMode });
                SendPreferences();
                Send(new { type = "sidebarInset", pixels = sidebarPixels, duration = 0 });
                ready.TrySetResult();
                if (FindForm()?.MainMenuStrip is EditorMenuStrip menu) WatchMenu(menu.OpenSession);
            }
            if (msg.TryGetProperty("token",out var field) && field.ValueKind == JsonValueKind.String &&
                requests.TryGetValue(field.GetString()!,out var waiting) && waiting.Kind==type)
                waiting.Task.TrySetResult(msg);
            Message?.Invoke(msg);
        };
        core.NavigationStarting += (_,e) => {
            if (!e.Uri.Equals(Origin+"/index.html",StringComparison.OrdinalIgnoreCase)) e.Cancel=true;
        };
        core.NewWindowRequested += (_,e) => e.Handled = true;
        core.PermissionRequested += (_,e) => {
            e.State = e.PermissionKind==CoreWebView2PermissionKind.ClipboardRead && e.Uri.StartsWith(Origin+"/",StringComparison.OrdinalIgnoreCase)
                ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
        };
        core.NavigationCompleted += (_,e) => { if (!e.IsSuccess) ready.TrySetException(new IOException("无法打开编辑界面："+e.WebErrorStatus)); };
        await core.AddScriptToExecuteOnDocumentCreatedAsync("""
            // Chromium owns these input windows. Tell the host about the first
            // interaction after a menu opens, without cancelling the editor event.
            let menuSession = 0;
            chrome.webview.addEventListener('message', ({data}) => {
                if (data.type === 'watchMenu') menuSession = data.session;
            });
            function dismissMenu() {
                if (!menuSession) return;
                chrome.webview.postMessage({type: 'dismissMenu', session: menuSession});
                menuSession = 0;
            }
            for (const name of ['pointerdown', 'wheel', 'scroll'])
                window.addEventListener(name, dismissMenu, { capture: true, passive: true });
            """);
        var initialAppearance = JsonSerializer.Serialize(new { theme = themeId, nightMode });
        await core.AddScriptToExecuteOnDocumentCreatedAsync("window.__editorAppearance = " + initialAppearance + ";");
        core.Navigate(Origin+"/index.html");
        await ready.Task.WaitAsync(TimeSpan.FromSeconds(30));
    }

    void ServeImage(object? sender,CoreWebView2WebResourceRequestedEventArgs e)
    {
        var uri = new Uri(e.Request.Uri);
        var env = CoreWebView2.Environment;
        try {
            if (uri.AbsolutePath!="/resource" || !uri.Query.StartsWith("?path=",StringComparison.Ordinal) ||
                e.ResourceContext!=CoreWebView2WebResourceContext.Image || e.Request.Method!="GET")
                throw new FileNotFoundException();
            string source = Uri.UnescapeDataString(uri.Query[6..]);
            if (source.StartsWith("file:",StringComparison.OrdinalIgnoreCase)) source = new Uri(source).LocalPath;
            if (string.IsNullOrEmpty(source) || !IsImage(source)) throw new FileNotFoundException();
            if (!Path.IsPathFullyQualified(source) && string.IsNullOrEmpty(BaseDirectory)) throw new FileNotFoundException();
            string path = Path.IsPathFullyQualified(source) ? source : Path.GetFullPath(source,BaseDirectory);
            var stream = new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete);
            e.Response = env.CreateWebResourceResponse(stream,200,"OK","Content-Type: "+ImageTypes[Path.GetExtension(path)]+"\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff");
        } catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException or UriFormatException or NotSupportedException) {
            e.Response = env.CreateWebResourceResponse(null,404,"Not Found","Cache-Control: no-store");
        }
    }

    public void Send(object message) => CoreWebView2.PostWebMessageAsJson(JsonSerializer.Serialize(message));

    public async Task<JsonElement> RequestAsync(string type,string reply, string? outputUrl = null)
    {
        string token = Guid.NewGuid().ToString("N");
        var completion = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
        requests[token] = (reply,completion);
        try { Send(new {type,token,baseUrl=DocumentUrl,outputUrl}); return await completion.Task.WaitAsync(TimeSpan.FromSeconds(45)); }
        finally { requests.Remove(token); }
    }

    async Task<bool> PrepareOutputAsync()
    {
        var response = await RequestAsync("export","exportReady");
        if (response.TryGetProperty("error", out var error)) throw new IOException("排版失败：" + error.GetString());
        if (response.TryGetProperty("empty", out var empty) && empty.GetBoolean()) return false;
        if (response.TryGetProperty("missing",out var missing) && missing.GetArrayLength()>0)
            throw new IOException("以下图片未能加载。请检查图片位置或网络连接后重试。\n\n"+
                                    string.Join("\n",missing.EnumerateArray().Take(12).Select(x=>x.GetString())));
        // WebView2 paints the page margins outside CSS with the controller background.
        DefaultBackgroundColor = Color.White;
        return true;
    }

    void FinishOutput()
    {
        DefaultBackgroundColor = EditorThemes.Get(themeId, nightMode).Paper;
        Send(new { type = "exportEnd" });
    }

    public async Task<CoreWebView2PrintStatus> PrintDocumentAsync(PrintSelection printer)
    {
        try {
            if (!await PrepareOutputAsync()) return CoreWebView2PrintStatus.Succeeded;
            return await CoreWebView2.PrintAsync(printer.Apply(CoreWebView2.Environment));
        } finally { FinishOutput(); }
    }

    public async Task<bool> ExportPdfAsync(string path, PrintSelection? printer = null, OutputVersion version = default)
    {
        string temp = Path.Combine(Path.GetDirectoryName(Path.GetFullPath(path))!,Guid.NewGuid()+".pdf");
        try {
            if (!await PrepareOutputAsync()) return false;
            var settings = printer?.Apply(CoreWebView2.Environment) ?? CoreWebView2.Environment.CreatePrintSettings();
            // Use A4 directly instead of scaling an A4 layout onto US Letter.
            settings.PageWidth = 210 / 25.4;
            settings.PageHeight = 297 / 25.4;
            settings.ShouldPrintBackgrounds = true;
            settings.ShouldPrintHeaderAndFooter = false;
            if (!await CoreWebView2.PrintToPdfAsync(temp,settings)) throw new IOException("PDF 生成失败。");
            version.Publish(temp,path);
            return true;
        } finally { FinishOutput(); File.Delete(temp); }
    }
}
