param(
    [Parameter(Mandatory)][string]$Compiler,
    [Parameter(Mandatory)][string]$ChineseLanguageFile,
    [string]$PortableZip = (Join-Path $PSScriptRoot '../release/MarkdownEditor-Windows-x64.zip')
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$compiler = (Resolve-Path -LiteralPath $Compiler).Path
$languageFile = (Resolve-Path -LiteralPath $ChineseLanguageFile).Path
$archive = (Resolve-Path -LiteralPath $PortableZip).Path
$id = 'MarkdownEditorTest' + [guid]::NewGuid().ToString('N')
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$work = Join-Path $tempRoot $id
$installDir = Join-Path $work '部门 工具\MarkdownEditor'
$appExe = Join-Path $installDir 'MarkdownEditor.exe'
$uninstaller = Join-Path $installDir 'unins000.exe'
$setup = Join-Path $work 'setup.exe'
$desktopLink = Join-Path ([Environment]::GetFolderPath('DesktopDirectory')) "$id.lnk"
$startLink = Join-Path ([Environment]::GetFolderPath('Programs')) "$id.lnk"
$uninstallKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\${id}_is1"

# These tests run on the developer workstation. Supply an already provisioned
# machine so this shortcut/upgrade test never needs to install system runtimes.
$dotnet = Join-Path $env:ProgramW6432 'dotnet\dotnet.exe'
if (!(Test-Path -LiteralPath $dotnet) -or !((& $dotnet --list-runtimes) -match '^Microsoft\.WindowsDesktop\.App 10\.0\.\d+ ')) {
    throw 'This test requires the x64 .NET 10 Desktop Runtime to be present.'
}
$webViewProduct = 'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
$webViewVersions = @(
    foreach ($base in @('HKCU:\Software','HKLM:\Software\WOW6432Node')) {
        (Get-ItemProperty -LiteralPath (Join-Path $base $webViewProduct) -Name pv -ErrorAction SilentlyContinue).pv
    }
)
if (!($webViewVersions | Where-Object { $_ -and [version]$_ -gt [version]'0.0.0.0' })) {
    throw 'This test requires the Evergreen WebView2 Runtime to be present.'
}
foreach ($path in @($work, $desktopLink, $startLink, $uninstallKey)) {
    if (Test-Path -LiteralPath $path) { throw "Test path already exists: $path" }
}

function Run-Installer([string]$exe, [string[]]$options, [string]$step) {
    $log = Join-Path $work "$step.log"
    $arguments = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', ('/LOG="' + $log + '"')) + $options
    $process = Start-Process -FilePath $exe -ArgumentList $arguments -PassThru -Wait
    if ($process.ExitCode -ne 0) {
        if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 20 | Out-Host }
        throw "$step exited with code $($process.ExitCode)"
    }
}

function Assert-Link([string]$path, [bool]$expected) {
    if ((Test-Path -LiteralPath $path -PathType Leaf) -ne $expected) { throw "Unexpected shortcut state: $path" }
    if (!$expected) { return }
    $link = $shell.CreateShortcut($path)
    if ($link.TargetPath -ne $appExe -or $link.WorkingDirectory -ne $installDir) {
        throw "Incorrect target or working directory: $path"
    }
}

[void][IO.Directory]::CreateDirectory($work)
$passed = $false
try {
    $shell = New-Object -ComObject WScript.Shell
    Expand-Archive -LiteralPath $archive -DestinationPath $work
    $payload = Join-Path $work 'MarkdownEditor'
    $version = (Get-Item -LiteralPath (Join-Path $payload 'MarkdownEditor.exe')).VersionInfo.ProductVersion
    $script = Join-Path $repo 'installer/MarkdownEditor.iss'
    & $compiler /Q "/DInstallerAppId=$id" "/DShortcutName=$id" "/DPayloadDir=$payload" "/DAppVersion=$version" "/DOutputDir=$work" "/DChineseLanguageFile=$languageFile" '/DSetupBaseName=setup' $script
    if ($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $setup -PathType Leaf)) { throw 'Test installer compilation failed' }

    $destination = '/DIR="' + $installDir + '"'
    Run-Installer $setup @($destination) 'initial'
    Assert-Link $desktopLink $true
    Assert-Link $startLink $true
    if (!(Test-Path -LiteralPath $uninstallKey)) { throw 'Current-user uninstaller registration missing' }
    $files = @(Get-ChildItem -LiteralPath $payload -File -Recurse)
    foreach ($file in $files) {
        $copy = Join-Path $installDir $file.FullName.Substring($payload.Length + 1)
        if ((Get-FileHash -LiteralPath $copy).Hash -ne (Get-FileHash -LiteralPath $file.FullName).Hash) {
            throw "Installed file differs: $copy"
        }
    }
    $document = Join-Path $installDir '会议记录.md'
    $note = '# 本地文档'
    [IO.File]::WriteAllText($document, $note)

    foreach ($tasks in @('desktopicon', 'startmenuicon', '!desktopicon,!startmenuicon', 'desktopicon,startmenuicon')) {
        Run-Installer $setup @($destination, "/TASKS=$tasks") "reinstall-$tasks"
        Assert-Link $desktopLink ('desktopicon' -in $tasks.Split(','))
        Assert-Link $startLink ('startmenuicon' -in $tasks.Split(','))
        if ([IO.File]::ReadAllText($document) -cne $note) { throw 'Reinstall changed a user document' }
    }
    Run-Installer $uninstaller @() 'uninstall'
    Assert-Link $desktopLink $false
    Assert-Link $startLink $false
    if (Test-Path -LiteralPath $uninstallKey) { throw 'Uninstaller registration survived removal' }
    foreach ($file in $files) {
        if (Test-Path -LiteralPath (Join-Path $installDir $file.FullName.Substring($payload.Length + 1))) {
            throw "Installed file survived uninstall: $($file.Name)"
        }
    }
    if ([IO.File]::ReadAllText($document) -cne $note) { throw 'Uninstall changed a user document' }
    $passed = $true
    "PASS $($files.Count) installed files; Unicode destination; independent desktop and Start shortcuts; reinstall; uninstall; user document preservation."
} finally {
    if (Test-Path -LiteralPath $uninstaller -PathType Leaf) { Run-Installer $uninstaller @() 'cleanup' }
    if ($passed) {
        $dir = Get-Item -LiteralPath $work -Force
        if ($dir.Parent.FullName -ne $tempRoot -or $dir.Name -cne $id -or ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Unexpected test directory: $dir"
        }
        Remove-Item -LiteralPath $dir.FullName -Recurse -Force
    } else {
        Write-Host "Test logs retained at $work"
    }
}
