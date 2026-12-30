#Requires -Version 7.2
# 仅在验收通过后运行。候选包与解压验证放在本项目 tmp 内。
[CmdletBinding()]
param([switch]$Accepted)

$ErrorActionPreference = 'Stop'
if (!$Accepted) { throw '请在用户验收通过后使用 -Accepted 轮换稳定版。' }
$root = [IO.Path]::GetFullPath((Split-Path -Parent $PSScriptRoot))
$python = if ($env:HMI_STUDIO_PYTHON) { $env:HMI_STUDIO_PYTHON } else { Join-Path $root 'hmi\.venv\Scripts\python.exe' }
$tool = Join-Path $PSScriptRoot 'stable_backup.py'

function Assert-LocalEntry([string]$Path) {
    $full = [IO.Path]::GetFullPath($Path)
    if (!$full.StartsWith("$root\", [StringComparison]::OrdinalIgnoreCase)) { throw "路径超出项目 $full" }
    for ($p = $full; $p; $p = [IO.Path]::GetDirectoryName($p)) {
        if (Test-Path -LiteralPath $p) {
            if ((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
                throw "路径含链接，已保留原包 $p"
            }
        }
    }
}

$base = Join-Path $root 'backup'
$temp = Join-Path $root 'tmp'
$stable = Join-Path $base 'HMIStudio-stable.zip'
foreach ($path in $base, $temp, $stable, $tool) { Assert-LocalEntry $path }
foreach ($dir in $base, $temp) { [IO.Directory]::CreateDirectory($dir) | Out-Null }
$previous = if (Test-Path -LiteralPath $stable) { (Get-FileHash -LiteralPath $stable).Hash }
$stage = Join-Path $temp ('stable-' + [Guid]::NewGuid().ToString('N'))
Assert-LocalEntry $stage
New-Item -ItemType Directory -Path $stage | Out-Null
$candidate = Join-Path $stage 'candidate.zip'
$restored = Join-Path $stage 'verify'
$summary = & $python -I -B -X utf8 $tool create --project-root $root --archive $candidate
if ($LASTEXITCODE -ne 0) { throw "未生成完整候选包，请核查 $stage" }
$created = $summary | ConvertFrom-Json
$summary = & $python -I -B -X utf8 $tool extract-to-empty --archive $candidate --destination $restored
if ($LASTEXITCODE -ne 0) { throw "恢复验证失败，请核查 $stage" }
$verified = $summary | ConvertFrom-Json
if (!$verified.files -or $verified.archive_sha256 -ne $created.archive_sha256 -or
    $verified.archive_sha256 -ne (Get-FileHash -LiteralPath $candidate).Hash) {
    throw '候选包发生变化，未替换稳定版。'
}
foreach ($file in @('AGENTS.md','pm\tasks.md','scripts\stable_backup.py','scripts\start-hmi-tauri.ps1',
    'app\tauri\bin\HMIStudio-Tauri.exe','app\desktop\dist\index.html','app\desktop\dist-main\plant.cjs','app\desktop\dist-main\agent.cjs',
    'app\desktop\dist-main\license.cjs','app\desktop\pm-module\engine\pm-core.exe',
    'hmi\backend\app.py','hmi\vendor-manifest.json','hmi\native-vendor-manifest.json',
    'examples\产线仿真\试用产线仿真.cmd')) {
    if ((Get-FileHash -LiteralPath (Join-Path $root $file)).Hash -ne
        (Get-FileHash -LiteralPath (Join-Path $restored $file)).Hash) {
        throw "必需文件核验失败 $file"
    }
}

# 只清理由本次校验创建的目录，任何意外链接均导致停止。
Assert-LocalEntry $restored
if ((Resolve-Path -LiteralPath $restored).ProviderPath -ine "$stage\verify" -or
    !(Split-Path -Leaf $stage).StartsWith('stable-') -or (Split-Path -Parent $stage) -ine $temp) { throw '解压位置异常' }
foreach ($item in Get-ChildItem -LiteralPath $restored -Force -Recurse) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint -or
        !$item.FullName.StartsWith("$restored\", [StringComparison]::OrdinalIgnoreCase)) {
        throw '解压目录存在链接或意外路径。'
    }
}
Remove-Item -LiteralPath $restored -Recurse -Force
Assert-LocalEntry $candidate
Assert-LocalEntry $stable
$current = if (Test-Path -LiteralPath $stable) { (Get-FileHash -LiteralPath $stable).Hash }
if ($current -ne $previous) { throw '旧包已被另一进程更新，取消本次替换。' }
if ($verified.archive_sha256 -ne (Get-FileHash -LiteralPath $candidate).Hash) { throw '校验后候选包发生变化。' }
[IO.File]::Move($candidate, $stable, [bool]$previous)
[IO.Directory]::Delete($stage, $false)
$summary
