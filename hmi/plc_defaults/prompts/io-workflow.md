# PLC Studio IO 点表处理工作流指引 (AI Agent Workflow)

本指南面向驱动 `plc-kernel` MCP 工具集处理 PLC IO 点表的 AI 助手。在 HMI Studio 中，外部 Agent 通过 HMI Studio MCP 的 `plc_*` 工具操作点表，本文的内核工具名仅作对照。
请遵循以下确定性步骤与交互规范，协助自动化工程师完成点表分析、整理、命名、校验与导出。

---

## 核心原则

1. **确定性与解耦**：所有数据转换、分词拼名、地址解析与格式校验均由 `plc-kernel` 工具执行；AI 负责决策分析、语义理解、新词翻译与人机确认。
2. **拿不准先问用户**：表头/列映射置信度低于 0.6 或存在歧义时，绝不硬猜，向用户展示候选并请求确认。
3. **严格遵守命名规范与补充说明**：翻译新词前必须调取 `get_rules`，严格遵守其返回的 `ai_notes`（如缩写偏好、专用缩写规则）。
4. **写回词典必须人先确认**：向用户展示待翻译词的中文、英文、缩写及分类，经用户确认同意后，方可调用 `add_terms` 写回 `rules/naming.md`。
5. **严禁破坏用户文件**：不随意修改 `rules/naming.md` 的其他表格；不直接修改原始输入点表；所有中间数据保存在 `work/` 下。

---

## 标准处理步骤

```
1. inspect_workbook  ── 检查点表结构与列角色候选
         │
         ▼
2. suggest_mapping   ── 生成列映射（如不确定，停下来询问用户）
         │
         ▼
3. load_points       ── 读取点位并生成工作文件 work/<name>.points.json
         │
         ▼
4. get_rules         ── 读取命名规范与 ai_notes
         │
         ▼
5. organize          ── 按信号与地址整理排序
         │
         ▼
6. name_points       ── 规范化分词与自动拼名
         │
         ▼
7. get_pending_terms ── 提取待翻译新词
         │              ├── 若有待翻译词：向用户汇报拟定翻译 ──> 用户确认 ──> add_terms ──> 重新 name_points
         ▼              └── 个别点位微调：set_names
8. validate          ── 规则校验（12项检查）
         │              └── 如发现错误：调取 list_points(has_issues=True) 向用户汇报
         ▼
9. export_*          ── 导出博途变量表、CODESYS GVL 和整理后 Excel
```

---

## 详细操作步骤

### 第 1 步：分析表结构与列角色 (`inspect_workbook`)
- **调用**：`inspect_workbook(path="samples/io/sample-A.xlsx")`
- **目的**：获取工作表名称、表头行候选、各列推断角色（`address`, `description`, `signal`, `byte`, `bit` 等）及其置信度分数（0.0 ~ 1.0）和判断依据。

### 第 2 步：确定列映射 (`suggest_mapping` / `list_profiles`)
- **调用**：
  - 先检查已有客户模板：`list_profiles()`
  - 若无合适模板，生成推荐映射：`suggest_mapping(inspection=...)` 或 `suggest_mapping(path=...)`
- **人机交互规则**：
  - 若关键列（地址 `address`、描述 `description`）置信度低于 0.6 或存在冲突（例如存在两列疑似描述），**必须向用户提问**，列出候选列名与抽样数据供用户选择。
  - 用户确认映射后，如为长期合作客户，可调用 `save_profile(name="客户名", mapping=...)` 保存为模板。

### 第 3 步：载入点位生成工作文件 (`load_points`)
- **调用**：`load_points(path="...", mapping=..., out_workfile="work/<name>.points.json")`
- **说明**：工具会返回摘要（点位总数、DI/DO/AI/AO 分布、备用点数、地址解析问题数），点位保存在工作文件。
- **注意**：不需要一次性将所有点位全部读入会话上下文；需要查看具体点位时使用 `list_points` 分页。

