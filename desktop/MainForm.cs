using System.Diagnostics;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;

namespace Moji;

internal sealed partial class MainForm : Form
{
    internal const long LargeThreshold=8L*1024*1024;
    const string DocumentFilter="Markdown 与文本文件|*.md;*.markdown;*.mdown;*.txt|所有文件|*.*";
    readonly AppSettings settings=AppSettings.Read();
    readonly Dictionary<Keys,string> keyBindings=[];
    readonly List<NavItem> outline=[];
    readonly SemaphoreSlim queue=new(1,1);
    EngineClient engine=null!;
    EditorBrowser? browser;
    LargeDocumentView? large;
    bool browserReady, dirty, source, closing, startupComplete, imported;
    string currentPath="", importDirectory="", engineText="", savedText="";
    string BaseDirectory=>currentPath.Length==0?importDirectory:Path.GetDirectoryName(currentPath)??"";

    public MainForm(string? initial)
    {
        BuildWindow();
        Shown+=(_,_)=>Enqueue(async ()=>{
            try {
                if(!string.IsNullOrWhiteSpace(initial)) await LoadDocument(Path.GetFullPath(initial),false);
                else await LoadDocument(null,false);
            } catch {
                if(browser==null && large==null) await LoadDocument(null,false);
                throw;
            } finally { startupComplete=true; }
            await CheckMarkdownAssociationOnFirstRun();
        });
        FormClosing+=(_,e)=>{
            if(closing) return;
            e.Cancel=true; Queue("exit");
        };
        FormClosed+=(_,_)=>{ StopFilePreviews(); large?.Dispose(); browser?.Dispose(); engine?.Dispose(); };
        AttachDocumentDrop(this);
    }

    protected override bool ProcessCmdKey(ref Message msg,Keys keyData)
    {
        if(preferences == null && startupComplete && keyBindings.TryGetValue(keyData,out var id) &&
            id != "tableDeleteRow") {Queue(id);return true;}
        return base.ProcessCmdKey(ref msg,keyData);
    }
    void Queue(string id)=>Enqueue(()=>Run(id));
    async void Enqueue(Func<Task> action)
    {
        await queue.WaitAsync();
        try { if(!closing && !IsDisposed) await action(); }
        catch(OperationCanceledException) { }
        catch(Exception e) {
            if(!IsDisposed) { details.Text=e.Message.Split('\n')[0]; EditorDialog.Notice(this,palette,Program.ProductName,e.Message); }
        } finally {queue.Release();}
    }
    async Task Run(string id)
    {
        if(!startupComplete && id!="exit")return;
        if(preferences != null && id is not ("settings" or "exit")) return;
        if(preferences != null && id == "exit" && !preferences.TrySave()) return;
        switch(id) {
            case "new": await OpenChecked(null,false);break;
            case "newWindow":
                Process.Start(new ProcessStartInfo(Application.ExecutablePath) { UseShellExecute = true });
                break;
            case "quickOpen":
                using (var picker = new QuickOpenDialog(this, settings, BaseDirectory, currentPath, IsDocument))
                    if (picker.ShowDialog(this) == DialogResult.OK) await OpenChecked(picker.SelectedPath, false);
                break;
            case "open": case "import":
                var path = DocumentPathDialog.Pick(this, palette, id == "open" ? "打开文档" : "导入为新文档",
                    PathPurpose.Open, BaseDirectory, filters: DocumentFilter);
                if(path != null) await OpenChecked(path,id=="import");
                break;
            case "save":case "saveAs": await Save(id=="saveAs");break;
            case "pdf":case "print":case "html":await Output(id);break;
            case "settings": ShowPreferences();break;
            case "zoomReset": case "zoomIn": case "zoomOut":
                ChangeZoom(id);
                break;
            case "exit":
                if (preferences != null && !preferences.TrySave()) return;
                if (await CanDiscard()) { closing = true; Close(); }
                break;
            case "sidebar":case "outline":case "files":
                if(id!="sidebar") filesVisible=id=="files";
                SetSidebarVisible(id!="sidebar" || !settings.Sidebar);break;
            case "image": await SelectImage();break;
            case "imageUrl": await SelectNetworkImage();break;
            case "table":
                var dimensions = await TableSizeDialog.Choose(this, browser ?? large?.ActivePreview, palette, settings.NightMode);
                if (dimensions is { } table)
                {
                    if (large != null) large.InsertTable(table.Columns, table.Rows);
                    else if (browserReady) browser!.Send(new { type = "insertTable", columns = table.Columns, rows = table.Rows });
                }
                break;
            case "paste":
                await PasteFromClipboard();
                break;
            case "pastePlain":
                if (Clipboard.ContainsText() && Clipboard.GetText() is { Length: > 0 } plain) InsertText(plain);
                break;
            default:
                if(large!=null) { if(!large.RunCommand(id)) details.Text="当前模式不支持此命令"; }
                else if(browserReady) browser!.Send(new{type="command",id});
                break;
        }
    }

