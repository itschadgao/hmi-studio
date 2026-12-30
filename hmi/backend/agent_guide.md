<!-- Agent 操作说明。每个二级标题是一个主题：`## 主题编号 | 名称 | 什么时候读`。
     hmi_automation_guide 按主题返回正文。工具名写在反引号里，测试会核对它们是否存在。 -->

## start | 开始与定位 | 每次接手任务先读，确认项目、工程和窗口位置

步骤
1. `hmi_status` 核对软件已打开和授权状态。
2. `hmi_get_workbench_context` 读取窗口当前项目。用户说“当前”“选中”时以它为准。`bound=false` 或 `workspaceId` 为 `unassigned` 时，用 `hmi_list_workspaces` 列出项目。只有一个明确对应时才选用，否则问用户。
3. `hmi_list_projects` 列出画面工程，`plc_list_projects` 列出 PLC 工程。后续每次调用都显式传 `workspace_id`。省略时用的是本机项目 `local`，容易写错地方。
4. 需要窗口跟着切换时用 `hmi_navigate_workbench`，再用 `hmi_get_workbench_navigation` 查到 `opened` 为止。`queued` 和 `claimed` 都还没有打开。

名称对照
| 界面 | 工具 |
| --- | --- |
| 项目 | workspace |
| 画面工程、PLC 工程 | HMI project、PLC project |
| 逻辑（常驻逻辑和步序） | sequence |
| 工站 | vsim，联动工具中为 `station_id` |
| 3D 场景 | assembly |

项目还没有登记
- 用户给出索引文件时，用 `hmi_open_project_index` 传 `*.hmistudio` 的完整路径，不能传文件夹。由用户在窗口确认加入。
- 新建项目只能由用户在窗口操作：「＋ → 新建项目」。不要直接调用本机 HTTP 接口绕过窗口。

## plan | 实施方案 | 编写新设备的程序之前

步骤
1. `plc_get_overview`、`plc_list_documents`、`plc_read_document`、`plc_points_table` 读资料和点表。
2. `hmi_get_tool_schema` 查 `hmi_save_plan` 的字段。
3. `hmi_save_plan` 先预检，核对返回的信号，再传 `dry_run=false` 保存。
4. `hmi_navigate_workbench` 传 `target=plans` 打开方案页，请工程师回答问题并确认。
5. `hmi_get_plan` 的 `status` 为 `confirmed` 后才开始编程，并按 `answers` 执行。

要点
- 资料没写清楚或有多种做法的地方必须列进 `decisions`，不要自己假定。
- 答案、意见和确认只能由工程师填写。
- 修改已有方案时传 `plan` 和 `base`。`base` 是上次读到的 `updated_at`。
- 长篇文字说明用 `plc_save_plan`，它不替代上面的确认流程。
- 设备清单：`plc_group_devices` 归类，`plc_match_blocks` 核对功能块，`plc_suggest_framework` 推荐程序结构，再用 `plc_save_devices` 保存。保留工程师已确认的设备，保存时带 `base_updated_at`。
- 功能块接口用 `plc_get_block` 查看，不要凭名称猜端口。

## points | 点表 | 导入 IO 点表、命名、检查地址

步骤
1. `plc_list_projects` 查重，没有对应工程时用 `plc_create_project` 新建。平台可选 `tia`、`codesys`、`s7_200_smart`。
2. `plc_import_points` 只传 `file_path`，核对返回的列映射。这一步不写入。
3. 再传 `source` 和 `mapping` 生成点表。更新已有点表时传 `replace`，旧版会留作历史，手动名称按地址沿用。
4. `plc_get_workfile` 传 `only_unresolved=true` 查看待命名的点。整类缺词用 `plc_add_terms`，个别点用 `plc_set_names`。
5. `plc_analyze_io` 检查地址重复、重叠、类型和余量。
6. `plc_export` 导出，逐条告诉用户返回的 `warnings`。

