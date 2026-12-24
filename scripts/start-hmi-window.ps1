[CmdletBinding()]
param([switch]$LineExample, [switch]$CompleteExample, [string]$OpenIndex = '')

[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'
try {
    $root = Split-Path -Parent $PSScriptRoot
    if ($LineExample) {
        & (Join-Path $root 'examples\产线仿真\Start-LineExample.ps1')
    } elseif ($CompleteExample) {
        & (Join-Path $root 'examples\完整示例项目\Start-CompleteExample.ps1')
    } else {
        & (Join-Path $PSScriptRoot 'start-hmi-tauri.ps1') -ExistingBuild -OpenIndex $OpenIndex
    }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
