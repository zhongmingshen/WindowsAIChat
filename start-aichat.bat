@echo off
setlocal EnableExtensions EnableDelayedExpansion
chcp 65001 >nul

set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "LAUNCH_DIR=%CD%"
if not defined LAUNCH_DIR set "LAUNCH_DIR=%ROOT%"

set "APP_TFM=net8.0-windows10.0.17763.0"

set "PAUSE_ON_EXIT=1"
for %%A in (%*) do (
    if /I "%%~A"=="--no-pause" set "PAUSE_ON_EXIT=0"
)

set "IS_INTERNAL=0"
for %%A in (%*) do (
    if /I "%%~A"=="--internal" set "IS_INTERNAL=1"
)

if "%IS_INTERNAL%"=="0" (
    set "LOG_DIR=%LAUNCH_DIR%\logs"
    if "!LOG_DIR!"=="\logs" set "LOG_DIR=%ROOT%\logs"
    if not exist "!LOG_DIR!" mkdir "!LOG_DIR!"

    for /f %%T in ('powershell -NoProfile -Command "Get-Date -Format 'yyyyMMdd_HHmmss'"') do set "TS=%%T"
    set "LOG_FILE=!LOG_DIR!\start-aichat_!TS!.log"

    echo [INFO] 启动目录: %LAUNCH_DIR%
    echo [INFO] 脚本目录: %ROOT%
    echo [INFO] 本次日志文件: !LOG_FILE!
    echo [INFO] 正在执行脚本并写入日志，请稍候...

    cmd /c ""%~f0" --internal %* >> "!LOG_FILE!" 2>&1"
    set "SCRIPT_EXIT=%ERRORLEVEL%"

    echo.
    echo [INFO] 脚本执行完成，退出码: !SCRIPT_EXIT!
    echo [INFO] 日志尾部（最近 80 行）：
    powershell -NoProfile -Command "if (Test-Path -LiteralPath '!LOG_FILE!') { Get-Content -LiteralPath '!LOG_FILE!' -Tail 80 }"

    if "%PAUSE_ON_EXIT%"=="1" (
        echo.
        echo 按任意键关闭窗口...（可用 start-aichat.bat --no-pause 关闭此行为）
        pause >nul
    )

    exit /b !SCRIPT_EXIT!
)

echo ==============================================================
echo AIChat 一键启动脚本
echo 项目根目录: %ROOT%
echo 开始时间: %date% %time%
echo ==============================================================
echo.

call :clean_runtime_logs
if errorlevel 1 goto :fail

call :check_command node "Node.js"
if errorlevel 1 goto :fail
call :check_command npm "npm"
if errorlevel 1 goto :fail
call :check_command dotnet ".NET SDK"
if errorlevel 1 goto :fail

call :ensure_download_proxy
if errorlevel 1 goto :fail

echo [INFO] 依赖检查通过。
echo.

call :build_node_project "src\mcp-filesystem" "MCP 文件系统服务"
if errorlevel 1 goto :fail

call :build_node_project "src\mcp-file-editor" "MCP 文件编辑服务"
if errorlevel 1 goto :fail

call :build_node_project "src\mcp-powershell" "MCP PowerShell 服务"
if errorlevel 1 goto :fail

call :build_node_project "src\mcp-web-search" "MCP Web 搜索服务"
if errorlevel 1 goto :fail

call :build_node_project "src\mcp-window-manager" "MCP 窗口管理服务"
if errorlevel 1 goto :fail

call :build_node_project "src\mcp-office-automation" "MCP 办公文档处理服务"
if errorlevel 1 goto :fail

call :build_node_project "src\mcp-dev-tools" "MCP 开发工具服务"
if errorlevel 1 goto :fail

call :build_node_project "src\mcp-browser" "MCP 浏览器自动化服务"
if errorlevel 1 goto :fail

call :build_node_project "src\mcp-system-tools" "MCP 系统工具服务"
if errorlevel 1 goto :fail

call :build_node_project "src\mcp-diagnostics" "MCP 故障诊断服务"
if errorlevel 1 goto :fail

