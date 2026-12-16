[CmdletBinding()]
param([switch]$PrepareOnly)

$ErrorActionPreference = 'Stop'
$sourceRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$installed = Test-Path -LiteralPath (Join-Path $sourceRoot 'hmi\app-libs') -PathType Container
$python = if ($installed) {
    & (Join-Path $sourceRoot 'scripts\resolve-hmi-runtime.ps1') -PythonOnly -Interactive
} else { Join-Path $sourceRoot 'hmi\.venv\Scripts\python.exe' }
if (-not (Test-Path -LiteralPath $python -PathType Leaf)) {
    throw '找不到 HMI Studio 的现有 Python 环境，请参照 app\README.md 准备源码环境。'
}

$prepared = & $python -I -B (Join-Path $PSScriptRoot 'prepare-example.py')
if ($LASTEXITCODE -ne 0) { throw '无法准备产线仿真示例。' }
$runRoot = ($prepared | ConvertFrom-Json).runRoot
if ($PrepareOnly) {
    return $runRoot
}

# The preview launcher builds when outputs are missing. Use existing builds only.
$required = @(
    'app\desktop\dist\index.html'
    'app\desktop\dist-main\license.cjs'
    'app\desktop\dist-main\plant.cjs'
    'app\tauri\bin\HMIStudio-Tauri.exe'
    'scripts\start-hmi-tauri.ps1'
)
foreach ($file in $required) {
    if (-not (Test-Path -LiteralPath (Join-Path $sourceRoot $file) -PathType Leaf)) {
        throw "缺少预览文件 $file。请参照 app\README.md 准备已有构建。"
    }
}

$dataDir = Join-Path $runRoot 'data'
$scratch = Join-Path $runRoot 'scratch'
$settings = @{
    LOCALAPPDATA = Join-Path $runRoot 'local'
    TEMP = $scratch
    TMP = $scratch
    WEBVIEW2_USER_DATA_FOLDER = Join-Path $dataDir 'tauri-userdata'
    HMI_STUDIO_DATA = $dataDir
    HMI_STUDIO_BUILD_ROOT = $null
    HMI_STUDIO_PYTHON = $python
    PYTHONHOME = $null
    PYTHONPATH = $null
    PYTHONDONTWRITEBYTECODE = '1'
    PYTHONNOUSERSITE = '1'
}
if ($installed) {
    # The kernel may need an approved private dependency directory for a different CPython version.
    $settings.Remove('LOCALAPPDATA')
    $settings.Remove('PYTHONNOUSERSITE')
}
$previous = @{}
$mutex = [Threading.Mutex]::new($false, 'Local\HMIStudio.LineSimulationExample.20493')
$locked = $false
try {
    try { $locked = $mutex.WaitOne([TimeSpan]::FromSeconds(60)) }
    catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw '另一个产线仿真预览仍在启动，请等待窗口就绪。' }
    foreach ($name in $settings.Keys) {
        $previous[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        [Environment]::SetEnvironmentVariable($name, $settings[$name], 'Process')
    }
    & (Join-Path $sourceRoot 'scripts\start-hmi-tauri.ps1') -Preview -DataDir $dataDir -Port 20493
} finally {
    foreach ($name in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previous[$name], 'Process')
    }
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
