# 启停与维护脚本

## LS4 本机隔离验证

从项目根目录执行 `node .\scripts\verify-ls4-sync.cjs --period 20 --points 2000 --seconds 15`。支持 20 或 50 ms、3 至 2,000 个变量和 1 至 300 秒。使用本机 PowerShell 7、Node 和现有 Python 环境，默认沿用独立模型时钟，另加 `--clock timer` 可用 Node 定时器观察调度抖动。

脚本创建合成变量和本机模拟对端，只调用当前项目的真实发布器及[隔离管道](verify-ls4-pipe.ps1)。连接码仅存于进程内存，不需要打开 LinkScope、控制器或桌面项目。先校验质量、强制、回执和空写，再输出请求间隔、往返时间、超周期次数和遗漏节拍。计时包括本机管道中继与序列化，不代表实际 PLC 扫描或网络周期。

## 桌面、构建与接入

- [HMIStudio.exe](HMIStudio.exe)是日常图形入口，后台执行 [启动检查](start-hmi-window.ps1)，在窗口提示错误。可用 [build-hmi-launcher.ps1](build-hmi-launcher.ps1) 重新编译。[启动.cmd](启动.cmd)保留给需要查看控制台输出的场合，[停止.cmd](停止.cmd)请求当前窗口保存并关闭。
- 从画面工坊左侧「工作区」直接选择项目。项目概览、资料、协作和交接都在画面及 PLC 所在的工程主页。无需运行 PM Studio 启动脚本。
- [build-hmi-management.ps1](build-hmi-management.ps1) 在项目功能源码变更时离线重建组件和引擎。随后运行 `node app/desktop/build.mjs` 重新构建工作台。[构建与数据目录](../app/README.md#项目管理模块)
- [隔离预览](启动-Tauri预览.cmd)使用测试目录和测试端口。
- [hmi-mcp.cmd](hmi-mcp.cmd)可从本机命令行启动 MCP。Agent 客户端可以复制窗口「MCP 接入」的配置。 [接入手册](../docs/manuals/MCP接入.md)
- 离线授权见 [内核运维](../hmi/README.md#客户离线授权签发)。原厂资源维护工具在 [hmi/scripts/](../hmi/scripts/)。
- [check-fb-translation.py](check-fb-translation.py) 核对第三方功能块译稿：代码未改动、中文注释齐全、两个平台接口一致。[翻译规范](../docs/design/第三方功能块翻译规范.md)
- [build-setup.ps1](build-setup.ps1) 用已有 NSIS 生成 Windows x64 单文件安装程序。安装包内含 [setup-prerequisites.json](setup-prerequisites.json) 列出的 Node.js 和 Python 官方安装程序，目标机缺少时才运行。[安装版说明](../docs/manuals/安装版使用说明.md)
- [sign-hmi-update.cjs](sign-hmi-update.cjs) 用发布电脑的独立密钥签署新安装包的更新清单，也可核验本地交付文件。[签名与发布步骤](../docs/design/GitHub发布与自动更新.md#发布电脑的操作)
- [build-portable.ps1](build-portable.ps1)生成免安装包到 `releases/<版本>/`。 [说明](../app/README.md#免安装包)
- [稳定版备份与恢复](../pm/maintenance/稳定版恢复.md)说明验收后轮换、校验和解压。图标生成脚本在 [icon.py](icon.py)，其他[复测资料](../examples/README.md)按用途查找。
