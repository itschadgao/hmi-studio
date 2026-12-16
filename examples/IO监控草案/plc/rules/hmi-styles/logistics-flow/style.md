# HMI 风格包：物流仓储绿（logistics-flow）

> 格式说明见 `docs/HMI-SPEC.md` 第 3 节。二级标题名不要改，表格行可以增删改。
> 这是风格模板；新建画面项目时会复制一份到 `work/hmi/<项目>/style.md`，客户的调整只改那份副本。

## 基本信息

| 项 | 值 |
|---|---|
| 风格 id | logistics-flow |
| 名称 | 物流仓储绿 |
| 说明 | 物流仓储俯视平面图风格：带方向箭头的输送网格、分拣格口、立库巷道与堆垛机、AGV 标记，右侧订单吞吐与队列，底部大按钮导航 |
| 基准分辨率 | 1280x800 |
| 适用场景 | 电商仓、立体库、配送中心、分拣中心的输送分拣与仓储监视 |
| 行业 | 物流 |
| 工艺示例 | 仓储物流：入库输送 → 分拣 → 立体库堆垛机 → AGV → 出库 |

## 颜色

| 令牌 | 颜色 | 用途 |
|---|---|---|
| bg.screen | #EEF2EC | 画面背景（浅灰绿） |
| bg.panel | #FFFFFF | 卡片、设备区块、弹窗背景 |
| bg.panel.raised | #E4EBE3 | 卡片内的次级区块 |
| bg.header | #1F3D2B | 标题栏（深绿） |
| bg.input | #FFFFFF | 可输入的 IO 域背景 |
| bg.button | #FFFFFF | 按钮背景（白底描边） |
| bg.button.active | #1E7A46 | 当前导航 / 主按钮（绿） |
| line.process | #7A8B7E | 输送连接线 |
| line.divider | #D2DCD2 | 分隔线、卡片边框 |
| equip.outline | #2C3A30 | 设备轮廓 |
| equip.stopped | #FFFFFF | 设备停止（空心） |
| equip.running | #1E7A46 | 设备运行（绿实心） |
| equip.disabled | #C3CFC3 | 设备停用 / 维修 |
| text.primary | #1D2620 | 标题、标签 |
| text.secondary | #5C6E60 | 单位、说明 |
| text.inverse | #FFFFFF | 深色底上的文字 |
| value.pv | #14532D | 实时过程值（深绿） |
| value.sp | #9A6200 | 设定值（深琥珀） |
| accent | #1E7A46 | 强调、当前导航 |
| focus | #1E7A46 | 选中、焦点框 |
| quality.bad | #0091B3 | 通讯中断 / 数据无效（青色，非报警） |

## 状态表现

| 状态 | 填充 | 边框 | 文字 | 附加表现 |
|---|---|---|---|---|
| 停止 | @equip.stopped | @equip.outline | @text.primary | 空心 |
| 运行 | @equip.running | @equip.running | @text.primary | 绿实心 |
| 故障 | @equip.stopped | @alarm.p1 | @text.primary | 设备旁报警标记（红色菱形 + "1"） |
| 手动 | 保持当前 | @value.sp | @text.primary | 设备旁小字标记"M" |
| 停用 | @equip.disabled | @equip.disabled | @text.secondary | — |
| 数据无效 | 保持当前 | @quality.bad | @quality.bad | 数值显示"####" |

## 报警颜色

| 等级 | 颜色 | 说明 |
|---|---|---|
| alarm.p1 | #C81E2B | 紧急（红），配红色菱形标记 |
| alarm.p2 | #D96C00 | 高（橙），配橙色方形标记 |
| alarm.p3 | #B89600 | 中（深黄），配黄色三角标记 |
| alarm.p4 | #7C3AED | 提示 / 诊断（紫） |

## 字体

| 令牌 | 字体 | 字号 | 字重 | 用途 |
|---|---|---|---|---|
| font.title | Siemens Sans | 20 | Bold | 画面标题 |
| font.h2 | Siemens Sans | 16 | Bold | 区块标题、弹窗标题 |
| font.label | Siemens Sans | 13 | Regular | 设备名、标签 |
| font.value | Siemens Sans | 16 | Bold | 过程值 |
| font.value.large | Siemens Sans | 26 | Bold | 吞吐主数值 |
| font.unit | Siemens Sans | 11 | Regular | 单位 |
| font.small | Siemens Sans | 11 | Regular | 时间戳、次要说明 |
| font.button | Siemens Sans | 14 | Bold | 按钮文字（底部大按钮） |

## 尺寸与间距

