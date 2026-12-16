# HMI 风格包：水务蓝（water-blue）

> 格式说明见 `docs/HMI-SPEC.md` 第 3 节。二级标题名不要改，表格行可以增删改。
> 这是风格模板；新建画面项目时会复制一份到 `work/hmi/<项目>/style.md`，客户的调整只改那份副本。

## 基本信息

| 项 | 值 |
|---|---|
| 风格 id | water-blue |
| 名称 | 水务蓝 |
| 说明 | 浅蓝灰底、蓝色管线与强调色的清爽风格：工艺流向一目了然，适合长时间查看管网和泵站画面 |
| 基准分辨率 | 1280x800 |
| 适用场景 | 水处理、市政管网、泵站、二次供水等以管线和泵阀为主的项目 |
| 行业 | 通用 |
| 工艺示例 | 纯水制备工艺总览（水务蓝）：原水箱 → 过滤 → 清水箱 |

## 颜色

| 令牌 | 颜色 | 用途 |
|---|---|---|
| bg.screen | #E6EEF3 | 画面背景 |
| bg.panel | #FFFFFF | 卡片、设备区块、弹窗背景 |
| bg.panel.raised | #F0F5F9 | 卡片内的次级区块 |
| bg.header | #D9E6F0 | 标题栏、导航栏 |
| bg.input | #FFFFFF | 可输入的 IO 域背景 |
| bg.button | #D4E2EF | 按钮背景 |
| bg.button.active | #7AB8E0 | 按钮按下 / 当前画面导航（中蓝，配深色文字） |
| line.process | #1B7FC1 | 工艺管线（水务蓝） |
| line.divider | #B9CFE0 | 分隔线、卡片边框 |
| equip.outline | #1A3A52 | 设备轮廓 |
| equip.stopped | #FFFFFF | 设备停止（空心） |
| equip.running | #1B7FC1 | 设备运行（水务蓝实心） |
| equip.disabled | #B9CFE0 | 设备停用 / 维修 |
| text.primary | #10293E | 标题、标签 |
| text.secondary | #4A657D | 单位、说明 |
| text.inverse | #FFFFFF | 深色底上的文字 |
| value.pv | #0F4C81 | 实时过程值（深蓝） |
| value.sp | #0E7580 | 设定值（深青） |
| accent | #1B7FC1 | 强调、选中、当前导航 |
| focus | #1B7FC1 | 选中、焦点框 |
| quality.bad | #0091B3 | 通讯中断 / 数据无效（青色，非报警） |

## 状态表现

| 状态 | 填充 | 边框 | 文字 | 附加表现 |
|---|---|---|---|---|
| 停止 | @equip.stopped | @equip.outline | @text.primary | 空心 |
| 运行 | @equip.running | @equip.running | @text.primary | 蓝色实心 |
| 故障 | @equip.stopped | @alarm.p1 | @text.primary | 边框 2 倍线宽 + 设备旁报警标记 |
| 手动 | 保持当前 | @value.sp | @text.primary | 设备旁小字标记"M"（@value.sp） |
| 停用 | @equip.disabled | @equip.disabled | @text.secondary | — |
| 数据无效 | 保持当前 | @quality.bad | @quality.bad | 数值显示"####" |

## 报警颜色

| 等级 | 颜色 | 说明 |
|---|---|---|
| alarm.p1 | #D0021B | 紧急（红） |
| alarm.p2 | #E86A00 | 高（橙） |
| alarm.p3 | #C49A00 | 中（深黄，浅底可读） |
| alarm.p4 | #7C3AED | 提示 / 诊断（紫） |

## 字体

| 令牌 | 字体 | 字号 | 字重 | 用途 |
|---|---|---|---|---|
| font.title | Siemens Sans | 20 | Bold | 画面标题 |
| font.h2 | Siemens Sans | 16 | Bold | 卡片标题、弹窗标题 |
| font.label | Siemens Sans | 13 | Regular | 设备名、标签 |
| font.value | Siemens Sans | 16 | Bold | 过程值 |
| font.value.large | Siemens Sans | 26 | Bold | 卡片主数值 |
| font.unit | Siemens Sans | 11 | Regular | 单位 |
| font.small | Siemens Sans | 11 | Regular | 时间戳、次要说明 |
| font.button | Siemens Sans | 13 | Bold | 按钮文字 |

中文字体：面板上以实际可用字体为准（优先 Microsoft YaHei），写入博途时由执行的 Agent 确认并记录。

## 尺寸与间距

| 令牌 | 数值 | 用途 |
|---|---|---|
| grid | 8 | 网格 |
| margin | 16 | 画面四周边距 |
| gap | 12 | 卡片间距 |
| radius | 8 | 卡片圆角 |
| radius.small | 4 | 按钮、IO 域圆角 |
| line.equip | 2 | 设备轮廓线宽 |
| line.pipe | 4 | 主工艺管线线宽 |
| line.pipe.minor | 2 | 次要管线线宽 |
| button.h | 40 | 按钮高度 |
| button.w | 120 | 按钮标准宽度 |
| iofield.h | 32 | IO 域高度 |
| iofield.w | 96 | IO 域标准宽度 |

