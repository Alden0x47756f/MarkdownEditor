param([Parameter(Mandatory)][string]$Assembly)
$ErrorActionPreference = 'Stop'
$id = [Guid]::NewGuid().ToString('N')
$rootName = "Software\MarkdownEditor.AssociationTest.$id"
$profileDir = Join-Path ([IO.Path]::GetTempPath()) "markdowneditor-association-$id"
$prior = $env:MARKDOWNEDITOR_PROFILE_DIR
$priorShellSetting = $env:MARKDOWNEDITOR_DISABLE_SHELL_INTEGRATION
try {
    $env:MARKDOWNEDITOR_PROFILE_DIR = $profileDir
    $env:MARKDOWNEDITOR_DISABLE_SHELL_INTEGRATION = '1'
    Add-Type -AssemblyName System.Windows.Forms
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AssociationCommandLine {
    [DllImport("shell32.dll", CharSet=CharSet.Unicode)]
    static extern IntPtr CommandLineToArgvW(string command, out int count);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
    public static string[] Parse(string command) {
        int count;
        IntPtr list = CommandLineToArgvW(command, out count);
        if (list == IntPtr.Zero) throw new InvalidOperationException("Cannot parse command");
        try {
            string[] args = new string[count];
            for (int i = 0; i < count; i++)
                args[i] = Marshal.PtrToStringUni(Marshal.ReadIntPtr(list, i * IntPtr.Size));
            return args;
        } finally { LocalFree(list); }
    }
}
'@
    $dll = [Reflection.Assembly]::LoadFrom((Resolve-Path -LiteralPath $Assembly).Path)
    $association = $dll.GetType('Moji.MarkdownFileAssociation', $true)
    $flags = [Reflection.BindingFlags]'NonPublic,Static'
    $register = $association.GetMethod('Register', $flags)
    $offer = $association.GetMethod('Offer', $flags)
    $read = $dll.GetType('Moji.AppSettings', $true).GetMethod('Read')
    function Profile { $read.Invoke($null, $null) }
    $root = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($rootName)
    function Stored([string]$path, [string]$name = '') {
        $k = $root.OpenSubKey($path)
        if ($null -eq $k) { return $null }
        try { $k.GetValue($name) } finally { $k.Dispose() }
    }
    $md = 'Software\Classes\.md'
    $handler = 'Software\Classes\MarkdownEditor.Markdown'
    $k = $root.CreateSubKey($md)
    try { $k.SetValue('', 'Existing.Handler') } finally { $k.Dispose() }
    $exe = [IO.Path]::Combine($profileDir, '部门 软件\MarkdownEditor.exe')
    if (!$register.Invoke($null, @($root, $exe))) { throw 'Missing first registration' }
    if ($register.Invoke($null, @($root, $exe))) { throw 'Registration not idempotent' }
    $caps = Stored 'Software\RegisteredApplications' 'MarkdownEditor'
    if ((Stored "$caps\FileAssociations" '.md') -ne 'MarkdownEditor.Markdown') { throw 'Missing capability' }
    function Assert-Icon([string]$path) {
        $expected = '"' + $path + '",0'
        if ((Stored "$handler\DefaultIcon") -cne $expected -or
            (Stored 'Software\Classes\Applications\MarkdownEditor.exe\DefaultIcon') -cne $expected -or
            (Stored $caps 'ApplicationIcon') -cne $expected) { throw "Incorrect registered icon: $path" }
    }
    Assert-Icon $exe
    $sourceIcon = Join-Path $PSScriptRoot '../assets/MarkdownEditor.ico'
    $hash = (Get-FileHash -LiteralPath $sourceIcon).Hash
    $relativeIcon = 'icons\md-' + $hash.Substring(0, 16) + '.ico'
    $builtIcon = Join-Path (Split-Path -Parent $dll.Location) $relativeIcon
    if ((Get-FileHash -LiteralPath $builtIcon).Hash -cne $hash) { throw 'Incorrect packaged document icon' }
    $upgradedIcon = Join-Path (Split-Path -Parent $exe) $relativeIcon
    [void][IO.Directory]::CreateDirectory((Split-Path -Parent $upgradedIcon))
    [IO.File]::Copy($builtIcon, $upgradedIcon)
    if (!$register.Invoke($null, @($root, $exe))) { throw 'Upgrading the icon did not signal an association change' }
    Assert-Icon $upgradedIcon
    if ($register.Invoke($null, @($root, $exe))) { throw 'Unchanged icon triggered a registration update' }
    $k = $root.OpenSubKey("$md\OpenWithProgids")
    try {
        if ($k.GetValueKind('MarkdownEditor.Markdown') -ne 'None') { throw 'Missing Open With entry' }
    } finally { $k.Dispose() }
    if ((Stored $md) -ne 'Existing.Handler') { throw 'Replaced existing default' }
    $file = Join-Path $profileDir '计划 & 项目 (一).md'
    $command = Stored "$handler\shell\open\command"
    $arguments = [AssociationCommandLine]::Parse($command.Replace('%1', $file))
    if ($arguments.Length -ne 2 -or $arguments[0] -cne $exe -or $arguments[1] -cne $file) {
        throw 'Windows parsed the registered command incorrectly'
    }
    if ((Stored 'Software\Classes\Applications\MarkdownEditor.exe\shell\open\command') -cne $command) {
        throw 'Executable registration differs from ProgID'
    }
    $moved = [IO.Path]::Combine($profileDir, '移动后\MarkdownEditor.exe')
    if (!$register.Invoke($null, @($root, $moved)) -or !(Stored "$handler\shell\open\command").Contains($moved)) {
        throw 'Moving the portable app did not update the open command'
    }
    Assert-Icon $moved
    $calls = [Collections.Generic.List[string]]::new()
    $yes = [Func[Windows.Forms.DialogResult]]{ $calls.Add('yes'); [Windows.Forms.DialogResult]::Yes }
    $no = [Func[Windows.Forms.DialogResult]]{ $calls.Add('no'); [Windows.Forms.DialogResult]::No }
    $later = [Func[Windows.Forms.DialogResult]]{ $calls.Add('later'); [Windows.Forms.DialogResult]::Cancel }
    $launch = [Action]{ $calls.Add('settings') }
    function Run-Offer($ask, [bool]$isDefault = $false) {
        $offer.Invoke($null, @((Profile), $isDefault, $ask, $launch))
    }
    function Reset-Choice {
        $p = Profile
        $p.MarkdownAssociationChoice = ''
        $p.Write()
        $calls.Clear()
    }
    Run-Offer $later
    if ((Profile).MarkdownAssociationChoice -ne 'deferred') { throw 'Did not save defer' }
    Run-Offer $yes
    Run-Offer $yes
    if (($calls -join ',') -ne 'later,yes,settings' -or (Profile).MarkdownAssociationChoice -ne 'requested') {
        throw 'Unexpected repeat prompt or lost consent'
    }
    Reset-Choice
    Run-Offer $no
    Run-Offer $yes
    if (($calls -join ',') -ne 'no' -or (Profile).MarkdownAssociationChoice -ne 'declined') { throw 'Decline not remembered' }
    Reset-Choice
    Run-Offer $yes $true
    if ($calls.Count -ne 0 -or (Profile).MarkdownAssociationChoice -ne 'already-default') { throw 'Prompted current default' }
    'PASS isolated Open With registration, icon upgrade and fallback, quoted Unicode file activation, portable relocation, consent and restart.'
} finally {
    $env:MARKDOWNEDITOR_PROFILE_DIR = $prior
    $env:MARKDOWNEDITOR_DISABLE_SHELL_INTEGRATION = $priorShellSetting
    if ($null -ne $root) {
        $root.Dispose()
        [Microsoft.Win32.Registry]::CurrentUser.DeleteSubKeyTree($rootName, $false)
    }
    foreach ($name in 'settings.json','appearance.json') {
        $file = Join-Path $profileDir $name
        if ([IO.File]::Exists($file)) { [IO.File]::Delete($file) }
    }
    if ($upgradedIcon -and [IO.File]::Exists($upgradedIcon)) {
        [IO.File]::Delete($upgradedIcon)
        [IO.Directory]::Delete((Split-Path -Parent $upgradedIcon))
        [IO.Directory]::Delete((Split-Path -Parent $exe))
    }
    if ([IO.Directory]::Exists($profileDir)) { [IO.Directory]::Delete($profileDir) }
}