call :build_node_project "src\AIChat.ChatUI" "前端 ChatUI"
if errorlevel 1 goto :fail

call :prepare_runtime_assets
if errorlevel 1 goto :fail

echo [STEP] 构建并启动 WPF 主程序...
pushd "%ROOT%\src\AIChat.App"
if errorlevel 1 (
    echo [ERROR] 无法进入目录: %ROOT%\src\AIChat.App
    goto :fail_pop
)

echo [CMD] dotnet build AIChat.App\AIChat.App.csproj
dotnet build AIChat.App\AIChat.App.csproj
if errorlevel 1 (
    set "RUN_EXIT=%ERRORLEVEL%"
    popd
    echo [ERROR] 主程序构建失败，退出码: %RUN_EXIT%
    goto :fail
)

set "APP_EXE=%ROOT%\src\AIChat.App\AIChat.App\bin\Debug\%APP_TFM%\AIChat.App.exe"
if not exist "%APP_EXE%" (
    popd
    echo [ERROR] 未找到可执行文件: %APP_EXE%
    goto :fail
)

for /f %%A in ('powershell -NoProfile -Command "$p=[Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent(); if($p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){ '1' } else { '0' }"') do set "IS_ADMIN=%%A"

if "%IS_ADMIN%"=="1" (
    echo [CMD] "%APP_EXE%"
    "%APP_EXE%"
    set "RUN_EXIT=%ERRORLEVEL%"
) else (
    echo [INFO] 当前非管理员权限，尝试以管理员身份启动主程序...
    powershell -NoProfile -Command "$p=Start-Process -FilePath '%APP_EXE%' -WorkingDirectory '%ROOT%\src\AIChat.App' -Verb RunAs -PassThru -Wait; exit $p.ExitCode"
    set "RUN_EXIT=%ERRORLEVEL%"
)

popd

if not "%RUN_EXIT%"=="0" (
    echo [ERROR] 主程序退出码: %RUN_EXIT%
    goto :fail
)

echo.
echo ==============================================================
echo [SUCCESS] AIChat 运行结束（正常退出）
echo 结束时间: %date% %time%
echo ==============================================================
goto :end

:build_node_project
set "REL=%~1"
set "NAME=%~2"
set "FULL=%ROOT%\%REL%"

echo [STEP] %NAME%
echo [PATH] %FULL%

if not exist "%FULL%\package.json" (
    echo [ERROR] 未找到 package.json: %FULL%
    exit /b 1
)

pushd "%FULL%"
if errorlevel 1 (
    echo [ERROR] 无法进入目录: %FULL%
    exit /b 1
)

echo [CMD] npm install
call npm install
if errorlevel 1 (
    echo [ERROR] npm install 失败: %NAME%
    popd
    exit /b 1
)

echo [CMD] npm run build
call npm run build
if errorlevel 1 (
    echo [ERROR] npm run build 失败: %NAME%
    popd
    exit /b 1
)

popd
echo [OK] %NAME% 完成
echo.
exit /b 0

:prepare_runtime_assets
set "EXE_OUT=%ROOT%\src\AIChat.App\AIChat.App\bin\Debug\%APP_TFM%"
set "MCP_OUT=%EXE_OUT%\mcp"
set "UI_OUT=%EXE_OUT%\ui"

echo [STEP] 准备运行时资源（复制到 EXE 同级目录）
echo [PATH] EXE 输出目录: %EXE_OUT%

if not exist "%EXE_OUT%" mkdir "%EXE_OUT%"
if not exist "%MCP_OUT%" mkdir "%MCP_OUT%"
if not exist "%UI_OUT%" mkdir "%UI_OUT%"

call :copy_mcp_service "filesystem" "src\mcp-filesystem\dist\index.mjs" "文件系统操作：搜索文件、读取文件内容、列出目录结构、获取文件信息"
if errorlevel 1 exit /b 1

call :copy_mcp_service "file-editor" "src\mcp-file-editor\dist\index.mjs" "文件编辑操作：创建文件、写入内容、按行替换、按区域替换"
if errorlevel 1 exit /b 1

