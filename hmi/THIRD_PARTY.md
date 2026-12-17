# 第三方代码

MCGS 离线格式引擎来自 [SuperWater925/mcgs-engineering-skill](https://github.com/SuperWater925/mcgs-engineering-skill)，固定提交 `f37d646bd3ed14dda8a0863162cbb452d2ea944a`。

- 作者：SuperWater925。
- 上游许可：MIT。原许可全文保留在 `vendor/mcgs-engineering/LICENSE`。
- 收录内容：Pro 空白工程结构、原生控件与变量原语、窗口/控件归档解析器、ACE 运行时与离线数据库工厂。
- 逐文件来源及 Git blob 指纹：`vendor-manifest.json`。上游文件未修改，执行前核对指纹。
- 原生实时桥同样来自该固定提交，包含 transport、hot-attach、portable-engine、ABI 定位器及客户端源文件，逐文件指纹在 `native-vendor-manifest.json`，通过 `scripts/bootstrap_native.py` 校验。桥自身的 DLL 在本机由固定源文件构建，不包含厂商二进制文件。
- `scripts/setup_native.py` 为本工具的准备与接入编排，补全 MFC 导入角色依赖；没有删除上游 ABI 歧义检查、前像检查或调用约束。Capstone、pefile 是原生准备流程的可选依赖。
- `scripts/materialize_native.py` 复用经 SDK 缓存契约校验的静态候选，保留新一轮原生证明；`layout_compat.py` 及相关访问器脚本在 `data/` 生成独立的派生源阶段、实际编译源指纹与证明。原始 vendor 和其历史参考归档保持不变，派生代码保留工程/对象类型检查；兼容性实验未完成写入验收。
- 我们的业务模型、编译适配、项目存储、HTTP 服务和 Vue 编辑器位于 `backend/`、`frontend/`，与上游文件分开维护。
- `backend/native_compat.py` 对本工具新生成的无图片按钮关闭图片使用标记；这一适配位于上游文件之外，不用于导入/克隆的原生用户控件。

前端使用 Vue、Vite、TypeScript 和 vue-tsc，其准确版本和依赖保存在 `frontend/package-lock.json`，发行时保留依赖提供的许可信息。

0.3.2 的本地 MCP 使用官方 [Python SDK](https://github.com/modelcontextprotocol/python-sdk) `mcp==2.3.0` 与 `mcp-types==2.3.0`（MIT），通过 stdio 提供工具。SDK 及新增依赖的原始许可保存在安装后后端 `_internal/licenses/mcp/`，准确版本和文件清单见其中 `manifest.json`；收集脚本为 `desktop/scripts/collect_mcp_licenses.py`。MCP 不包含模型账号、API 密钥或厂商 MCGS 二进制文件。

桌面版使用 PyInstaller 6.22.0（构建工具）。PowerShell 7.6.6 x64/x86 为官方便携 ZIP，校验值固定在 `desktop/scripts/fetch_runtimes.py`，其 LICENSE/NOTICE 和 .NET 第三方说明随运行环境保留。安装包包含离线格式引擎及实验桥客户端需要的固定源文件，不包含上游桥的完整研究归档；完整资料仍保留在源码 vendor 中。

Microsoft Access Runtime 不随包静默安装，应用仅检测组件并提供微软官方安装说明。其使用及与 Office 的兼容条件以微软说明为准。

此仓库不包含 MCGS 厂商 EXE/DLL/安装介质。`MCGS_File_Create` 为架构研究参考，本版未复制或依赖其 Jet 写回器与条件字节码模块。


## EasyBuilder Pro 离线组件

APP 首次启用威纶通时，从 EBPro HMI Toolkit v1.0.6 的 GitHub 发布页下载 emtp-toolkit wheel，并核对固定 SHA-256。wheel 存放于用户数据目录，由隔离 worker 加载。该组件自 v1.0.5 起采用 MIT 许可。安装包中无该 wheel、原厂程序或模板。PyCryptodome 随冻结后端分发，其许可证见 licenses/mcp 中的清单。

## IO 点表内核

`plc_kernel/`、`plc_defaults/`（命名规则、示例点表、AI 工作流提示）和 `tests_plc/` 于 2026-12-09 从同一作者的 PLC Studio 项目并入，PLC Studio 从此停止单独开发。读取 Excel 使用 openpyxl 3.1.5（MIT）和 xlrd 2.0.2（BSD），测试使用 pytest 9.1.1（MIT，仅开发）。
