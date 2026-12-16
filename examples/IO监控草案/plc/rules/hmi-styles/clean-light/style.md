# HMI 风格包：洁净浅色（clean-light）

> 格式说明见 `docs/HMI-SPEC.md` 第 3 节。二级标题名不要改，表格行可以增删改。
> 这是风格模板；新建画面项目时会复制一份到 `work/hmi/<项目>/style.md`，客户的调整只改那份副本。

## 基本信息

| 项 | 值 |
|---|---|
| 风格 id | clean-light |
| 名称 | 洁净浅色 |
| 说明 | 白底、大留白、细分割线的洁净风格：正常状态安静，异常用深青与报警色点出，适合对洁净度有要求的场合 |
| 基准分辨率 | 1280x800 |
| 适用场景 | 食品、医药（GMP）、实验室、纯水制备等对洁净感要求高的项目 |
| 行业 | 通用 |
| 工艺示例 | 纯水制备工艺总览（洁净浅色）：原水箱 → 过滤 → 清水箱 |

## 颜色

| 令牌 | 颜色 | 用途 |
|---|---|---|
| bg.screen | #F2F4F5 | 画面背景 |
| bg.panel | #FFFFFF | 卡片、设备区块、弹窗背景 |
| bg.panel.raised | #E9EDEF | 卡片内的次级区块 |
| bg.header | #FFFFFF | 标题栏、导航栏 |
| bg.input | #FFFFFF | 可输入的 IO 域背景 |
| bg.button | #E2E7EA | 按钮背景 |
| bg.button.active | #A9D6DC | 按钮按下 / 当前画面导航（浅青，配深色文字） |
| line.process | #6E9AA3 | 工艺管线 |
| line.divider | #D8DDE1 | 分隔线、区块边框 |
| equip.outline | #2F3A42 | 设备轮廓 |
| equip.stopped | #FFFFFF | 设备停止（空心，同面板底色） |
| equip.running | #2F7D88 | 设备运行（深青实心） |
| equip.disabled | #C9CFD4 | 设备停用 / 维修 |
| text.primary | #1A1D21 | 标题、标签 |
| text.secondary | #5A636C | 单位、说明 |
| text.inverse | #FFFFFF | 深色底上的文字 |
| value.pv | #0B5C66 | 实时过程值（深青，区别于静态文字） |
| value.sp | #9A6200 | 设定值（深琥珀） |
| accent | #0E7C86 | 强调、选中、当前导航 |
| focus | #0E7C86 | 选中、焦点框 |
| quality.bad | #0091B3 | 通讯中断 / 数据无效（青色，非报警） |

## 状态表现

| 状态 | 填充 | 边框 | 文字 | 附加表现 |
|---|---|---|---|---|
| 停止 | @equip.stopped | @equip.outline | @text.primary | 空心 |
| 运行 | @equip.running | @equip.outline | @text.primary | 深青实心；不用绿色 |
| 故障 | @equip.stopped | @alarm.p1 | @text.primary | 边框 2 倍线宽 + 设备旁报警标记（红色菱形 + "1"） |
| 手动 | 保持当前 | 保持当前 | @text.primary | 设备旁小字标记"M" |
| 停用 | @equip.disabled | @equip.disabled | @text.secondary | 斜线填充可省略 |
| 数据无效 | 保持当前 | @quality.bad | @quality.bad | 数值显示"####" |

## 报警颜色

| 等级 | 颜色 | 说明 |
|---|---|---|
| alarm.p1 | #C81E2B | 紧急（红），配红色菱形标记 |
| alarm.p2 | #D96C00 | 高（橙），配橙色方形标记 |
| alarm.p3 | #B89600 | 中（深黄，浅底可读），配黄色三角标记 |
| alarm.p4 | #7C3AED | 提示 / 诊断（紫） |

## 字体