call :copy_mcp_service "powershell" "src\mcp-powershell\dist\index.mjs" "执行 PowerShell 命令：运行系统命令、管理进程、操作文件系统"
if errorlevel 1 exit /b 1

call :copy_mcp_service "web-search" "src\mcp-web-search\dist\index.mjs" "网络搜索与抓取：通过 SearXNG 搜索引擎查询信息、抓取网页内容" "SEARXNG_URL=http://localhost:10280"
if errorlevel 1 exit /b 1

call :copy_mcp_service "window-manager" "src\mcp-window-manager\dist\index.mjs" "窗口管理：列出窗口、窗口置顶、分屏布局、截图、系统通知、UI自动化"
if errorlevel 1 exit /b 1

call :copy_mcp_service "office-automation" "src\mcp-office-automation\dist\index.cjs" "办公文档处理：PDF提取合并分割、Excel读取筛选、Word提取、PPT提取、文档格式转换"
if errorlevel 1 exit /b 1

call :copy_mcp_service "dev-tools" "src\mcp-dev-tools\dist\index.mjs" "开发工具：运行代码片段、Git版本控制、环境变量管理、API接口测试"
if errorlevel 1 exit /b 1

call :copy_mcp_service "browser" "src\mcp-browser\dist\index.mjs" "浏览器自动化：打开网页、导航、点击、输入、截图、提取内容（基于Playwright）" "PLAYWRIGHT_BROWSERS_PATH=mcp/browser/ms-playwright"
if errorlevel 1 exit /b 1

call :copy_mcp_node_modules "browser" "src\mcp-browser\node_modules"
if errorlevel 1 exit /b 1

call :copy_mcp_browser_binaries
if errorlevel 1 exit /b 1

call :copy_mcp_service "system-tools" "src\mcp-system-tools\dist\index.mjs" "系统工具：定时任务管理、系统音量控制、文字转语音、媒体播放控制"
if errorlevel 1 exit /b 1

call :copy_mcp_service "diagnostics" "src\mcp-diagnostics\dist\index.mjs" "故障诊断：引导式Windows故障排查、诊断决策树、事件日志查询"
if errorlevel 1 exit /b 1

echo [STEP] 复制前端构建产物到 EXE 同级 ui 目录
xcopy /E /I /Y "%ROOT%\src\AIChat.ChatUI\dist\*" "%UI_OUT%\" >nul
if errorlevel 1 (
    echo [ERROR] 前端资源复制失败
    exit /b 1
)

echo [OK] 运行时资源准备完成
echo.
exit /b 0

:clean_runtime_logs
set "RUNTIME_LOG_DIR=%ROOT%\src\AIChat.App\AIChat.App\bin\Debug\%APP_TFM%\logs"
echo [STEP] 清理历史运行日志...
echo [PATH] %RUNTIME_LOG_DIR%

if not exist "%RUNTIME_LOG_DIR%" (
    echo [INFO] 运行日志目录不存在，跳过清理。
    echo.
    exit /b 0
)

set "DELETED_COUNT=0"
for %%F in ("%RUNTIME_LOG_DIR%\*.log") do (
    del /f /q "%%~fF" >nul 2>&1
    if not exist "%%~fF" set /a DELETED_COUNT+=1
)

echo [OK] 已清理日志文件数量: !DELETED_COUNT!
echo.
exit /b 0

:copy_mcp_node_modules
set "SVC_NAME=%~1"
set "SRC_NODE_MODULES=%ROOT%\%~2"
set "DST_NODE_MODULES=%MCP_OUT%\%SVC_NAME%\node_modules"

if not exist "%SRC_NODE_MODULES%" (
    echo [ERROR] MCP 依赖目录不存在: %SRC_NODE_MODULES%
    echo [HINT] 请先执行对应项目的 npm install
    exit /b 1
)

if exist "%DST_NODE_MODULES%" rmdir /S /Q "%DST_NODE_MODULES%"

echo [STEP] 复制 %SVC_NAME% 运行时依赖 (node_modules)
xcopy /E /I /Y "%SRC_NODE_MODULES%\*" "%DST_NODE_MODULES%\" >nul
if errorlevel 1 (
    echo [ERROR] 复制 %SVC_NAME% node_modules 失败
    exit /b 1
)

