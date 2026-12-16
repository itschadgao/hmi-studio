[CmdletBinding()]
param([string]$OutputPath = (Join-Path $PSScriptRoot 'HMIStudio.exe'))

$ErrorActionPreference = 'Stop'
$compiler = Join-Path ([Environment]::GetFolderPath('Windows')) 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (!(Test-Path -LiteralPath $compiler -PathType Leaf)) {
    throw '未找到 Windows 自带的 .NET Framework 64 位 C# 编译器。'
}
$OutputPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath)
$icon = Join-Path (Split-Path -Parent $PSScriptRoot) 'app\desktop\assets\hmi-studio.ico'
$arguments = @('/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/codepage:65001', '/utf8output',
    '/reference:System.Windows.Forms.dll', '/reference:Microsoft.CSharp.dll', "/win32icon:$icon",
    "/out:$OutputPath", (Join-Path $PSScriptRoot 'HmiStudioLauncher.cs'))
& $compiler @arguments
if ($LASTEXITCODE -or !(Test-Path -LiteralPath $OutputPath -PathType Leaf)) {
    throw 'HMI Studio 图形启动器构建失败。'
}
