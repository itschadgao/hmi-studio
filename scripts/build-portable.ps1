[CmdletBinding()]
param(
  # Reuse the last workbench and Tauri builds instead of rebuilding them.
  [switch]$SkipBuild,
  # Stage only; do not write the zip under releases\.
  [switch]$NoZip,
  # Internal staging mode for the installer. Never copy the Node or Python runtimes.
  [switch]$SystemRuntime,
  [ValidatePattern('^[a-zA-Z0-9_-]+$')][string]$StageFolder = 'portable'
)

# Builds the portable (no-install) package: the Tauri shell, the workbench, the Python kernel and their own Node and
# Python runtimes, staged in tmp\portable\ and zipped to releases\<version>\ with a SHA-256 checksum.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$desktop = Join-Path $root 'app\desktop'
$tauri = Join-Path $root 'app\tauri'
$hmi = Join-Path $root 'hmi'

# One version everywhere.
$version = ([regex]::Match((Get-Content -Raw (Join-Path $hmi 'backend\runtime.py')), "VERSION='([0-9]+\.[0-9]+\.[0-9]+)'")).Groups[1].Value
if (-not $version) { throw '读不到 hmi\backend\runtime.py 中的版本号。' }
$versions = [ordered]@{
  'hmi\pyproject.toml' = ([regex]::Match((Get-Content -Raw (Join-Path $hmi 'pyproject.toml')), '(?m)^version = "([^"]+)"')).Groups[1].Value
  'app\tauri\Cargo.toml' = ([regex]::Match((Get-Content -Raw (Join-Path $tauri 'Cargo.toml')), '(?m)^version = "([^"]+)"')).Groups[1].Value
  'app\tauri\tauri.conf.json' = (Get-Content -Raw (Join-Path $tauri 'tauri.conf.json') | ConvertFrom-Json).version
  'app\desktop\package.json' = (Get-Content -Raw (Join-Path $desktop 'package.json') | ConvertFrom-Json).version
}
foreach ($entry in $versions.GetEnumerator()) {
  if ($entry.Value -ne $version) { throw "版本号不一致：runtime.py 为 $version，$($entry.Key) 为 $($entry.Value)。" }
}

$name = "HMIStudio-$version"
if ($SystemRuntime -and !$NoZip) { throw '使用系统运行环境时请运行 build-setup.ps1。' }
$stage = Join-Path $root "tmp\$StageFolder\$name"
foreach ($parent in @((Join-Path $root 'tmp'), (Split-Path $stage))) {
  if ((Test-Path -LiteralPath $parent) -and ((Get-Item -LiteralPath $parent -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "暂存目录不能是链接 $parent" }
}
$buildDir = Join-Path $root 'tmp\tauri-build'
$release = Join-Path $root "releases\$version"
Write-Host "打包 $name"

# 1. Build the workbench and the release shell.
if (-not $SkipBuild) {
  & node (Join-Path $desktop 'build.mjs')
  if ($LASTEXITCODE -ne 0) { throw '工作台构建失败。' }
  $oldTarget = $env:CARGO_TARGET_DIR
  try {
    $env:CARGO_TARGET_DIR = $buildDir
    & cargo build --release --locked --manifest-path (Join-Path $tauri 'Cargo.toml')
    if ($LASTEXITCODE -ne 0) { throw 'Tauri 主程序构建失败。' }
  } finally { $env:CARGO_TARGET_DIR = $oldTarget }
}
$shell = Join-Path $buildDir 'release\hmi-studio-tauri.exe'
$web = if ($env:HMI_STUDIO_BUILD_ROOT) { [IO.Path]::GetFullPath($env:HMI_STUDIO_BUILD_ROOT) } else { $desktop }
if ($SkipBuild -and (Test-Path -LiteralPath (Join-Path $tauri 'bin\HMIStudio-Tauri.exe') -PathType Leaf)) {
  $shell = Join-Path $tauri 'bin\HMIStudio-Tauri.exe'
}
foreach ($required in @($shell, (Join-Path $web 'dist\index.html'), (Join-Path $web 'dist\support\index.html'), (Join-Path $web 'dist-main\license.cjs'), (Join-Path $web 'dist-main\plant.cjs'),
    (Join-Path $desktop 'pm-module\engine\pm-core.exe'))) {
  if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw "缺少构建产物：$required" }
}

if (Test-Path -LiteralPath $stage) { throw "暂存目录已存在，指定新的 -StageFolder 后重试。$stage" }
New-Item -ItemType Directory -Force -Path $stage | Out-Null

function Copy-Tree([string]$from, [string]$to, [string[]]$skip = @()) {
  # robocopy keeps long and Chinese paths; /XD drops caches and anything named in $skip.
  $arguments = @($from, $to, '/E', '/XJ', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/XD', '__pycache__', '.pytest_cache') + $skip
  & robocopy @arguments | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "复制失败：$from" }
}
function Copy-File([string]$from, [string]$to) {
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $to) | Out-Null
  Copy-Item -LiteralPath $from -Destination $to
}

