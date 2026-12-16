#Requires -Version 7.2
[CmdletBinding()]
param(
  [switch]$SkipBuild,
  [string]$MakeNSIS = (Join-Path $env:LOCALAPPDATA 'tauri\NSIS\makensis.exe'),
  [ValidatePattern('^[a-zA-Z0-9_-]+$')][string]$StageFolder = "setup-$(Get-Date -Format yyyyMMdd-HHmmss)"
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath "$root\app\desktop\package.json" -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw '无效的应用版本号。' }
if (!(Test-Path -LiteralPath $MakeNSIS -PathType Leaf)) { throw '请用 -MakeNSIS 指定已有的 NSIS 3 编译器。' }
$work = Join-Path $root "tmp\$StageFolder"
$stage = Join-Path $work "HMIStudio-$version"
$release = Join-Path $root "releases\$version"
$filename = "HMIStudio-$version-win-x64-Setup.exe"
$output = Join-Path $work $filename
$checksums = "$filename.sha256"
foreach ($path in @("$root\releases", $release, "$root\tmp", $work)) {
  if ((Test-Path -LiteralPath $path) -and ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "发行目录不能是链接 $path" }
}
foreach ($path in @("$release\$filename","$release\$checksums",$work)) {
  if (Test-Path -LiteralPath $path) { throw "已有文件或暂存区，已保留。请换版本或暂存目录。$path" }
}
# The official Node.js and Python installers travel inside setup. Nothing is downloaded here.
$prerequisites = Join-Path $root 'app\tauri\prerequisites'
$bundled = Get-Content -LiteralPath "$PSScriptRoot\setup-prerequisites.json" -Raw | ConvertFrom-Json
foreach ($item in $bundled.node, $bundled.python) {
  $file = Join-Path $prerequisites $item.file
  if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "缺少官方安装程序，请从 $($item.url) 下载到 $prerequisites" }
  if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $item.sha256) { throw "官方安装程序校验失败 $file" }
  $signature = Get-AuthenticodeSignature -LiteralPath $file
  if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch ('O=' + [regex]::Escape($item.signer))) { throw "官方安装程序的数字签名无效 $file" }
}
& "$PSScriptRoot\build-portable.ps1" -SystemRuntime -NoZip -SkipBuild:$SkipBuild -StageFolder $StageFolder

