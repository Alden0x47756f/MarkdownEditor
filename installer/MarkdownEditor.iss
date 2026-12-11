#ifndef InstallerAppId
  #define InstallerAppId "MarkdownEditor.Windows.x64"
#endif
#ifndef ShortcutName
  #define ShortcutName "MarkdownEditor"
#endif
#ifndef SetupBaseName
  #define SetupBaseName "MarkdownEditor-" + AppVersion + "-Setup-x64"
#endif

[Setup]
AppId={#InstallerAppId}
AppName=MarkdownEditor
AppVersion={#AppVersion}
AppPublisher=MarkdownEditor contributors
AppPublisherURL=https://github.com/Alden0x47756f/MarkdownEditor
DefaultDirName={localappdata}\Programs\MarkdownEditor
DisableDirPage=no
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0.14393
OutputDir={#OutputDir}
OutputBaseFilename={#SetupBaseName}
SetupIconFile=..\assets\MarkdownEditor.ico
UninstallDisplayIcon={app}\MarkdownEditor.exe
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
VersionInfoProductName=MarkdownEditor
VersionInfoDescription=MarkdownEditor 安装程序
VersionInfoVersion={#AppVersion}
CloseApplications=yes
RestartApplications=no
ChangesAssociations=yes

[Languages]
Name: "zhCN"; MessagesFile: "{#ChineseLanguageFile}"

[Tasks]
Name: "desktopicon"; Description: "在桌面创建快捷方式"; GroupDescription: "快捷方式"
Name: "startmenuicon"; Description: "将 MarkdownEditor 添加到开始菜单"; GroupDescription: "快捷方式"

[Files]
#ifdef OfflineDir
Source: "{#OfflineDir}\desktop.exe"; DestName: "windowsdesktop-runtime-win-x64.exe"; Flags: dontcopy nocompression
Source: "{#OfflineDir}\webview.exe"; DestName: "MicrosoftEdgeWebView2Setup.exe"; Flags: dontcopy nocompression
#endif
Source: "{#PayloadDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs
Source: "translation-license.txt"; DestDir: "{app}\licenses"; Flags: ignoreversion

[Icons]
Name: "{userdesktop}\{#ShortcutName}"; Filename: "{app}\MarkdownEditor.exe"; WorkingDir: "{app}"; Tasks: desktopicon
Name: "{userprograms}\{#ShortcutName}"; Filename: "{app}\MarkdownEditor.exe"; WorkingDir: "{app}"; Tasks: startmenuicon

[Run]
Filename: "{app}\MarkdownEditor.exe"; Parameters: "--register-md"; WorkingDir: "{app}"; Flags: runhidden waituntilterminated; Check: OwnsMarkdownRegistration
Filename: "{app}\MarkdownEditor.exe"; Description: "打开 MarkdownEditor"; WorkingDir: "{app}"; Flags: nowait postinstall skipifsilent

[Code]
#include "prerequisites.iss"

function OwnsMarkdownRegistration: Boolean;
var
  Command: String;
begin
  Result := (GetEnv('MARKDOWNEDITOR_DISABLE_SHELL_INTEGRATION') <> '1') and
    RegQueryStringValue(HKCU, 'Software\Classes\MarkdownEditor.Markdown\shell\open\command', '', Command) and
    (CompareText(Command, ExpandConstant('"{app}\MarkdownEditor.exe" "%1"')) = 0);
end;

procedure InitializeWizard;
begin
  InitializePrerequisites;
end;

function UpdateReadyMemo(Space, NewLine, MemoUserInfoInfo, MemoDirInfo, MemoTypeInfo,
  MemoComponentsInfo, MemoGroupInfo, MemoTasksInfo: String): String;
begin
  Result := MemoDirInfo + NewLine + NewLine + PrerequisiteSummary;
  if MemoTasksInfo <> '' then
    Result := Result + NewLine + NewLine + MemoTasksInfo;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := InstallPrerequisites(NeedsRestart);
end;

procedure RemoveDeselectedShortcut(const Task, Location: String);
var
  Path: String;
  Shell, Link: Variant;
begin
  Path := ExpandConstant(Location + '\{#ShortcutName}.lnk');
  if WizardIsTaskSelected(Task) or not FileExists(Path) then Exit;
  try
    Shell := CreateOleObject('WScript.Shell');
    Link := Shell.CreateShortcut(Path);
    if CompareText(Link.TargetPath, ExpandConstant('{app}\MarkdownEditor.exe')) = 0 then
      if not DeleteFile(Path) then Log('Could not remove shortcut: ' + Path);
  except
    Log('Could not inspect shortcut: ' + Path + ': ' + GetExceptionMessage);
  end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then
  begin
    RemoveDeselectedShortcut('desktopicon', '{userdesktop}');
    RemoveDeselectedShortcut('startmenuicon', '{userprograms}');
  end;
end;
