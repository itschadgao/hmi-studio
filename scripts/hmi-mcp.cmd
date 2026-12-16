@echo off
setlocal
if exist "%~dp0..\hmi\app-libs\" (
    set "HMI_MCP_RESOLVED_PYTHON="
    for /f "usebackq delims=" %%P in (`powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0resolve-hmi-runtime.ps1" -PythonOnly`) do set "HMI_MCP_RESOLVED_PYTHON=%%P"
    if not defined HMI_MCP_RESOLVED_PYTHON exit /b 1
    goto installed
)
if not defined HMI_STUDIO_PYTHON if exist "%~dp0..\runtime\python\python.exe" set "HMI_STUDIO_PYTHON=%~dp0..\runtime\python\python.exe"
if not defined HMI_STUDIO_PYTHON set "HMI_STUDIO_PYTHON=%~dp0..\hmi\.venv\Scripts\python.exe"
"%HMI_STUDIO_PYTHON%" "%~dp0..\hmi\mcp_stdio.py" --standalone %*
exit /b %errorlevel%

:installed
"%HMI_MCP_RESOLVED_PYTHON%" -E -B "%~dp0..\hmi\mcp_stdio.py" --standalone %*
exit /b %errorlevel%