    async Task OpenChecked(string? path,bool import)
    {
        if(path!=null && !File.Exists(path)) throw new FileNotFoundException("找不到文件："+path);
        if(preferences != null && !preferences.TrySave()) return;
        if(await CanDiscard() && ClosePreferences()) await LoadDocument(path,import);
    }
    async Task<bool> CanDiscard()
    {
        if(browserReady) await Snapshot();
        if(!dirty)return true;
        var choice=EditorDialog.Ask(this,palette,"未保存的更改","要保存对「"+NameOfDocument()+"」的更改吗？",
            ("保存", DialogResult.Yes), ("不保存", DialogResult.No), ("取消", DialogResult.Cancel));
        return choice==DialogResult.No || (choice==DialogResult.Yes && await Save(false));
    }
    async Task LoadDocument(string? path,bool import)
    {
        details.Text="正在打开…";panes.Enabled=false;
        try {
            bool lowMemory=settings.LowMemory;
            var pending=await Task.Run(()=>StageDocument(path,lowMemory));
            await MountDocument(path,import,pending.Engine,pending.Size,pending.Text);
        } finally {panes.Enabled=true;}
        if(large!=null)large.Focus();else browser?.Focus();
    }

    static (EngineClient Engine,long Size,string? Text) StageDocument(string? path,bool lowMemory)
    {
        // Stage incoming data in a second session. A decoding or sharing error must
        // leave the previous document (including any unsaved edits) fully usable.
        var next=new EngineClient();
        long size;
        string? data=null;
        try {
            var info=path==null?next.Call(new{op="new"}):next.Call(new{op="open",path});
            size=info.GetProperty("size").GetInt64();
            if(!lowMemory && size<LargeThreshold)data=ReadAll(next,size);
            else if(size>0)next.Call(new{op="read",offset=0,limit=32768});
        } catch {next.Dispose();throw;}
        return(next,size,data);
    }
    async Task MountDocument(string? path,bool import,EngineClient next,long size,string? data)
    {
        currentPath=import?"":path??""; importDirectory=import&&path!=null?Path.GetDirectoryName(path)??"":"";
        imported=import; dirty=import; outline.Clear();
        if(large!=null){documentHost.Controls.Remove(large);large.Dispose();large=null;}
        engine?.Dispose();engine=next;
        if(data==null) MountLarge(size);
        else {
            if(NeedsWindowedEditor(data))MountLarge(size);
            else {
                engineText=savedText=data;
                try {
                    if(browser==null) {
                        browser=new EditorBrowser{Dock=DockStyle.Fill};
                        browser.SetPreferences(settings);
                        browser.SetTheme(settings.Theme,settings.NightMode); documentHost.Controls.Add(browser);
                        SetDocumentInset(0);
                        browser.Message+=Receive;
                        await browser.StartAsync(); browserReady=true;
                    }
                    browser.BaseDirectory=BaseDirectory;
                    browser.DocumentUrl=DocumentUrl();
                    SendShortcuts();
                    browser.Send(new {type="load",text=data,source,defaultEol=path==null?settings.Editor.Newline:"\n"});
                    browser.Focus();
                } catch(Exception e) {
                    MountLarge(size);
                    details.Text="已切换到原生编辑模式："+e.GetBaseException().Message;
                }
            }
        }
        if(!import && path!=null)Remember(path);
        RefreshSide();UpdateState();ShowInfo(size);
    }

