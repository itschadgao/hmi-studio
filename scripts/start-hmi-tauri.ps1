[CmdletBinding()]
param(
  [string]$DataDir = '',
  [string]$OpenWorkspace = '',
  [string]$OpenIndex = '',
  [ValidateRange(0, 65535)][int]$Port = 0,
  [ValidateRange(0, 65535)][int]$DebugPort = 0,
  [string]$BuildDir = '',
  [switch]$Build,
  [switch]$ExistingBuild,
  [switch]$Dev,
  [switch]$Preview,
  [switch]$Stop
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$tauri = Join-Path $root 'app\tauri'
$compiled = Join-Path $tauri 'bin\HMIStudio-Tauri.exe'
# A portable package carries its own Node and Python under runtime\ and is never rebuilt.
$packagedNode = Join-Path $root 'runtime\node\node.exe'
$packagedPython = Join-Path $root 'runtime\python\python.exe'
$external = Test-Path -LiteralPath (Join-Path $root 'hmi\app-libs') -PathType Container
$packaged = $external -or ((Test-Path -LiteralPath $packagedNode -PathType Leaf) -and (Test-Path -LiteralPath $packagedPython -PathType Leaf))
if ($packaged -and ($Build -or $Dev)) { throw '发行包不能重新构建，请在源码目录中构建。' }
if (-not $DataDir) {
  $DataDir = if ($Preview) { Join-Path $root 'tmp\tauri-preview' }
    elseif ($env:HMI_STUDIO_DATA) { $env:HMI_STUDIO_DATA }
    else { Join-Path $env:LOCALAPPDATA 'HMIStudio' }
}
if ($OpenIndex) {
  if ([IO.Path]::GetExtension($OpenIndex) -ne '.hmistudio' -or -not (Test-Path -LiteralPath $OpenIndex -PathType Leaf)) { throw "找不到项目索引文件。`n$OpenIndex" }
  $OpenIndex = (Get-Item -LiteralPath $OpenIndex).FullName
}
if (-not $BuildDir) { $BuildDir = Join-Path $root 'tmp\tauri-build' }
$DataDir = [IO.Path]::GetFullPath($DataDir)
$BuildDir = [IO.Path]::GetFullPath($BuildDir)
$shellBuilds = @($compiled, (Join-Path $BuildDir 'debug\hmi-studio-tauri.exe'), (Join-Path $BuildDir 'release\hmi-studio-tauri.exe'))
if ($Dev) { $compiled = Join-Path $BuildDir 'debug\hmi-studio-tauri.exe' }
if ($Port -eq 0) {
  $Port = if ($Preview) { 18878 } elseif ($env:HMI_STUDIO_PORT) { [int]$env:HMI_STUDIO_PORT } else { 8767 }
}
if ($Port -lt 1024 -or $Port -gt 65535) { throw '本机服务端口须在 1024 到 65535 之间。' }
$stateFile = Join-Path $DataDir 'tauri-ready.json'

function NativeArgument([string]$argument) {
  return '"' + ($argument -replace '(\\+)$', '$1$1') + '"'
}

function Get-RunningHmiWindow {
  if (-not (Test-Path -LiteralPath $stateFile -PathType Leaf)) { return }
  try {
    $record = Get-Content -Raw -LiteralPath $stateFile | ConvertFrom-Json
    $running = Get-Process -Id ([int]$record.pid) -ErrorAction Stop
    # Any build of the shell counts: a -Dev preview must still be found by a plain -Stop.
    if (-not ($shellBuilds | Where-Object { $_ -ieq $running.Path })) { return }
    $identity = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $($running.Id)"
    $dataArgument = NativeArgument "--data=$DataDir"
    if ($identity.CommandLine -and $identity.CommandLine.IndexOf($dataArgument, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
      return $running
    }
  } catch { return }
}

# Processes of the shell, its local service and its backends that belong to this data directory and no other.
function Get-InstanceProcesses {
  $quoted = [regex]::Escape($DataDir) + '(?:"|\s|$)'
  Get-CimInstance -ClassName Win32_Process -Filter "Name='node.exe' OR Name='python.exe' OR Name='hmi-studio-tauri.exe' OR Name='HMIStudio-Tauri.exe'" |
    Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and $_.CommandLine -match $quoted -and
      ($_.CommandLine -match 'local-service\.cjs|backend\.entry|--data=') }
}

function Send-HmiWorkspaceRequest {
  if (!$OpenWorkspace) { return }
  $location = (Resolve-Path -LiteralPath $OpenWorkspace -ErrorAction Stop).Path
  $link = Get-Content -LiteralPath (Join-Path $location 'HMIStudio.link.json') -Encoding UTF8 -Raw | ConvertFrom-Json
  $active = Get-Content -LiteralPath $stateFile -Raw -Encoding UTF8 | ConvertFrom-Json
  $url = "http://127.0.0.1:$([int]$active.port)/api"
  $health = Invoke-RestMethod -Uri "$url/health" -TimeoutSec 5 -MaximumRedirection 0
  if (!$health.ok -or $health.service -ne 'HMI Studio' -or !$health.instance -or $health.edition -ne 'standalone') {
    throw '无法核对画面工坊实例'
  }
  $payload = @{ workspaceId=$link.workspaceId; projectId=$link.projectId; linkId=$link.linkId; path=$location } | ConvertTo-Json -Compress
  $result = Invoke-RestMethod -Method Post -Uri "$url/pm/open" -Headers @{ 'X-HMIStudio-Instance'=$health.instance } -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($payload)) -TimeoutSec 6 -MaximumRedirection 0
  if (!$result.queued) { throw '未能发送切换项目的请求' }
  Write-Host '请在画面工坊确认切换项目。'
}