要点
- 命名词典由所有 PLC 工程共用，加词条前先征得用户同意。
- 点号在几张点表中重复时写成“点表文件名#点号”，`plc_group_devices` 返回的 `ref` 可以直接用。
- `plc_analyze_io` 的模块余量和 `plc_group_devices` 的设备类型是推测，须请用户核对。
- CODESYS 的 `%IW`、`%QW` 按字编号，西门子 `IW64` 对应 `%IW32`，这是正确的换算。
- S7-200 SMART 的模拟量用 `AIW`、`AQW`，导出格式为 `s7_200_smart`。它没有功能块库、程序框架和 SCL、ST。
- 点表换新版后用 `plc_compare_points` 看影响到的设备和画面变量。

## logic | PLC 逻辑 | 编写联锁、启停、步序

步骤
1. 新设备先确认实施方案，见主题 plan。
2. `plc_list_sequences` 查已有逻辑，修改前用 `plc_get_sequence` 完整读取。
3. `hmi_get_tool_schema` 查 `plc_save_sequence` 的字段。
4. `plc_save_sequence` 预检，修正 `check` 中的错误后再传 `dry_run=false`。新建时用 `plc_project` 指定所属 PLC 工程。
5. 用工站离线验证，见主题 station。

要点
- 启停自锁、联锁、指示灯、延时和计数写进 `rules`，每个扫描周期都执行。有先后顺序的动作才写成步。
- 只有常驻逻辑时，保留一个无动作的初始步，`transitions` 为空。
- 每个输出只能由一处写入：一条规则，或步的动作。
- 保存是整份替换。漏带原有的 `rules`、`variables` 就等于删掉它们。
- 步的 `timeout` 单位是毫秒，0 为不监视。报警步用步号，不是步的 id。

常见错误
- 把联锁写成单独的步，导致流程停在那里。
- 转移条件中使用了没有声明的变量。

## station | 工站与离线仿真 | 验证逻辑、检查故障

步骤
1. `plc_list_vsims` 查重。同一台设备只建一个工站，已有重复时用 `plc_merge_vsims` 合并。
2. 先写好逻辑，再用 `plc_save_vsim` 建工站，把 `sequenceId` 设为该逻辑，设备端口填逻辑中的变量名。
3. 配置故障 `faults`，预期会报警的填 `expect: "alarm"`。
4. 预检没有错误后保存。
5. `plc_run_vsim` 离线运行，不占用窗口，也不需要联动授权。
6. 按结果修改逻辑或工站，再运行。`plc_review_vsim` 可以追查某一步在等什么信号。

要点
- 时间一律为毫秒，位置和长度为毫米，速度为毫米每秒。
- `alarmSteps` 填步号的整数列表，例如 `[20]`。
- 故障的 `expect` 为 `alarm` 时，`outcome` 须为 `alarm`。`expect` 为 `any` 时 `unaffected` 也算通过，但说明逻辑没有察觉该故障，应告诉用户。`deadlock` 表示卡住却没有报警。
- 离线运行没有人按按钮。逻辑在等启动按钮时会报 `deadlock`，可以把该信号改为脉冲。运行多个循环时还要设周期 `every`，否则第 2 圈起等不到按钮。
- `missedSteps`、`missedTransitions` 不为空时，不能说逻辑已全部验证。
- 报告的 `state` 为 `stale` 时，配置已经变化，须重新运行。
- 保存报告会覆盖该工站的上一份。

## scene | 3D 场景 | 搭建或修改工站的 3D 画面

一个工站只用一个场景。始终在同一个场景上修改，不要为每次调整、试验或版本新建。