    static string ReadAll(EngineClient engine,long size)
    {
        var text=new StringBuilder(); long offset=0;
        while(offset<size) {
            var part=engine.Call(new{op="read",offset,limit=(int)Math.Min(size-offset,512*1024)});
            var end=part.GetProperty("end").GetInt64();
            if(end<=offset || part.GetProperty("start").GetInt64()!=offset) throw new IOException("读取文档时偏移不连续。");
            text.Append(part.GetProperty("text").GetString()); offset=end;
        }
        return text.ToString();
    }
    static bool NeedsWindowedEditor(string data)
    {
        int line=0,lines=1;char previous='\0';
        foreach(char ch in data){
            if(ch is '\n' or '\r'){
                if(!(ch=='\n' && previous=='\r') && ++lines>40000)return true;
                line=0;
            } else if(++line>128*1024)return true;
            previous=ch;
        }
        return false;
    }
    void MountLarge(long size)
    {
        if(browser!=null){browserReady=false;browser.Message-=Receive;documentHost.Controls.Remove(browser);browser.Dispose();browser=null;}
        engineText=savedText="";
        large=new LargeDocumentView(engine,settings){Dock=DockStyle.Fill};
        large.SetTheme(settings.Theme,settings.NightMode);
        large.ApplyPreferences();
        var mounted=large;
        large.SourceContextRequested += (point, selected) => ShowDocumentMenu(point, selected, false);
        large.HostMessage+=Receive;
        large.SetShortcuts(ShortcutMap());
        large.Edited+=modified=>{if(large==mounted)SetModified(modified);};
        large.StatusChanged+=s=>{if(large==mounted)details.Text=s;};
        large.ModeChanged+=()=>{if(large==mounted)UpdateState();};
        large.OutlineChanged+=items=>{
            if(large!=mounted)return;
            outline.Clear(); foreach(var it in items)outline.Add(new NavItem(it.Title,it.Level,it.Offset));
            if(!filesVisible)RefreshSide();
        };
        documentHost.Controls.Add(large);LayoutSidebar();large.OpenDocument(size);large.Focus();
    }
    async Task<string> Snapshot() => (await ReadSnapshot("snapshot")).Text;

    async Task<(string Text,JsonElement History)> ReadSnapshot(string request)
    {
        if(!browserReady)return ("",default);
        var msg=await browser!.RequestAsync(request,"snapshot");
        string text=msg.GetProperty("text").GetString()??"";
        SetModified(text!=savedText);
        msg.TryGetProperty("history",out var history);
        return (text,history);
    }
    void SetModified(bool modified)
    {
        bool changed=imported || modified;
        if(changed!=dirty){dirty=changed;UpdateState();}
    }
    string NameOfDocument()=>string.IsNullOrEmpty(currentPath)?"未命名.md":Path.GetFileName(currentPath);
    string? DocumentUrl()=>BaseDirectory.Length>0?ImageReferences.LocalUrl(Path.Combine(BaseDirectory,NameOfDocument())):null;
    void UpdateState()
    {
        Text=(dirty?"● ":"")+NameOfDocument()+"  ·  "+Program.ProductName;
        bool code=large?.IsSource??source;sourceButton.Checked=code;menuItems["source"].Checked=code;
        sourceButton.ToolTipText=code?"切换到排版模式":"切换到源代码模式";
    }
    void ShowInfo(long size)
    {
        if(large==null) details.Text="Markdown   ·   UTF-8   ·   "+(size<1024?size+" B":(size/1024d).ToString("0.#")+" KiB");
    }
    void Remember(string path)
    {
        settings.Recent.RemoveAll(x=>string.Equals(x,path,StringComparison.OrdinalIgnoreCase));settings.Recent.Insert(0,path);
        if(settings.Recent.Count>12)settings.Recent.RemoveRange(12,settings.Recent.Count-12);
        try {settings.Write();} catch(IOException){ details.Text="最近文件列表未能写入。"; }
    }

