# HMI 风格包：包装产线橙（pack-line）

> 格式说明见 `docs/HMI-SPEC.md` 第 3 节。二级标题名不要改，表格行可以增删改。
> 这是风格模板；新建画面项目时会复制一份到 `work/hmi/<项目>/style.md`，客户的调整只改那份副本。

## 基本信息

| 项 | 值 |
|---|---|
| 风格 id | pack-line |
| 名称 | 包装产线橙 |
| 说明 | 包装行业离散产线风格：暖纸色背景、安全橙运行态，顶部标签导航，工位卡片带状态色条，OEE 棒图居中，速度 / 计数用大数字 |
| 基准分辨率 | 1280x800 |
| 适用场景 | 包装、食品饮料后道、物流分拣等按节拍生产的离散产线 |
| 行业 | 包装 |
| 工艺示例 | 纸箱包装线：开箱 → 装箱 → 封箱 → 贴标 → 称重剔除 → 码垛 |

## 颜色

| 令牌 | 颜色 | 用途 |
|---|---|---|
| bg.screen | #EDE8E0 | 画面背景（暖纸色） |
| bg.panel | #FFFFFF | 卡片、设备区块、弹窗背景 |
| bg.panel.raised | #F6F1E8 | 卡片内的次级区块 |
| bg.header | #2B2F36 | 标题栏（深灰） |
| bg.input | #FFFFFF | 可输入的 IO 域背景 |
| bg.button | #E3D9CC | 按钮背景 |
| bg.button.active | #E8720C | 当前标签 / 主按钮（安全橙） |
| line.process | #8A7F70 | 输送流向线 |
| line.divider | #D5CFC4 | 分隔线、卡片边框 |
| equip.outline | #33302B | 设备轮廓 |
| equip.stopped | #FFFFFF | 设备停止（空心） |
| equip.running | #E8720C | 设备运行（安全橙实心） |
| equip.disabled | #C9C2B6 | 设备停用 / 维修 |
| text.primary | #211D18 | 标题、标签 |
| text.secondary | #6E6459 | 单位、说明 |
| text.inverse | #FFFFFF | 深色底上的文字 |
| value.pv | #B34700 | 实时过程值（深橙） |
| value.sp | #0E7580 | 设定值（深青） |
| accent | #E8720C | 强调、当前标签 |
| focus | #E8720C | 选中、焦点框 |
| quality.bad | #0091B3 | 通讯中断 / 数据无效（青色，非报警） |

## 状态表现

| 状态 | 填充 | 边框 | 文字 | 附加表现 |
|---|---|---|---|---|
| 停止 | @equip.stopped | @equip.outline | @text.primary | 空心 |
| 运行 | @equip.running | @equip.running | @text.primary | 安全橙实心 |
| 故障 | @equip.stopped | @alarm.p1 | @text.primary | 工位卡红色边框 + 卡旁报警标记（红色菱形 + 等级号） |
| 手动 | 保持当前 | @value.sp | @text.primary | 卡头小字标记"M"（@value.sp） |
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
| font.value.large | Siemens Sans | 26 | Bold | 工位卡速度、OEE 总值 |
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
| radius | 12 | 圆角（药丸形按钮、圆角卡片） |
| line.equip | 2 | 设备轮廓线宽 |
| line.pipe | 4 | 主输送流向线宽 |
| line.pipe.minor | 2 | 次要连线线宽 |
| button.h | 40 | 按钮高度 |
| button.w | 112 | 按钮标准宽度 |
| iofield.h | 28 | IO 域高度 |
| iofield.w | 88 | IO 域标准宽度 |
| button.shape | pill | 按钮形态：药丸形（大圆角实心），顶部标签当前项为安全橙底 |
| card.header | band | 卡片形态：顶部深色标题带 + 左侧状态色条 |
| nav.position | top | 导航位置：标题栏下方横向标签式 |

## 画面骨架

