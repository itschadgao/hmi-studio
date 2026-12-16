[CmdletBinding()]
param([switch]$Prerequisites, [switch]$Interactive, [switch]$PythonOnly, [switch]$ForUpdate, [switch]$InterpreterOnly)

# Shared by the setup wizard and the installed launchers. Never invoke a Store alias or a Python install manager.
$ErrorActionPreference = 'Stop'

function Get-PythonCandidates {
    $env:HMI_STUDIO_PYTHON
    foreach ($base in 'HKCU:\Software\Python','HKLM:\Software\Python') {
        foreach ($company in (Get-ChildItem -LiteralPath $base -ErrorAction SilentlyContinue)) {
            foreach ($key in (Get-ChildItem -LiteralPath $company.PSPath -ErrorAction SilentlyContinue | Sort-Object PSChildName -Descending)) {
                $install = Get-Item -LiteralPath "$($key.PSPath)\InstallPath" -ErrorAction SilentlyContinue
                if ($install) {
                    $install.GetValue('ExecutablePath')
                    $directory = $install.GetValue('')
                    if ($directory -is [string] -and $directory -match '^[a-zA-Z]:[\\/]') {
                        [IO.Path]::Combine($directory, 'python.exe')
                    }
                }
            }
        }
    }
    (Get-Command -Name python.exe -All -CommandType Application -ErrorAction SilentlyContinue).Source
    $localPrograms = Join-Path $env:LOCALAPPDATA 'Programs\Python'
    $managedRuntimes = Join-Path $env:LOCALAPPDATA 'Python'
    foreach ($base in $localPrograms, $managedRuntimes, $env:ProgramFiles, "$env:SystemDrive\") {
        foreach ($directory in (Get-ChildItem -LiteralPath $base -Directory -Filter 'Python*' -ErrorAction SilentlyContinue)) {
            if ($directory.Name -match '^(Python\d+(?:-64)?|pythoncore-3\.\d+-64)$') {
                Join-Path $directory.FullName 'python.exe'
            }
        }
    }
}

