[CmdletBinding()]
param([Parameter(Mandatory)][string]$Installer, [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$Sha256)
$ErrorActionPreference = 'Stop'
# The detached service verified the Ed25519 manifest. Deny replacement while Windows opens the EXE.
$area = Join-Path $env:LOCALAPPDATA 'HMIStudio-Updates'
$file = Get-Item -LiteralPath $Installer -Force
if ($file.Directory.Parent.FullName -ine $area -or $file.Directory.Name -notmatch '^[a-f0-9-]{36}$' -or
    $file.Name -notmatch '^HMIStudio-\d+\.\d+\.\d+-win-x64-Setup\.exe$') { throw '无效更新路径。' }
foreach ($item in @($file,$file.Directory,$file.Directory.Parent)) {
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw '更新文件不能使用链接。' }
}
$stream = [IO.File]::Open($file.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
try {
  $hasher = [Security.Cryptography.SHA256]::Create()
  try { $actual = [BitConverter]::ToString($hasher.ComputeHash($stream)).Replace('-', '') }
  finally { $hasher.Dispose() }
  if ($actual -ne $Sha256) { exit 11 }
  $process = Start-Process -FilePath $file.FullName -ArgumentList '/HMIUPDATE' -WindowStyle Normal -PassThru -Wait
  if ($process.ExitCode -in @(4, 6, 7, 8, 9, 10, 14, 15, 16, 17, 18, 19, 20)) { exit $process.ExitCode }
  if ($process.ExitCode -ne 0) { exit 1 }
  # A launcher returning zero does not prove the requested version is installed.
  $version = [regex]::Match($file.Name, '^HMIStudio-(\d+\.\d+\.\d+)-win-x64-Setup\.exe$').Groups[1].Value
  # From 0.4.6 onward updates reuse the initial, verified installation slot.
  $installed = Split-Path -Parent $PSScriptRoot
  $parent = Join-Path $env:LOCALAPPDATA 'Programs\HMI Studio'
  if ([IO.Path]::GetDirectoryName($installed) -ine $parent -or [IO.Path]::GetFileName($installed) -notmatch '^(Current|\d+\.\d+\.\d+)$') { exit 13 }
  foreach ($name in 'VERSION.txt', 'HMIStudio.exe', 'Uninstall.exe', 'app\tauri\bin\HMIStudio-Tauri.exe') {
    if (!(Test-Path -LiteralPath (Join-Path $installed $name) -PathType Leaf)) { exit 13 }
  }
  if ((Get-Content -LiteralPath (Join-Path $installed 'VERSION.txt') -Encoding UTF8 -Raw).Trim() -cne $version) { exit 13 }
} finally { $stream.Dispose() }