| 画面类型 | 区域 | x | y | 宽 | 高 | 说明 |
|---|---|---|---|---|---|---|
| 公共 | header | 0 | 0 | 1280 | 56 | 标题栏：左项目名 / 中画面标题 / 右日期时间、用户 |
| 公共 | nav | 0 | 56 | 1280 | 48 | 顶部标签导航：横向药丸标签，当前项 @bg.button.active |
| 公共 | content | 0 | 104 | 1280 | 608 | 内容区：上产线流、中工位卡、下 OEE 与统计 |
| 公共 | alarmbar | 0 | 712 | 1280 | 32 | 报警条：最新一条未确认报警 + 报警计数 |
| overview | flow | 16 | 120 | 1248 | 120 | 顶部横向产线流（输送带 + 纸箱 + 剔除器 + 机器人） |
| overview | stations | 16 | 256 | 880 | 168 | 工位卡行（4 张工位卡） |
| overview | oee | 912 | 256 | 352 | 456 | OEE 区（三根棒图 + 总值 + 班次统计） |
| detail | popup | 400 | 160 | 480 | 432 | 设备详情弹窗（居中） |
| alarm | alarmview | 16 | 120 | 1248 | 520 | 报警控件 |
| alarm | toolbar | 16 | 648 | 1248 | 48 | 确认、筛选按钮 |
| trend | trendview | 16 | 120 | 1000 | 592 | 趋势控件 |
| trend | legend | 1032 | 120 | 232 | 592 | 曲线图例与当前值 |

## 组件

> 精确几何（每个子对象的位置、尺寸、点坐标、接口点）以 `design/hmi/components-industry.md` 为准；本表是概要。

| 组件 | 构成（Unified 对象） | 基准尺寸 | 标签 | 说明 |
|---|---|---|---|---|
| conveyor | HmiRectangle（带体）+ 2×HmiCircle（滚筒）+ HmiPolygon（方向箭头） | 240x48 | 上方居中 | 运行橙实心；箭头恒 @text.primary |
| carton | HmiRectangle（箱体）+ HmiLine（封口）+ 内 HmiRectangle（货物） | 56x48 | 下方居中 | 坐在输送带上沿，底部与带面平齐 |
| station_card | HmiRectangle（卡片 + 深色标题带）+ 左状态色条 + 2×IO 域 + 状态 / 故障码 | 208x152 | 卡头内左 | 工位总览卡；故障时卡边框 @alarm.p1 |
| pallet_robot | HmiRectangle（底座柜）+ HmiPolygon（手臂）+ HmiRectangle（抓手） | 120x168 | 下方居中 | 简化码垛机器人符号 |
| rejector | HmiRectangle（气缸）+ HmiLine（推杆）+ HmiRectangle（废品箱） | 96x80 | 上方居中 | 称重剔除执行器 |
| value | HmiText 标签 + HmiIOField（只读，@value.pv）+ HmiText 单位 | 标签 96 + 数值 88 + 单位 40，高 28 | 左侧标签 | 数值右对齐 |
| setpoint | 同 value，IO 域可输入 @bg.input，文字 @value.sp | 同上 | 左侧标签 | 速度等节拍设定 |
| button | HmiButton（药丸形，radius 12） | 112x40 | 按钮文字 | 当前标签用 @bg.button.active 橙底 |
| kpi_card | HmiRectangle @bg.panel + 标题 + 大数值（font.value.large） | 216x72 | 卡片内左上 | 班次统计用 |
| alarm_marker | HmiPolygon（菱形）+ HmiText 等级数字 | 20x20 | — | 只在有报警时可见 |
| pipe | HmiLine / HmiPolyline | 线宽 line.pipe | — | 输送流向与信号连线，横平竖直 |

## 给 AI 的规则

- 这是包装离散产线风格：画面按物料流向**从左到右**排布，开箱在左、码垛在右，不要画成上下游倒置。
- 顶部是横向产线流（输送带 + 纸箱 + 剔除器），中间是工位卡行，每张工位卡=一个工位（状态色条、速度、计数、故障码），下方是 OEE 与班次统计。工位卡不要拆散成零散 IO 域。
- 运行态用安全橙（@equip.running），停止为空心；速度、计数、OEE 总值用大号数字（font.value.large）。
- 导航是标题栏下方的横向药丸标签，当前标签橙底白字；按钮都是药丸形。
- 卡片必须带深色标题带（card.header=band），工位卡左侧另有状态色条。
- 一张总览 4–6 个工位，多了就分页；剔除数、班次产量必须出现在统计区。
- 所有位置和尺寸对齐 8 像素网格；管线横平竖直。