步骤
1. `plc_list_assemblies` 查看已有场景。已有场景时不新建，在原场景上增删和调整部件，按第 6 步保存。
2. `plc_list_assembly_models` 按设备名称或用途查库，优先用命中项的 `partTemplate`。
3. `plc_get_scene_schema` 读字段和 `placementExample`。
4. 项目还没有场景时，用 `plc_create_assembly` 预检，核对 `placementReport` 的坐标、入地、重叠和 `modelSuggestions`。修正后传 `dry_run=false` 保存。
5. `hmi_apply_assembly` 交给工站。只保存场景时，工站里仍是空白。
6. 修改时用 `plc_read_assembly` 取 `revision` 和部件，再用 `plc_update_assembly` 预检并保存。保存后对返回的 `stations` 再调用 `hmi_apply_assembly`。改错了用 `history_id` 恢复，不需要另存备份。

要点
- 项目已有场景时，`plc_create_assembly` 拒绝保存。只有另一个工站需要自己的场景，且没有闲置场景（`stations` 为空）可用时，才传 `another_scene=true`。
- Agent 不能删除场景。发现多余的场景时，告诉用户名称，由用户在窗口中删除。
- Y 轴向上，单位毫米。`position` 是模型原点，不是中心或底面。
- 用 `placements` 和 `anchorsMm` 对齐，不要按外形尺寸推算中心。
- 管道、阀门、泵和罐用 `port:接口id` 对接并设 `face: true`。不要用外形面对接管路。预检后核对 `connections`，没有列出的接口没有接上。
- 随部件一起运动用 `parent`，只传递运动用 `source`。
- 部件 id 与工站设备 id 相同时会自动绑定。
- `hiddenParts` 中的输送带没有模型，运行时看不到工件，须补模型。

常见错误
- 传 `another_scene=true` 绕过拒绝，为同一个工站再建一份场景。应改用 `plc_update_assembly`。
- 把 `missingSteps` 当成场景没有用上。它说的是外部程序联动还缺的步骤，场景结果看 `scene`。
- `plc_create_vsim_with_scene` 的 `source_id` 填工站 id，不是场景 id。

## linkage | 外部程序与 LinkScope | 由外部 PLC 程序控制工站，或多个工站联合运行

步骤
1. `hmi_linkage_status` 看是否已授权、还缺什么。授权由用户在「设置 → MCP 接入」打开，Agent 不能代替。
2. `hmi_line_stations` 看端口，`hmi_project_variables` 看变量，缺少的用 `hmi_save_project_variables` 补上。
3. `hmi_get_line_plan` 取修订，`hmi_save_line_plan` 预检后保存绑定。只有一个工站也这样做。
4. `hmi_navigate_workbench` 传 `target=variables`，然后 `hmi_share_variables` 共享并连接 LinkScope。
5. `hmi_start_line` 传 `station_id` 只运行一个工站，省略时运行全部参加联合运行的工站。
6. `hmi_control_line` 注入故障、暂停、强制。`hmi_save_line_report` 保存报告，用 `hmi_line_reports` 读全文。
7. 结束时先 `hmi_stop_line`，再 `hmi_stop_sharing`。

要点
- 外部程序控制时，工站自己的逻辑不参与。只想验证内部逻辑时用 `plc_run_vsim`。
- 命令端口须全部绑定，反馈端口可以不绑定。`signals` 至少一条，没有绑定的工站不要列入。
- 按钮等由外部程序给值的手动信号不要绑定，否则模型会不断写入关。
- 共享期间不能改变量定义，运行期间不能改变量、逻辑和工站。
- LinkScope 流程若连着真实设备，变量变化可能写到现场。启动前请用户确认没有现场连接。
- 仿真结果不代表现场验收。

## hmi | 触摸屏画面 | 新建、修改画面

步骤
1. `hmi_get_editor_context` 读当前画面和选中控件，或用 `hmi_get_project` 读完整工程，记下 `revision`。
2. 小改动用 `hmi_edit_objects`，一次最多 500 项。先预检，再传 `dry_run=false`。
3. 要用户审阅、要删除内容，或窗口没有打开该项目时，用 `hmi_propose_project` 提交草案，由用户在窗口应用。
4. 写入后重新读取，向用户报告修订号和 `historyId`。

