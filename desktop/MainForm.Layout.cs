using System.Diagnostics;
using System.Drawing.Drawing2D;

namespace Moji;

internal sealed partial class MainForm
{
    readonly EditorMenuStrip menu=new(){Dock=DockStyle.Top,Padding=new Padding(9,4,0,4),BackColor=Color.White};
    EditorTitleBar titleBar=null!;
    readonly Dictionary<string,ToolStripMenuItem> menuItems=[];
    readonly Panel panes = new() { Dock = DockStyle.Fill };
    readonly Panel documentHost = new() { Dock = DockStyle.Fill };
    readonly Panel sidebar = new() { TabStop = false };
    readonly Panel divider = new() { Dock = DockStyle.Right, Cursor = Cursors.VSplit, AccessibleName = "调整侧边栏宽度" };
    readonly System.Windows.Forms.Timer sidebarAnimation = new() { Interval = 15 };
    const double SidebarDurationMs = 200;
    double expandedSidebarWidth = 235, sidebarPhase, sidebarStartPhase;
    long sidebarStartedAt;
    int? dragSidebarFrom;
    int dragSidebarWidth;
    readonly SidebarListBox listing=new(){Dock=DockStyle.Fill,DrawMode=DrawMode.OwnerDrawFixed,IntegralHeight=false,BorderStyle=BorderStyle.None,ItemHeight=30,Margin=Padding.Empty};
    readonly SidebarScrollBar sidebarScroll=new();
    readonly StatusStrip footer=new(){Dock=DockStyle.Bottom,Padding=new Padding(8,2,16,2),SizingGrip=false};
    readonly TableLayoutPanel nav=new(){Dock=DockStyle.Fill,ColumnCount=1,RowCount=2,Margin=Padding.Empty,GrowStyle=TableLayoutPanelGrowStyle.FixedSize};
    readonly TableLayoutPanel tabs=new(){Dock=DockStyle.Fill,ColumnCount=2,RowCount=1,Margin=Padding.Empty};
    readonly SidebarTab outlineTab=new("大纲"), filesTab=new("文件");
    readonly ToolStripStatusLabel details=new(){Spring=true,TextAlign=ContentAlignment.MiddleRight,ForeColor=Color.FromArgb(91,102,112)};
    readonly ToolStripButton sideButton=new(){DisplayStyle=ToolStripItemDisplayStyle.Image,ToolTipText="展开或收起侧边栏",AccessibleName="切换侧边栏"};
    readonly ToolStripButton sourceButton=new(){DisplayStyle=ToolStripItemDisplayStyle.Image,ToolTipText="切换源代码模式",AccessibleName="源代码模式"};
    bool filesVisible;
    sealed record NavItem(string Text,int Level,long Target,string? FilePath=null)
    {
        public DateTime? Modified {get;set;}
        public string Summary {get;set;}="";
        public bool PreviewReady {get;set;}
        public long ByteLength {get;set;}
        public override string ToString()=>Text;
    }

    static Bitmap Symbol(bool code, Color color)
    {
        var bmp=new Bitmap(22,22);
        using var g=Graphics.FromImage(bmp); g.SmoothingMode=SmoothingMode.AntiAlias;
        using var pen=new Pen(color,1.6f){StartCap=LineCap.Round,EndCap=LineCap.Round,LineJoin=LineJoin.Round};
        if(code) {
            g.DrawLines(pen,new[]{new PointF(6.5f,7),new PointF(2.5f,11),new PointF(6.5f,15)});
            g.DrawLine(pen,12.5f,5,9.5f,17);
            g.DrawLines(pen,new[]{new PointF(15.5f,7),new PointF(19.5f,11),new PointF(15.5f,15)});
        } else { g.DrawRectangle(pen,2.5f,4,17,14); g.DrawLine(pen,8.5f,4,8.5f,18); }
        return bmp;
    }

