# HMI Studio 项目说明

后续开发、测试和交付以本项目为准。默认 Windows 桌面采用 Tauri、Rust 和 WebView2。React 工作台、Node 本机服务、Python 组态内核以及 MCP 接口在这里维护。

## 关键目录

| 位置 | 用途 |
| --- | --- |
| [app/tauri/](app/tauri/) | Windows 桌面外壳、Rust 本机桥接和启动入口 |
| [app/desktop/](app/desktop/) | 独立前端依赖、画布、控件库、授权、Node 网关和测试 |
| [hmi/backend/](hmi/backend/) | 工程存储、FastAPI 内核、平台适配和 MCP 服务 |
| [hmi/plc_kernel/](hmi/plc_kernel/) | IO 点表内核（由 PLC Studio 并入），默认规则与示例在 `hmi/plc_defaults/`，测试在 `hmi/tests_plc/` |
| [hmi/vendor/](hmi/vendor/) | 受保护的原厂与桥接资源，保持 `hmi/vendor-manifest.json` 校验通过 |
| [scripts/](scripts/) | Windows 启停、隔离预览、MCP 命令和授权发证。发证私钥位于 `hmi/secrets/` |

## 数据与验证

按用户要求，T073 起后续检查跳过 `pnpm install`，直接用本机已有依赖运行以下检查。安装依赖或下载文件仍须事先获得用户许可。

工程与授权默认存放在 `%LOCALAPPDATA%\HMIStudio`。PLC 工程和它的点表随工作区存放在其数据目录的 `plc-projects\` 下，命名词典、功能块库和程序模板在 `plc\` 下全局共用。凸轮曲线、PID 回路、时序图、步序、运动规划和 3D 仿真按项目保存，原共享凸轮保留在本机项目。Tauri 窗口配置位于其 `tauri-userdata` 子目录。构建和隔离验证使用当前项目的脚本。 [桌面开发说明](app/README.md)

```powershell
pnpm.cmd --dir .\app\desktop run check
pnpm.cmd --dir .\app\desktop run test
node .\app\desktop\build.mjs
Push-Location .\hmi
.\.venv\Scripts\python.exe -m unittest discover -s tests -q
.\.venv\Scripts\python.exe -m pytest tests_plc -q -p no:cacheprovider
Pop-Location
```

<!-- MANUAL:BEGIN -->
## 项目补充规则

- Codex 和 Claude 共同负责规划。执行者由用户另行指定。
- 用户允许 Codex 在后续任务中按需并行使用子代理。按子任务难度在 GPT-6.2 Sol 和 GPT-6.1 Terra 中选择，用户明确要求停止子代理时停用。
- 技术支持资料只用 `D:\03_Resources\资料库\` 下的 `英威腾\` 原件和 `资源包\` 成品，第三方功能块的原件与译稿放 `H:\04_Libraries\第三方功能块\`。位置以[本机资料库](docs/manuals/本机资料库.md)和 `scripts/library-paths.json` 为准，项目内不再放资料。历史交接中的独立软件项目与制包路径已经停用，不再进入、调用或回退到旧目录。原件和已发同版成品保持只读。模型示例与审核说明见 [接线识图](examples/技术支持接线识图/README.md)。
- 目录按 PM Studio 规范维护。桌面工作区在 app/，组态内核在 hmi/，启停脚本在 scripts/，正式资料在 docs/。任务登记在 pm/tasks.md。
- 每轮交接写入 `pm/handoff/`。回复、交接和项目说明采用中文，现有前端代码注释沿用英文。
- 正式发布包放 `releases/`。长期使用的示例放 `examples/`，验收截图和复测资料放 `docs/验收/`，可复用工具放 `scripts/`。原有 `docs/design/验收/` 继续保存历史设计验证，资料入口见 [示例索引](examples/README.md)。

## 临时文件与单份稳定版备份

以下规则自 M002 起适用于 Codex、Claude 和后续执行者，取代按轮次长期保留日期备份的旧约定。

1. `backup/` 只保留 `HMIStudio-stable.zip` 这一份可恢复的稳定版。每轮开始前不复制项目，不新增日期备份。开发、排错、待验收和检查失败期间保留上次稳定版，不覆盖、不删除。需要保护尚未验收的原件时，只在本轮专用临时目录按相对路径暂存受影响的文件，先核对再改动。
2. `tmp/` 只放短期构建、隔离预览和测试中间文件。每轮结束先迁出有价值的资料及未保存工作，更新脚本、链接和工程路径，验证迁移后再清空临时内容，保留空目录。严禁把唯一的样例、草案、验收报告或长期入口留在 `tmp/`。若有其他任务或用户窗口正在使用文件，保留在用目录并在交接里说明。
3. 仅在用户验收通过或明确指定建立新基线后，按[稳定版恢复说明](pm/maintenance/稳定版恢复.md)运行 `pwsh -NoProfile -File .\scripts\update-stable-backup.ps1 -Accepted`。先在 `tmp/` 生成独立候选包，再解压到空目录，逐项校验文件清单、SHA-256、时间戳与关键入口。检查失败时保留旧包并报告，全部通过后才替换同名稳定版，核验后清理本轮暂存。
4. 恢复包包含源码、测试、配置和锁文件、原厂资源、正式桌面运行产物、示例与文档。排除已安装依赖、可选离线依赖、下载和编译缓存、临时目录、旧备份、发布包、本地配置、密钥与日常数据。恢复只写入新的空目录，禁止直接覆盖正在使用的项目。
5. 清理前核对绝对路径与占用情况，不跟随符号链接、联接或其他重解析点。不得访问 `hmi/secrets/` 或日常数据目录。预览只通过 `scripts\start-hmi-tauri.ps1 -Preview`，停止同一实例时加 `-Stop`，不得关闭用户窗口。交接说明稳定版是否轮换、检查结果和遗留项，任务完成后登记“待验收”。
<!-- MANUAL:END -->