# Enumerate the exact payload. Extended paths are needed for a few immutable vendor resources.
$install = [Collections.Generic.List[string]]::new()
$remove = [Collections.Generic.List[string]]::new()
$rollback = [Collections.Generic.List[string]]::new()
$items = @(Get-ChildItem -LiteralPath $stage -Force -Recurse)
if ($items.Where({ $_.Attributes -band [IO.FileAttributes]::ReparsePoint }).Count) { throw '安装文件中不允许链接。' }
$dirs = @((Get-Item -LiteralPath $stage)) + @($items.Where({ $_.PSIsContainer }) | Sort-Object { $_.FullName.Length })
$files = $items.Where({ !$_.PSIsContainer })
foreach ($dir in $dirs) {
  $relative = $dir.FullName.Substring($stage.Length)
  if ($relative -match '["$`\r\n]') { throw "不支持的目录名 $relative" }
  $dest = '\\?\$INSTDIR' + $relative
  $remove.Add('StrCpy $9 "' + $dest + '"')
  $remove.Add('Call un.CheckDirectory')
  if ($relative) {
    $install.Add('System::Call ''kernel32::CreateDirectoryW(w "' + $dest + '", p 0) i.r0''')
    $install.Add('IntCmp $0 0 0 +2 +2')
    $install.Add('Abort "无法创建安装子目录 ' + $relative + '"')
  }
  $install.Add('StrCpy $OUTDIR "' + $dest + '"')
  foreach ($file in $dir.EnumerateFiles()) {
    if ($file.Name -match '["$`\r\n]') { throw "不支持的文件名 $($file.Name)" }
    $install.Add('File "\\?\${STAGE}' + $relative + '\' + $file.Name + '"')
  }
}
# Do not terminate user processes or remove files not listed in this build.
$remove.Add('ClearErrors')
$remove.Add('Delete "$INSTDIR\app\tauri\bin\HMIStudio-Tauri.exe"')
$remove.Add('IfErrors 0 +2')
$remove.Add('Abort "请退出正在使用的 HMI Studio 窗口后再卸载。"')
foreach ($file in $files) {
  $relative = $file.FullName.Substring($stage.Length)
  if ($relative -ne '\app\tauri\bin\HMIStudio-Tauri.exe') { $remove.Add('Delete "\\?\$INSTDIR' + $relative + '"') }
}
foreach ($dir in ($dirs | Sort-Object { $_.FullName.Length } -Descending)) {
  if ($dir.FullName -ne $stage) { $remove.Add('RMDir "\\?\$INSTDIR' + $dir.FullName.Substring($stage.Length) + '"') }
}
# Check the known staged paths before deleting any payload. Unknown files and linked trees stay untouched.
foreach ($item in @($dirs) + @($files)) {
  $rollback.Add('StrCpy $9 "\\?\$UpdateStage' + $item.FullName.Substring($stage.Length) + '"')
  $rollback.Add('Call CheckRollbackPath')
  $rollback.Add('IfErrors 0 +2')
  $rollback.Add('Return')
}
foreach ($extra in 'Uninstall.exe','HMIStudio.install.json') {
  $rollback.Add('Delete "$UpdateStage\' + $extra + '"')
}
foreach ($file in $files) {
  $rollback.Add('Delete "\\?\$UpdateStage' + $file.FullName.Substring($stage.Length) + '"')
}
foreach ($dir in ($dirs | Sort-Object { $_.FullName.Length } -Descending)) {
  $rollback.Add('RMDir "\\?\$UpdateStage' + $dir.FullName.Substring($stage.Length) + '"')
}
$install | Set-Content -LiteralPath "$work\install.nsh" -Encoding utf8BOM
$remove | Set-Content -LiteralPath "$work\remove.nsh" -Encoding utf8BOM
$rollback | Set-Content -LiteralPath "$work\rollback.nsh" -Encoding utf8BOM
$kb = [math]::Ceiling(($files | Measure-Object Length -Sum).Sum/1KB)
& $MakeNSIS '/V2' '/INPUTCHARSET' 'UTF8' "/DVERSION=$version" "/DSTAGE=$stage" "/DOUTPUT=$output" "/DKBYTES=$kb" "/DFILES=$work\install.nsh" "/DREMOVE=$work\remove.nsh" "/DROLLBACK=$work\rollback.nsh" "/DSETUPTOOLS=$PSScriptRoot" "/DPREREQUISITES=$prerequisites" "/DNODESETUP=$($bundled.node.file)" "/DPYTHONSETUP=$($bundled.python.file)" "/DNODEVERSION=$($bundled.node.version)" "/DPYTHONVERSION=$($bundled.python.version)" "$PSScriptRoot\hmi-setup.nsi"
if ($LASTEXITCODE -or !(Test-Path -LiteralPath $output -PathType Leaf)) { throw 'NSIS 编译失败。' }
# Verify a real, non-installing extraction before publishing. No registry, shortcut or user data writes.
$trial = Join-Path $work '解包 复核'
[IO.Directory]::CreateDirectory($trial) | Out-Null
[IO.File]::Copy($output, "$trial\$filename", $false)
$extract = Start-Process -FilePath "$trial\$filename" -ArgumentList '/S','/EXTRACTONLY' -WindowStyle Hidden -Wait -PassThru
if ($extract.ExitCode) { throw "解包失败 $($extract.ExitCode)" }
$unpacked = Join-Path $trial "HMIStudio-$version"
$actual = @(Get-ChildItem -LiteralPath $unpacked -Force -Recurse)
if ($actual.Where({ $_.Attributes -band [IO.FileAttributes]::ReparsePoint }).Count -or $actual.Where({ !$_.PSIsContainer }).Count -ne $files.Count) { throw '安装文件清单不匹配。' }
foreach ($file in $files) {
  $copy = $unpacked + $file.FullName.Substring($stage.Length)
  if ((Get-FileHash -LiteralPath $copy).Hash -ne (Get-FileHash -LiteralPath $file.FullName).Hash) { throw "解包校验失败 $copy" }
}
foreach ($item in $bundled.node, $bundled.python) {
  if ((Get-FileHash -LiteralPath "$trial\prerequisites\$($item.file)" -Algorithm SHA256).Hash -ne $item.sha256) { throw "内置的官方安装程序校验失败 $($item.file)" }
}
Write-Host "逐项解包核对 $($files.Count) 个文件通过。"
$hash = (Get-FileHash -LiteralPath $output -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.Directory]::CreateDirectory($release) | Out-Null
[IO.File]::Copy($output, "$release\$filename", $false)
if ((Get-FileHash -LiteralPath "$release\$filename" -Algorithm SHA256).Hash -ne $hash) { throw '发行文件校验失败。' }
Set-Content -LiteralPath "$release\$checksums" -Encoding ascii -Value "$hash  $filename"
Write-Host "已生成 $release\$filename"
Write-Host "SHA-256 $hash"