要点
- 直接写入要求窗口正打开该项目，且没有未保存的修改。预检通过不代表能写入，先用 `hmi_navigate_workbench` 打开。
- `hmi_edit_objects` 的 `action` 等嵌套字段是整项替换，要写全子字段。
- `hmi_edit_objects` 和 `hmi_commit_project` 不能删除画面、控件或变量，删除须走草案。
- 已有草案时先用 `hmi_get_draft` 传 `include_project=true`，在返回结果顶层的 `project` 上改，再带 `proposal_id` 提交。
- 单次提交不能超过 2 MB。大工程用 `hmi_edit_objects` 分批改。
- IO 监控画面用 `hmi_generate_io_monitor` 生成，不要逐个控件画。
- `hmi_validate_project` 返回 `scope=canvas` 时只检查了画面内容，不代表能通过原厂软件编译。
- 改错了用 `hmi_agent_history` 找到改写前的副本，再用 `hmi_restore_project` 恢复。

## import | 原厂画面工程 | 导入 MCGS、威纶通工程，或只读取变量表

- `hmi_import_native_project` 导入 MCGS 的 `.mcp`，或威纶通的 `.emtp`、`.cmtp`。每次都会新建工程，先用 `hmi_list_projects` 查重。
- 只要变量和 PLC 地址时用 `hmi_read_native_variables`，目前只支持 MCGS，不会新建工程。
- 原文件只读取。路径须是运行软件的电脑上的完整路径。
- 导入工程的变量表是只读的。`hmi_get_project` 传 `include_native_info=true` 查看哪些控件可以改。
- 威纶通不能用 `hmi_create_project` 新建，须由用户在窗口选择官方空白模板。

## data | 项目变量与设备台账 | 维护跨工程的变量、设备记录和关联

步骤
1. `hmi_project_data_schema` 查字段。
2. 变量：`hmi_project_variables` 和 `hmi_project_variable_targets` 读取，`hmi_save_project_variables` 预检后保存。
3. 设备：`hmi_get_project_devices` 和 `hmi_project_device_sources` 读取，`hmi_save_project_device` 预检后保存。
4. `hmi_trace_connections` 核对一个信号从点表到逻辑、画面的关联。

要点
- 变量初始值是静态配置，不要把运行中的采样值写回去。
- 台账中的通讯信息是记录，不能说明设备在线。
- `hmi_trace_connections` 的名称和地址填 `query`。`focus` 只接受返回结果中的 24 位 id。`suggestion` 只是候选，尚未确认。
- 写错时用 `hmi_agent_history` 和 `hmi_restore_project_data` 恢复。

## calc | 凸轮、时序、选型、PID、运动规划 | 需要计算和仿真结果时

| 用途 | 列出 | 读取 | 保存 |
| --- | --- | --- | --- |
| 电子凸轮、挺杆、主从耦合 | `plc_list_cams` | `plc_get_cam` | `plc_save_cam` |
| 机构时序和节拍 | `plc_list_timings` | `plc_get_timing` | `plc_save_timing` |
| 伺服选型 | `plc_list_sizings` | `plc_get_sizing` | `plc_save_sizing` |
| PID 回路 | `plc_list_pid_loops` | `plc_get_pid_loop` | `plc_save_pid_loop` |
| 点到点运动 | `plc_list_motions` | `plc_get_motion` | `plc_save_motion` |

要点
- 保存都是整份替换。修改前先读取，带上全部原有内容。漏掉 `coupling` 或 `tappets` 会清除凸轮的耦合或挺杆。
- 只想看结果时用预检，它会返回完整计算，不写入。
- PID 稳态时 PV = pv0 + gain ×（输出 − u0 + disturbance）。`u0` 不为 0 时先核对工作点，否则会得到不合理的曲线。
- 电机参数须来自厂家样本，不要编造。

