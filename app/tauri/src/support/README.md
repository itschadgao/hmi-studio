# 技术支持项目的本机接口

T104 于 2026-12-15 从 Tech Support Studio 0.9.0 当前一键启动版移植。构建只用 HMI Studio 内的源码、锁文件和本机缓存。未引入独立窗口、外部助手管道、模型服务、真实工单或资料包。

## 来源和改动

| Tech Support Studio 原路径 | HMI Studio 路径 | 改动 |
| --- | --- | --- |
| `crates/tskb-core/src` | [tskb-core](../../tskb-core/src/) | 保留只读 SQLite 检索、资料出处、会话与用户库。调整 `ticket.rs`，把排查记录与会话轮放在同一个事务中。调整 `analytics.rs`，按快照识别演示包 |
| `app/src-tauri/src/commands.rs` | [commands.rs](commands.rs) | 以项目为单位读写和导出，允许无包登记工单并标明无资料。查资料时保存包号、版本、演示标记 |
| `app/src-tauri/src/openxml.rs` | [openxml.rs](openxml.rs) | 调整模块引用，保留 Word 与 PowerPoint 的离线输出和回归测试 |

原始输入的 SHA-256 可用来核对后续同步基准。源码目录按文件名升序将每个文件的名称、一个空格和大写 SHA-256 拼成一行，用 LF 连接，末尾无换行，按 UTF-8 编码取摘要。

| 原始输入 | SHA-256 |
| --- | --- |
| `crates/tskb-core/src` 的 15 个 Rust 文件 | `45E53930072B989208E5F787F5720B503122F9EE9A38D8E1C6D46967ABA3C5BF` |
| `commands.rs` | `16CB15117A1242F5C456E4F8BDA74AAD71CAF8E671019B39CE9E73B05954DF7D` |
| `openxml.rs` | `A88D9D6120062AA5451ED6FA770F59DA9BAFA8F37B2DAF49DFB86C5C03C1C243` |

## 本机数据

- 入口为 [support_call](mod.rs)。桌面主窗口先以登记的 32 位小写十六进制编号执行 `open_project`，再将业务请求转交给已打开的项目。调用参数的外层 `projectId` 是技术支持项目编号。内层 `args.projectId` 是工单所属的现场档案编号，允许为空。
- 每次操作核对应用数据目录下的 `support/<项目编号>/project.json`、项目根目录的 `HMIStudio.support.json` 和当前项目。离开时执行 `close_project` 释放句柄。取消登记不删除数据。复制项目文件夹不会复制工单。
- 本机工单、用户设置和最近打开的资料包路径保存在 `support/<项目编号>/userdata.db`。在该编号的目录下按需创建 `导出/服务报告`、`导出/演示文稿`、`导出/案例导出` 和 `导出/统计报表`，使用独占创建避免覆盖同名文件。导出的案例需要人工核对脱敏、审核。
- `export_report` 只负责排版，按前端给出的基本信息、栏目和表格依次输出 Word、HTML 或 Markdown。`export_ppt` 支持封面、过渡页、要点、指标、表格、条形图、步骤和左右对比 8 种版式，表格为 PowerPoint 原生表格。
- `pick_pack` 只选择本机文件，`open_pack` 用只读连接打开 `.tskb`。资料包和工单库各自独立。无包时排查记录保存空来源与空命中。演示标记留在记录快照中。查资料的会话轮保留命中时的包号和版本，用于再次查看原文时核对。

## T111 三类常驻资源包

T128 起登记和最近版本存放在 `<数据目录>/support/packs.json`，所有技术支持项目共用，实现见 `pack_library.rs`。首次读取时合并各项目数据库中的旧登记。各项目保留自己的资料编号，旧工单引用不变。项目编号为空表示只使用资源包的会话，仅开放资源包相关命令。下文按项目登记的说明以此为准。

0.4.10 在每个支持项目内登记变频器、伺服、PLC 三个位置。正式包编号分别为 `invt-vfd`、`invt-servo`、`invt-plc`，旧 `invt-gd` 对应变频器。未分类包由工程师指定位置。初次恢复会迁移旧项目的 `last_pack_path`，旧编号无法归类时进入变频器兼容位置。每个登记位置保存路径并核对包内容摘要。同编号、同版本的不同内容须核对发布版本。损坏或换过内容的已登记文件显示错误，可以单独移除或手动更新。

| 本机操作 | 用途 |
| --- | --- |
| `pack_slots()` | 查询各登记位置的路径、包资料、摘要、统计和加载错误 |
| `install_pack(line, path)`、`remove_pack(line)` | 独立安装、更新或移除变频器、伺服、PLC 位置，成功后查找范围回到全部 |
| `restore_recent_pack(line, path, packId, packVersion)` | 恢复最近打开的版本，核对历史条目、实际包编号和版本，有留存摘要时也核对摘要 |
| `select_pack_line(line)` | 当前会话可选 `all`、`vfd`、`servo`、`plc`。当前包摘要始终带完整已加载列表 |
| `open_pack(path)`、`restore_last_pack()` | 旧入口继续可用，恢复时独立读取各登记位置 |

资料包须为已封存的本机 SQLite 文件。已打开的文件保留只读句柄，更新时选择新文件，移除后关闭对应句柄。演示包单独加载。统一查找返回每条命中的原包、版本、摘要和分类。须精确定位历史出处时，原文、目录、文档段落、参数和案例详情接受可选的 `packSource`，并以包身份核验。设备工单追加总是检查原绑定包及本地文档号，其他位置的变化不影响该绑定。

