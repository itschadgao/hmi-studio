# HMI 风格包：灌装线深青（fill-line）

> 格式说明见 `docs/HMI-SPEC.md` 第 3 节。二级标题名不要改，表格行可以增删改。
> 这是风格模板；新建画面项目时会复制一份到 `work/hmi/<项目>/style.md`，客户的调整只改那份副本。

## 基本信息

| 项 | 值 |
|---|---|
| 风格 id | fill-line |
| 名称 | 灌装线深青 |
| 说明 | 饮料灌装深色风格：中央转盘灌装机 + 两侧瓶链，右侧产品配方面板，左侧竖向导航，方形按钮，大号产能数字 |
| 基准分辨率 | 1280x800 |
| 适用场景 | 饮料、乳品、啤酒、罐装食品等旋转式灌装产线 |
| 行业 | 灌装 |
| 工艺示例 | 瓶装线：卸垛 → 洗瓶 → 灌装 → 旋盖 → 检测 → 贴标 → 装箱 |

## 颜色

| 令牌 | 颜色 | 用途 |
|---|---|---|
| bg.screen | #0B1417 | 画面背景（深青黑） |
| bg.panel | #122024 | 卡片、设备区块、弹窗背景 |
| bg.panel.raised | #1A2E33 | 卡片内的次级区块 |
| bg.header | #0E1A1E | 标题栏、导航栏 |
| bg.input | #080E11 | 可输入的 IO 域背景 |
| bg.button | #1E3339 | 按钮背景 |
| bg.button.active | #00B3A6 | 当前导航 / 主按钮（青） |
| line.process | #2E4A52 | 工艺管线 |
| line.divider | #2A454E | 分隔线、卡片边框 |
| equip.outline | #9FB8BE | 设备轮廓 |
| equip.stopped | #24383E | 设备停止 |
| equip.running | #00C2A8 | 设备运行（青绿实心） |
| equip.disabled | #1B292E | 设备停用 / 维修 |
| text.primary | #EAF4F4 | 标题、标签 |
| text.secondary | #8AA3A8 | 单位、说明 |
| text.inverse | #062A28 | 亮色底上的文字 |
| value.pv | #7CE7DC | 实时过程值 |
| value.sp | #FFD27A | 设定值 |
| accent | #00B3A6 | 强调、选中、当前导航 |
| quality.bad | #8AA3A8 | 通讯中断 / 数据无效（灰 + 虚线框） |

## 状态表现

| 状态 | 填充 | 边框 | 文字 | 附加表现 |
|---|---|---|---|---|
| 停止 | @equip.stopped | @equip.outline | @text.primary | — |
| 运行 | @equip.running | @equip.running | @text.primary | 青绿实心 |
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
| font.value.large | Siemens Sans | 28 | Bold | 产能主数值 |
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
| radius | 0 | 方角（直角按钮与卡片，工业感） |
| line.equip | 2 | 设备轮廓线宽 |
| line.pipe | 4 | 主工艺管线线宽 |
| line.pipe.minor | 2 | 次要管线线宽 |
| button.h | 40 | 按钮高度 |
| button.w | 112 | 按钮标准宽度 |
| iofield.h | 32 | IO 域高度 |
| iofield.w | 96 | IO 域标准宽度 |
| button.shape | square | 按钮形态：方角实心，左侧导航当前项配青色竖条 |
| card.header | plain | 卡片形态：无标题带，标题文字直接落在卡片上 |
| nav.position | left | 导航位置：左侧竖栏 |

## 画面骨架

