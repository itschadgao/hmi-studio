# HMI 风格包：暖通 AHU 深灰蓝（hvac-ahu）

> 格式说明见 `docs/HMI-SPEC.md` 第 3 节。二级标题名不要改，表格行可以增删改。
> 这是风格模板；新建画面项目时会复制一份到 `work/hmi/<项目>/style.md`，客户的调整只改那份副本。

## 基本信息

| 项 | 值 |
|---|---|
| 风格 id | hvac-ahu |
| 名称 | 暖通 AHU 深灰蓝 |
| 说明 | 暖通 / 洁净室风格：上半横向 AHU 剖面（新风阀 → 过滤 → 盘管 → 风机 → 加湿 → 送风，沿途温湿度传感器），下半房间区域卡片网格，右上时间表，顶部标签导航 |
| 基准分辨率 | 1280x800 |
| 适用场景 | 组合式空调机组、洁净室、楼宇自控的温湿度压差监视 |
| 行业 | 暖通 |
| 工艺示例 | 组合式空调机组 AHU：新风 → 过滤 → 表冷 → 风机 → 加湿 → 送风 + 房间温湿度 |

## 颜色

| 令牌 | 颜色 | 用途 |
|---|---|---|
| bg.screen | #10161D | 画面背景（深灰蓝） |
| bg.panel | #18222C | 卡片、设备区块、弹窗背景 |
| bg.panel.raised | #203040 | 卡片内的次级区块 |
| bg.header | #0C1218 | 标题栏、导航栏 |
| bg.input | #0A0F14 | 可输入的 IO 域背景 |
| bg.button | #243342 | 按钮背景 |
| bg.button.active | #38BDF8 | 当前标签 / 主按钮（天蓝） |
| line.process | #3B556E | 风管 |
| line.divider | #2A3B4B | 分隔线、卡片边框 |
| equip.outline | #9DB4C6 | 设备轮廓 |
| equip.stopped | #2A3B4B | 设备停止 |
| equip.running | #38BDF8 | 设备运行（天蓝实心） |
| equip.disabled | #1C2935 | 设备停用 / 维修 |
| text.primary | #E8F1F8 | 标题、标签 |
| text.secondary | #8CA3B5 | 单位、说明 |
| text.inverse | #08131C | 亮色底上的文字 |
| value.pv | #7DD3FC | 实时过程值 |
| value.sp | #FBBF24 | 设定值 |
| accent | #38BDF8 | 强调、选中、当前导航 |
| quality.bad | #8CA3B5 | 通讯中断 / 数据无效（灰 + 虚线框） |

## 状态表现

| 状态 | 填充 | 边框 | 文字 | 附加表现 |
|---|---|---|---|---|
| 停止 | @equip.stopped | @equip.outline | @text.primary | — |
| 运行 | @equip.running | @equip.running | @text.primary | 天蓝实心 |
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
| font.h2 | Siemens Sans | 15 | Bold | 分区标题、弹窗标题 |
| font.label | Siemens Sans | 13 | Regular | 设备名、标签 |
| font.value | Siemens Sans | 18 | Bold | 过程值 |
| font.value.large | Siemens Sans | 28 | Bold | 区域卡温度主数值 |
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
| radius | 16 | 大圆角（胶囊形标签与按钮） |
| line.equip | 2 | 设备轮廓线宽 |
| line.pipe | 4 | 主风管线宽 |
| line.pipe.minor | 2 | 次要管线线宽 |
| button.h | 40 | 按钮高度 |
| button.w | 112 | 按钮标准宽度 |
| iofield.h | 32 | IO 域高度 |
| iofield.w | 96 | IO 域标准宽度 |
| button.shape | capsule | 按钮形态：胶囊形，顶部标签当前项天蓝底深色字 |
| card.header | none | 卡片形态：无边框分组，标题文字直接落在背景上 |
| nav.position | top | 导航位置：标题栏下方横向胶囊标签 |

## 画面骨架