    async Task<bool> Save(bool pick)
    {
        string target=currentPath;
        OutputVersion? expectedTarget=null;
        if(pick || string.IsNullOrEmpty(target)) {
            string? path = DocumentPathDialog.PickSave(this, palette, "另存为", BaseDirectory,
                NameOfDocument(), "Markdown 文件|*.md|所有文件|*.*", "md", out var version);
            if (path == null) return false;
            target = path;
            expectedTarget = version;
        }
        // Freeze the active editor while taking its final snapshot and committing the file.
        panes.Enabled=false;
        try {
            large?.Flush();
            string textToSave="";
            ImageReferences.PathChange[] imageChanges=[];
            ImageReferences.HistoryChange[] historyChanges=[];
            LargeDocumentView.ImageMove? imageMove=null;
            string previous=BaseDirectory,destination=Path.GetDirectoryName(Path.GetFullPath(target))!;
            bool moving=previous.Length>0 && !string.Equals(previous,destination,StringComparison.OrdinalIgnoreCase);
            if(large==null){
                var snapshot=await ReadSnapshot(moving ? "moveSnapshot" : "saveSnapshot");
                textToSave=snapshot.Text;
                if(moving) {
                    historyChanges=await Task.Run(()=>ImageReferences.HistoryForSaveAs(snapshot.Text,previous,destination,snapshot.History));
                    textToSave=ImageReferences.ForSaveAs(snapshot.Text,previous,destination,out imageChanges);
                }
                if(engineText!=textToSave) {
                    engine.Call(new{op="edit",start=0,end=Encoding.UTF8.GetByteCount(engineText),text=textToSave});
                    engineText=textToSave;
                }
            } else if(moving) {
                try {imageMove=await Task.Run(()=>large.PrepareImageMove(previous,destination));}
                catch(LargeDocumentView.ImageMoveUnavailable ex) {
                    if(EditorDialog.Ask(this,palette,"图片路径",ex.Message+
                        "\n保留原文继续另存后，相对路径可能找不到图片或显示同名图片。建议取消并保存到原文件夹。",
                        ("取消",DialogResult.Cancel),("保留原文继续",DialogResult.OK))!=DialogResult.OK)return false;
                }
            }
            JsonElement Commit()=>engine.Call(new{op="save",path=target,expectedTarget});
            var result=await Task.Run(()=>imageMove==null ? Commit() : large!.SaveMoved(imageMove,Commit));
            currentPath=target; importDirectory=""; savedText=textToSave; imported=false; dirty=false;
            large?.MarkSaved(target);
            if(imageMove!=null)large!.ApplyImageMove(imageMove);
            if(browserReady){
                bool moved=!string.Equals(browser!.BaseDirectory,BaseDirectory,StringComparison.OrdinalIgnoreCase);
                browser.BaseDirectory=BaseDirectory;
                browser.DocumentUrl=DocumentUrl();
                browser.Send(new {type="saved",changes=moved ? imageChanges.Select(edit=>
                    new {start=edit.Start,end=edit.End,insert=edit.Insert}) : null,
                    history=historyChanges.Select(h=>new {undo=h.Undo,depth=h.Depth,start=h.Start,end=h.End,insert=h.Insert})});
            }
            Remember(target);UpdateState();RefreshSide();ShowInfo(result.GetProperty("size").GetInt64());
            return true;
        } finally {panes.Enabled=true;}
    }

    async Task Output(string format)
    {
        bool html = format == "html", pdf = format == "pdf";
        PrintSelection? printer = null;
        if (!html && !pdf) {
            printer = PrinterDialog.Pick(this, palette);
            if (printer == null) return;
            pdf = printer.ToPdf;
        }
        string? destination=null;
        OutputVersion version=default;
        if(pdf || html) {
            string extension = html ? "html" : "pdf";
            destination = DocumentPathDialog.PickSave(this, palette, html ? "导出 HTML" : "导出 PDF",
                BaseDirectory, Path.GetFileNameWithoutExtension(NameOfDocument()) + "." + extension,
                html ? "HTML 文件|*.html;*.htm" : "PDF 文件|*.pdf", extension, out version);
            if(destination == null) return;
            if(string.Equals(destination,currentPath,StringComparison.OrdinalIgnoreCase))
                throw new IOException("请选择与当前 Markdown 文档不同的导出文件。");
        }
        if(large!=null) {
            large.Flush();
            string context=currentPath.Length>0?currentPath:(BaseDirectory.Length>0?Path.Combine(BaseDirectory,"未命名.md"):"");
            await LargeDocumentOutput.RunAsync(engine,context,destination,this,settings,version,html,printer);
        } else if(browserReady) {
            if(html) {
                using var output = new HtmlExportFile(destination!, Path.GetFileNameWithoutExtension(NameOfDocument()), version);
                await output.Append(browser!);
                await output.Complete();
            } else if(pdf)await browser!.ExportPdfAsync(destination!, printer, version);
            else {
                var status=await browser!.PrintDocumentAsync(printer!);
                if(status!=CoreWebView2PrintStatus.Succeeded)throw new IOException("打印失败："+status);
            }
        }
        details.Text=destination != null?"已导出 "+Path.GetFileName(destination):"已提交打印";
    }

