# HMI 风格包：户外高对比（field-contrast）

> 格式说明见 `docs/HMI-SPEC.md` 第 3 节。二级标题名不要改，表格行可以增删改。
> 这是风格模板；新建画面项目时会复制一份到 `work/hmi/<项目>/style.md`，客户的调整只改那份副本。

## 基本信息

| 项 | 值 |
|---|---|
| 风格 id | field-contrast |
| 名称 | 户外高对比 |
| 说明 | 白底黑字、加粗线条、偏大字号与控件的高对比风格：强光下可读，戴手套也能点准 |
| 基准分辨率 | 1280x800 |
| 适用场景 | 户外现场面板、强光车间、需要戴手套触摸的操作箱 |
| 行业 | 通用 |
| 工艺示例 | 纯水制备工艺总览（户外高对比）：原水箱 → 过滤 → 清水箱 |

## 颜色

| 令牌 | 颜色 | 用途 |
|---|---|---|
| bg.screen | #FFFFFF | 画面背景 |
| bg.panel | #FFFFFF | 卡片、设备区块、弹窗背景 |
| bg.panel.raised | #F2F2F2 | 卡片内的次级区块 |
| bg.header | #FFCC00 | 标题栏（安全黄，配黑色文字，户外醒目） |
| bg.input | #FFFFFF | 可输入的 IO 域背景 |
| bg.button | #FFFFFF | 按钮背景（白底黑边） |
| bg.button.active | #FFCC00 | 按钮按下 / 当前画面导航（安全黄） |
| line.process | #000000 | 工艺管线（黑色，加粗） |
| line.divider | #1A1A1A | 分隔线、区块边框 |
| equip.outline | #000000 | 设备轮廓（黑色，加粗） |
| equip.stopped | #FFFFFF | 设备停止（空心白） |
| equip.running | #000000 | 设备运行（黑色实心） |
| equip.disabled | #888888 | 设备停用 / 维修 |
| text.primary | #000000 | 标题、标签 |
| text.secondary | #333333 | 单位、说明 |
| text.inverse | #FFFFFF | 深色底上的文字 |
| value.pv | #000000 | 实时过程值（黑色加粗） |
| value.sp | #0000CC | 设定值（深蓝） |
| accent | #CC9900 | 强调、选中、当前导航（深黄，浅底可读） |
| focus | #0000CC | 选中、焦点框 |
| quality.bad | #0091B3 | 通讯中断 / 数据无效（青色，非报警） |

## 状态表现

| 状态 | 填充 | 边框 | 文字 | 附加表现 |
|---|---|---|---|---|
| 停止 | @equip.stopped | @equip.outline | @text.primary | 空心白，黑边加粗 |
| 运行 | @equip.running | @equip.outline | @text.primary | 黑色实心；不用绿色 |
| 故障 | @equip.stopped | @alarm.p1 | @text.primary | 边框 2 倍线宽 + 设备旁报警标记（红色菱形 + "1"） |
| 手动 | 保持当前 | 保持当前 | @text.primary | 设备旁大字标记"M"（@font.label 加粗意） |
| 停用 | @equip.disabled | @equip.disabled | @text.secondary | — |
| 数据无效 | 保持当前 | @quality.bad | @quality.bad | 数值显示"####" |

## 报警颜色

| 等级 | 颜色 | 说明 |
|---|---|---|
| alarm.p1 | #CC0000 | 紧急（深红，白色底可读） |
| alarm.p2 | #E65C00 | 高（深橙） |
| alarm.p3 | #997A00 | 中（深黄，白色底可读） |
| alarm.p4 | #6A1B9A | 提示 / 诊断（深紫） |

## 字体

| 令牌 | 字体 | 字号 | 字重 | 用途 |
|---|---|---|---|---|
| font.title | Siemens Sans | 24 | Bold | 画面标题（户外加大） |
| font.h2 | Siemens Sans | 18 | Bold | 区块标题、弹窗标题 |
| font.label | Siemens Sans | 15 | Regular | 设备名、标签（户外加大） |
| font.value | Siemens Sans | 20 | Bold | 过程值（户外加大加粗） |
| font.value.large | Siemens Sans | 30 | Bold | 卡片主数值 |
| font.unit | Siemens Sans | 13 | Regular | 单位 |
| font.small | Siemens Sans | 13 | Regular | 时间戳、次要说明 |
| font.button | Siemens Sans | 15 | Bold | 按钮文字（户外加大） |

中文字体：面板上以实际可用字体为准（优先 Microsoft YaHei），写入博途时由执行的 Agent 确认并记录。

## 尺寸与间距

| 令牌 | 数值 | 用途 |
|---|---|---|
| grid | 8 | 网格，位置和尺寸对齐到 8 的倍数（文字可到 4） |
| margin | 16 | 画面四周边距 |
| gap | 16 | 元素间距（户外留大） |
| radius | 4 | 圆角（小圆角，轮廓清晰） |
| radius.small | 2 | 按钮、IO 域圆角 |
| line.equip | 3 | 设备轮廓线宽（加粗） |
| line.pipe | 6 | 主工艺管线线宽（加粗） |
| line.pipe.minor | 3 | 次要管线线宽 |
| button.h | 48 | 按钮高度（戴手套可点） |
| button.w | 160 | 按钮标准宽度 |
| iofield.h | 40 | IO 域高度 |
| iofield.w | 112 | IO 域标准宽度 |

