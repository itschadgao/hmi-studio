[CmdletBinding()]
param(
    [string]$DataDir = '',
    [ValidateRange(1024, 65535)][int]$Port = 20508,
    [ValidateRange(0, 65535)][int]$DebugPort = 0,
    [switch]$Stop,
    [switch]$PrepareOnly,
    [string]$AppRoot = ''
)

$ErrorActionPreference = 'Stop'
if ($Stop -and $PrepareOnly) { throw '只能选择停止或准备示例中的一项。' }
if ($DebugPort -and ($DebugPort -lt 1024 -or $Port -eq $DebugPort)) { throw '调试端口需大于 1023 且与应用端口不同。' }

function Get-ExampleFullPath([string]$Path) {
    if (-not [IO.Path]::IsPathRooted($Path)) { $Path = Join-Path (Get-Location).ProviderPath $Path }
    $full = [IO.Path]::GetFullPath($Path)
    if ($full -notmatch '^[a-z]:\\[^:]+' -or $full.Substring(3).Contains(':')) { throw '请使用本机独立目录。' }
    return $full.TrimEnd('\')
}

function Assert-ExamplePlainPath([string]$Path) {
    $current = [IO.Path]::GetPathRoot($Path)
    foreach ($part in $Path.Substring($current.Length).Split('\')) {
        $current = [IO.Path]::Combine($current, $part)
        try { $attributes = [IO.File]::GetAttributes($current) }
        catch [IO.FileNotFoundException] { break }
        catch [IO.DirectoryNotFoundException] { break }
        if ($attributes -band [IO.FileAttributes]::ReparsePoint) { throw "示例路径含链接或重解析点，已停止。$current" }
    }
}

function Write-ExampleJson([string]$RelativePath, $Value) {
    $file = Join-Path $DataDir $RelativePath
    Assert-ExamplePlainPath $file
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file)) | Out-Null
    $bytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $Value -Depth 20))
    $stream = [IO.File]::Open($file, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
}

if (-not $AppRoot) { $AppRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot) }
$AppRoot = Get-ExampleFullPath $AppRoot
$installed = (Test-Path -LiteralPath (Join-Path $AppRoot 'hmi\app-libs')) -or
    (Test-Path -LiteralPath (Join-Path $AppRoot 'runtime\python\python.exe'))
if (-not $DataDir) {
    $DataDir = if ($installed) {
                    # Keep trial builds in separate directories, including older non-versioned demos.
                    $versionFile = Join-Path $AppRoot 'VERSION.txt'
                    Assert-ExamplePlainPath $versionFile
                    $version = [IO.File]::ReadAllText($versionFile).Trim()
                    if ($version -notmatch '^\d+\.\d+\.\d+$') { throw '无法核对演示版本，请使用独立的 -DataDir。' }
                    Join-Path $env:LOCALAPPDATA "HMIStudio-Examples\support-demo-$version"
               }
               else { Join-Path $AppRoot 'tmp\support-demo' }
}
$DataDir = Get-ExampleFullPath $DataDir
foreach ($protected in @((Join-Path $env:LOCALAPPDATA 'HMIStudio'), (Join-Path $AppRoot 'hmi\secrets'))) {
    if ($DataDir -eq $protected -or $DataDir.StartsWith($protected + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw '请指定独立的空示例目录。'
    }
}
$stamp = Join-Path $DataDir '.support-example.json'
Assert-ExamplePlainPath $stamp
if (Test-Path -LiteralPath $stamp -PathType Leaf) {
    $saved = [IO.File]::ReadAllText($stamp) | ConvertFrom-Json
    if ($saved.kind -ne 'hmi-support-demo-v1' -or $saved.data -ne $DataDir -or $saved.root -ne $AppRoot) {
        throw '示例位置已变化，请用 -DataDir 指定独立空目录。'
    }
} elseif ($Stop) {
    throw '找不到本示例的运行标记，未停止任何窗口。'
} else {
    if ([IO.Directory]::Exists($DataDir) -and [IO.Directory]::GetFileSystemEntries($DataDir).Length) {
        throw '示例目录非空且没有本示例标记，请用 -DataDir 指定独立空目录。'
    }
    $demo = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'demo.json')) | ConvertFrom-Json
    $workspace = $demo.workspace
    $support = $demo.support
    $recording = $demo.recording
    if ($workspace.id -cnotmatch '^[a-f0-9]{32}$' -or $support.id -cnotmatch '^[a-f0-9]{32}$' -or
        $recording.summary.id -cnotmatch '^[a-f0-9]{12}$') { throw '示例编号无效。' }
    $line = 'workspaces\包装线 A'
    $plc = "$line\.hmi-studio\plc"
    $customer = 'support-projects\华东售后'
    $recording | Add-Member -NotePropertyName variables -NotePropertyValue $demo.definitions.variables
    $recording | Add-Member -NotePropertyName routes -NotePropertyValue $demo.definitions.routes
    Write-ExampleJson "$line\.hmi-studio\workspace.json" $workspace
    Write-ExampleJson "$plc\device-registry.json" $demo.registry
    Write-ExampleJson "$plc\project-variables.json" $demo.definitions
    Write-ExampleJson "$plc\project-variable-captures\$($recording.summary.id).json" $recording
    Write-ExampleJson 'workspaces.json' @{ ($workspace.id) = @{ name = $workspace.name; path = (Join-Path $DataDir $line) } }
    Write-ExampleJson "$customer\HMIStudio.support.json" $support
    Write-ExampleJson "support\$($support.id)\project.json" @{
        id = $support.id; name = $support.name; path = (Join-Path $DataDir $customer); registered = $true
    }
    Write-ExampleJson '.support-example.json' @{ kind = 'hmi-support-demo-v1'; data = $DataDir; root = $AppRoot }
}
if ($PrepareOnly) { return $DataDir }