function Get-PythonRuntimes {
    $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($candidate in (Get-PythonCandidates)) {
        if ($candidate -isnot [string] -or $candidate -notmatch '^[a-zA-Z]:[\\/]') { continue }
        try {
            $path = [IO.Path]::GetFullPath($candidate)
            if ($path -match '\\WindowsApps\\' -or $path -notmatch '\\python(?:3(?:\.\d+)?)?\.exe$' -or !$seen.Add($path)) { continue }
            $file = Get-Item -LiteralPath $path -ErrorAction SilentlyContinue
            if (!$file -or $file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
            $info = & $path -I -B -S -c "import sys,sysconfig; print(sys.implementation.name,sysconfig.get_platform(),sys.version_info.minor,int(sysconfig.get_config_var('Py_GIL_DISABLED') or 0),sys.version_info.major)" 2>$null
            if (!$LASTEXITCODE -and $info -is [string] -and $info -match '^cpython win-amd64 (\d+) 0 3$' -and [int]$Matches[1] -ge 11) {
                [pscustomobject]@{ Path = $path; Tag = 'cp3' + $Matches[1] }
            }
        } catch { continue }
    }
}

function Find-Node {
    $candidates = @($env:HMI_STUDIO_NODE, (Join-Path $env:ProgramFiles 'nodejs\node.exe'))
    foreach ($key in 'HKCU:\Software\Node.js','HKLM:\Software\Node.js') {
        $install = Get-Item -LiteralPath $key -ErrorAction SilentlyContinue
        if ($install -and $install.GetValue('InstallPath')) { $candidates += Join-Path $install.GetValue('InstallPath') 'node.exe' }
    }
    $candidates += (Get-Command -Name node.exe -All -CommandType Application -ErrorAction SilentlyContinue).Source
    foreach ($path in ($candidates | Where-Object { $_ -and $_ -notmatch '\\WindowsApps\\' } | Select-Object -Unique)) {
        if ($path -notmatch '^[a-zA-Z]:\\' -or !(Test-Path -LiteralPath $path -PathType Leaf)) { continue }
        try {
            $info = & $path -p "process.arch+' '+process.versions.node" 2>$null
            if (!$LASTEXITCODE -and $info -match '^x64 (\d+)\.' -and [int]$Matches[1] -ge 22) { return $path }
        } catch { continue }
    }
}

function Test-WebView {
    foreach ($base in 'HKLM:\SOFTWARE\WOW6432Node','HKLM:\SOFTWARE','HKCU:\SOFTWARE') {
        $key = Get-Item -LiteralPath "$base\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}" -ErrorAction SilentlyContinue
        if ($key -and $key.GetValue('pv') -match '^[1-9]\d*\.') { return $true }
    }
    return $false
}

function Ask-User([string]$text) {
    if (!$Interactive) { return $false }
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show($text, 'HMI Studio · 运行环境', 'YesNo', 'Information', 'Button2') -eq 'Yes'
}

function Test-ApplicationLibraries([string]$python, [string]$staged = '') {
    try {
        if ($staged) { & $python -E -B $libraryCheck --probe $staged 2>$null | Out-Null }
        else { & $python -E -B $libraryCheck --check 2>$null | Out-Null }
        return $LASTEXITCODE -eq 0
    } catch { return $false }
}

$pythons = @(Get-PythonRuntimes)
$missing = [ordered]@{}
if (!$PythonOnly -and !$InterpreterOnly) {
    $node = Find-Node
    if (!$node) { $missing['Node.js 22 或更高版本（x64）'] = 'https://nodejs.org/en/download' }
    if (!(Test-WebView)) { $missing['Microsoft Edge WebView2 运行时'] = 'https://developer.microsoft.com/microsoft-edge/webview2/' }
}
if (!$pythons.Count) { $missing['标准 CPython 3.11 或更高的 3.x 版本（x64，推荐 3.14）'] = 'https://www.python.org/downloads/windows/' }
if ($missing.Count) {
    $reason = "未检测到可用的运行环境，请安装后重新打开。`r`n`r`n" + ($missing.Keys -join "`r`n")
    if (Ask-User "$reason`r`n`r`n现在打开以上缺失组件的官方下载页吗？请在浏览器中自行选择并安装。") {
        foreach ($url in $missing.Values) { Start-Process -FilePath $url }
    }
    if ($Prerequisites) { Write-Output $reason; exit 10 }
    throw $reason
}
if ($Prerequisites) { exit 0 }
if ($InterpreterOnly) { return $pythons[0].Path }

$homeDir = Join-Path (Split-Path -Parent $PSScriptRoot) 'hmi'
$libraryCheck = Join-Path $homeDir 'backend\desktop_libraries.py'
$requirements = Join-Path $homeDir 'app-libs\requirements.txt'
if (!(Test-Path -LiteralPath $libraryCheck -PathType Leaf) -or !(Test-Path -LiteralPath $requirements -PathType Leaf)) {
    throw 'HMI 专用库的检查文件不完整，请核对安装包。'
}
foreach ($runtime in $pythons) {
    if (Test-ApplicationLibraries $runtime.Path) {
        if ($PythonOnly) { return $runtime.Path }
        return [pscustomobject]@{ Node = $node; Python = $runtime.Path }
    }
}

if ($ForUpdate) { return [pscustomobject]@{ NeedsLibraries = $true } }
$python = $pythons[0].Path
if ($PythonOnly -or !$Interactive) {
    throw "已找到 Python（$python），但无法加载 HMI 专用库。请先打开 HMI Studio 检查专用库。"
}
$bundled = Join-Path $homeDir ('app-libs\' + $pythons[0].Tag)
if (Test-Path -LiteralPath $bundled -PathType Container) {
    throw "已找到 Python（$python），但安装包自带的 HMI 专用库无法加载。请核对安装包或另选可用的 Python。"
}
try {
    & $python -I -B -m pip --isolated --version 2>$null | Out-Null
    $hasPip = $LASTEXITCODE -eq 0
} catch { $hasPip = $false }
if (!$hasPip) { throw "已找到 Python（$python）。该环境的 HMI 专用库不可用，且缺少可用的 pip。可改用已配套的标准 CPython 3.14 x64。" }
try {
    $target = & $python -E -B $libraryCheck --cache-target 2>$null | ConvertFrom-Json
    if ($LASTEXITCODE -or !$target) { throw 'Invalid cache path' }
} catch { throw '已找到 Python，但 HMI 专用库缓存目录不可用。请检查当前用户的本机应用数据目录。' }
$cacheParent = Split-Path -Parent $target
$question = "已找到 Python（$python）。当前缺少可用的 HMI 专用库。`r`n`r`n是否允许用 pip 从 PyPI 下载应用所需的第三方库，保存到 $cacheParent？`r`n`r`n适配的专用库可供后续版本复用。全局 Python 保持不变。"
if (!(Ask-User $question)) { throw '已取消获取 HMI 专用库。' }

$tempDir = "$target.partial"
[IO.Directory]::CreateDirectory($tempDir) | Out-Null
try {
    & $python -I -B -m pip --isolated --disable-pip-version-check --no-input install --index-url https://pypi.org/simple --only-binary=:all: --no-compile --no-cache-dir --target $tempDir -r $requirements | Out-Host
    $prepared = $LASTEXITCODE -eq 0
} catch { $prepared = $false }
if (!$prepared -or !(Test-ApplicationLibraries $python $tempDir)) {
    throw "获取或验证 HMI 专用库失败。请检查网络和 pip，或使用标准 CPython 3.14 x64。临时目录为 $tempDir"
}
[IO.Directory]::Move($tempDir, $target)
[pscustomobject]@{ Node = $node; Python = $python }