## export | 导出程序和工程 | 交付 SCL、ST、点表或触摸屏工程

| 要交付的内容 | 工具 |
| --- | --- |
| 点表：博途变量表 `tia`、CODESYS GVL `codesys`、SMART 符号表 `s7_200_smart`、整理后的表格 `organized` | `plc_export` |
| 逻辑、时序、凸轮、PID、选型、运动规划 | `plc_export_source` |
| 功能块库中的块 | `plc_list_blocks`、`plc_export_blocks` |
| 程序框架 | `plc_list_templates`、`plc_generate_framework` |
| 触摸屏工程 | `hmi_start_export`，再用 `hmi_get_export` 查结果 |

要点
- CODESYS 的 `%IW`、`%QW` 按字编号，西门子 `IW64` 导出为 `%IW32`，这是正确的换算。倍福等按字节编号的控制器请用户核对地址。
- 点表有错误时 `plc_export` 会拒绝。先用 `plc_analyze_io` 查看并修正，用户同意带着错误导出时再传 `force=true`。
- `plc_generate_framework` 只有结构和调用，不含控制逻辑。先预检看块和 IO 汇总。
- `full_scale` 默认 27648，是西门子模块的值。CODESYS 工程按模块手册填写。
- 导出后把 `warnings`、`warning` 和跳过的点告诉用户。
- `hmi_start_export` 结果不明时先查 `hmi_list_exports`，不要重复提交。
- 生成的程序没有经过原厂编译。请用户在 TIA Portal、CODESYS 或触摸屏软件中编译后再使用，不要说已经验证。

## review | 工程检查与交接 | 检查项目、整理遗留问题

- `hmi_review_project` 检查整个项目。沿用返回的 `revision` 和 `nextOffset` 分页，`include_draft=true` 附交接草稿。
- `plc_get_io_checks` 读取打点进度。结果只能由调试人员在窗口记录。
- `plc_review_vsim` 对照逻辑、工站和最近的报告。
- 用户给出 PM Studio 的检查提示时，先调用 `hmi_review_pm_project`，四项编号照抄。`status` 不是 `matched` 就停下。
- 报告时写明点号、地址、步号和依据，把事实和推测分开。

## errors | 被拒绝或出错时 | 遇到 403、409、422、导航失败、连接失败

| 现象 | 处理 |
| --- | --- |
| 409，提示内容已更新 | 重新读取，把改动合并到最新版本再提交。不要只换 `revision` |
| 409，提示项目不匹配或窗口状态超时 | 用 `hmi_navigate_workbench` 打开该项目，确认后再试 |
| 409，已有待审草案 | 用 `hmi_get_draft` 读取，带 `proposal_id` 提交，或请用户先处理 |
| 422 | 按提示的字段修改。字段不清楚时用 `hmi_get_tool_schema`，不要猜 |
| 403 | 授权或只能在窗口操作的功能。告诉用户去哪里操作，然后停下 |
| 导航返回 `dirty` | 窗口有未保存的内容，请用户保存 |
| 导航返回 `dialog` | 窗口有对话框没有关闭，请用户处理，不要反复重试 |
| 导航返回 `busy` | 窗口正在读取或保存，稍等再试一次。仍然如此就告诉用户 |
| 导航返回 `running` | 仿真正在运行，请用户停止或先征得同意 |
| 导航返回 `hidden_workspace` | 本机项目被隐藏，请用户恢复，或改用其他项目 |
| 导航返回 `context_changed` 或 `expired` | 重新读取 `hmi_get_workbench_context`，确认位置后再决定 |
| 写入时连接失败 | 结果未知。先读取核对是否已写入，禁止直接重发 |

- 同一个调用连续两次以同样的原因失败，就停下来告诉用户，不要继续尝试。
- 不要通过直接改数据文件、调用本机 HTTP 接口或模拟点击来绕过拒绝。