最近打开记录按变频器、伺服、PLC 和未分类各保留最多 8 条，按时间倒序显示。点击恢复时，原路径如果变成其他版本，请重新选择原版本文件，或手动添加现有版本。

新查找返回的数值标识由项目内持久保存的包版本编号和本地记录编号组成。三个包可以复用相同的 SQLite 行号。切换筛选或重装同一份包时，旧引用仍能定位原包。更新成不同字节的版本让原标识失效，工单上已保存的证据继续供核对。旧工单中的低于 2³² 的原始标识走旧变频器兼容位置，界面核对保存的包编号和版本。

## T108 设备工单

0.4.8 在本机桌面接口中增加三项操作，都要求先打开目标技术支持项目。现有 MCP 无此权限。

| 操作 | 参数和结果 |
| --- | --- |
| `create_device_ticket` | 传入 `source`、`req`、`createdAt` 和 `title`，可另传 `query`、`documentId` 与 `page`（PDF 页码），返回新工单摘要。工单、首条记录、会话轮、来源与资料范围由同一个 SQLite 事务提交 |
| `list_device_tickets` | 按 `workspaceId` 和 `deviceId` 查询当前支持库，按更新时间从近到远返回摘要。设备名称、编号、台账版本变化不影响查找 |
| `ticket_source` | 传入 `sessionId`，返回建单当时的设备快照和可选的公开资料索引 `basis`。普通工单和不存在的会话返回 `null` |

设备来源包含项目标识（`local` 或 32 位小写十六进制）、项目名称、设备标识（12 位）、台账版本摘要（24 位）、设备编号、名称、品牌及型号。内部证据 `evidence` 和出处 `reference` 可省略，上限分别为 4000、2200 字。关联信息由桌面传入，原生接口校验字段和长度，不连接设备核实现场情况。内部证据和出处不会自动写入客户稿或手册原文。无包时可以建单。

设备建单时，`req.model` 只接收工程师选择的资料包系列，台账的原始型号单独保存在 `source.model`。首轮检索优先使用 `query`（最长 80 字），留空时使用故障码和现象。指定系列后只取该系列的原文、参数和故障码，选定具体出处时再按 `documentId` 缩小到对应文档，系列和文档不匹配时停止建单。首轮未限定系列和文档时保留跨系列命中，需核对适用范围。

每次打开资料包时计算文件的 SHA-256。设备工单后续追加排查记录时，只有当前资料包的编号、版本与摘要全部相符，才按首轮选定的文档或系列重新检索。本次检索不沿用首轮关键词。原资料包不可用、未选定范围或历史设备工单没有范围记录时，仍可登记新反馈，保存空来源和空命中。

自 0.4.9 起，普通工单受理和追加时，如果型号完整匹配当前资料包里的产品系列名称，则只检索该系列。空型号或自由填写的其他型号仍使用跨系列检索。

`basis` 只在工程师明确选择非演示包的公开文档时，由本机内核根据该文档的元数据生成。参数号或故障码与首轮检索词精确相符、页次可唯一核对时附上页码。历史索引保留建单当时的文档版本和包身份，不解析内部证据和手填备注。

[设备工单实现](../../tskb-core/src/sessions/device_tickets.rs)在原第 2 版工单库内增加 `device_ticket_sources`、`device_ticket_scopes` 两张表和设备查找索引，保留原有表结构与数据。删除工单会级联清理来源和范围。设备台账改动不会回写已留存的快照。

## 验证

在 HMI Studio 项目根目录运行。下面的命令只使用已有依赖，并将中间文件放入本轮临时目录。使用已有公开包或演示包时，可在进程内将 `HMI_TEST_SUPPORT_PACK` 设为本机文件的绝对路径，随后运行注释中的可选用例。测试比较打开前后的资料包文件内容，不会将包复制进项目。

```powershell
$env:CARGO_TARGET_DIR = Join-Path $PWD 'tmp\support-check\cargo'
cargo test --manifest-path app/tauri/Cargo.toml --workspace --release --locked --offline
# cargo test --manifest-path app/tauri/Cargo.toml --release --locked --offline public_pack_search_and_reopen -- --ignored
# 将 HMI_TEST_SUPPORT_PACK 指向 invt-gd-2026.10.8.tskb，验证普通工单精确系列、追加和自由型号。
# cargo test --manifest-path app/tauri/Cargo.toml --release --locked --offline ordinary_ticket_uses_the_exact_selected_series -- --ignored
# 将 HMI_TEST_SUPPORT_PACK 指向 invt-gd-2026.10.8.tskb，并将 HMI_TEST_SUPPORT_OTHER 指向本机演示包，即可验证换包。
# cargo test --manifest-path app/tauri/Cargo.toml --release --locked --offline bound_device_followup -- --ignored
cargo build --manifest-path app/tauri/Cargo.toml --release --locked --offline
```

[本机接口测试](tests.rs)在 Cargo 测试产物目录创建独立登记、标记和数据库。另需用隔离桌面验证窗口调用、切换及原生文件选择器。

常规 Rust 测试自建三份复用行号的资源包，覆盖逐条来源、筛选切换、同版本异内容、独立更新、项目隔离、缺失文件和演示包。专项可另用已有只读公开包核对旧变频器手册和工单历史。