| 令牌 | 数值 | 用途 |
|---|---|---|
| grid | 8 | 网格，位置和尺寸对齐到 8 的倍数（文字可到 4） |
| margin | 16 | 画面四周边距 |
| gap | 8 | 元素间距 |
| radius | 2 | 小圆角 |
| line.equip | 2 | 设备轮廓线宽 |
| line.pipe | 4 | 主输送连线线宽 |
| line.pipe.minor | 2 | 次要连线线宽 |
| button.h | 40 | 按钮高度 |
| button.w | 112 | 按钮标准宽度 |
| iofield.h | 28 | IO 域高度 |
| iofield.w | 88 | IO 域标准宽度 |
| button.shape | outline | 按钮形态：白底 + 深色描边，当前导航绿底白字 |
| card.header | outline | 卡片形态：纯描边卡片，无标题带，标题文字直接落卡 |
| nav.position | bottom | 导航位置：底部横向大按钮 |

## 画面骨架

| 画面类型 | 区域 | x | y | 宽 | 高 | 说明 |
|---|---|---|---|---|---|---|
| 公共 | header | 0 | 0 | 1280 | 56 | 标题栏：左项目名 / 中画面标题 / 右日期时间、用户 |
| 公共 | content | 0 | 56 | 1280 | 656 | 内容区：左俯视平面图 + 右吞吐统计 |
| 公共 | alarmbar | 0 | 712 | 1280 | 32 | 报警条：最新一条未确认报警 + 报警计数 |
| 公共 | nav | 0 | 744 | 1280 | 56 | 底部导航：描边大按钮，当前项绿底 |
| overview | floor | 16 | 72 | 864 | 624 | 俯视平面图区（输送网格 + 分拣 + 立库 + AGV） |
| overview | stats | 896 | 72 | 368 | 624 | 右侧订单吞吐、队列、格口满载表 |
| detail | popup | 400 | 160 | 480 | 432 | 设备详情弹窗（居中） |
| alarm | alarmview | 16 | 72 | 1248 | 568 | 报警控件 |
| alarm | toolbar | 16 | 648 | 1248 | 48 | 确认、筛选按钮 |
| trend | trendview | 16 | 72 | 1000 | 624 | 趋势控件 |
| trend | legend | 1032 | 72 | 232 | 624 | 曲线图例与当前值 |

## 组件

> 精确几何（每个子对象的位置、尺寸、点坐标、接口点）以 `design/hmi/components-industry.md` 为准；本表是概要。

| 组件 | 构成（Unified 对象） | 基准尺寸 | 标签 | 说明 |
|---|---|---|---|---|
| flow_cell | HmiRectangle（网格块）+ 内部滚筒线 + HmiPolygon（方向箭头）+ 格号 | 120x120 | 块内底部 | 俯视输送段；箭头指向物流方向 |
| sort_chute | HmiRectangle（分拣机身）+ 2 分隔线（3 格口）+ 状态灯 + 格口字母 | 120x144 | 下方居中 | 格口满时旁置报警标记 |
| rack_aisle | HmiRectangle（货架）+ 层板线 + 货物块 + 巷道线 | 96x216 | 下方居中 | 立库货架 + 巷道示意 |
| stacker_crane | HmiRectangle（立柱）+ HmiRectangle（载货台）+ 顶部驱动箱 | 64x216 | 下方居中 | 巷道堆垛机，载货台高度示意位置 |
| agv | HmiRectangle（车体，圆角）+ HmiCircle（激光头）+ HmiPolygon（方向箭头）+ 轮 | 112x72 | 上方居中 | 运行绿 / 停止空心 / 故障红边框 |
| value | HmiText 标签 + HmiIOField（只读，@value.pv）+ HmiText 单位 | 标签 96 + 数值 88 + 单位 48，高 28 | 左侧标签 | 数值右对齐 |
| button | HmiButton（白底描边） | 112x40 | 按钮文字 | 底部导航按钮 240x40，当前绿底 |
| kpi_card | HmiRectangle（描边）+ 标题 + 大数值 | 216x72 | 卡片内左上 | 吞吐 / 队列用 |
| alarm_marker | HmiPolygon（菱形）+ HmiText 等级数字 | 20x20 | — | 只在有报警时可见 |
| pipe | HmiLine / HmiPolyline | 线宽 line.pipe | — | 输送段之间的连接线 |

## 给 AI 的规则

- 这是物流俯视图风格：画面是仓库平面，不是工艺流程图。输送段画成带方向箭头的网格块，分拣机带格口，立库画出巷道与堆垛机位置，AGV 用车体符号。
- 左侧是平面图（入库 → 分拣 → 立库 → AGV → 出库按顺时针 / U 形排布），右侧是订单吞吐、队列、格口满载表。
- 卡片是纯描边、无标题带；按钮白底描边，当前导航绿底白字。
- 吞吐（单 / 小时）、队列单数、AGV 在线数必须出现在右侧统计区。
- 运行绿实心、停止空心；AGV 方向箭头必须指向行驶方向。
- 所有位置和尺寸对齐 8 像素网格。
