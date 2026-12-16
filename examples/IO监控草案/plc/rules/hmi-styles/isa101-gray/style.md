# HMI 风格包：高性能灰阶（isa101-gray）

> 格式说明见 `docs/HMI-SPEC.md` 第 3 节。二级标题名不要改，表格行可以增删改。
> 这是风格模板；新建画面项目时会复制一份到 `work/hmi/<项目>/style.md`，客户的调整只改那份副本。

## 基本信息

| 项 | 值 |
|---|---|
| 风格 id | isa101-gray |
| 名称 | 高性能灰阶 |
| 说明 | 参照 ISA-101 / 高性能 HMI 思路：浅灰背景、设备灰阶、颜色只留给异常和报警，操作员一眼看到"哪里不正常" |
| 基准分辨率 | 1280x800 |
| 适用场景 | 连续工艺、水处理、化工、需要长时间值守的中控 |
| 行业 | 通用 |
| 工艺示例 | 纯水制备工艺总览：原水箱 → 过滤 → 清水箱 |

## 颜色

| 令牌 | 颜色 | 用途 |
|---|---|---|
| bg.screen | #DADCDF | 画面背景 |
| bg.panel | #E8E9EB | 设备区块、弹窗背景 |
| bg.header | #C3C6CA | 标题栏、导航栏 |
| bg.input | #FFFFFF | 可输入的 IO 域背景 |
| bg.button | #CDD0D4 | 按钮背景 |
| bg.button.active | #9FA4AA | 按钮按下 / 当前画面导航 |
| line.process | #8E949B | 工艺管线 |
| line.divider | #B4B8BD | 分隔线、区块边框 |
| equip.outline | #3A3F45 | 设备轮廓 |
| equip.stopped | #E8E9EB | 设备停止（空心，同面板底色） |
| equip.running | #3A3F45 | 设备运行（深灰实心） |
| equip.disabled | #B4B8BD | 设备停用 / 维修 |
| text.primary | #1C1F23 | 标题、标签 |
| text.secondary | #50565D | 单位、说明 |
| text.inverse | #FFFFFF | 深色底上的文字 |
| value.pv | #0B3C7A | 实时过程值（深蓝，区别于静态文字） |
| value.sp | #1F5FB0 | 设定值 |
| focus | #1F5FB0 | 选中、焦点框 |
| quality.bad | #00A2C7 | 通讯中断 / 数据无效（青色，非报警） |

## 状态表现

| 状态 | 填充 | 边框 | 文字 | 附加表现 |
|---|---|---|---|---|
| 停止 | @equip.stopped | @equip.outline | @text.primary | 空心 |
| 运行 | @equip.running | @equip.outline | @text.primary | 实心；不用绿色 |
| 故障 | @equip.stopped | @alarm.p1 | @text.primary | 边框 2 倍线宽 + 设备旁报警标记（红色菱形 + "1"） |
| 手动 | 保持当前 | 保持当前 | @text.primary | 设备旁小字标记"M" |
| 停用 | @equip.disabled | @equip.disabled | @text.secondary | 斜线填充可省略 |
| 数据无效 | 保持当前 | @quality.bad | @quality.bad | 数值显示"####" |

## 报警颜色

| 等级 | 颜色 | 说明 |
|---|---|---|
| alarm.p1 | #D0021B | 紧急（红），配红色菱形标记 |
| alarm.p2 | #F07800 | 高（橙），配橙色方形标记 |
| alarm.p3 | #E6B800 | 中（黄），配黄色三角标记 |
| alarm.p4 | #8E44AD | 提示 / 诊断（紫） |

## 字体

| 令牌 | 字体 | 字号 | 字重 | 用途 |
|---|---|---|---|---|
| font.title | Siemens Sans | 20 | Bold | 画面标题 |
| font.h2 | Siemens Sans | 16 | Bold | 区块标题、弹窗标题 |
| font.label | Siemens Sans | 13 | Regular | 设备名、标签 |
| font.value | Siemens Sans | 14 | Bold | 过程值（等宽数字对齐靠右） |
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
| radius | 2 | 圆角（几乎直角） |
| line.equip | 2 | 设备轮廓线宽 |
| line.pipe | 4 | 主工艺管线线宽 |
| line.pipe.minor | 2 | 次要管线线宽 |
| button.h | 40 | 按钮高度 |
| button.w | 112 | 按钮标准宽度 |
| iofield.h | 28 | IO 域高度 |
| iofield.w | 88 | IO 域标准宽度 |

