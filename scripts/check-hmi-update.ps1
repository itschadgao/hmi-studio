# Silent upgrades must not install dependencies or touch the user's live workspace.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$env:PYTHONDONTWRITEBYTECODE = '1'
Remove-Item Env:PYTHONHOME, Env:PYTHONPATH, Env:HMI_STUDIO_BUILD_ROOT -ErrorAction SilentlyContinue
$env:HMI_STUDIO_DATA = Join-Path $env:TEMP ("HMIStudio-check-" + [guid]::NewGuid().ToString('N'))
$runtime = & (Join-Path $PSScriptRoot 'resolve-hmi-runtime.ps1') -ForUpdate
if ($runtime.NeedsLibraries) { exit 11 }
foreach ($path in 'app\tauri\bin\HMIStudio-Tauri.exe','app\desktop\pm-module\engine\pm-core.exe',
    'app\desktop\dist\index.html','HMIStudio.exe','scripts\start-hmi-tauri.ps1','scripts\start-hmi-window.ps1') {
  if (!(Test-Path -LiteralPath (Join-Path $root $path) -PathType Leaf)) { throw "安装文件不完整 $path" }
}
$launcher = Start-Process -FilePath (Join-Path $root 'HMIStudio.exe') -ArgumentList '--check' -WindowStyle Hidden -PassThru -Wait
if ($launcher.ExitCode -ne 0) { throw '图形启动器自检失败。' }
Push-Location -LiteralPath (Join-Path $root 'app\desktop')
try {
  & $runtime.Node -e "require('./local-service.cjs');require('./dist-main/license.cjs');require('./dist-main/agent.cjs');require('./update-signature.cjs').loadKey();require('./dist-main/plant.cjs').loadPhysics().catch(()=>process.exit(1))"
  if ($LASTEXITCODE) { throw '工作台自检失败。' }
} finally { Pop-Location }
Push-Location -LiteralPath (Join-Path $root 'hmi')
try {
  & $runtime.Python -E -B -c "from backend.adapters import verify_vendor; verify_vendor(); import backend.entry, backend.mcp_server"
  if ($LASTEXITCODE) { throw '组态内核自检失败。' }
} finally { Pop-Location }
exit 0