$launcher = Join-Path $AppRoot 'scripts\start-hmi-tauri.ps1'
$launch = @{ Preview = $true; ExistingBuild = $true; DataDir = $DataDir; Port = $Port; DebugPort = $DebugPort }
if ($Stop) {
    $ready = Join-Path $DataDir 'tauri-ready.json'
    Assert-ExamplePlainPath $ready
    if (-not (Test-Path -LiteralPath $ready -PathType Leaf)) { throw '找不到本示例的预览窗口记录。' }
    $session = [IO.File]::ReadAllText($ready) | ConvertFrom-Json
    $identity = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $([int]$session.pid)"
    if (-not $identity) { Write-Host '示例窗口已关闭。'; return }
    if ($identity.ExecutablePath -ne (Join-Path $AppRoot 'app\tauri\bin\HMIStudio-Tauri.exe') -or
        $identity.CommandLine -notmatch '(?:^|\s)--preview(?:$|\s)' -or
        $identity.CommandLine.IndexOf(('"--data=' + $DataDir + '"'), [StringComparison]::OrdinalIgnoreCase) -lt 0) {
        throw '示例窗口身份已变化，未执行停止。'
    }
    & $launcher @launch -Stop
    return
}

$scratch = Join-Path $DataDir 'scratch'
$settings = @{
    TEMP = $scratch
    TMP = $scratch
    WEBVIEW2_USER_DATA_FOLDER = (Join-Path $DataDir 'tauri-userdata')
    HMI_STUDIO_DATA = $DataDir
    HMI_STUDIO_BUILD_ROOT = $null
    HMI_STUDIO_PYTHON = $null
    PYTHONHOME = $null
    PYTHONPATH = $null
    PYTHONDONTWRITEBYTECODE = '1'
}
if (-not $installed) {
    $settings.LOCALAPPDATA = Join-Path $DataDir 'local'
    $settings.HMI_STUDIO_PYTHON = Join-Path $AppRoot 'hmi\.venv\Scripts\python.exe'
    $settings.PYTHONNOUSERSITE = '1'
}
foreach ($folder in 'scratch', 'tauri-userdata', 'local', 'project-management') {
    Assert-ExamplePlainPath (Join-Path $DataDir $folder)
}
[IO.Directory]::CreateDirectory($scratch) | Out-Null
$previous = @{}
try {
    foreach ($key in $settings.Keys) {
        $previous[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
        [Environment]::SetEnvironmentVariable($key, $settings[$key], 'Process')
    }
    & $launcher @launch
} finally {
    foreach ($key in $previous.Keys) { [Environment]::SetEnvironmentVariable($key, $previous[$key], 'Process') }
}
