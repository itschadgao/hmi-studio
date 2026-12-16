# Tauri 桌面应用

Tauri 2 和 Rust 负责 Windows 窗口、工作区目录选择、本机文件路径和关闭保存。工作台由系统 WebView2 渲染，工程编辑沿用 React 和 Python 组态内核。本机 API 网关及离线授权由已有的 Node 服务提供。

## 启动

双击 [启动.cmd](../../scripts/启动.cmd)。正常模式使用 `%LOCALAPPDATA%\HMIStudio` 的工程与授权，在 `tauri-userdata` 保存窗口的 WebView2 数据。本机服务默认端口为 8767。点击窗口右上角「MCP 接入」查看当前配置。

同一数据目录已有窗口时，启动脚本会复用该实例。更新构建后请先保存工作并正常退出，再双击启动脚本。桌面程序通过 `/?shell=tauri` 打开工作台，网关禁止缓存入口 HTML，避免升级后仍加载旧界面。带哈希的静态资源继续使用原有缓存。无需清理用户数据目录。

[启动-Tauri预览.cmd](../../scripts/启动-Tauri预览.cmd)使用 `tmp/tauri-preview/` 与端口 18878。关窗时应用先处理本地编辑，再关闭本机服务。

## 构建

从项目根目录运行。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\start-hmi-tauri.ps1 -Build
```

首次源码构建需要 Rust MSVC 工具链、Windows SDK、系统 WebView2、现有 Node 和 Python 环境。可用脚本的 `-DataDir` 和 `-Port` 指定测试目录和端口。正式打包可根据部署现场条件决定 WebView2 分发方式。 [Tauri Windows 环境](https://v2.tauri.app/start/prerequisites/#windows) · [WebView2 分发说明](https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/distribution)

## 权限

Windows WebView2 只对本实例的工作台请求注入渲染器凭据。外部 MCP 通过原有本机 API 读取和提交草案。应用的本机 IPC 校验窗口来源。
