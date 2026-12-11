# Builds a self-contained setup wizard from the exact portable ZIP, including its notices.
[CmdletBinding()]
param(
    [string]$Compiler,
    [string]$OfflineDir,
    [string]$ChineseLanguageFile
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$release = Join-Path $root 'release'
$zip = Join-Path $release 'MarkdownEditor-Windows-x64.zip'
if (!(Test-Path -LiteralPath $zip -PathType Leaf)) { throw 'Build the portable release with .\build.ps1 first.' }
if (!$Compiler) {
    $command = Get-Command ISCC.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $candidates = @($command.Source, "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe")
    $Compiler = $candidates | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) } | Select-Object -First 1
}
if (!$Compiler) { throw 'Install Inno Setup 6.7.4 or pass -Compiler with the path to ISCC.exe.' }
$Compiler = (Resolve-Path -LiteralPath $Compiler).Path
$leaf = '.installer-' + [Guid]::NewGuid().ToString('N')
$stage = Join-Path $release $leaf
[void][IO.Directory]::CreateDirectory($stage)
try {
    if (!$ChineseLanguageFile) {
        # The official 6.x source tree carries this translation outside the bundled languages.
        $ChineseLanguageFile = Join-Path (Split-Path -Parent $Compiler) 'Languages\ChineseSimplified.isl'
        if (!(Test-Path -LiteralPath $ChineseLanguageFile -PathType Leaf)) {
            $ChineseLanguageFile = Join-Path $stage 'ChineseSimplified.isl'
            $url = 'https://raw.githubusercontent.com/jrsoftware/issrc/is-6_7_4/Files/Languages/Unofficial/ChineseSimplified.isl'
            Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $ChineseLanguageFile
            if ((Get-FileHash -LiteralPath $ChineseLanguageFile).Hash -ne '7d544b9bb1d142cfa11f2e5d3cc8abe2e55f8e066c5124e3772675aa236e1278') {
                throw 'Chinese translation checksum mismatch.'
            }
        }
    }
    $ChineseLanguageFile = (Resolve-Path -LiteralPath $ChineseLanguageFile).Path
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $stage)
    $payload = Join-Path $stage 'MarkdownEditor'
    $version = [Diagnostics.FileVersionInfo]::GetVersionInfo((Join-Path $payload 'MarkdownEditor.exe')).ProductVersion
    if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Missing product version in the portable release.' }
    $fileName = "MarkdownEditor-$version-Setup-x64.exe"
    $defines = @()
    if ($OfflineDir) {
        $OfflineDir = (Resolve-Path -LiteralPath $OfflineDir).Path
        $defines += "/DOfflineDir=$OfflineDir"
        foreach ($component in 'Desktop','WebView') {
            $file = Get-Item -LiteralPath (Join-Path $OfflineDir "$component.exe")
            $signature = Get-AuthenticodeSignature -LiteralPath $file.FullName
            $product = $file.VersionInfo.ProductName
            if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|,\s*)O=Microsoft Corporation(,|$)' -or
                ($component -eq 'Desktop' -and $product -notlike 'Microsoft Windows Desktop Runtime 10.0.* (x64)') -or
                ($component -eq 'WebView' -and ($file.Length -lt 50MB -or $product -notin 'Microsoft Edge Update','Microsoft Edge WebView2 Runtime'))) {
                throw "Invalid offline installer: $file ($product)"
            }
            $hash = (Get-FileHash -LiteralPath $file.FullName).Hash
            $defines += "/D${component}Hash=$hash"
        }
        $baseName = "MarkdownEditor-$version-Offline-Setup-x64"
        $defines += "/DSetupBaseName=$baseName"
        $fileName = "$baseName.exe"
    }
    & $Compiler @defines "/DAppVersion=$version" "/DPayloadDir=$payload" "/DOutputDir=$stage" "/DChineseLanguageFile=$ChineseLanguageFile" (Join-Path $root 'installer\MarkdownEditor.iss')
    if ($LASTEXITCODE -ne 0) { throw "Inno Setup compilation failed ($LASTEXITCODE)." }
    $built = Join-Path $stage $fileName
    $target = Join-Path $release $fileName
    if (Test-Path -LiteralPath $target) {
        [IO.File]::Replace($built, $target, (Join-Path $stage 'previous.exe'))
    } else {
        [IO.File]::Move($built, $target)
    }
    Write-Host $target
} finally {
    $item = Get-Item -LiteralPath $stage
    if ($item.Parent.FullName -ne (Resolve-Path -LiteralPath $release).Path -or $item.Name -ne $leaf -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Unexpected installer staging directory.'
    }
    Remove-Item -LiteralPath $item.FullName -Recurse -Force
}
