@echo off
setlocal EnableExtensions DisableDelayedExpansion

chcp 65001 >nul 2>&1

set "VB_INTERACTIVE=0"

if not "%~1"=="" goto check_node
if defined CI goto check_node

"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "if ([Console]::IsInputRedirected -or [Console]::IsOutputRedirected -or [Console]::IsErrorRedirected) { exit 1 }; exit 0" >nul 2>&1

if not errorlevel 1 set "VB_INTERACTIVE=1"

:check_node

where.exe node.exe >nul 2>&1

if errorlevel 1 goto missing_node

node.exe -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)" >nul 2>&1

if errorlevel 1 goto old_node

node.exe "%~dp0scripts\studio\run.ts" %*

set "VB_EXIT=%ERRORLEVEL%"

if "%VB_EXIT%"=="0" goto finish

if "%VB_INTERACTIVE%"=="1" echo.
if "%VB_INTERACTIVE%"=="1" echo VeriBoard Studio 启动或运行失败，退出码 %VB_EXIT%。
goto failure

:missing_node

echo.
echo [VeriBoard Studio] 未检测到 Node.js。
echo 请安装 Node.js 24 或更高版本，并确认 node.exe 已加入 PATH。

set "VB_EXIT=20"
goto failure

:old_node

echo.
echo [VeriBoard Studio] 当前 Node.js 版本不足。
echo 本工作台需要 Node.js 24 或更高版本。

set "VB_EXIT=20"

:failure

if "%VB_INTERACTIVE%"=="1" pause

:finish

endlocal & exit /b %VB_EXIT%