# 2. Shell and workbench, in the same layout as the source tree so the start script and services find each other.
Copy-File $shell (Join-Path $stage 'app\tauri\bin\HMIStudio-Tauri.exe')
foreach ($file in 'local-service.cjs', 'gateway.cjs', 'management.cjs', 'linkscope.cjs', 'linkscope-sessions.cjs', 'closed-loop-host.cjs', 'closed-loop-worker.cjs', 'sim-wire.cjs', 'variable-share-host.cjs', 'variable-publisher.cjs', 'line-host.cjs', 'line-worker.cjs',
    'github-releases.cjs', 'update-service.cjs', 'update-signature.cjs', 'update-public.json', 'windows-protection.cjs', 'update-runner.cjs') { Copy-File (Join-Path $desktop $file) (Join-Path $stage "app\desktop\$file") }
Copy-File (Join-Path $desktop 'pm-module\engine\pm-core.exe') (Join-Path $stage 'app\desktop\pm-module\engine\pm-core.exe')
Copy-Tree (Join-Path $web 'dist') (Join-Path $stage 'app\desktop\dist')
Copy-Tree (Join-Path $web 'dist-main') (Join-Path $stage 'app\desktop\dist-main')
# Explicit demo allow-list. Never redistribute manuals, databases or live data.
foreach ($entry in 'Start-SupportExample.ps1','试用技术支持.cmd','demo.json','README.md') {
  Copy-File (Join-Path $root "examples\技术支持排障\$entry") (Join-Path $stage "examples\技术支持排障\$entry")
}
Copy-Tree (Join-Path $root 'examples\完整示例项目\templates') (Join-Path $stage 'examples\完整示例项目\templates')
foreach ($entry in '打开示例项目.cmd','Start-CompleteExample.ps1','prepare-example.py','README.md') {
  Copy-File (Join-Path $root "examples\完整示例项目\$entry") (Join-Path $stage "examples\完整示例项目\$entry")
}
Copy-File (Join-Path $root 'docs\manuals\技术支持离线演示.md') (Join-Path $stage 'examples\技术支持排障\演示流程.md')

# 3. Kernel: code, defaults and vendor resources only. Never secrets, tests or data.
foreach ($folder in 'backend', 'plc_kernel', 'plc_defaults', 'vendor', 'bridges') {
  Copy-Tree (Join-Path $hmi $folder) (Join-Path $stage "hmi\$folder")
}
foreach ($file in 'mcp_stdio.py', 'vendor-manifest.json', 'native-vendor-manifest.json', 'THIRD_PARTY.md', 'pyproject.toml') {
  Copy-File (Join-Path $hmi $file) (Join-Path $stage "hmi\$file")
}