| 令牌 | 字体 | 字号 | 字重 | 用途 |
|---|---|---|---|---|
| font.title | Siemens Sans | 20 | Bold | 画面标题 |
| font.h2 | Siemens Sans | 16 | Bold | 区块标题、弹窗标题 |
| font.label | Siemens Sans | 13 | Regular | 设备名、标签 |
| font.value | Siemens Sans | 16 | Bold | 过程值（等宽数字对齐靠右） |
| font.value.large | Siemens Sans | 26 | Bold | 卡片主数值 |
| font.unit | Siemens Sans | 11 | Regular | 单位 |
| font.small | Siemens Sans | 11 | Regular | 时间戳、次要说明 |
| font.button | Siemens Sans | 13 | Bold | 按钮文字 |

中文字体：面板上以实际可用字体为准（优先 Microsoft YaHei），写入博途时由执行的 Agent 确认并记录。

## 尺寸与间距

| 令牌 | 数值 | 用途 |
|---|---|---|
| grid | 8 | 网格，位置和尺寸对齐到 8 的倍数（文字可到 4） |
| margin | 16 | 画面四周边距 |
| gap | 12 | 元素间距 |
| radius | 6 | 卡片圆角（比灰阶更柔和） |
| radius.small | 4 | 按钮、IO 域圆角 |
| line.equip | 2 | 设备轮廓线宽 |
| line.pipe | 4 | 主工艺管线线宽 |
| line.pipe.minor | 2 | 次要管线线宽 |
| button.h | 40 | 按钮高度 |
| button.w | 112 | 按钮标准宽度 |
| iofield.h | 32 | IO 域高度 |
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
| tank | HmiRectangle（圆角 radius）+ HmiBar（液位，竖向，@line.process 填充） | 120x200 | 上方 font.h2 罐名，右侧液位值 IO 域 | 液位条不用蓝色，用青灰 |
| pipe | HmiLine / HmiPolyline | 线宽 line.pipe | — | 只走水平 / 竖直，拐角 90° |
| value | HmiText 标签 + HmiIOField（只读，@value.pv）+ HmiText 单位 | 标签 88 + 数值 88 + 单位 40，高 32 | 左侧标签 | 数值右对齐 |
| setpoint | 同 value，IO 域为可输入 @bg.input，文字 @value.sp | 同上 | 左侧标签 | 输入框带 1px @focus 边框 |
| button | HmiButton | 112x40 | 按钮文字 | 当前画面用浅青 @bg.button.active；危险操作靠文字和确认弹窗区分，不用红色 |
| kpi_card | HmiRectangle @bg.panel + 标题 HmiText + value 组件 | 216x72 | 卡片内左上 | 竖排在 kpi 区 |
| alarm_marker | HmiPolygon（菱形 / 方形 / 三角）+ HmiText 等级数字 | 20x20 | — | 只在有报警时可见 |

## 给 AI 的规则

- 这是洁净浅色风格：**白底、大留白、细线**。内容直接放在白色背景上，卡片用 1px @line.divider 细边框区分，不要用深色块。
- 正常状态应该"安静"：大片白色和浅灰，运行态用深青实心（@equip.running），停止用空心。不要用红绿灯配色。
- 强调色（@accent / @bg.button.active 浅青）只给当前导航和最主要的一个操作按钮，一屏只出现一到两处。
- 报警颜色（alarm.p1–p4）只用于报警和故障，别处一律不用；黄色在浅底上用深黄 @alarm.p3 保证可读。
- 过程值用 @value.pv 深青，静态文字用 @text.primary，让人一眼分清"活的数据"和"死的标签"。
- 不做渐变、阴影、3D 效果、照片式图片；卡片圆角 @radius（6），按钮圆角 @radius.small（4）。
- 管线横平竖直，流向从左到右、从上到下；主管线粗、支路细；管线色用青灰 @line.process。
- 一张总览画面设备不宜超过约 20 台，多了就拆成多张总览或加区域画面。
- 所有位置和尺寸对齐 8 像素网格；数值区按 36 像素行距竖排，上方放一行小标题。
- 设备点击弹出详情弹窗；弹窗里放启停按钮、手自动切换、故障复位和关键数值。
- 适用场景：食品、医药 GMP、实验室、纯水等要求洁净观感的项目；强光下不如高对比风格易读，不要用在户外面板。
