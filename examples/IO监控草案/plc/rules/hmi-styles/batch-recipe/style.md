# HMI 风格包：配料批次紫（batch-recipe）

> 格式说明见 `docs/HMI-SPEC.md` 第 3 节。二级标题名不要改，表格行可以增删改。
> 这是风格模板；新建画面项目时会复制一份到 `work/hmi/<项目>/style.md`，客户的调整只改那份副本。

## 基本信息

| 项 | 值 |
|---|---|
| 风格 id | batch-recipe |
| 名称 | 配料批次紫 |
| 说明 | 食品 / 制药配料批次风格（ISA-88 思路）：左侧竖排料仓与称重斗、搅拌罐，右侧配方步骤表（当前步高亮、已完成打勾），顶部批次号与批次进度条 |
| 基准分辨率 | 1280x800 |
| 适用场景 | 食品、制药、精细化工的配料、称重、搅拌批次生产 |
| 行业 | 配料 |
| 工艺示例 | 配料批次：料仓 → 称重斗 → 搅拌罐 → 出料（ISA-88 配方步骤） |

## 颜色

| 令牌 | 颜色 | 用途 |
|---|---|---|
| bg.screen | #F0EDE8 | 画面背景（暖灰） |
| bg.panel | #FFFFFF | 卡片、设备区块、弹窗背景 |
| bg.panel.raised | #E7E1D6 | 卡片内的次级区块 |
| bg.header | #4A3F55 | 标题栏（深紫灰） |
| bg.input | #FFFFFF | 可输入的 IO 域背景 |
| bg.button | #E4DCCC | 按钮背景 |
| bg.button.active | #7C3AED | 当前导航 / 主按钮（紫） |
| line.process | #8A7F70 | 物料管线 |
| line.divider | #D8D2C4 | 分隔线、卡片边框 |
| equip.outline | #3B3428 | 设备轮廓 |
| equip.stopped | #FFFFFF | 设备停止（空心） |
| equip.running | #1D5FA8 | 设备运行（钢蓝实心） |
| equip.disabled | #C9C2B6 | 设备停用 / 维修 |
| text.primary | #241F18 | 标题、标签 |
| text.secondary | #6E6459 | 单位、说明 |
| text.inverse | #FFFFFF | 深色底上的文字 |
| value.pv | #1D4E89 | 实时过程值（深蓝） |
| value.sp | #9A6200 | 设定值（深琥珀） |
| accent | #7C3AED | 强调、当前步骤、当前导航 |
| focus | #7C3AED | 选中、焦点框 |
| quality.bad | #0091B3 | 通讯中断 / 数据无效（青色，非报警） |

## 状态表现

| 状态 | 填充 | 边框 | 文字 | 附加表现 |
|---|---|---|---|---|
| 停止 | @equip.stopped | @equip.outline | @text.primary | 空心 |
| 运行 | @equip.running | @equip.running | @text.primary | 钢蓝实心 |
| 故障 | @equip.stopped | @alarm.p1 | @text.primary | 设备旁报警标记（红色菱形 + "1"） |
| 手动 | 保持当前 | @value.sp | @text.primary | 设备旁小字标记"M" |
| 停用 | @equip.disabled | @equip.disabled | @text.secondary | — |
| 数据无效 | 保持当前 | @quality.bad | @quality.bad | 数值显示"####" |

## 报警颜色

| 等级 | 颜色 | 说明 |
|---|---|---|
| alarm.p1 | #D0021B | 紧急（红），配红色菱形标记 |
| alarm.p2 | #F07800 | 高（橙），配橙色方形标记 |
| alarm.p3 | #B89600 | 中（深黄），配黄色三角标记 |
| alarm.p4 | #7C3AED | 提示 / 诊断（紫） |

## 字体

| 令牌 | 字体 | 字号 | 字重 | 用途 |
|---|---|---|---|---|
| font.title | Siemens Sans | 20 | Bold | 画面标题 |
| font.h2 | Siemens Sans | 16 | Bold | 卡片标题、弹窗标题 |
| font.label | Siemens Sans | 13 | Regular | 设备名、标签 |
| font.value | Siemens Sans | 16 | Bold | 过程值 |
| font.value.large | Siemens Sans | 26 | Bold | 称重主数值 |
| font.unit | Siemens Sans | 11 | Regular | 单位 |
| font.small | Siemens Sans | 11 | Regular | 时间戳、次要说明 |
| font.button | Siemens Sans | 13 | Bold | 按钮文字 |

中文字体：面板上以实际可用字体为准（优先 Microsoft YaHei），写入博途时由执行的 Agent 确认并记录。

## 尺寸与间距