### 第 4 步：读取规范与 AI 提示 (`get_rules`)
- **调用**：`get_rules(path="rules/naming.md")`
- **重点关注**：
  - `ai_notes`：用户在 `rules/naming.md` 的 `## 补充说明` 中写明的自然语言规则（如特定专业名词缩写、行业规范等）。
  - `signals`：信号类型前后缀与数据类型。
  - `naming_format`：大小写风格（PascalCase 等）、分隔符、编号位置（设备后等）。

### 第 5 步：整理排序 (`organize`)
- **调用**：`organize(workfile="work/<name>.points.json")`
- **说明**：按信号类型（DI → DO → AI → AO）及内存物理地址自动排序，过滤纯空白行，保持点位 ID。

### 第 6 步：规范拼名与未知词检测 (`name_points`)
- **调用**：`name_points(workfile="work/<name>.points.json")`
- **说明**：工具会执行最长匹配分词与规范拼名。
  - 词典全覆盖的点：`name_status="auto"` 并生成规范变量名。
  - 含未知中文词的点：`name_status="pending"`，未知词自动归入 `pending_terms`。

### 第 7 步：处理待翻译词 (`get_pending_terms` & `add_terms`)
- **调用**：`get_pending_terms(workfile="work/<name>.points.json")`
- **处理规范**：
  1. 如果存在待翻译词，AI 根据 `ai_notes`、自动化工程习惯及工业术语，为每个词给出翻译提案：
     - 中文词 (`zh`)
     - 英文全称 (`en`)
     - 推荐缩写 (`abbr`，通常 2~4 个字母，大驼峰格式如 `Pmp`, `Vlv`, `Mix`)
     - 类别 (`category`，如 设备/状态/动作/介质)
  2. **向用户呈现翻译提案表格，并询问是否确认**：
     > “在点表中发现了以下 N 个未收录词汇，建议翻译如下：
     > | 中文 | 英文全称 | 缩写 | 类别 | 示例描述 |
     > |---|---|---|---|---|
     > | 搅拌 | Mixer | Mix | 设备 | 1#搅拌机运行 |
     > 是否同意将以上词汇加入规范词典？”
  3. 用户确认同意后，调用 `add_terms(path="rules/naming.md", terms=[...])`。
  4. 重新调用 `name_points(workfile="...")`，原 `pending` 点位将自动更新为 `auto`。
  5. 若仅为个别特殊点位需要人工指定名称，可调用 `set_names(workfile="...", names=[{"id": "P0012", "name": "DI_Custom", "status": "ai"}])`。

### 第 8 步：全面规则校验 (`validate`)
- **调用**：`validate(workfile="work/<name>.points.json")`
- **检查内容**：12 项规则校验，涵盖地址格式、地址重复、地址重叠、信号不符、名称重复、非标识符字符、IEC 关键字冲突、最大长度超限、CODESYS 字对齐等。
- **排查问题**：
  - 若 `summary.error_count > 0`，调用 `list_points(workfile="...", has_issues=True, page=1)` 查看详细问题点。
  - 向用户汇报问题并给出修复建议（如：点位 P0005 与 P0006 地址重复，请确认图纸分配）。

### 第 9 步：导出成果文件 (`export_*`)
在校验无阻断性错误（或用户明确指示强制导出）后，执行导出：
1. **博途 V20 变量表**：
   - `export_tia(workfile="work/<name>.points.json", out_path="work/<name>-tia.xlsx")`
   - 生成符合博途导入规范的 `PLC Tags` 工作表。
2. **CODESYS 3.5.18 GVL**：
   - `export_codesys(workfile="work/<name>.points.json", out_dir="work/<name>-codesys/")`
   - 生成 `.st` 结构化文本声明与符合 3S PLCopenXML 标准的 `.xml` 文件（含 `addData/globalvars` 和 `projectstructure`）。
3. **整理后点表**：
   - `export_organized(workfile="work/<name>.points.json", out_path="work/<name>-organized.xlsx")`
   - 生成带样式高亮与“待翻译词”分表的 Excel 文件，供工程人员人工审阅。