# 4. Python: the base installation behind hmi\.venv plus the packages the kernel needs at run time.
$venv = Join-Path $hmi '.venv'
$pythonHome = ((Get-Content (Join-Path $venv 'pyvenv.cfg')) | Where-Object { $_ -match '^home\s*=' }) -replace '^home\s*=\s*', ''
if (-not (Test-Path -LiteralPath (Join-Path $pythonHome 'python.exe'))) { throw "找不到 Python 基础安装：$pythonHome" }
$node = (Get-Command node.exe -ErrorAction Stop).Source
if ($SystemRuntime) {
  $stagedPython = Join-Path $pythonHome 'python.exe'
  & (Join-Path $venv 'Scripts\python.exe') -I -B (Join-Path $PSScriptRoot 'stage-hmi-libraries.py') (Join-Path $stage 'hmi\app-libs')
  if ($LASTEXITCODE) { throw '无法准备专用库。' }
  foreach ($file in 'resolve-hmi-runtime.ps1','install-hmi-update.ps1','check-hmi-update.ps1') {
    Copy-File (Join-Path $PSScriptRoot $file) (Join-Path $stage "scripts\$file")
  }
  Copy-File (Join-Path $desktop 'assets\hmi-studio.ico') (Join-Path $stage 'HMIStudio.ico')
  Copy-File (Join-Path $desktop 'THIRD_PARTY.md') (Join-Path $stage 'app\desktop\THIRD_PARTY.md')
  Copy-Tree (Join-Path $root 'examples\产线仿真\templates') (Join-Path $stage 'examples\产线仿真\templates')
  foreach ($entry in '试用产线仿真.cmd','Start-LineExample.ps1','prepare-example.py') {
    Copy-File (Join-Path $root "examples\产线仿真\$entry") (Join-Path $stage "examples\产线仿真\$entry")
  }
} else {
$python = Join-Path $stage 'runtime\python'
Get-ChildItem -LiteralPath $pythonHome -File | Where-Object { $_.Name -match '^(python(w)?\.exe|python3\d*\.dll|vcruntime140(_1)?\.dll|LICENSE\.txt)$' } |
  ForEach-Object { Copy-File $_.FullName (Join-Path $python $_.Name) }
Copy-Tree (Join-Path $pythonHome 'DLLs') (Join-Path $python 'DLLs')
Copy-Tree (Join-Path $pythonHome 'Lib') (Join-Path $python 'Lib') @('site-packages', 'test', 'idlelib', 'tkinter', 'turtledemo', 'ensurepip')
# Development and packaging tools stay out, and so does the editable install that points back at this source tree.
$devOnly = '^(playwright|greenlet|_?pytest|pluggy|iniconfig|py\.py|PyInstaller|pyinstaller|_pyinstaller_hooks_contrib|altgraph|pip|setuptools|_distutils_hack|distutils-precedence\.pth|__editable__|hmi_studio|PyWin32\.chm|__pycache__)'
$packages = Join-Path $python 'Lib\site-packages'
New-Item -ItemType Directory -Force -Path $packages | Out-Null
Get-ChildItem -LiteralPath (Join-Path $venv 'Lib\site-packages') | Where-Object { $_.Name -notmatch $devOnly } | ForEach-Object {
  if ($_.PSIsContainer) { Copy-Tree $_.FullName (Join-Path $packages $_.Name) } else { Copy-File $_.FullName (Join-Path $packages $_.Name) }
}

# 5. Node: the executable is all the local service needs (no node_modules at run time).
Copy-File $node (Join-Path $stage 'runtime\node\node.exe')
$node = Join-Path $stage 'runtime\node\node.exe'
$stagedPython = Join-Path $python 'python.exe'
}

# 6. Start and stop entries, instructions and change log.
& (Join-Path $PSScriptRoot 'build-hmi-launcher.ps1') -OutputPath (Join-Path $stage 'HMIStudio.exe')
foreach ($file in 'start-hmi-tauri.ps1', 'start-hmi-window.ps1', 'hmi-mcp.cmd') {
  Copy-File (Join-Path $PSScriptRoot $file) (Join-Path $stage "scripts\$file")
}
# Batch files are read in the console code page, so their content stays ASCII.
$launch = '@echo off{0}setlocal{0}powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start-hmi-tauri.ps1"{1}{0}if errorlevel 1 pause{0}'
Set-Content -LiteralPath (Join-Path $stage '启动.cmd') -Encoding ascii -NoNewline -Value ($launch -f "`r`n", '')
Set-Content -LiteralPath (Join-Path $stage '停止.cmd') -Encoding ascii -NoNewline -Value ($launch -f "`r`n", ' -Stop')
$manual = if ($SystemRuntime) { '安装版使用说明.md' } else { '免安装包使用说明.md' }
Copy-File (Join-Path $root "docs\manuals\$manual") (Join-Path $stage '使用说明.md')
Copy-File (Join-Path $root 'CHANGELOG.md') (Join-Path $stage 'CHANGELOG.md')
Set-Content -LiteralPath (Join-Path $stage 'VERSION.txt') -Encoding utf8 -Value $version

