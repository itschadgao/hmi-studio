# HMI Studio 桌面应用

[tauri/](tauri/)维护默认 Windows 桌面外壳，[desktop/](desktop/)维护独立 React 工作台、前端依赖、授权与 Node 本机网关。[Python 内核](../hmi/)管理工程数据，并通过 MCP 提供外部 Agent 接口。

## 使用

[工作台使用手册](../docs/manuals/README.md)集中说明工作区、项目、变量中心、工站仿真和协作。直接查看[新建与登记项目](../docs/manuals/README.md#工作区与项目)、[操作快捷键和数据位置](../docs/manuals/README.md#窗口与数据位置)或 [MCP 接入](../docs/manuals/MCP接入.md)。

## 软件授权策略

自 T113 起，[授权策略](desktop/src/license/policy.ts)默认使用 `unlimited`。HMI 自有授权检查直接返回无限期状态，不读取机器码、不读写试用和激活文件。用户明确要求恢复原规则时，切换为 `offline` 并重建桌面服务和界面。恢复后原有证书日期和试用记录仍适用。此设置不扩大 MCP 权限，也不改变原厂组件的授权与运行条件。

## 隔离预览

在项目根目录运行下列命令。预览默认使用 `tmp\tauri-preview` 和端口 18878。停止命令只用于本次启动的预览，已有窗口请保留。

```powershell
.\scripts\start-hmi-tauri.ps1 -Preview
```

结束本次预览时运行 `.\scripts\start-hmi-tauri.ps1 -Preview -Stop`。如指定了 `-DataDir`，停止时传入同一目录。

## 独立构建

技术支持项目使用同一窗口内的[第二个前端入口](desktop/support/README.md)和[本机 Rust 接口](tauri/src/support/README.md)。桌面检查包含两套 TypeScript 配置，Vite 同时生成 `dist/index.html` 和 `dist/support/index.html`。涉及本机接口的改动需要同步更新 Tauri 可执行文件。构建无须访问独立技术支持软件目录。

从项目根目录使用已安装的依赖。按 [AGENTS.md](../AGENTS.md) 跳过安装，新增依赖或下载文件前先确认。预览前确保前端产物存在，启动脚本在产物缺失或使用 `-Build` 时会执行依赖安装。

```powershell
pnpm.cmd --dir .\app\desktop run check
pnpm.cmd --dir .\app\desktop run test
node .\app\desktop\build.mjs
```

## 项目管理模块

开发时，修改 PM 源码后用 `pwsh -NoProfile -File .\scripts\build-hmi-management.ps1` 单独重建。默认从同级的「项目管理」目录读取已安装的前端依赖、Go 工具和本机缓存。可用 `-ProjectManagementRoot` 指定源目录。脚本离线构建，旧模块暂存在本次构建目录的 `previous-module/` 中，验证后随本轮暂存清除。正常打开软件时无需重建。

HMI 专用的 [项目管理入口](desktop/pm-module/HmiProjectTools.tsx)由 [前端构建脚本](desktop/pm-module/build-ui.mjs)加载，沿用 PM 工程的依赖与构建配置。素材库单独导出给 HMI 设置，工作区不再注册执行记录页面。本地 [工作区路径识别](desktop/pm-module/hmi_workspace.go)仅覆盖构建暂存区中的同名文件。重建时运行登记校验和通信测试，`-StageOnly` 可将结果保留在暂存区核对。独立 PM 应用的源码及界面保留。

项目管理构建产物是 `desktop/pm-module/components/project-tools.js` 和相应 CSS。接着运行 `node app/desktop/build.mjs` 把组件编入 HMI，复用同一份 React、主页和主题，不加载 PM 独立页面。开发时如旧窗口仍在使用上一版资源，可在构建进程设置 `HMI_STUDIO_KEEP_OPEN_ASSETS=1` 保留旧资源。正式打包前应在关闭旧窗口后使用干净的构建目录。

窗口读取项目登记时，Node 按需启动 `desktop/pm-module/engine/pm-core.exe`，通过标准输入输出调用原有业务方法。这个子进程随窗口退出。便携版随工作台分发编译后的组件与无窗口引擎。合并引擎只从宿主进程获取工作区索引位置，独立版仍按 PM 登记范围工作。

## Windows 测试安装包

在项目根目录使用 PowerShell 7.2 或更高版本执行 `.\scripts\build-setup.ps1 -SkipBuild`。它复用现有桌面、PM 引擎和正式 Tauri 产物。也可以去掉 `-SkipBuild` 以重建前端和外壳。需要本机已有的 NSIS 3、项目 CPython 3.14 x64 环境和 Node.js。可用 `-MakeNSIS` 指定编译器，脚本不会下载文件。Node.js 和 Python 的官方安装程序须先按 [setup-prerequisites.json](../scripts/setup-prerequisites.json) 中的网址放到 `app/tauri/prerequisites/`（不入库），打包时核对 SHA-256 和数字签名。

脚本在 `tmp/` 内独立暂存，使用已安装库的 RECORD 核对依赖文件，并在中文路径解包校验。通过后写入 `releases/<版本>/`，同名文件存在时停止。交付只需一个 EXE。安装版优先使用目标机已有的 Node.js 和 Python，缺少时运行内置的官方安装程序，详见[安装版说明](../docs/manuals/安装版使用说明.md)。每轮按[维护规则](../AGENTS.md)清理暂存。

从 0.4.3 开始，安装版通过现有 Node 网关匿名检查公开发布，用户确认后下载，Tauri 负责确认正常退出。0.4.2 及以前的版本须手动升级一次。安装包单独交付时只需 EXE。要发布到 GitHub，请同时生成并上传匹配的清单和签名。见[发布流程](../docs/design/GitHub发布与自动更新.md#发布电脑的操作)。

## 免安装包

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-portable.ps1
```

先构建工作台和 Tauri release 主程序，再在 `tmp\portable\` 暂存，生成 `releases\<版本>\HMIStudio-<版本>-win-x64.zip`、`SHA256SUMS.txt` 和使用说明。`-SkipBuild` 沿用上次的构建，`-NoZip` 只暂存。版本号以 `hmi/backend/runtime.py` 为准，其他文件（`hmi/pyproject.toml`、`app/tauri/Cargo.toml` 与 `Cargo.lock`、`tauri.conf.json`、`app/desktop/package.json`）不一致时脚本会停止。包内自带 Node（仅 `node.exe`）和 Python（基础安装加运行所需的包，不含 playwright、pytest、PyInstaller 等开发工具），不含 `hmi/secrets`、测试和数据。包内说明见 [免安装包使用说明](../docs/manuals/免安装包使用说明.md)。

React 产物在 `desktop/dist/`，授权和仿真计算产物在 `desktop/dist-main/`。首次重建 Tauri 主程序使用 [Windows 构建入口](tauri/README.md#构建)。前端版本以 `desktop/package.json` 和 `desktop/pnpm-lock.yaml` 为准。
