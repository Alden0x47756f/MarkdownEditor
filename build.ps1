[CmdletBinding()]
param([string]$Go = 'go')

$ErrorActionPreference = 'Stop'
$projectRoot = $PSScriptRoot
$releaseRoot = Join-Path $projectRoot 'release'
$webDir = Join-Path $projectRoot 'web'
$goExe = (Get-Command $Go -CommandType Application | Select-Object -First 1).Source
$nodeExe = (Get-Command node -CommandType Application | Select-Object -First 1).Source
$npmExe = (Get-Command npm.cmd -CommandType Application | Select-Object -First 1).Source
$dotnetExe = (Get-Command dotnet -CommandType Application | Select-Object -First 1).Source

function Assert-Command([string]$Name) {
    if ($LASTEXITCODE -ne 0) { throw "$Name exited with status $LASTEXITCODE" }
}

function Assert-PlainPath([string]$Path) {
    if (Test-Path -LiteralPath $Path) {
        $entry = Get-Item -LiteralPath $Path -Force
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Build output may not traverse a link: $Path"
        }
    }
}

function Get-ChildPath([string]$Base, [string]$Relative) {
    $prefix = [IO.Path]::GetFullPath($Base).TrimEnd('\') + '\'
    $full = [IO.Path]::GetFullPath([IO.Path]::Combine($Base, $Relative))
    if (-not $full.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw "Output path escapes its directory: $full"
    }
    $probe = $Base
    Assert-PlainPath $probe
    foreach ($part in $full.Substring($prefix.Length).Split('\')) {
        $probe = Join-Path $probe $part
        Assert-PlainPath $probe
    }
    return $full
}

function Write-ReleaseZip([string]$From, [string[]]$Files, [string]$To) {
    Add-Type -AssemblyName System.IO.Compression
    $stream = [IO.File]::Open($To, [IO.FileMode]::CreateNew)
    try {
        $zip = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create, $true)
        try {
            # Stable ordering and timestamps allow identical inputs to produce an identical ZIP.
            foreach ($relative in $Files) {
                $entry = $zip.CreateEntry(('MarkdownEditor/' + $relative.Replace('\','/')), [IO.Compression.CompressionLevel]::Optimal)
                $entry.LastWriteTime = [DateTimeOffset]::new(2000, 1, 1, 0, 0, 0, [TimeSpan]::Zero)
                $source = [IO.File]::OpenRead((Join-Path $From $relative))
                try {
                    $sink = $entry.Open()
                    try { $source.CopyTo($sink) } finally { $sink.Dispose() }
                } finally { $source.Dispose() }
            }
        } finally { $zip.Dispose() }
    } finally { $stream.Dispose() }
}

$releaseRoot = Get-ChildPath $projectRoot 'release'
[void][IO.Directory]::CreateDirectory($releaseRoot)
$stageName = '.stage-' + [Guid]::NewGuid().ToString('N')
$stageRoot = Get-ChildPath $releaseRoot $stageName
$payload = Join-Path $stageRoot 'MarkdownEditor'
[void][IO.Directory]::CreateDirectory($payload)
$desktopProject = Join-Path $projectRoot 'desktop\MarkRead.csproj'
$version = [version]([xml](Get-Content -Raw -LiteralPath $desktopProject)).Project.PropertyGroup.Version
$unpackedName = "MarkdownEditor-$version"
$target = Get-ChildPath $releaseRoot $unpackedName
$zipTarget = Get-ChildPath $releaseRoot 'MarkdownEditor-Windows-x64.zip'

try {
    Push-Location -LiteralPath $webDir
    try {
        & $npmExe ci --no-audit --no-fund
        Assert-Command 'npm ci'
        & $npmExe run build
        Assert-Command 'npm run build'
    } finally { Pop-Location }

    & $dotnetExe publish $desktopProject --configuration Release --runtime win-x64 --self-contained false --output $payload --nologo '-p:DebugType=None' '-p:DebugSymbols=false' '-p:ContinuousIntegrationBuild=true'
    Assert-Command 'dotnet publish'
    foreach ($extra in Get-ChildItem -LiteralPath $payload -Recurse -File | Where-Object Extension -In '.xml','.pdb') {
        Remove-Item -LiteralPath $extra.FullName
    }

    $priorOS, $priorArch, $priorCgo = $env:GOOS, $env:GOARCH, $env:CGO_ENABLED
    try {
        $env:GOOS = 'windows'
        $env:GOARCH = 'amd64'
        $env:CGO_ENABLED = '0'
        & $goExe -C (Join-Path $projectRoot 'engine') build -trimpath -buildvcs=false -ldflags '-s -w -buildid=' -o (Join-Path $payload 'engine.exe') .
        Assert-Command 'go build'
        $goRoot = (& $goExe env GOROOT | Out-String).Trim()
        Assert-Command 'go env'
    } finally {
        $env:GOOS, $env:GOARCH, $env:CGO_ENABLED = $priorOS, $priorArch, $priorCgo
    }
    & $nodeExe (Join-Path $projectRoot 'scripts\package-assets.mjs') $payload $goRoot (Split-Path -Parent $dotnetExe)
    Assert-Command 'package assets and notices'

    $prefix = $payload.TrimEnd('\') + '\'
    [string[]]$files = @(Get-ChildItem -LiteralPath $payload -File -Recurse | ForEach-Object { $_.FullName.Substring($prefix.Length) })
    [Array]::Sort($files, [StringComparer]::Ordinal)
    $zip = Join-Path $stageRoot 'MarkdownEditor-Windows-x64.zip'
    Write-ReleaseZip $payload $files $zip

    # Only refresh generated files and prune names recorded by a previous build.
    # User documents stored in the output directory are never swept recursively.
    $running = @(Get-Process -Name MarkdownEditor -ErrorAction SilentlyContinue)
    $folders = @($unpackedName)
    if (Test-Path -LiteralPath (Get-ChildPath $releaseRoot '.close-editors-on-update') -PathType Leaf) {
        # This local opt-in applies only to editor binaries installed by this checkout.
        $currentSession = [Diagnostics.Process]::GetCurrentProcess().SessionId
        foreach ($folder in Get-ChildItem -LiteralPath $releaseRoot -Directory -Filter 'MarkdownEditor*') {
            if ($folder.Name -notmatch '^MarkdownEditor(?:-\d+(?:\.\d+){1,3}(?:-r\d+)?)?$') { continue }
            $knownFiles = Get-ChildPath $releaseRoot ('.' + $folder.Name.ToLowerInvariant() + '-files.txt')
            if (!(Test-Path -LiteralPath $knownFiles -PathType Leaf) -or
                [IO.File]::ReadAllLines($knownFiles) -notcontains 'MarkdownEditor.exe') { continue }
            $installed = Get-ChildPath $releaseRoot (Join-Path $folder.Name 'MarkdownEditor.exe')
            if ($folder.Name -match ('^' + [regex]::Escape($unpackedName) + '-r\d+$')) { $folders += $folder.Name }
            foreach ($editor in $running) {
                if ($editor.HasExited -or $editor.SessionId -ne $currentSession -or $editor.Path -ne $installed) { continue }
                Write-Host ("Closing {0} (PID {1}), discarding unsaved changes." -f $installed, $editor.Id)
                try { $editor.Kill() }
                catch [InvalidOperationException] { if (!$editor.HasExited) { throw } }
                if (!$editor.WaitForExit(5000)) { throw "Could not close $installed" }
            }
        }
    } else {
        $runningPaths = @($running | ForEach-Object { $_.Path })
        $revision = 1
        while ($runningPaths -contains (Join-Path $target 'MarkdownEditor.exe')) {
            $revision++
            $target = Get-ChildPath $releaseRoot ("$unpackedName-r$revision")
        }
        $folders = @(Split-Path $target -Leaf)
    }
    foreach ($name in $folders) {
        $installDir = Get-ChildPath $releaseRoot $name
        $manifestPath = Get-ChildPath $releaseRoot ("." + $name.ToLowerInvariant() + "-files.txt")
        [void][IO.Directory]::CreateDirectory($installDir)
        foreach ($file in $files) {
            $destination = Get-ChildPath $installDir $file
            [void][IO.Directory]::CreateDirectory((Split-Path $destination -Parent))
            # The editor's file engine can briefly hold its executable while draining its input pipe.
            $source = Join-Path $payload $file
            for ($attempt = 0; ; $attempt++) {
                try { [IO.File]::Copy($source, $destination, $true); break }
                catch [IO.IOException] {
                    $code = $_.Exception.GetBaseException().HResult -band 0xffff
                    if ($code -notin 32, 33, 1224 -or $attempt -ge 20) { throw }
                    Start-Sleep -Milliseconds 100
                }
            }
        }
        if (Test-Path -LiteralPath $manifestPath -PathType Leaf) {
            foreach ($old in [IO.File]::ReadAllLines($manifestPath)) {
                if ($old -and $files -notcontains $old) {
                    $obsolete = Get-ChildPath $installDir $old
                    if (Test-Path -LiteralPath $obsolete -PathType Leaf) { Remove-Item -LiteralPath $obsolete }
                }
            }
        }
        [IO.File]::WriteAllLines($manifestPath, $files)
    }
    if (Test-Path -LiteralPath $zipTarget) {
        [IO.File]::Replace($zip, $zipTarget, (Join-Path $stageRoot 'previous.zip'))
    } else {
        [IO.File]::Move($zip, $zipTarget)
    }
    $zipBytes = (Get-Item -LiteralPath $zipTarget).Length
    $folderBytes = (Get-ChildItem -LiteralPath $payload -Recurse -File | Measure-Object Length -Sum).Sum
    Write-Host ("{0} ({1:N2} MiB unpacked)" -f (Join-Path $target 'MarkdownEditor.exe'), ($folderBytes / 1MB))
    Write-Host ("{0} ({1:N2} MiB)" -f $zipTarget, ($zipBytes / 1MB))
} finally {
    # Only this invocation's freshly created staging directory can be removed.
    $checked = Get-ChildPath $releaseRoot $stageName
    if ([IO.Path]::GetFullPath($stageRoot) -ceq $checked -and (Test-Path -LiteralPath $checked)) {
        Remove-Item -LiteralPath $checked -Recurse -Force
    }
}