echo [OK] %SVC_NAME% 运行时依赖已复制
echo.
exit /b 0

:ensure_download_proxy
set "NPM_PROXY="
set "NPM_HTTPS_PROXY="

if not defined HTTPS_PROXY (
    if defined HTTP_PROXY set "HTTPS_PROXY=%HTTP_PROXY%"
)

if not defined HTTP_PROXY (
    if defined HTTPS_PROXY set "HTTP_PROXY=%HTTPS_PROXY%"
)

if not defined HTTPS_PROXY (
    if defined ALL_PROXY set "HTTPS_PROXY=%ALL_PROXY%"
)

if not defined HTTP_PROXY (
    if defined ALL_PROXY set "HTTP_PROXY=%ALL_PROXY%"
)

if not defined HTTPS_PROXY (
    for /f "usebackq delims=" %%P in (`npm config get https-proxy 2^>nul`) do set "NPM_HTTPS_PROXY=%%P"
    if /I "!NPM_HTTPS_PROXY!"=="null" set "NPM_HTTPS_PROXY="
    if defined NPM_HTTPS_PROXY set "HTTPS_PROXY=!NPM_HTTPS_PROXY!"
)

if not defined HTTP_PROXY (
    for /f "usebackq delims=" %%P in (`npm config get proxy 2^>nul`) do set "NPM_PROXY=%%P"
    if /I "!NPM_PROXY!"=="null" set "NPM_PROXY="
    if defined NPM_PROXY set "HTTP_PROXY=!NPM_PROXY!"
)

if not defined HTTP_PROXY (
    if defined HTTPS_PROXY set "HTTP_PROXY=%HTTPS_PROXY%"
)

if not defined HTTPS_PROXY (
    if defined HTTP_PROXY set "HTTPS_PROXY=%HTTP_PROXY%"
)

