// Included in [Code]. The wizard itself runs without either editor runtime.
const
  DesktopRuntimeName = '.NET 10 桌面运行时 (x64)';
  DesktopRuntimeUrl = 'https://aka.ms/dotnet/10.0/windowsdesktop-runtime-win-x64.exe';
  DesktopInstaller = 'windowsdesktop-runtime-win-x64.exe';
  WebViewRuntimeName = 'Microsoft Edge WebView2 运行时';
  WebViewRuntimeUrl = 'https://go.microsoft.com/fwlink/p/?LinkId=2124703';
  WebViewInstaller = 'MicrosoftEdgeWebView2Setup.exe';
  WebViewClientKey = 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';

var
#ifdef OfflineDir
  RuntimePage: TOutputProgressWizardPage;
#else
  RuntimePage: TDownloadWizardPage;
#endif

function DotNetRoot: String;
begin
  Result := GetEnv('DOTNET_ROOT_X64');
  if Result = '' then Result := GetEnv('DOTNET_ROOT');
  if Result <> '' then Exit;
  if RegQueryStringValue(HKLM32, 'SOFTWARE\dotnet\Setup\InstalledVersions\x64',
    'InstallLocation', Result) and (Result <> '') then Exit;
  Result := ExpandConstant('{commonpf64}\dotnet');
  if IsArm64 then Result := AddBackslash(Result) + 'x64';
end;

// A machine can have SDKs, console runtimes, x86 runtimes, and previews
// side by side. Match the frameworks the x64 apphost can actually resolve.
function LatestFramework(const Root, Framework, RequiredFile: String): Int64;
var
  Base, Folder: String;
  Entry: TFindRec;
  Version: Int64;
  Deps: AnsiString;
begin
  Result := 0;
  Base := AddBackslash(Root) + 'shared\' + Framework + '\';
  if FindFirst(Base + '10.0.*', Entry) then
  try
    repeat
      if StrToVersion(Entry.Name, Version) and (Version > Result) then
      begin
        Folder := Base + Entry.Name + '\';
        if FileExists(Folder + RequiredFile) and
          LoadStringFromFile(Folder + Framework + '.deps.json', Deps) and
          (Pos('".NETCoreApp,Version=v10.0/win-x64"', String(Deps)) > 0) then
          Result := Version;
      end;
    until not FindNext(Entry);
  finally
    FindClose(Entry);
  end;
end;

function HasDesktopRuntime: Boolean;
var
  Root, HostPath: String;
  Desktop: Int64;
  Entry: TFindRec;
  Version: Int64;
begin
  Root := DotNetRoot;
  Desktop := LatestFramework(Root, 'Microsoft.WindowsDesktop.App', 'System.Windows.Forms.dll');
  Result := False;
  if (Desktop = 0) or (LatestFramework(Root, 'Microsoft.NETCore.App', 'coreclr.dll') < Desktop) then Exit;
  HostPath := AddBackslash(Root) + 'host\fxr\';
  if FindFirst(HostPath + '*', Entry) then
  try
    repeat
      if StrToVersion(Entry.Name, Version) and (Version >= PackVersionComponents(10, 0, 0, 0)) and
        FileExists(HostPath + Entry.Name + '\hostfxr.dll') then
      begin
        Result := True;
        Exit;
      end;
    until not FindNext(Entry);
  finally
    FindClose(Entry);
  end;
end;

function HasWebViewAt(const RegistryRoot: Integer): Boolean;
var
  Value: String;
  Version: Int64;
begin
  Result := RegQueryStringValue(RegistryRoot, WebViewClientKey, 'pv', Value) and
    StrToVersion(Value, Version) and (Version > 0);
end;

function HasWebView: Boolean;
begin
  Result := HasWebViewAt(HKLM32) or HasWebViewAt(HKCU);
end;

procedure InitializePrerequisites;
begin
#ifdef OfflineDir
  RuntimePage := CreateOutputProgressPage('准备运行环境', '正在从离线安装包安装缺少的组件。');
#else
  RuntimePage := CreateDownloadPage('准备运行环境', '正在从 Microsoft 下载并安装缺少的组件。', nil);
  RuntimePage.ShowBaseNameInsteadOfUrl := True;
#endif
end;

function PrerequisiteStatus(const Name: String; Installed: Boolean): String;
begin
  if Installed then Result := Name + '  ·  已安装'
#ifdef OfflineDir
  else Result := Name + '  ·  将从安装包离线安装';
#else
  else Result := Name + '  ·  将联网下载并安装';
#endif
end;

function PrerequisiteSummary: String;
begin
  Result := '运行环境' + #13#10 + '    ' +
    PrerequisiteStatus(DesktopRuntimeName, HasDesktopRuntime) + #13#10 + '    ' +
    PrerequisiteStatus(WebViewRuntimeName, HasWebView);
end;

// The Microsoft URLs follow servicing updates. Validate the Authenticode trust
// chain, signer organization and signed product identity before running an EXE.
// Only fixed filenames reach this command; the temporary path is the working
// directory and is never interpolated into PowerShell source.
function IsTrustedRuntimeInstaller(const Filename: String; Desktop: Boolean): Boolean;
var
  Script, ProductTest: String;
  ExitCode: Integer;