    void BuildWindow()
    {
        SuspendLayout();
        AutoScaleDimensions=new SizeF(96,96);AutoScaleMode=AutoScaleMode.Dpi;
        Text=Program.ProductName; Font=new Font("Microsoft YaHei UI",9F); MinimumSize=new Size(660,440);
        Size=new Size(1100,755); StartPosition=FormStartPosition.CenterScreen; BackColor=Color.White;
        MainMenuStrip=menu; menu.Renderer=EditorMenuRenderer.Shared;
        footer.Renderer=EditorMenuRenderer.Shared;
        footer.Items.AddRange([sideButton,sourceButton,details]);
        sideButton.Click+=(_,_)=>Queue("sidebar"); sourceButton.Click+=(_,_)=>Queue("source");
        panes.Size=ClientSize;
        nav.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,100));
        nav.RowStyles.Add(new RowStyle(SizeType.Absolute,43)); nav.RowStyles.Add(new RowStyle(SizeType.Percent,100));
        tabs.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,50)); tabs.ColumnStyles.Add(new ColumnStyle(SizeType.Percent,50));
        filesTab.TabIndex=0;outlineTab.TabIndex=1;
        var navigationBody=new Panel{Dock=DockStyle.Fill,Margin=Padding.Empty,TabStop=false};
        navigationBody.Controls.Add(listing);navigationBody.Controls.Add(sidebarScroll);
        tabs.Controls.Add(filesTab,0,0); tabs.Controls.Add(outlineTab,1,0); nav.Controls.Add(tabs,0,0); nav.Controls.Add(navigationBody,0,1);
        sidebar.Controls.Add(nav);
        sidebar.Controls.Add(divider);
        panes.Controls.Add(documentHost);
        panes.Controls.Add(sidebar);
        sidebar.BringToFront();
        sidebarScroll.Attach(listing);
        ConfigureNavigationList();
        outlineTab.Click+=(_,_)=>Queue("outline"); filesTab.Click+=(_,_)=>Queue("files");
        foreach(var tab in new[]{filesTab,outlineTab}) {
            tab.PreviewKeyDown+=(_,e)=>{if(e.KeyCode is Keys.Left or Keys.Right)e.IsInputKey=true;};
            tab.KeyDown+=(_,e)=>{
                if(e.KeyCode is not (Keys.Left or Keys.Right))return;
                var target=e.KeyCode==Keys.Left?filesTab:outlineTab;
                target.Focus();target.PerformClick();e.Handled=e.SuppressKeyPress=true;
            };
        }
        listing.MouseClick+=(_,e)=>{if(e.Button==MouseButtons.Left && listing.IndexFromPoint(e.Location)>=0) NavigateSelection();};
        listing.KeyDown+=(_,e)=>{if(e.KeyCode==Keys.Enter){e.Handled=e.SuppressKeyPress=true;NavigateSelection();}};
        titleBar=new EditorTitleBar(this,menu);
        Controls.Add(panes); Controls.Add(footer); Controls.Add(titleBar);
        foreach(var group in Commands.All.GroupBy(x=>x.Group)) {
            var top=new EditorMenuItem(group.Key); menu.Items.Add(top);
            ((EditorMenuDropDown)top.DropDown).ShowCheckMargin=group.Key=="视图";
            foreach(var cmd in group) {
                if(cmd.Id is "save" or "pdf" or "settings" or "cut" or "quote" or "codeBlock" or "outline") top.DropDownItems.Add(new ToolStripSeparator());
                var entry=new EditorMenuItem(cmd.Title); menuItems.Add(cmd.Id,entry); top.DropDownItems.Add(entry);
                if(cmd.Id=="recent"){entry.DropDownOpening+=(_,_)=>RecentMenu();entry.DropDownItems.Add(new EditorMenuItem("暂无最近文件"){Enabled=false});}
                else entry.Click+=(_,_)=>Queue(cmd.Id);
            }
        }
        AddThemeMenu(); ApplyAppearance();
        ApplySettings(); RefreshSide();
        sidebarPhase = settings.Sidebar ? 1 : 0;
        sidebarAnimation.Tick += (_, _) => AdvanceSidebar();
        Disposed += (_, _) => sidebarAnimation.Dispose();
        panes.SizeChanged += (_, _) => LayoutSidebar();
        panes.DpiChangedAfterParent += (_, _) => LayoutSidebar();
        divider.MouseDown += (_, e) => {
            if (e.Button != MouseButtons.Left || sidebarAnimation.Enabled) return;
            dragSidebarFrom = divider.PointToScreen(e.Location).X;
            dragSidebarWidth = sidebar.Width - divider.Width;
            divider.Capture = true;
        };
        divider.MouseMove += (_, e) => {
            if (dragSidebarFrom is not int start || !divider.Capture) return;
            expandedSidebarWidth = Math.Clamp((dragSidebarWidth + divider.PointToScreen(e.Location).X - start)
                * 96d / panes.DeviceDpi, 158, Math.Max(158, panes.ClientSize.Width * 96d / panes.DeviceDpi - 302));
            LayoutSidebar();
        };
        divider.MouseUp += (_, _) => divider.Capture = false;
        divider.MouseCaptureChanged += (_, _) => { if (!divider.Capture) dragSidebarFrom = null; };
        LayoutSidebar();
        ResumeLayout(true);
        Load+=(_,_)=>{
            var area=Screen.FromControl(this).WorkingArea;
            Size=new Size(Math.Min(Width,area.Width),Math.Min(Height,area.Height));
            CenterToScreen();
        };
    }

    int SidebarWidth()
    {
        int available = Math.Max(0, panes.ClientSize.Width - panes.LogicalToDeviceUnits(300));
        return Math.Min(available, (int)Math.Round(expandedSidebarWidth * panes.DeviceDpi / 96d) + panes.LogicalToDeviceUnits(2));
    }

    void LayoutSidebar()
    {
        divider.Width = panes.LogicalToDeviceUnits(2);
        PositionSidebar();
        SetDocumentInset(0);
    }

    void PositionSidebar()
    {
        int width = SidebarWidth();
        double eased = sidebarPhase * sidebarPhase * (3 - 2 * sidebarPhase);
        int visible = (int)Math.Round(width * eased);
        sidebar.SetBounds(visible - width, 0, width, panes.ClientSize.Height);
        sidebar.Visible = settings.Sidebar || sidebarPhase > 0;
        large?.PositionSource(visible, sidebarAnimation.Enabled);
    }

    void SetDocumentInset(int duration)
    {
        int target = settings.Sidebar ? SidebarWidth() : 0;
        browser?.SetSidebarInset(target, duration);
        large?.SetSidebarInset(target, duration);
    }

    void SetSidebarVisible(bool show)
    {
        if (show == settings.Sidebar) { RefreshSide(); return; }
        settings.Sidebar = show;
        divider.Capture = false;
        sidebarStartPhase = sidebarPhase;
        sidebarStartedAt = Stopwatch.GetTimestamp();
        sidebarAnimation.Start();
        PositionSidebar();
        SetDocumentInset((int)Math.Round(Math.Abs((show ? 1 : 0) - sidebarStartPhase) * SidebarDurationMs));
        RefreshSide();
        settings.Write();
    }

    void AdvanceSidebar()
    {
        double elapsed = Stopwatch.GetElapsedTime(sidebarStartedAt).TotalMilliseconds / SidebarDurationMs;
        sidebarPhase = Math.Clamp(sidebarStartPhase + (settings.Sidebar ? elapsed : -elapsed), 0, 1);
        bool finished = settings.Sidebar ? sidebarPhase == 1 : sidebarPhase == 0;
        if (finished) sidebarAnimation.Stop();
        PositionSidebar();
        if (finished && !settings.Sidebar) RefreshSide();
    }

    void ApplySettings()
    {
        keyBindings.Clear();
        foreach(var cmd in Commands.All) {
            var keys=settings.Shortcut(cmd);
            menuItems[cmd.Id].ShortcutKeyDisplayString=Commands.KeyText(keys);
            if(keys!=Keys.None) keyBindings[keys]=cmd.Id;
        }
        if(browserReady) SendShortcuts();
        large?.SetShortcuts(ShortcutMap());
        browser?.SetPreferences(settings);
        large?.ApplyPreferences();
    }
    void ChangeZoom(string command)
    {
        var levels = AppSettings.ZoomLevels;
        var step = Array.IndexOf(levels, settings.ZoomPercent);
        var next = command == "zoomReset" ? 100 :
            levels[Math.Clamp(step + (command == "zoomIn" ? 1 : -1), 0, levels.Length - 1)];
        if (next == settings.ZoomPercent) return;
        settings.ZoomPercent = next;
        browser?.SetPreferences(settings);
        large?.ApplyPreferences();
        settings.Write();
    }
    Dictionary<string,string> ShortcutMap()=>keyBindings.ToDictionary(x=>Commands.KeyText(x.Key),x=>x.Value);
    void SendShortcuts() => browser?.Send(new {type="settings",shortcuts=ShortcutMap()});
    void RecentMenu()
    {
        var list=menuItems["recent"]; list.DropDownItems.Clear();
        foreach(string path in settings.Recent) {
            var entry=new EditorMenuItem(path.Replace("&","&&")){ToolTipText=path}; entry.Click+=(_,_)=>Enqueue(()=>OpenChecked(path,false));
            list.DropDownItems.Add(entry);
        }
        if(list.DropDownItems.Count==0) list.DropDownItems.Add(new EditorMenuItem("暂无最近文件"){Enabled=false});
    }

    void RefreshSide()
    {
        bool show=settings.Sidebar;
        sideButton.Checked=show; menuItems["sidebar"].Checked=show;
        menuItems["outline"].Checked=show && !filesVisible; menuItems["files"].Checked=show && filesVisible;
        outlineTab.SetSelected(!filesVisible);filesTab.SetSelected(filesVisible);
        listing.AccessibleName=filesVisible?"所在目录的文件":"文档大纲";
        if (!show && sidebarAnimation.Enabled) return; // Keep the outgoing list visible until the last frame.
        SizeNavigationRows();
        if(show && filesVisible){RefreshFileCards();return;}
        StopFilePreviews();
        listing.BeginUpdate();
        try {
            listing.Items.Clear();
            if(show)foreach(var item in outline)listing.Items.Add(item);
        } finally {listing.EndUpdate();}
    }
    static bool IsDocument(string path)=>Path.GetExtension(path).ToLowerInvariant() is ".md" or ".markdown" or ".mdown" or ".txt";
    void NavigateSelection()
    {
        if(listing.SelectedItem is not NavItem item) return;
        if(item.FilePath!=null) {if(!string.Equals(item.FilePath,currentPath,StringComparison.OrdinalIgnoreCase)) Enqueue(()=>OpenChecked(item.FilePath,false));}
        else if(large!=null) {large.Jump(item.Target);large.Focus();}
        else browser?.Send(new{type="goto",line=item.Target});
    }
}