if not defined HTTPS_PROXY (
    for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "$k='HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings'; $e=(Get-ItemProperty -Path $k -Name ProxyEnable -ErrorAction SilentlyContinue).ProxyEnable; if($e -eq 1){$s=(Get-ItemProperty -Path $k -Name ProxyServer -ErrorAction SilentlyContinue).ProxyServer; if($s){ if($s -match 'https=([^;]+)'){ $p=$matches[1] } elseif($s -match 'http=([^;]+)'){ $p=$matches[1] } else { $p=$s }; if($p -notmatch '^[a-zA-Z]+://'){ $p='http://' + $p }; Write-Output $p }}" 2^>nul`) do set "HTTPS_PROXY=%%P"
)

if not defined HTTP_PROXY (
    if defined HTTPS_PROXY set "HTTP_PROXY=%HTTPS_PROXY%"
)

if defined HTTP_PROXY set "http_proxy=%HTTP_PROXY%"
if defined HTTPS_PROXY set "https_proxy=%HTTPS_PROXY%"

if defined HTTPS_PROXY (
    echo [INFO] 已启用下载代理 HTTPS_PROXY=%HTTPS_PROXY%
) else (
    echo [WARN] 未检测到下载代理，Playwright 下载可能失败（可设置 HTTP_PROXY/HTTPS_PROXY）。
)

exit /b 0

:copy_mcp_browser_binaries
set "BROWSER_SRC=%ROOT%\src\mcp-browser"
set "PW_SRC=%BROWSER_SRC%\.pw-browsers"
set "PW_DST=%MCP_OUT%\browser\ms-playwright"
set "PW_READY=0"

if not exist "%BROWSER_SRC%\package.json" (
    echo [ERROR] 未找到 mcp-browser package.json: %BROWSER_SRC%
    exit /b 1
)

echo [STEP] 准备 browser MCP Chromium 运行时
pushd "%BROWSER_SRC%"
if errorlevel 1 (
    echo [ERROR] 无法进入目录: %BROWSER_SRC%
    exit /b 1
)

set "PLAYWRIGHT_BROWSERS_PATH=%PW_SRC%"
if exist "%PW_SRC%\chromium-*" (
    set "PW_READY=1"
    echo [INFO] 已检测到本地 Playwright Chromium 缓存，跳过下载。
) else (
    echo [CMD] npx playwright install chromium
    call npx playwright install chromium
    if errorlevel 1 (
        echo [WARN] Playwright Chromium 下载失败，尝试使用已有缓存继续。
    )
)
popd

if exist "%PW_SRC%\chromium-*" set "PW_READY=1"

if "%PW_READY%"=="0" (
    echo [WARN] Playwright Chromium 不可用（下载失败且本地无缓存）。
    echo [WARN] browser MCP 可能不可用，但不影响主程序与其他 MCP 启动。
    echo [HINT] 可稍后重试，或手动执行：cd src\mcp-browser ^&^& npx playwright install chromium
    echo.
    exit /b 0
)

if exist "%PW_DST%" rmdir /S /Q "%PW_DST%"
mkdir "%PW_DST%" >nul 2>&1

echo [STEP] 复制 browser Chromium 运行时到 EXE 目录
xcopy /E /I /Y "%PW_SRC%\*" "%PW_DST%\" >nul
if errorlevel 1 (
    echo [ERROR] 复制 Playwright 浏览器运行时失败
    exit /b 1
)

echo [OK] browser Chromium 运行时已复制
echo.
exit /b 0

:copy_mcp_service
set "SVC_NAME=%~1"
set "SRC_REL=%~2"
set "SVC_DESC=%~3"
set "SVC_ENV=%~4"

set "SRC_ENTRY=%ROOT%\%SRC_REL%"
set "SVC_DIR=%MCP_OUT%\%SVC_NAME%"
for %%F in ("%SRC_ENTRY%") do set "ENTRY_FILE=%%~nxF"

if not exist "%SRC_ENTRY%" (
    echo [ERROR] MCP 构建产物不存在: %SRC_ENTRY%
    exit /b 1
)

if exist "%SVC_DIR%" rmdir /S /Q "%SVC_DIR%"
if not exist "%SVC_DIR%" mkdir "%SVC_DIR%"

copy /Y "%SRC_ENTRY%" "%SVC_DIR%\%ENTRY_FILE%" >nul
if errorlevel 1 (
    echo [ERROR] 复制 MCP 单文件失败: %SVC_NAME%
    exit /b 1
)

if "%SVC_ENV%"=="" (
    > "%SVC_DIR%\mcp-manifest.json" (
        echo {
        echo   "name": "%SVC_NAME%",
        echo   "description": "%SVC_DESC%"
        echo }
    )
) else (
    for /f "tokens=1,2 delims==" %%K in ("%SVC_ENV%") do (
        set "ENV_KEY=%%K"
        set "ENV_VAL=%%L"
    )
    > "%SVC_DIR%\mcp-manifest.json" (
        echo {
        echo   "name": "%SVC_NAME%",
        echo   "description": "%SVC_DESC%",
        echo   "env": {
        echo     "!ENV_KEY!": "!ENV_VAL!"
        echo   }
        echo }
    )
)

echo [OK] MCP 服务已复制: %SVC_NAME%
exit /b 0

:check_command
set "CMD=%~1"
set "LABEL=%~2"
where %CMD% >nul 2>&1
if errorlevel 1 (
    echo [ERROR] 未检测到 %LABEL%（命令: %CMD%）
    echo         请先安装并加入 PATH。
    exit /b 1
)
echo [OK] 已检测到 %LABEL%
exit /b 0

:fail_pop
popd

:fail
echo.
echo ==============================================================
echo [FAILED] 启动流程失败
echo 结束时间: %date% %time%
echo ==============================================================
if "%PAUSE_ON_EXIT%"=="1" (
    echo.
    echo 按任意键关闭窗口...（可用 start-aichat.bat --no-pause 关闭此行为）
    pause >nul
)
exit /b 1

:end
if "%PAUSE_ON_EXIT%"=="1" (
    echo.
    echo 按任意键关闭窗口...（可用 start-aichat.bat --no-pause 关闭此行为）
    pause >nul
)
endlocal
exit /b 0
