# HMI 风格包：现代深色（modern-dark）

> 格式说明见 `docs/HMI-SPEC.md` 第 3 节。二级标题名不要改，表格行可以增删改。
> 这是风格模板；新建画面项目时会复制一份到 `work/hmi/<项目>/style.md`，客户的调整只改那份副本。

## 基本信息

| 项 | 值 |
|---|---|
| 风格 id | modern-dark |
| 名称 | 现代深色 |
| 说明 | 深色背景、卡片式分区、克制的状态色，观感现代，适合展示和演示；夜间或暗光环境下不刺眼 |
| 基准分辨率 | 1280x800 |
| 适用场景 | 离散制造、设备单机、产线看板、客户比较在意"好看"的项目 |
| 行业 | 通用 |
| 工艺示例 | 纯水制备工艺总览（深色卡片）：原水箱 → 过滤 → 清水箱 |

## 颜色

| 令牌 | 颜色 | 用途 |
|---|---|---|
| bg.screen | #11151A | 画面背景 |
| bg.panel | #1A2028 | 卡片、设备区块、弹窗背景 |
| bg.panel.raised | #232B35 | 卡片内的次级区块 |
| bg.header | #161B22 | 标题栏、导航栏 |
| bg.input | #0B0E12 | 可输入的 IO 域背景 |
| bg.button | #2A333F | 按钮背景 |
| bg.button.active | #1E6FD9 | 按钮按下 / 当前画面导航 |
| line.process | #4A5666 | 工艺管线 |
| line.divider | #2C3542 | 分隔线、卡片边框 |
| equip.outline | #8B97A6 | 设备轮廓 |
| equip.stopped | #3A4452 | 设备停止 |
| equip.running | #2EB67D | 设备运行（绿） |
| equip.disabled | #2A313B | 设备停用 / 维修 |
| text.primary | #E7ECF2 | 标题、标签 |
| text.secondary | #8D99A8 | 单位、说明 |
| text.inverse | #0B0E12 | 亮色底上的文字 |
| value.pv | #7CC4FF | 实时过程值 |
| value.sp | #FFD27A | 设定值 |
| accent | #1E6FD9 | 强调、选中、当前导航 |
| quality.bad | #8D99A8 | 通讯中断 / 数据无效（灰 + 虚线框） |

## 状态表现

| 状态 | 填充 | 边框 | 文字 | 附加表现 |
|---|---|---|---|---|
| 停止 | @equip.stopped | @equip.outline | @text.primary | — |
| 运行 | @equip.running | @equip.running | @text.primary | 实心绿 |
| 故障 | @alarm.p1 | @alarm.p1 | @text.primary | 设备旁报警标记 |
| 手动 | 保持当前 | @value.sp | @text.primary | 设备旁小字标记"M"（@value.sp） |
| 停用 | @equip.disabled | @equip.disabled | @text.secondary | — |
| 数据无效 | 保持当前 | @quality.bad | @quality.bad | 数值显示"####" |

## 报警颜色

| 等级 | 颜色 | 说明 |
|---|---|---|
| alarm.p1 | #F0475A | 紧急（红） |
| alarm.p2 | #FF8A3D | 高（橙） |
| alarm.p3 | #F5C33B | 中（黄） |
| alarm.p4 | #A78BFA | 提示 / 诊断（紫） |

## 字体

| 令牌 | 字体 | 字号 | 字重 | 用途 |
|---|---|---|---|---|
| font.title | Siemens Sans | 20 | Bold | 画面标题 |
| font.h2 | Siemens Sans | 15 | Bold | 卡片标题、弹窗标题 |
| font.label | Siemens Sans | 13 | Regular | 设备名、标签 |
| font.value | Siemens Sans | 18 | Bold | 过程值 |
| font.value.large | Siemens Sans | 28 | Bold | 卡片主数值 |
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
| button.w | 112 | 按钮标准宽度 |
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
| tank | HmiRectangle（radius）+ HmiBar（液位，@value.pv 填充，透明度感用 @bg.panel.raised 底） | 128x208 | 上方 font.h2，下方液位值 | — |
| pipe | HmiLine / HmiPolyline | 线宽 line.pipe | — | 横平竖直，运行时管线可改 @equip.running（仅主管线） |
| value | HmiText 标签 + HmiIOField（只读，@value.pv，font.value）+ HmiText 单位 | 高 32 | 左侧标签 | 数值右对齐 |
| setpoint | 同 value，IO 域可输入，@bg.input，文字 @value.sp | 同上 | 左侧标签 | 输入框 1px @value.sp 边框 |
| button | HmiButton | 112x40 | 按钮文字 | 主要操作用 @accent 底 + @text.primary；停止等危险操作用 @bg.button + 确认弹窗 |
| kpi_card | HmiRectangle @bg.panel（radius）+ 标题 HmiText + 大数值 HmiIOField（font.value.large） | 272x104 | 卡片内左上 | 竖排在 kpi 区 |
| alarm_marker | HmiCircle + HmiText 等级数字 | 20x20 | — | 只在有报警时可见 |

## 给 AI 的规则

- 这是深色卡片风格：内容都放在 @bg.panel 卡片里，卡片之间留 @gap，别让元素直接漂在背景上。
- 颜色有语义：绿 = 运行，红 / 橙 / 黄 / 紫 = 报警等级，蓝 = 实时数据和强调，黄（@value.sp）= 设定值与手动。不要把这些颜色挪作他用。
- 一个画面上强调色（@accent）只给当前导航和最主要的一个操作按钮。
- 不做渐变、发光、阴影以外的装饰；卡片不加阴影（面板渲染不稳定）。
- 管线横平竖直；主管线粗、支路细。
- 数值卡片最多 6 张，更多的数值放进详情弹窗或趋势画面。
- 所有位置和尺寸对齐 8 像素网格。
