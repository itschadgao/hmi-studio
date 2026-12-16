[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Stage,
    [Parameter(Mandatory)][ValidateSet('manual','update')][string]$Mode,
    [Parameter(Mandatory)][string]$StartMenu
)
$ErrorActionPreference = 'Stop'
$parent = Join-Path $env:LOCALAPPDATA 'Programs\HMI Studio'
if ([IO.Path]::GetDirectoryName($Stage) -ine $parent -or [IO.Path]::GetFileName($Stage) -notmatch '^\.hmi-update-[a-f0-9-]{12,40}$') { exit 18 }
try {
    $python = & (Join-Path $Stage 'scripts\resolve-hmi-runtime.ps1') -InterpreterOnly
    & $python -I -B -S (Join-Path $PSScriptRoot 'hmi-install.py') $Stage $Mode
    if ($LASTEXITCODE -in @(4, 10, 14, 15, 16, 17, 18)) { exit $LASTEXITCODE }
    if ($LASTEXITCODE -or !(Test-Path -LiteralPath "$PSScriptRoot\install.ini" -PathType Leaf)) { exit 19 }
} catch { exit 19 }

# Identify the exact menu links owned by the previous installer. Leave custom links alone.
try {
    $record = Get-Content -LiteralPath "$PSScriptRoot\install.ini" -Encoding ASCII
    $line = $record | Where-Object { $_ -match '^Previous=\d+\.\d+\.\d+$' }
    if (!$line) { exit 0 }
    $previous = $line.Substring(9)
    $old = Join-Path $parent $previous
    $group = Join-Path $StartMenu "HMI Studio $previous"
    if (!(Test-Path -LiteralPath $group -PathType Container)) { exit 0 }
    foreach ($dir in @($StartMenu,$group)) {
        if ((Get-Item -LiteralPath $dir -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 0 }
    }
    $shell = New-Object -ComObject WScript.Shell
    $items = @{ Main = 'HMI Studio'; Example = '试用产线仿真'; Complete = '完整示例项目'; Guide = '使用说明' }
    foreach ($id in $items.Keys) {
        $file = Join-Path $group ($items[$id]+'.lnk')
        if (!(Test-Path -LiteralPath $file -PathType Leaf) -or
            ((Get-Item -LiteralPath $file -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
        $link = $shell.CreateShortcut($file)
        $owned = switch ($id) {
            'Main' { $link.TargetPath -in @("$old\HMIStudio.exe","$old\启动.cmd") -and !$link.Arguments }
            'Example' { ($link.TargetPath -ieq "$old\HMIStudio.exe" -and $link.Arguments -eq '--line-example') -or
                        ($link.TargetPath -ieq "$old\examples\产线仿真\试用产线仿真.cmd" -and !$link.Arguments) }
            'Complete' { $link.TargetPath -ieq "$old\HMIStudio.exe" -and $link.Arguments -eq '--complete-example' }
            'Guide' { $link.TargetPath -ieq "$env:WINDIR\notepad.exe" -and $link.Arguments.Trim('"') -ieq "$old\使用说明.md" }
        }
        if ($owned) { Add-Content -LiteralPath "$PSScriptRoot\install.ini" -Encoding ASCII -Value "$id=1" }
    }
} catch { # Leave unreadable links unchanged.
}
exit 0