# A double click on a project index hands its path to the window, which asks before adding anything.
function Send-HmiIndexRequest {
  if (!$OpenIndex) { return }
  $active = Get-Content -LiteralPath $stateFile -Raw -Encoding UTF8 | ConvertFrom-Json
  $url = "http://127.0.0.1:$([int]$active.port)/api"
  $health = Invoke-RestMethod -Uri "$url/health" -TimeoutSec 5 -MaximumRedirection 0
  if (!$health.ok -or $health.service -ne 'HMI Studio' -or !$health.instance -or $health.edition -ne 'standalone') {
    throw '无法核对画面工坊实例'
  }
  $payload = [Text.Encoding]::UTF8.GetBytes((@{ path = $OpenIndex } | ConvertTo-Json -Compress))
  try {
    $null = Invoke-RestMethod -Method Post -Uri "$url/project-tree/open" -Headers @{ 'X-HMIStudio-Instance'=$health.instance } -ContentType 'application/json; charset=utf-8' -Body $payload -TimeoutSec 6 -MaximumRedirection 0
  } catch { throw "正在运行的画面工坊无法打开这个项目索引。请更新并重新启动画面工坊后再试。`n$OpenIndex" }
}

if ($Stop) {
  $running = Get-RunningHmiWindow
  if ($running) {
    if (-not $running.CloseMainWindow()) { throw '无法向 HMI Studio 窗口发送关闭请求。' }
    # The shell waits for its service and backends to shut down before it exits, so a preview gets longer.
    $wait = if ($Preview) { 15000 } else { 3000 }
    if ($running.WaitForExit($wait)) { Write-Host 'HMI Studio 已关闭。' }
    elseif (-not $Preview) { Write-Host '已请求关闭 HMI Studio。若窗口仍打开，请查看当前工程的保存提示。' }
  }
  if ($Preview) {
    # The preview holds only throwaway data: whatever outlived the window (an orphaned service or backend) is ended too.
    $left = @(Get-InstanceProcesses)
    if ($left.Count) {
      $left | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
      Write-Host "已结束预览留下的 $($left.Count) 个进程（$(($left | ForEach-Object { "$($_.Name) $($_.ProcessId)" }) -join '，')）。"
    } elseif (-not $running) { Write-Host '预览未在运行。' }
  } elseif (-not $running) { Write-Host 'HMI Studio 未在运行。' }
  return
}
$oldTarget = $env:CARGO_TARGET_DIR
$oldNode = $env:HMI_STUDIO_NODE
$oldPython = $env:HMI_STUDIO_PYTHON
$oldPmPreview = $env:HMI_STUDIO_PM_PREVIEW
$oldSettings = @{}
if ($packaged) {
  foreach ($key in 'PYTHONHOME','PYTHONPATH','PYTHONNOUSERSITE','PYTHONDONTWRITEBYTECODE','HMI_STUDIO_BUILD_ROOT') {
    $oldSettings[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
  }
}
$dataKey = $DataDir.TrimEnd('\').ToUpperInvariant()
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$hash = [Security.Cryptography.SHA256]::Create()
try { $mutexId = [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes("$sid|${dataKey}"))).Replace('-', '') }
finally { $hash.Dispose() }
$startupMutex = [Threading.Mutex]::new($false, "Local\HMIStudio.Start.$mutexId")
$locked = $false
try {
  try { $locked = $startupMutex.WaitOne([TimeSpan]::FromSeconds(65)) }
  catch [Threading.AbandonedMutexException] { $locked = $true }
  if (!$locked) { throw 'HMI Studio 仍在启动，请等待窗口就绪。' }
  $running = Get-RunningHmiWindow
  if ($running) {
    Send-HmiWorkspaceRequest
    Send-HmiIndexRequest
    Write-Host "HMI Studio 已在运行（PID $($running.Id)）。"
    return
  }

  $desktop = Join-Path $root 'app\desktop'
  $workbenchMissing = !(Test-Path -LiteralPath (Join-Path $desktop 'dist\index.html') -PathType Leaf) -or
    !(Test-Path -LiteralPath (Join-Path $desktop 'dist-main\license.cjs') -PathType Leaf)
  if ($ExistingBuild -and !$packaged -and ($Build -or $workbenchMissing -or !(Test-Path -LiteralPath $compiled -PathType Leaf))) {
    throw '缺少 HMI Studio 构建产物，请按 app\README.md 准备工作台和 Tauri 主程序。'
  }
  if ($packaged) {
    Remove-Item Env:PYTHONHOME, Env:PYTHONPATH, Env:HMI_STUDIO_BUILD_ROOT -ErrorAction SilentlyContinue
    $env:PYTHONDONTWRITEBYTECODE = '1'
    if ($external) {
      $runtime = & (Join-Path $PSScriptRoot 'resolve-hmi-runtime.ps1') -Interactive:(-not $Preview)
      $env:HMI_STUDIO_NODE = $runtime.Node
      $env:HMI_STUDIO_PYTHON = $runtime.Python
    } else {
      $env:HMI_STUDIO_NODE = $packagedNode
      $env:HMI_STUDIO_PYTHON = $packagedPython
      $env:PYTHONNOUSERSITE = '1'
    }
  } else {
    $env:HMI_STUDIO_NODE = (Get-Command node.exe -ErrorAction Stop).Source
  }
  if ($Build -or $workbenchMissing) {
    if ($packaged) { throw '工作台文件缺失，请重新安装 HMI Studio。' }
    & pnpm.cmd --dir $desktop install --frozen-lockfile
    if ($LASTEXITCODE -ne 0) { throw '安装独立前端依赖失败。' }
    & $env:HMI_STUDIO_NODE (Join-Path $desktop 'build.mjs')
    if ($LASTEXITCODE -ne 0) { throw '工作台构建失败。' }
  }
  if ($Build -or -not (Test-Path -LiteralPath $compiled -PathType Leaf)) {
    if ($packaged) { throw '主程序文件缺失，请重新安装 HMI Studio。' }
    $env:CARGO_TARGET_DIR = $BuildDir
    $cargoArgs = @('build', '--locked', '--manifest-path', (Join-Path $tauri 'Cargo.toml'))
    if (-not $Dev) { $cargoArgs += '--release' }
    & cargo @cargoArgs
    if ($LASTEXITCODE -ne 0) { throw 'Tauri 主程序构建失败。' }
    if (-not $Dev) {
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $compiled) | Out-Null
      Copy-Item -LiteralPath (Join-Path $BuildDir 'release\hmi-studio-tauri.exe') -Destination $compiled
    }
  }

  New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
  $timestamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
  # Startup logs are diagnostics only: keep the latest launches and cap the shared service log.
  try {
    Get-ChildItem -LiteralPath $DataDir -File |
      Where-Object { $_.Name -match '^\d{8}-\d{6}-\d{3}-tauri-(out|err)\.log$' } |
      Sort-Object Name -Descending | Select-Object -Skip 18 |
      ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }
    $oldLog = Get-Item -LiteralPath (Join-Path $DataDir 'tauri-service.log') -ErrorAction SilentlyContinue
    if ($oldLog -and $oldLog.Length -gt 1MB) {
      Move-Item -LiteralPath $oldLog.FullName -Destination (Join-Path $DataDir 'tauri-service.previous.log') -Force
    }
  } catch { Write-Verbose "旧日志未清理：$_" }
  $stdout = Join-Path $DataDir "$timestamp-tauri-out.log"
  $stderr = Join-Path $DataDir "$timestamp-tauri-err.log"
  $argv = @((NativeArgument "--root=$root"), (NativeArgument "--data=$DataDir"), "--port=$Port")
  $env:HMI_STUDIO_PM_PREVIEW = if ($Preview) { '1' } else { '0' }
  if ($Preview) { $argv += '--preview' }
  if ($DebugPort) { $argv += "--debug-port=$DebugPort" }
  $app = Start-Process -FilePath $compiled -WorkingDirectory $root -ArgumentList $argv -WindowStyle Normal -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
  $deadline = (Get-Date).AddSeconds(60)
  while ((Get-Date) -lt $deadline) {
    $app.Refresh()
    if ($app.HasExited) {
      $reason = Get-Content -LiteralPath $stderr -Tail 12 -Encoding UTF8
      $serviceLog = Join-Path $DataDir 'tauri-service.log'
      $serviceError = if (Test-Path -LiteralPath $serviceLog) { Get-Content -LiteralPath $serviceLog -Tail 3 -Encoding UTF8 }
      throw "HMI Studio 启动失败（$($app.ExitCode)）。`n$reason`n$serviceError`n日志目录 $DataDir"
    }
    if (Test-Path -LiteralPath $stateFile) {
      try { $opened = Get-Content -Raw -LiteralPath $stateFile | ConvertFrom-Json } catch { $opened = $null }
      if ($opened.pid -eq $app.Id -and $opened.port -eq $Port) {
        Send-HmiWorkspaceRequest
        Send-HmiIndexRequest
        Write-Host "HMI Studio 已打开（PID $($app.Id)，本机端口 $Port）。"
        return
      }
    }
    Start-Sleep -Milliseconds 250
  }
  throw "HMI Studio 窗口尚未就绪。日志目录 $DataDir"
} finally {
  try {
    $env:CARGO_TARGET_DIR = $oldTarget
    $env:HMI_STUDIO_NODE = $oldNode
    $env:HMI_STUDIO_PYTHON = $oldPython
    $env:HMI_STUDIO_PM_PREVIEW = $oldPmPreview
    foreach ($key in $oldSettings.Keys) { [Environment]::SetEnvironmentVariable($key, $oldSettings[$key], 'Process') }
  } finally {
    if ($locked) { $startupMutex.ReleaseMutex() }
    $startupMutex.Dispose()
  }
}
