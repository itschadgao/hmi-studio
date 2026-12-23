#Requires -Version 7.2
# 把已签名的版本发布到 GitHub。需要 GitHub CLI（gh），并由发布负责人自己运行过 gh auth login。
# -CleanupOnly 用于公开后清理中断时，只补做旧版附件清理。
# 先传到草稿，下载回来逐个核对后才公开。公开后删除更早版本的附件，保留发布条目、更新说明和标签。
# -KeepOlder 只发布，不删除旧版附件，确认后再用 -CleanupOnly 清理。
# -Legacy 另在旧发行仓库发一次，供 0.4.14 及更早版本升级。
[CmdletBinding()]
param([switch]$Legacy, [switch]$CleanupOnly, [switch]$KeepOlder)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -LiteralPath "$root\app\desktop\package.json" -Raw | ConvertFrom-Json).version
$folder = "$root\releases\$version"
$repository = if ($Legacy) { 'itschadgao/hmi-studio-releases' } else { 'itschadgao/hmi-studio' }
$manifests = if ($Legacy) { "$folder\legacy" } else { $folder }
if (!(Get-Command gh -ErrorAction SilentlyContinue)) { $env:PATH += ";$env:ProgramFiles\GitHub CLI" }
if (!(Get-Command gh -ErrorAction SilentlyContinue)) { throw '没有找到 GitHub CLI（gh）。' }
gh auth status --hostname github.com *> $null
if ($LASTEXITCODE) { throw '请先运行 gh auth login 登录 GitHub。' }
$tag = "v$version"
if (!$CleanupOnly) {
  node "$PSScriptRoot\sign-hmi-update.cjs" verify stable
  if ($LASTEXITCODE) { throw '签名核对失败，没有发布。' }
  $files = "$folder\HMIStudio-$version-win-x64-Setup.exe", "$manifests\HMIStudio-update.json", "$manifests\HMIStudio-update.json.sig"
  $notes = (Get-Content -LiteralPath $files[1] -Raw | ConvertFrom-Json).notes
  if ($Legacy) { $notes += "`n`n此后的新版本只在 https://github.com/itschadgao/hmi-studio/releases 发布。" }
  gh release create $tag @files --repo $repository --target main --title "HMI Studio $version" --notes $notes --draft
  if ($LASTEXITCODE) { throw '创建草稿或上传失败。请到发布页删除草稿后重试。' }
  $check = Join-Path $root "tmp\publish-$version-$(Get-Date -Format HHmmss)"
  [IO.Directory]::CreateDirectory($check) | Out-Null
  gh release download $tag --repo $repository --dir $check
  if ($LASTEXITCODE) { throw '草稿附件下载失败，没有公开。' }
  foreach ($file in $files) {
    $copy = Join-Path $check (Split-Path -Leaf $file)
    if ((Get-FileHash -LiteralPath $copy).Hash -ne (Get-FileHash -LiteralPath $file).Hash) { throw "草稿附件与本机不一致，没有公开。$copy" }
  }
  gh release edit $tag --repo $repository --draft=false --prerelease=false --latest
  if ($LASTEXITCODE) { throw '附件已核对，但公开失败，草稿仍保留。' }
  Remove-Item -LiteralPath $check -Recurse
}
# Older installers go only after the new version is confirmed to be the public latest one.
foreach ($attempt in 1..5) {
  $latest = gh api "repos/$repository/releases/latest" --jq .tag_name
  if (!$LASTEXITCODE) { break }
  Start-Sleep -Seconds 5
}
if ($LASTEXITCODE -or $latest -ne $tag) { throw "新版已公开，但最新版显示为 $latest，旧版附件没有清理。请稍后加 -CleanupOnly 重试。" }
if ($KeepOlder) { Write-Host "已发布 https://github.com/$repository/releases/tag/$tag，旧版附件未清理"; return }
$older = gh api "repos/$repository/releases?per_page=100" | ConvertFrom-Json
if ($LASTEXITCODE) { throw '新版已公开，但读取旧版列表失败，旧版附件没有清理。' }
foreach ($release in $older) {
  if ($release.draft -or $release.tag_name -notmatch '^v(\d+\.\d+\.\d+)$' -or [version]$Matches[1] -ge [version]$version) { continue }
  foreach ($asset in $release.assets) {
    gh release delete-asset $release.tag_name $asset.name --repo $repository --yes
    if ($LASTEXITCODE) { throw "新版已公开，但删除 $($release.tag_name) 的 $($asset.name) 失败。" }
    Write-Host "已删除旧版附件 $($release.tag_name) $($asset.name)"
  }
}
Write-Host "已发布 https://github.com/$repository/releases/tag/$tag"