    void Receive(JsonElement msg)
    {
        string type=msg.GetProperty("type").GetString()??"";
        switch(type) {
            case "contextMenu": ShowBrowserContextMenu(msg);break;
            case "dismissContext":
                if (msg.TryGetProperty("session", out var session) && session.TryGetInt64(out long number) && number == documentMenuSession)
                    documentMenu?.Close();
                break;
            case "change":SetModified(msg.GetProperty("modified").GetBoolean());break;
            case "mode":source=msg.GetProperty("source").GetBoolean();UpdateState();break;
            case "outline":
                outline.Clear();
                foreach(var item in msg.GetProperty("items").EnumerateArray())
                    outline.Add(new NavItem(item.GetProperty("title").GetString()??"",item.GetProperty("level").GetInt32(),item.GetProperty("line").GetInt64()));
                if(!filesVisible)RefreshSide();break;
            case "status":details.Text=msg.GetProperty("message").GetString();break;
            case "copyTable":
                if (msg.TryGetProperty("text", out var raw) && raw.ValueKind == JsonValueKind.String && raw.GetString() is { Length: > 0 } copied)
                    Enqueue(() => { Clipboard.SetText(copied); return Task.CompletedTask; });
                break;
            case "resizeTable":
                if (!msg.TryGetProperty("token", out var token) || !token.TryGetInt32(out int ticket) ||
                    !msg.TryGetProperty("columns", out var columns) || !columns.TryGetInt32(out int c) || c < 1 ||
                    !msg.TryGetProperty("rows", out var rows) || !rows.TryGetInt32(out int r) || r < 1) break;
                var target = browser ?? large?.ActivePreview;
                Enqueue(async () => {
                    if (target == null || target.IsDisposed) return;
                    var size = await TableSizeDialog.Choose(this, target, palette, settings.NightMode, (c, r));
                    if (!target.IsDisposed)
                        target.Send(new { type = "tableDimensions", token = ticket, columns = size?.Columns, rows = size?.Rows });
                });
                break;
            case "requestCommand":
                string? cmd=msg.GetProperty("id").GetString();if(cmd!=null && menuItems.ContainsKey(cmd))Queue(cmd);break;
            case "link":
                var url=msg.GetProperty("url").GetString()??"";Enqueue(()=>FollowLink(url));break;
            case "pasteImage":
                var name=msg.GetProperty("name").GetString()??"粘贴图片.png";string encoded=msg.GetProperty("data").GetString()??"";
                Enqueue(()=>InsertImage(new(name, Bytes:Convert.FromBase64String(encoded))));break;
            case "pasteImageUrl":
                if(msg.TryGetProperty("url",out var imageUrl) && imageUrl.ValueKind==JsonValueKind.String &&
                    ImageInsertion.IsWebUrl(imageUrl.GetString()!,out var imageUri))
                    Enqueue(()=>InsertImage(RemoteInput(imageUri)));
                break;
        }
    }
    async Task FollowLink(string raw)
    {
        if(Uri.TryCreate(raw,UriKind.Absolute,out var uri) && uri.Scheme is "http" or "https" or "mailto"){
            Process.Start(new ProcessStartInfo(uri.AbsoluteUri){UseShellExecute=true});return;
        }
        string local=uri?.IsFile==true?uri.LocalPath:Uri.UnescapeDataString(raw.Split('#')[0]);
        if(!Path.IsPathFullyQualified(local)) {
            if(string.IsNullOrEmpty(BaseDirectory))throw new IOException("请先保存文档，再打开相对路径链接。");
            local=Path.GetFullPath(local,BaseDirectory);
        }
        if(!IsDocument(local)) throw new IOException("仅支持在编辑器中打开 Markdown 和纯文本文件。");
        await OpenChecked(local,false);
    }
    async Task SelectImage()
    {
        var path=DocumentPathDialog.Pick(this, palette, "插入本地图片", PathPurpose.Open, BaseDirectory,
            filters: "图片|*.png;*.jpg;*.jpeg;*.gif;*.webp;*.svg;*.bmp;*.avif;*.ico;*.apng;*.jfif");
        if(path != null) await InsertImage(new(Path.GetFileName(path),Local:path));
    }
    void InsertText(string text){if(large!=null)large.InsertText(text);else browser?.Send(new{type="insert",text});}
}