| 画面类型 | 区域 | x | y | 宽 | 高 | 说明 |
|---|---|---|---|---|---|---|
| 公共 | header | 0 | 0 | 1280 | 56 | 标题栏：左项目名 / 中画面标题 / 右日期时间、用户 |
| 公共 | nav | 0 | 56 | 1280 | 48 | 顶部胶囊标签导航，当前项 @bg.button.active |
| 公共 | content | 0 | 104 | 1280 | 608 | 内容区：上 AHU 剖面、下区域卡片网格 |
| 公共 | alarmbar | 0 | 712 | 1280 | 32 | 报警条：最新一条未确认报警 + 报警计数 |
| overview | ahu | 16 | 120 | 968 | 280 | AHU 剖面区（风阀 → 送风）+ 传感器标签 |
| overview | schedule | 1000 | 120 | 264 | 280 | 右上时间表 |
| overview | zones | 16 | 416 | 1248 | 280 | 房间区域卡片网格（4 张区域卡） |
| detail | popup | 400 | 144 | 520 | 480 | 设备详情弹窗（居中，卡片样式） |
| alarm | alarmview | 16 | 120 | 1248 | 520 | 报警控件 |
| alarm | toolbar | 16 | 648 | 1248 | 48 | 确认、筛选按钮 |
| trend | trendview | 16 | 120 | 1000 | 592 | 趋势控件 |
| trend | legend | 1032 | 120 | 232 | 592 | 曲线图例与当前值 |

## 组件

> 精确几何（每个子对象的位置、尺寸、点坐标、接口点）以 `design/hmi/components-industry.md` 为准；本表是概要。

| 组件 | 构成（Unified 对象） | 基准尺寸 | 标签 | 说明 |
|---|---|---|---|---|
| damper | HmiRectangle（阀体）+ 3×HmiLine（斜叶片）+ 顶部执行器 | 144x80 | 下方居中 | 新风 / 回风阀；执行器状态随开度 |
| filter_seg | HmiRectangle（框体）+ HmiPolyline（折线滤料）+ 压差 IO 域 | 120x96 | 上方居中 | 初 / 中效过滤段；压差单位 Pa |
| coil | HmiRectangle（框体）+ HmiPolyline（蛇形盘管）+ 小阀门圆 | 144x96 | 上方居中 | 表冷 / 加热盘管；阀门状态随开 |
| fan | HmiRectangle（方形机框）+ HmiCircle（圆形机壳）+ HmiPolygon（四叶片）+ 轴心 | 120x120 | 下方居中 | 送风机；叶片状态随运行 |
| humidifier | HmiRectangle（蒸汽集箱）+ 3×HmiLine（布汽管）+ 水滴圆 + 蒸汽阀 | 144x80 | 上方居中 | 干蒸汽加湿；阀状态随运行 |
| sensor_tag | HmiRectangle（小牌）+ 状态点 + 名称 + IO 域 + 单位 | 152x56 | 牌内左上 | 温湿度 / 压差测点，如"送风温度 23.4℃" |
| zone_card | HmiRectangle（区域卡）+ 标题 + 大温度值 + 湿度行 + 压差行 + 状态点 | 232x128 | 卡内左上 | 房间卡；异常时旁置报警标记 |
| value | HmiText 标签 + HmiIOField（只读，@value.pv，font.value）+ HmiText 单位 | 高 32 | 左侧标签 | 数值右对齐 |
| setpoint | 同 value，IO 域可输入，@bg.input，文字 @value.sp | 同上 | 左侧标签 | 温湿度设定 |
| button | HmiButton（胶囊形，radius 16） | 112x40 | 按钮文字 | 当前标签天蓝底深色字 |
| alarm_marker | HmiPolygon（菱形）+ HmiText 等级数字 | 20x20 | — | 只在有报警时可见 |
| pipe | HmiLine / HmiPolyline | 线宽 line.pipe | — | 风管，横平竖直 |

## 给 AI 的规则

- 这是 AHU 剖面风格：上半部分是横向机组剖面，顺序必须是新风阀 → 过滤 → 盘管 → 风机 → 加湿 → 送风，沿途布置温湿度传感器标签；不要打乱顺序。
- 下半部分是房间区域卡片网格（温度大数字 + 湿度 / 压差行 + 状态点）；右上角放时间表（启停时刻、值班模式）。
- 分区无边框、无标题带，标题文字直接落在背景上；导航是顶部胶囊标签。
- 送风温度 / 湿度、回风温度、各区域压差必须出现在画面上；温度设定用 setpoint 行。
- 风机叶片用四叶片多边形，运行时天蓝；过滤段画出折线滤料，配压差值。
- 所有位置和尺寸对齐 8 像素网格。
