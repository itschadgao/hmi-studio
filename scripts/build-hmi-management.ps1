# 单窗口版只在开发构建时读取 PM Studio 源码。使用本机已安装工具与缓存，禁止下载。
[CmdletBinding()]
param([string]$ProjectManagementRoot, [string]$StageRoot, [switch]$StageOnly)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
if (!$ProjectManagementRoot) { $ProjectManagementRoot = Join-Path (Split-Path $root -Parent) '项目管理' }
$source = (Resolve-Path -LiteralPath $ProjectManagementRoot).Path
$app = Join-Path $source 'app'
$go = Join-Path $source '_scratch\tools\go\bin\go.exe'
$ui = Join-Path $app 'frontend'
$vite = Join-Path $ui 'node_modules\vite\bin\vite.js'
if (!(Test-Path -LiteralPath $go) -or !(Test-Path -LiteralPath $vite)) { throw '未找到本机 Go 或 PM 前端依赖。请先核对开发环境。' }
$stamp = Get-Date -Format yyyyMMdd-HHmmss
if (!$StageRoot) { $StageRoot = Join-Path $root "tmp\management-$stamp" }
$StageRoot = [IO.Path]::GetFullPath($StageRoot)
if (!$StageRoot.StartsWith((Join-Path $root 'tmp\'), [StringComparison]::OrdinalIgnoreCase)) { throw '构建中间文件须放在本项目 tmp 下' }
$stage = Join-Path $StageRoot "stage-$stamp"
$module = Join-Path $stage 'module'
if (Test-Path -LiteralPath $stage) { throw '构建目录重名，请稍后重试' }
New-Item -ItemType Directory -Path (Join-Path $stage 'frontend\dist'), $module -Force | Out-Null
$env:HMI_PM_OUT = Join-Path $module 'components'
$env:HMI_STUDIO_PM_PREVIEW = '1'
$env:GOENV = 'off'
$env:GOWORK = 'off'
$env:GOTOOLCHAIN = 'local'
$env:GOPROXY = 'off'
$env:GOSUMDB = 'off'
$env:GOVCS = '*:off'
$env:GOFLAGS = '-buildvcs=false -mod=readonly'
$env:GOPATH = Join-Path $source '_scratch\go'
$env:GOCACHE = Join-Path $StageRoot 'compiler'
$env:npm_config_offline = 'true'
Push-Location $ui
try {
    & node.exe (Join-Path $root 'app\desktop\pm-module\build-ui.mjs')
    if ($LASTEXITCODE -ne 0) { throw '项目管理页面构建失败' }
} finally { Pop-Location }
# 沿用 DesktopService、内嵌模板和业务校验。合并版通过宿主加载前端，主程序不再嵌入一份页面。
[IO.File]::WriteAllText((Join-Path $stage 'frontend\dist\index.html'), 'HMI Studio')
foreach ($name in @('go.mod','go.sum','CHANGELOG.md','internal','resources','branding')) {
    Copy-Item -LiteralPath (Join-Path $app $name) -Destination $stage -Recurse
}
Get-ChildItem -LiteralPath $app -Filter '*.go' -File | ForEach-Object {
    Copy-Item -LiteralPath $_.FullName -Destination $stage
}
# The embedded engine resolves HMI project folders inside named workspaces.
foreach ($file in 'hmi_workspace.go','hmi_subprojects_test.go') {
    Copy-Item -LiteralPath (Join-Path $root "app\desktop\pm-module\$file") -Destination (Join-Path $stage "internal\pm\$file") -Force
}
Push-Location $stage
try {
    & $go test -tags 'production,hmistudio' -count=1 -run '^TestHmi(WorkspaceTools|Subprojects)$' ./internal/pm
    if ($LASTEXITCODE -ne 0) { throw '工作区项目目录检查失败' }
    & $go test -tags 'production,hmistudio' -count=1 -run '^TestManagementTransport$' .
    if ($LASTEXITCODE -ne 0) { throw '项目管理通信检查失败' }
    & $go build -tags 'production,hmistudio' -trimpath -ldflags '-s -w' -o (Join-Path $module 'pm-core.exe') .
    if ($LASTEXITCODE -ne 0) { throw '项目管理引擎构建失败' }
} finally { Pop-Location }
if ($StageOnly) {
    Write-Output "项目管理模块已构建 $module"
    return
}
$dest = Join-Path $root 'app\desktop\pm-module'
# 业务引擎与组件分开更新，保留旧版窗口正在加载的文件。
$engine = Join-Path $dest 'engine'
$exe = Join-Path $module 'pm-core.exe'
$stampRoot = Join-Path $stage 'previous-module'
function Install-ManagementDirectory([string]$name) {
    $from = Join-Path $module $name
    $to = Join-Path $dest $name
    if ((Resolve-Path -LiteralPath $from).Path -ne $from) { throw '模块目录异常' }
    foreach ($folder in @($dest,$to)) {
        if ((Test-Path -LiteralPath $folder) -and ((Resolve-Path -LiteralPath $folder).Path -ne $folder -or
            (Get-Item -LiteralPath $folder).Attributes.HasFlag([IO.FileAttributes]::ReparsePoint))) { throw '构建目标路径异常' }
    }
    if (Test-Path -LiteralPath $to) {
        $before = (Resolve-Path -LiteralPath $to).Path
        $backup = Join-Path $stampRoot $name
        if (Test-Path -LiteralPath $backup) { throw '同名备份已存在' }
        New-Item -ItemType Directory -Path $stampRoot -Force | Out-Null
        Move-Item -LiteralPath $before -Destination $backup
    }
    Move-Item -LiteralPath $from -Destination $to
}
if (!(Test-Path -LiteralPath $dest)) { New-Item -ItemType Directory -Path $dest | Out-Null }
if (!(Test-Path -LiteralPath "$engine\pm-core.exe") -or
    (Get-FileHash -LiteralPath "$engine\pm-core.exe").Hash -ne (Get-FileHash -LiteralPath $exe).Hash) {
    New-Item -ItemType Directory -Path "$module\engine" | Out-Null
    Copy-Item -LiteralPath $exe -Destination "$module\engine\pm-core.exe"
    Install-ManagementDirectory 'engine'
}
Install-ManagementDirectory 'components'
Write-Output "项目管理模块已构建 $dest"