# 7. Checks on the staged copy: nothing secret, the vendor resources intact, the kernel importable with its own Python.
$runtimeRoot = if ($SystemRuntime) { Join-Path $stage 'hmi\app-libs\' } else { Join-Path $stage 'runtime\' }
$leaks = Get-ChildItem -LiteralPath $stage -Recurse -Force | Where-Object {
  $own = -not $_.FullName.StartsWith($runtimeRoot, [StringComparison]::OrdinalIgnoreCase)
  # Third-party packages keep their own tests and certifi's public CA bundle; the project's files carry no keys.
  ($SystemRuntime -and $_.Name -match '^(node\.exe|pythonw?\.exe|python3\d*t?\.dll|pyvenv\.cfg|runtime|\.git)$') -or
  $_.Name -match '^(secrets|\.venv|node_modules|userdata\.db.*)$' -or $_.Extension -eq '.tskb' -or ($own -and ($_.Name -match '^(tests|tests_plc|backup|tmp)$' -or $_.Extension -in '.pem', '.key', '.hmilic'))
}
if ($leaks) { throw "包内含不应分发的文件：`n$($leaks.FullName -join "`n")" }
$env:PYTHONNOUSERSITE = '1'
Remove-Item Env:PYTHONHOME, Env:PYTHONPATH -ErrorAction SilentlyContinue
Push-Location (Join-Path $stage 'hmi')
try {
  $prefix = if ($SystemRuntime) { Join-Path $stage 'hmi\app-libs\cp314' } else { $python }
  & $stagedPython -E -s -B -c "import sys,backend,fastapi,pathlib; assert pathlib.Path(fastapi.__file__).is_relative_to(sys.argv[1]),fastapi.__file__; from backend.adapters import verify_vendor; verify_vendor(); import backend.entry, backend.app, backend.mcp_server, fastapi, uvicorn, openpyxl, xlrd, capstone, pefile; print('ok', sys.version.split()[0])" $prefix
  if ($LASTEXITCODE -ne 0) { throw '包内 Python 无法加载组态内核。' }
} finally { Pop-Location }
& $node -e "require(process.argv[1]); console.log('node ok', process.version)" (Join-Path $stage 'app\desktop\gateway.cjs')
if ($LASTEXITCODE -ne 0) { throw '包内 Node 无法加载网关。' }
$size = (Get-ChildItem -LiteralPath $stage -Recurse -File | Measure-Object Length -Sum).Sum
Write-Host ("已暂存：{0}（{1:N0} MB）" -f $stage, ($size / 1MB))
if ($NoZip) { return }

# 8. Zip, checksum and release notes.
New-Item -ItemType Directory -Force -Path $release | Out-Null
$zip = Join-Path $release "$name-win-x64.zip"
if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip -Force }
Compress-Archive -Path $stage -DestinationPath $zip -CompressionLevel Optimal
$hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $zip).Hash.ToLower()
Set-Content -LiteralPath (Join-Path $release 'SHA256SUMS.txt') -Encoding ascii -Value "$hash  $(Split-Path -Leaf $zip)"
Copy-File (Join-Path $root 'docs\manuals\免安装包使用说明.md') (Join-Path $release '使用说明.md')
Write-Host ("已生成：{0}（{1:N0} MB）`nSHA-256 {2}" -f $zip, ((Get-Item -LiteralPath $zip).Length / 1MB), $hash)