| 令牌 | 数值 | 用途 |
|---|---|---|
| grid | 8 | 网格，位置和尺寸对齐到 8 的倍数（文字可到 4） |
| margin | 16 | 画面四周边距 |
| gap | 8 | 元素间距 |
| radius | 8 | 圆角（圆角按钮与卡片） |
| line.equip | 2 | 设备轮廓线宽 |
| line.pipe | 4 | 主物料管线线宽 |
| line.pipe.minor | 2 | 次要管线线宽 |
| button.h | 40 | 按钮高度 |
| button.w | 112 | 按钮标准宽度 |
| iofield.h | 28 | IO 域高度 |
| iofield.w | 88 | IO 域标准宽度 |
| button.shape | rounded | 按钮形态：圆角实心，左侧窄导航当前项紫底 |
| card.header | band | 卡片形态：配方卡顶部深色标题带 |
| nav.position | left | 导航位置：左侧窄竖栏 |

## 画面骨架

| 画面类型 | 区域 | x | y | 宽 | 高 | 说明 |
|---|---|---|---|---|---|---|
| 公共 | header | 0 | 0 | 1280 | 56 | 标题栏：左项目名 / 中画面标题 / 右批次号 |
| 公共 | nav | 0 | 56 | 72 | 744 | 左侧窄竖向导航：圆角按钮，当前项紫底 |
| 公共 | content | 72 | 56 | 1208 | 712 | 内容区：左料仓、？ |
| 公共 | alarmbar | 72 | 768 | 1208 | 32 | 报警条：最新一条未确认报警 |
| overview | dosing | 88 | 120 | 632 | 576 | 左侧配料区（料仓 + 称重斗 + 搅拌罐） |
| overview | recipe | 736 | 120 | 416 | 496 | 右侧配方步骤卡（进度条 + 步骤表） |
| detail | popup | 400 | 160 | 480 | 432 | 设备详情弹窗（居中） |
| alarm | alarmview | 88 | 72 | 1176 | 616 | 报警控件 |
| alarm | toolbar | 88 | 704 | 1176 | 48 | 确认、筛选按钮 |
| trend | trendview | 88 | 72 | 872 | 680 | 趋势控件 |
| trend | legend | 976 | 72 | 288 | 680 | 曲线图例与当前值 |

## 组件

> 精确几何（每个子对象的位置、尺寸、点坐标、接口点）以 `design/hmi/components-industry.md` 为准；本表是概要。

| 组件 | 构成（Unified 对象） | 基准尺寸 | 标签 | 说明 |
|---|---|---|---|---|
| silo | HmiRectangle（筒体）+ HmiPolygon（锥底）+ 出料口 + 竖向 HmiBar（料位）+ 料位 IO 域 | 120x232 | 上方居中 | 锥底料仓；料位条绑定料位变量 |
| weigh_hopper | HmiRectangle（斗体）+ HmiPolygon（锥底）+ 竖向 HmiBar（载荷）+ 重量 IO 域 | 144x176 | 上方居中 | 称重斗；重量值 @value.sp 色 |
| mixer | HmiRectangle（罐体）+ 顶部电机 + HmiLine（搅拌轴）+ HmiPolygon（搅拌桨） | 144x208 | 上方居中 | 电机状态随运行；桨叶 @line.process |
| recipe_step | HmiRectangle（步骤行）+ HmiCircle（序号 / 状态）+ 名称 + 剩余时间 + 状态字 | 384x40 | 行内左 | 当前步 @bg.button.active 底 + 白字；完成步打"✓" |
| batch_bar | 标题 + 百分比 + HmiRectangle（轨道）+ HmiRectangle（填充） | 384x56 | 上方左 | 批次进度条，填充 @value.pv |
| value | HmiText 标签 + HmiIOField（只读，@value.pv）+ HmiText 单位 | 标签 96 + 数值 88 + 单位 40，高 28 | 左侧标签 | 数值右对齐 |
| setpoint | 同 value，IO 域可输入 @bg.input，文字 @value.sp | 同上 | 左侧标签 | 配方量等设定 |
| button | HmiButton（圆角） | 112x40 | 按钮文字 | 主操作紫底 |
| alarm_marker | HmiPolygon（菱形）+ HmiText 等级数字 | 20x20 | — | 只在有报警时可见 |
| pipe | HmiLine / HmiPolyline | 线宽 line.pipe | — | 物料下落管，横平竖直 |

## 给 AI 的规则

- 这是 ISA-88 批次风格：左侧竖排料仓 → 称重斗 → 搅拌罐（物料自上而下），右侧是配方步骤表，**必须显示当前步骤**（高亮 + 剩余时间）。
- 顶部是批次号与批次进度条；步骤行状态：已完成打"✓"、当前步紫底白字并显示剩余时间、未开始灰色。
- 称重斗的重量值用 @value.sp 色并配"kg"单位；料仓料位用竖向棒图。
- 导航是左侧窄竖栏，圆角按钮，当前项紫底；配方卡带深色标题带。
- 一张总览只放一个配方（5–8 步）；搅拌时间、批次产量必须出现。
- 所有位置和尺寸对齐 8 像素网格。
