# HMI Studio · 画面工坊

## 目标

在同一个 Windows 工作台里完成自动化项目的画面组态、PLC 点表管理、设备建模、仿真调试和工程交付。日常操作见[使用手册](docs/manuals/README.md)。

## 范围

| 工作内容 | 功能与边界 |
| --- | --- |
| 工厂与产线项目 | 工作区登记、统一模板、项目概览、资料与版本、设备台账、工程关联、协作和交接 |
| [技术支持项目](docs/manuals/README.md#技术支持项目) | 独立受理和设备受理共用标准工况记录，按产品查故障、附变量片段、建单和回查。可打开[接线识图 3D](examples/技术支持接线识图/README.md)。系统设置按项目独立加载、更新[变频器、伺服、PLC 三个资源包](docs/design/技术支持资源包/README.md)，[本机资料库](docs/manuals/本机资料库.md)作为原件和成品唯一入口。常用工具可将计算结果带回工单。可试用[包装线 A 排障演示](docs/manuals/技术支持离线演示.md) |
| HMI 与 PLC | 画面编辑、变量、模拟和平台导出，PLC 点表、程序模板和功能块库。各平台支持范围见[工程交付](README.md#工程交付) |
| 运动与仿真 | 运动及工艺分析、步序、3D 装配、刚体与传感器、多工位产线仿真、强制、断点和报告 |
| 数据交换 | 项目变量中心通过 LinkScope V4 双向共享内存值。外部采集走 LinkScope，V2 数据源保留只读接收 |
| Agent | [本机 MCP](docs/manuals/MCP接入.md) 定位工作台、编辑画面与工程数据、管理装配和检查报告。支持历史副本和草案审阅 |

## 当前主线

| 目录 | 职责 |
| --- | --- |
| [app/tauri](app/tauri/) · [app/desktop](app/desktop/) | Tauri 2、Rust、WebView2 桌面外壳，React 工作台、项目管理组件和 Node 本机服务 |
| [hmi](hmi/) | Python 组态与 PLC 内核、工程存储、原厂适配和 MCP |
| [scripts](scripts/) | Windows 启停、隔离预览、构建、MCP 和离线授权 |
| [docs](docs/README.md) · [pm](pm/tasks.md) | 使用、设计、决策与验证资料，任务和交接记录 |
| [examples](examples/README.md) · `tmp/` · `backup/` · `releases/` | 可运行的示例、短期暂存、[单份稳定版](pm/maintenance/稳定版恢复.md)、按需生成的发布包 |

原厂资源、日常数据和依赖的维护边界见 [AGENTS.md](AGENTS.md)。架构演变见[工程决定](docs/decisions/README.md)。

## 进度与验收

[任务清单](pm/tasks.md)是状态依据。近期功能包括 [T087 变量共享](pm/handoff/20261213-1409-T087.md)和 [T088–T093 产线仿真与双桌面联测](pm/handoff/20261214-0052-T088-T093.md)，均待用户验收。后者在本机隔离环境验证，未测试 PLCSIM 和现场 PLC。

原厂平台与实机项目按[验收说明](docs/requirements/README.md)分别跟踪。T009 的独立构建记录收录在[历史验证](docs/design/验收/README.md)中。