| 画面类型 | 区域 | x | y | 宽 | 高 | 说明 |
|---|---|---|---|---|---|---|
| 公共 | header | 0 | 0 | 1280 | 56 | 标题栏：左项目名 / 中画面标题 / 右日期时间、用户、报警计数徽标 |
| 公共 | nav | 0 | 56 | 88 | 744 | 左侧竖向导航：方角按钮，当前项 @accent 竖条 |
| 公共 | content | 88 | 56 | 1192 | 712 | 内容区 |
| 公共 | alarmbar | 88 | 768 | 1192 | 32 | 报警条：最新一条未确认报警 |
| overview | process | 104 | 72 | 872 | 680 | 工艺图区（转盘 + 瓶链，放在 @bg.panel 卡片里） |
| overview | kpi | 992 | 72 | 272 | 680 | 右侧产品 / 配方面板 + 产能卡片列 |
| detail | popup | 400 | 144 | 520 | 480 | 设备详情弹窗（居中，卡片样式） |
| alarm | alarmview | 104 | 72 | 1160 | 616 | 报警控件（卡片内） |
| alarm | toolbar | 104 | 704 | 1160 | 48 | 确认、筛选按钮 |
| trend | trendview | 104 | 72 | 872 | 680 | 趋势控件（卡片内） |
| trend | legend | 992 | 72 | 272 | 680 | 曲线图例与当前值 |

## 组件

> 精确几何（每个子对象的位置、尺寸、点坐标、接口点）以 `design/hmi/components-industry.md` 为准；本表是概要。

| 组件 | 构成（Unified 对象） | 基准尺寸 | 标签 | 说明 |
|---|---|---|---|---|
| bottle | 瓶颈 / 瓶盖矩形 + 瓶身矩形 + 竖向 HmiBar（液位） | 40x72 | 下方居中 | 瓶内液位条绑定液位变量 |
| rotary_filler | HmiCircle（大转盘）+ 8×HmiCircle（周向灌装阀）+ 中心轴 | 248x248 | 下方居中 | 转盘直径 248，8 个阀位均布 |
| capper | HmiRectangle（机身柜）+ HmiLine（主轴）+ HmiCircle（旋盖头）+ 顶部电机 | 96x144 | 下方居中 | 旋盖头状态随运行 |
| labeler | HmiRectangle（机身）+ 2×HmiCircle（标签卷）+ HmiLine（标签带）+ 分标头 | 144x96 | 下方居中 | — |
| inspect_gate | HmiRectangle（顶部检测箱）+ 2×HmiRectangle（门柱）+ 顶部状态灯 | 136x152 | 下方居中 | 灯亮方法：运行青 / 剔除时旁置报警标记 |
| value | HmiText 标签 + HmiIOField（只读，@value.pv，font.value）+ HmiText 单位 | 高 32 | 左侧标签 | 数值右对齐 |
| setpoint | 同 value，IO 域可输入，@bg.input，文字 @value.sp | 同上 | 左侧标签 | 灌装量等配方设定 |
| button | HmiButton（方角） | 112x40 | 按钮文字 | 主要操作 @accent 底 |
| kpi_card | HmiRectangle @bg.panel + 标题 + 大数值（font.value.large） | 272x104 | 卡片内左上 | 产能 / 合格率用 |
| alarm_marker | HmiPolygon（菱形）+ HmiText 等级数字 | 20x20 | — | 只在有报警时可见 |
| pipe | HmiLine / HmiPolyline | 线宽 line.pipe | — | 瓶链走向与管线，横平竖直 |

## 给 AI 的规则

- 这是旋转灌装线风格：**中央必须是灌装机大转盘**（圆形 + 周向阀位 + 中心轴），瓶子沿两侧输送链进出转盘，不要画成直线型产线。
- 右侧是产品 / 配方面板（当前产品、灌装量设定、液位偏差）+ 产能卡片；深色底，大数字用 font.value.large。
- 方角按钮与卡片（radius=0），左侧竖向导航，当前项配青色竖条。
- 灌装量、液位偏差、旋盖扭矩等工艺值必须出现在工艺区下方；产量（瓶 / 小时）、合格率、剔除数必须出现在右侧。
- 颜色语义：青绿 = 运行，红 / 橙 / 黄 / 紫 = 报警等级，蓝青 = 实时数据，黄 = 设定值。不要挪作他用。
- 所有位置和尺寸对齐 8 像素网格。