begin
  if Desktop then
    ProductTest := '$p -like ''Microsoft Windows Desktop Runtime 10.0.* (x64)'''
  else
    ProductTest := '$p -eq ''Microsoft Edge Update'' -or $p -eq ''Microsoft Edge WebView2 Runtime''';
  Script :=
    '$ErrorActionPreference=''Stop''; ' +
    '$env:PSModulePath=Join-Path $PSHOME ''Modules''; ' +
    'Import-Module (Join-Path $env:PSModulePath ''Microsoft.PowerShell.Security\Microsoft.PowerShell.Security.psd1''); ' +
    '$f=Get-Item -LiteralPath ''.\' + Filename + '''; ' +
    '$s=Get-AuthenticodeSignature -LiteralPath $f.FullName; ' +
    '$p=$f.VersionInfo.ProductName; ' +
    'if ($s.Status -eq ''Valid'' -and $s.SignerCertificate.Subject -match ' +
    '''(^|,\s*)O=Microsoft Corporation(,|$)'' -and (' + ProductTest + ')) { exit 0 }; exit 1';
  Result := Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoLogo -NoProfile -NonInteractive -Command "' + Script + '"',
    ExpandConstant('{tmp}'), SW_HIDE, ewWaitUntilTerminated, ExitCode) and (ExitCode = 0);
end;

function InstallRuntime(Desktop: Boolean; var NeedsRestart: Boolean): String;
var
  Name, Url, Filename, Path: String;
  ExitCode: Integer;
  Started, Installed: Boolean;
begin
  Result := '';
  if Desktop then
  begin
    Name := DesktopRuntimeName;
    Url := DesktopRuntimeUrl;
    Filename := DesktopInstaller;
  end else
  begin
    Name := WebViewRuntimeName;
    Url := WebViewRuntimeUrl;
    Filename := WebViewInstaller;
  end;
  Path := ExpandConstant('{tmp}\') + Filename;
  RuntimePage.Show;
  try
    try
#ifdef OfflineDir
      RuntimePage.SetText('正在解压 ' + Name, '');
      ExtractTemporaryFile(Filename);
      if Desktop then Installed := SameText(GetSHA256OfFile(Path), '{#DesktopHash}')
      else Installed := SameText(GetSHA256OfFile(Path), '{#WebViewHash}');
      if not Installed then
      begin
        Result := Name + ' 安装文件校验失败，请重新复制离线安装包。';
        Exit;
      end;
#else
      RuntimePage.Clear;
      RuntimePage.Add(Url, Filename, '');
      RuntimePage.AbortButton.Visible := True;
      Log('Downloading ' + Name);
      RuntimePage.Download;
      RuntimePage.AbortButton.Visible := False;
      RuntimePage.SetText('正在验证 ' + Name, '');
      RuntimePage.SetProgress(0, 0);
      if not IsTrustedRuntimeInstaller(Filename, Desktop) then
      begin
        Result := '无法验证 ' + Name + ' 的 Microsoft 数字签名或产品信息。请检查网络连接和系统时间。';
        Exit;
      end;
#endif
      RuntimePage.SetText('正在安装 ' + Name, '请等待 Microsoft 安装程序完成。');
      if Desktop then
        Started := ShellExec('runas', Path, '/install /quiet /norestart', ExpandConstant('{tmp}'),
          SW_SHOWNORMAL, ewWaitUntilTerminated, ExitCode)
      else
        Started := Exec(Path, '/silent /install', ExpandConstant('{tmp}'),
          SW_SHOWNORMAL, ewWaitUntilTerminated, ExitCode);
      if not Started then
      begin
        if ExitCode = 1223 then Result := '已取消 ' + Name + ' 的安装授权。'
        else Result := '无法启动 ' + Name + ' 安装程序。' + SysErrorMessage(ExitCode);
        Exit;
      end;
      Log(Format('%s installer exit code: %d', [Name, ExitCode]));
      if (ExitCode = 3010) or (ExitCode = 1641) then
      begin
        NeedsRestart := True;
        Result := Name + ' 需要重新启动 Windows。重启后请再次打开此安装程序。';
        Exit;
      end;
      if Desktop then Installed := HasDesktopRuntime else Installed := HasWebView;
      if not Installed then
      begin
        Result := Format('未检测到 %s。Microsoft 安装程序返回 %d。', [Name, ExitCode]);
        if Desktop and ((GetEnv('DOTNET_ROOT_X64') <> '') or (GetEnv('DOTNET_ROOT') <> '')) then
          Result := Result + #13#10 + '请检查 DOTNET_ROOT_X64 或 DOTNET_ROOT 是否指向含 .NET 10 桌面运行时的 x64 目录。';
      end;
    except
#ifndef OfflineDir
      if RuntimePage.AbortedByUser then Result := '已取消下载 ' + Name + '。'
      else
#endif
      Result := Name + ' 准备失败。' + #13#10 + GetExceptionMessage;
    end;
  finally
    RuntimePage.Hide;
    DeleteFile(Path);
  end;
end;

function InstallPrerequisites(var NeedsRestart: Boolean): String;
begin
  repeat
    Result := '';
    if not HasDesktopRuntime then Result := InstallRuntime(True, NeedsRestart);
    if (Result = '') and not HasWebView then Result := InstallRuntime(False, NeedsRestart);
    if Result = '' then
    begin
      Log('Runtime check passed: Windows Desktop 10 x64 and WebView2 are installed.');
      Exit;
    end;
    Log(Result);
    if NeedsRestart or WizardSilent then Exit;
#ifndef OfflineDir
    if RuntimePage.AbortedByUser then Exit;
#endif
  until MsgBox(Result, mbError, MB_RETRYCANCEL) <> IDRETRY;
end;