## 画面骨架

| 画面类型 | 区域 | x | y | 宽 | 高 | 说明 |
|---|---|---|---|---|---|---|
| 公共 | header | 0 | 0 | 1280 | 56 | 标题栏：左项目名 / 中画面标题 / 右日期时间、用户、报警计数徽标 |
| 公共 | nav | 0 | 56 | 88 | 744 | 左侧竖向导航：图标 + 文字按钮，当前画面 @accent 竖条 |
| 公共 | content | 88 | 56 | 1192 | 712 | 内容区 |
| 公共 | alarmbar | 88 | 768 | 1192 | 32 | 报警条：最新一条未确认报警 |
| overview | process | 104 | 72 | 872 | 680 | 工艺图区（放在 @bg.panel 卡片里） |
| overview | kpi | 992 | 72 | 272 | 680 | 右侧数值卡片列 |
| detail | popup | 400 | 144 | 520 | 480 | 设备详情弹窗（居中，卡片样式）：标题 56 / 状态区 / 数值区 / 按钮区 72 |
| alarm | alarmview | 104 | 72 | 1160 | 616 | 报警控件（卡片内） |
| alarm | toolbar | 104 | 704 | 1160 | 48 | 确认、筛选按钮 |
| trend | trendview | 104 | 72 | 872 | 680 | 趋势控件（卡片内） |
| trend | legend | 992 | 72 | 272 | 680 | 曲线图例与当前值 |

## 组件

> 精确几何（每个子对象的位置、尺寸、点坐标、接口点）以 `design/hmi/components.md` 为准；本表是概要。

| 组件 | 构成（Unified 对象） | 基准尺寸 | 标签 | 说明 |
|---|---|---|---|---|
| pump | HmiCircle + HmiPolygon（内部三角） | 56x56 | 下方居中 font.label | 状态按"状态表现"；点击弹出详情 |
| motor | HmiCircle + HmiText "M" | 56x56 | 下方居中 | 同上 |
| valve | HmiPolygon（蝶形） | 48x28 | 上方居中 | 开：@equip.running；关：@equip.stopped |
| tank | HmiRectangle（radius）+ HmiBar（液位，@value.pv 填充，@bg.panel.raised 底） | 128x208 | 上方 font.h2，下方液位值 | 液位用深蓝 |
| pipe | HmiLine / HmiPolyline | 线宽 line.pipe | — | 横平竖直，水务蓝；运行时主管线保持蓝色，不变色 |
| value | HmiText 标签 + HmiIOField（只读，@value.pv，font.value）+ HmiText 单位 | 高 32 | 左侧标签 | 数值右对齐 |
| setpoint | 同 value，IO 域可输入，@bg.input，文字 @value.sp | 同上 | 左侧标签 | 输入框 1px @value.sp 边框 |
| button | HmiButton | 120x40 | 按钮文字 | 主要操作用 @accent 底纹要保证深色文字可读；停止等危险操作用 @bg.button + 确认弹窗 |
| kpi_card | HmiRectangle @bg.panel（radius）+ 标题 HmiText + 大数值 HmiIOField（font.value.large） | 272x104 | 卡片内左上 | 竖排在 kpi 区 |
| alarm_marker | HmiCircle + HmiText 等级数字 | 20x20 | — | 只在有报警时可见 |

## 给 AI 的规则

- 这是水务蓝风格：浅蓝灰底 + 白色卡片 + 水务蓝管线。内容都放在 @bg.panel 卡片里，卡片之间留 @gap，别让元素直接漂在背景上。
- 颜色有语义：蓝（@equip.running / @line.process / @accent）= 水流与运行，红 / 橙 / 黄 / 紫 = 报警等级，深蓝 = 实时数据，青 = 设定值与手动。不要把蓝色挪作装饰。
- 管线是主角：横平竖直，从左到右；主管线粗（@line.pipe）、支路细；有流量的主管线保持水务蓝，不要改成绿色。
- 左侧竖向导航：当前画面靠左侧 4 像素 @accent 竖条 + @bg.panel.raised 底区分；一个画面上强调色只给当前导航和最主要的一个操作按钮。
- 数值卡片最多 6 张，更多的数值放进详情弹窗或趋势画面；过程值区按 36 像素行距竖排。
- 不做渐变、发光、阴影以外的装饰；卡片不加阴影（面板渲染不稳定）。
- 报警颜色只用于报警和故障，别处一律不用。
- 所有位置和尺寸对齐 8 像素网格。
- 适用场景：水处理、管网、泵站等以泵阀管线为主的项目；不适合强光户外（浅蓝在阳光下对比不足），户外用高对比风格。