## 画面骨架

| 画面类型 | 区域 | x | y | 宽 | 高 | 说明 |
|---|---|---|---|---|---|---|
| 公共 | header | 0 | 0 | 1280 | 56 | 标题栏：左项目名 / 中画面标题 / 右日期时间、用户 |
| 公共 | content | 0 | 56 | 1280 | 656 | 内容区 |
| 公共 | alarmbar | 0 | 712 | 1280 | 32 | 报警条：最新一条未确认报警 + 报警计数 |
| 公共 | nav | 0 | 744 | 1280 | 56 | 导航栏：画面按钮等宽排列，当前画面 @bg.button.active |
| overview | process | 16 | 72 | 1016 | 624 | 工艺图区 |
| overview | kpi | 1048 | 72 | 216 | 624 | 右侧关键数值列（竖排数值卡片） |
| detail | popup | 400 | 160 | 480 | 432 | 设备详情弹窗（居中）：标题 48 / 状态区 / 数值区 / 按钮区 64 |
| alarm | alarmview | 16 | 72 | 1248 | 568 | 报警控件 |
| alarm | toolbar | 16 | 648 | 1248 | 48 | 确认、筛选按钮 |
| trend | trendview | 16 | 72 | 1000 | 624 | 趋势控件 |
| trend | legend | 1032 | 72 | 232 | 624 | 曲线图例与当前值 |

## 组件

> 精确几何（每个子对象的位置、尺寸、点坐标、接口点）以 `design/hmi/components.md` 为准；本表是概要。

| 组件 | 构成（Unified 对象） | 基准尺寸 | 标签 | 说明 |
|---|---|---|---|---|
| pump | HmiCircle + HmiPolygon（内部三角，指向出口） | 48x48 | 下方居中 font.label，设备名 | 状态按"状态表现"；点击弹出详情 |
| motor | HmiCircle + HmiText "M" | 48x48 | 下方居中 | 同上 |
| valve | HmiPolygon（两个对顶三角，蝶形） | 40x24 | 上方居中 | 开：@equip.running 实心；关：空心；中间位：半填充不做，改为数值显示开度 |
| tank | HmiRectangle（圆角 radius）+ HmiBar（液位，竖向，@line.process 填充） | 120x200 | 上方 font.h2 罐名，右侧液位值 IO 域 | 液位条不用蓝色 |
| pipe | HmiLine / HmiPolyline | 线宽 line.pipe | — | 只走水平 / 竖直，拐角 90° |
| value | HmiText 标签 + HmiIOField（只读，@value.pv）+ HmiText 单位 | 标签 88 + 数值 88 + 单位 40，高 28 | 左侧标签 | 数值右对齐 |
| setpoint | 同 value，IO 域为可输入 @bg.input，文字 @value.sp | 同上 | 左侧标签 | 输入框带 1px @focus 边框 |
| button | HmiButton | 112x40 | 按钮文字 | 危险操作（停止）不用红色，靠文字和确认弹窗区分 |
| kpi_card | HmiRectangle @bg.panel + 标题 HmiText + value 组件 | 216x72 | 卡片内左上 | 竖排在 kpi 区 |
| alarm_marker | HmiPolygon（菱形 / 方形 / 三角）+ HmiText 等级数字 | 20x20 | — | 只在有报警时可见 |

## 给 AI 的规则

- 这是高性能 HMI 风格：**正常状态应该"安静"**。画面上大片是灰色，颜色只在出问题时出现。不要为了好看加颜色。
- 运行 / 停止靠"实心 / 空心"区分，不用红绿灯配色。
- 报警颜色（alarm.p1–p4）只用于报警和故障，别处一律不用。
- 过程值用 @value.pv 深蓝色，静态文字用 @text.primary，让人一眼分清"活的数据"和"死的标签"。
- 不做渐变、阴影、3D 效果、照片式图片。
- 管线横平竖直，流向从左到右、从上到下；主管线粗、支路细。
- 一张总览画面设备不宜超过约 20 台，多了就拆成多张总览或加区域画面。
- 所有位置和尺寸对齐 8 像素网格。
- 设备点击弹出详情弹窗；弹窗里放启停按钮、手自动切换、故障复位和关键数值。