## 画面骨架

| 画面类型 | 区域 | x | y | 宽 | 高 | 说明 |
|---|---|---|---|---|---|---|
| 公共 | header | 0 | 0 | 1280 | 64 | 标题栏（加高）：左项目名 / 中画面标题 / 右日期时间、用户 |
| 公共 | content | 0 | 64 | 1280 | 624 | 内容区 |
| 公共 | alarmbar | 0 | 688 | 1280 | 40 | 报警条（加高）：最新一条未确认报警 + 报警计数 |
| 公共 | nav | 0 | 728 | 1280 | 72 | 导航栏（加高，大按钮）：画面按钮等宽排列，当前画面 @bg.button.active 安全黄 |
| overview | process | 16 | 80 | 1016 | 592 | 工艺图区 |
| overview | kpi | 1048 | 80 | 216 | 592 | 右侧关键数值列（竖排数值卡片，字号偏大） |
| detail | popup | 360 | 140 | 560 | 480 | 设备详情弹窗（居中放大）：标题 56 / 状态区 / 数值区 / 按钮区 80 |
| alarm | alarmview | 16 | 80 | 1248 | 536 | 报警控件 |
| alarm | toolbar | 16 | 632 | 1248 | 56 | 确认、筛选按钮（大按钮） |
| trend | trendview | 16 | 80 | 1000 | 592 | 趋势控件 |
| trend | legend | 1032 | 80 | 232 | 592 | 曲线图例与当前值 |

## 组件

> 精确几何（每个子对象的位置、尺寸、点坐标、接口点）以 `design/hmi/components.md` 为准；本表是概要。

| 组件 | 构成（Unified 对象） | 基准尺寸 | 标签 | 说明 |
|---|---|---|---|---|
| pump | HmiCircle + HmiPolygon（内部三角，指向出口） | 48x48 | 下方居中 font.label，设备名（字号 15） | 状态按"状态表现"黑白区分；点击弹出详情 |
| motor | HmiCircle + HmiText "M" | 48x48 | 下方居中 | 同上 |
| valve | HmiPolygon（两个对顶三角，蝶形） | 40x24 | 上方居中 | 开：@equip.running 黑实心；关：空心；开度用数值显示 |
| tank | HmiRectangle（小圆角）+ HmiBar（液位，竖向，@line.process 黑色填充） | 120x200 | 上方 font.h2 罐名，右侧液位值 IO 域 | 液位条用黑色，不用蓝色 |
| pipe | HmiLine / HmiPolyline | 线宽 line.pipe（6） | — | 只走水平 / 竖直，拐角 90°，黑色加粗 |
| value | HmiText 标签 + HmiIOField（只读，@value.pv 黑色大字）+ HmiText 单位 | 标签 96 + 数值 112 + 单位 40，高 40 | 左侧标签 | 数值右对齐，行距放大到 48 |
| setpoint | 同 value，IO 域为可输入 @bg.input，文字 @value.sp 深蓝 | 同上 | 左侧标签 | 输入框带 2px @focus 边框 |
| button | HmiButton | 160x48 | 按钮文字（字号 15） | 白底黑边，当前画面用安全黄 @bg.button.active；危险操作靠文字和确认弹窗区分 |
| kpi_card | HmiRectangle @bg.panel + 标题 HmiText + value 组件 | 216x80 | 卡片内左上 | 竖排在 kpi 区，卡片加高以容纳大字 |
| alarm_marker | HmiPolygon（菱形 / 方形 / 三角）+ HmiText 等级数字 | 24x24 | — | 只在有报警时可见，户外放大 |

## 给 AI 的规则

- 这是户外高对比风格：**白底、黑字、粗线、大字、大按钮**。第一目标是强光下可读、戴手套可点，好看排第二。
- 运行 / 停止只靠"黑实心 / 空心白"区分，不用红绿；故障靠红色边框 + 红色菱形报警标记点出。
- 安全黄（@bg.header / @bg.button.active）只给标题栏和当前导航按钮，别处不要大面积用黄。
- 字号全部偏大一档：标题 24、设备名 15、过程值 20、按钮 15；行距放大到 48；按钮最小 160x48，IO 域最小 112x40。
- 线条全部加粗：设备轮廓 3、主管线 6、次管线 3；圆角尽量小（4 / 2），轮廓清晰。
- 一张总览画面设备不要超过约 12 台（大字大控件占地方），多了就拆成多张总览；数值卡片最多 4–5 张。
- 管线横平竖直，流向从左到右；不要用细线和浅灰，户外看不见。
- 报警颜色只用于报警和故障；黄色报警用深黄 @alarm.p3，保证白底可读。
- 所有位置和尺寸对齐 8 像素网格；内容不许侵入加高的标题栏（64）、报警条（688–728）、导航栏（728–800）。
- 适用场景：户外、强光车间、戴手套操作；中控室和 GMP 场合不要用这套（对比过强、长看累）。
- 禁止事项：禁止渐变、阴影、细分割线、浅灰小字、深色底；禁止把设定值和过程值用同一种颜色。
