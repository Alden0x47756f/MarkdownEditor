param([Parameter(Mandatory)][string]$Assembly)
$ErrorActionPreference = 'Stop'
$profileDir = Join-Path ([IO.Path]::GetTempPath()) ("markdowneditor-settings-" + [Guid]::NewGuid().ToString("N"))
$previous = $env:MARKDOWNEDITOR_PROFILE_DIR
try {
    [void][IO.Directory]::CreateDirectory($profileDir)
    $env:MARKDOWNEDITOR_PROFILE_DIR = $profileDir
    $path = Join-Path $profileDir 'settings.json'
    [IO.File]::WriteAllText($path, '{"Editor":{"indent":2,"futureMode":"keep"},"Future":{"Enabled":true},"Recent":["old.md"],"Shortcuts":{"bold":7}}')
    $oldAppearance = Join-Path $profileDir 'appearance.json'
    [IO.File]::WriteAllText($oldAppearance, '{"Theme":"claude","NightMode":false}')
    Add-Type -AssemblyName System.Windows.Forms
    $type = [Reflection.Assembly]::LoadFrom((Resolve-Path -LiteralPath $Assembly).Path).GetType('Moji.AppSettings')
    function Open-Profile { $type.GetMethod('Read').Invoke($null, $null) }
    $a = Open-Profile
    $b = Open-Profile
    if ($a.Theme -ne 'claude' -or $a.Editor.RevealMarkupOnFocus) { throw 'Unexpected migrated defaults' }
    $a.CustomFontSize = 22
    $a.Editor.Indent = 4
    $a.Shortcuts.Remove('bold') | Out-Null
    $a.Recent.Insert(0, 'first.md')
    $a.Write()
    $b.Sidebar = $false
    $b.Editor.CopyLine = $true
    $b.Shortcuts['new'] = 23
    $b.Recent.Insert(0, 'second.md')
    $b.Write()
    $a.Markdown.Highlight = $true
    $a.Write()
    $json = [IO.File]::ReadAllText($path) | ConvertFrom-Json -AsHashtable
    if ($json.Theme -ne 'claude' -or $json.NightMode) { throw 'Legacy appearance was not migrated into settings.json' }
    if ($json.CustomFontSize -ne 22 -or $json.Sidebar -or !$json.Editor.copyLine -or $json.Editor.indent -ne 4 -or !$json.Markdown.highlight) { throw 'Lost an edit from another window' }
    if (!$json.Future.Enabled -or $json.Editor.futureMode -ne 'keep') { throw 'Lost an unknown setting' }
    if ($json.Shortcuts.ContainsKey('bold') -or $json.Shortcuts.new -ne 23) { throw 'Lost an independent shortcut edit' }
    if (($json.Recent -join ',') -ne 'second.md,first.md,old.md') { throw 'Lost a recently opened document' }
    $a.SaveAppearance('apple', $false)
    $b.SaveAppearance('claude', $true)
    $prefs = Open-Profile
    if (!$prefs.NightMode -or $prefs.Theme -ne 'apple') { throw 'Lost independently changed theme/night mode' }
    $prefs.Editor.RevealMarkupOnFocus = $true
    $prefs.Write()
    if (!(Open-Profile).Editor.RevealMarkupOnFocus) { throw 'Lost editing mode after restart' }
    if (([IO.File]::ReadAllText($oldAppearance) | ConvertFrom-Json).Theme -ne 'claude') { throw 'Modified legacy appearance store' }
    # An unsuccessful replacement must keep the edit pending for retry.
    $locked = [IO.File]::Open($path, 'Open', 'Read', 'None')
    try {
        $a.ZoomPercent = 125
        $failed = $false
        try { $a.Write() } catch { $failed = $true }
        if (!$failed) { throw 'Expected a sharing violation' }
    } finally { $locked.Dispose() }
    $a.Write()
    if ((Open-Profile).ZoomPercent -ne 125) { throw 'Retry lost the pending zoom change' }
    'PASS multi-window settings, nested and unknown properties, recent history, appearance and I/O retry.'

    # A bad field in an older profile must not invalidate the other choices
    # or make every subsequent save appear to be lost on restart.
    [IO.File]::WriteAllText($path, '{"Theme":"apple","NightMode":true,"CustomFontSize":24,"ZoomPercent":"bad","Recent":[null,7,"note.md"],"Shortcuts":{"open":118,"pdf":"invalid"},"Editor":{"copyLine":true,"indent":false,"future":"keep"},"Markdown":{"codeIndent":null,"highlight":true}}')
    $prefs = Open-Profile
    $prefs.Sidebar = $false
    $prefs.Write()
    $prefs = Open-Profile
    if ($prefs.Theme -ne 'apple' -or !$prefs.NightMode -or $prefs.CustomFontSize -ne 24 -or $prefs.Sidebar) { throw 'Lost unrelated preferences' }
    if (!$prefs.Editor.CopyLine -or !$prefs.Markdown.Highlight -or $prefs.ZoomPercent -ne 100 -or $prefs.Editor.Indent -ne 2 -or $prefs.Markdown.CodeIndent -ne 4) { throw 'Invalid nested property fallback' }
    if (($prefs.Recent -join ',') -ne 'note.md' -or $prefs.Shortcuts['open'] -ne 118 -or $prefs.Shortcuts.ContainsKey('pdf')) { throw 'Lost valid history or shortcut entries' }
    if (([IO.File]::ReadAllText($path) | ConvertFrom-Json).Editor.future -ne 'keep') { throw 'Lost an extension while recovering settings' }
    [IO.File]::WriteAllText($path, '{"Shortcuts":null,"Recent":null,"Editor":null,"Markdown":null}')
    $prefs = Open-Profile
    if ($null -eq $prefs.Shortcuts -or $null -eq $prefs.Recent -or $null -eq $prefs.Editor -or $null -eq $prefs.Markdown) { throw 'Null preference containers' }
    [IO.File]::WriteAllText($path, '{"Shortcuts":{"new":119,"open":119,"cut":0,"copy":0}}')
    $prefs = Open-Profile
    if ($prefs.Shortcuts['open'] -ne 119 -or $prefs.Shortcuts.ContainsKey('new') -or $prefs.Shortcuts.Count -ne 3) { throw 'Conflicting legacy bindings or lost disabled commands' }
    'PASS isolated recovery of invalid settings and null containers across a restart.'
} finally {
    $env:MARKDOWNEDITOR_PROFILE_DIR = $previous
    foreach ($file in @('settings.json','appearance.json')) {
        $owned = Join-Path $profileDir $file
        if ([IO.File]::Exists($owned)) { [IO.File]::Delete($owned) }
    }
    if ([IO.Directory]::Exists($profileDir)) { [IO.Directory]::Delete($profileDir) }
}
