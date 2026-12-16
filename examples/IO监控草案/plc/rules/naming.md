# PLC 变量命名规范

> 这是你自己维护的规范文件，随时可以改，改完下次处理点表时生效。
> **给内核读的部分**：下面每个二级标题（`## 命名格式` 等）的名字不要改，表格保持"| 列 | 列 |"的格式；表格行可以随便增删改。
> **给 AI 读的部分**：最后的"补充说明"一节，想怎么写就怎么写。
> 目前的内容是调度方起草的示例，请按你的习惯修改。

## 命名格式

| 项 | 值 |
|---|---|
| 大小写风格 | PascalCase |
| 分隔符 | _ |
| 最大长度 | 32 |
| 编号位置 | 设备后 |
| 备用点命名 | Spare_{地址} |

<!-- 大小写风格可选：PascalCase / camelCase / UPPER_SNAKE / lower_snake
     编号位置可选：设备后（1#泵 → Pmp1）/ 保持原位
     示例：1#泵运行反馈（DI） → DI_Pmp1_Run_Fb -->

## 信号类型

| 信号 | 前缀 | 后缀 | 博途数据类型 | CODESYS 数据类型 |
|---|---|---|---|---|
| DI | DI_ |  | Bool | BOOL |
| DO | DO_ |  | Bool | BOOL |
| AI | AI_ |  | Int | INT |
| AO | AO_ |  | Int | INT |

## 缩写词典

| 中文 | 英文 | 缩写 | 类别 | 备注 |
|---|---|---|---|---|
| 电机 | Motor | Mtr | 设备 | |
| 泵 | Pump | Pmp | 设备 | |
| 阀/阀门 | Valve | Vlv | 设备 | |
| 风机 | Fan | Fan | 设备 | |
| 变频器 | Frequency Converter | Vfd | 设备 | |
| 输送机/输送线 | Conveyor | Conv | 设备 | |
| 气缸 | Cylinder | Cyl | 设备 | |
| 罐 | Tank | Tk | 设备 | |
| 按钮 | Push Button | Pb | 设备 | |
| 指示灯 | Lamp | Lamp | 设备 | |
| 光电 | Photoelectric Sensor | Pe | 设备 | |
| 接近开关 | Proximity Switch | Prox | 设备 | |
| 启动/起动 | Start | Start | 动作 | |
| 停止 | Stop | Stop | 动作 | |
| 复位 | Reset | Rst | 动作 | |
| 打开/开 | Open | Open | 动作 | |
| 关闭/关 | Close | Close | 动作 | |
| 运行 | Running | Run | 状态 | |
| 故障 | Fault | Flt | 状态 | |
| 报警 | Alarm | Alm | 状态 | |
| 反馈 | Feedback | Fb | 状态 | |
| 就绪 | Ready | Rdy | 状态 | |
| 开到位 | Open Limit | OpnLs | 状态 | |
| 关到位 | Close Limit | ClsLs | 状态 | |
| 急停 | Emergency Stop | EStop | 安全 | |
| 手动 | Manual | Man | 模式 | |
| 自动 | Automatic | Auto | 模式 | |
| 远程 | Remote | Rem | 模式 | |
| 就地 | Local | Loc | 模式 | |
| 液位 | Level | Lvl | 测量 | |
| 温度 | Temperature | Temp | 测量 | |
| 压力 | Pressure | Press | 测量 | |
| 流量 | Flow | Flow | 测量 | |
| 频率 | Frequency | Freq | 测量 | |
| 电流 | Current | Curr | 测量 | |
| 速度 | Speed | Spd | 测量 | |
| 给定/设定 | Setpoint | Sp | 测量 | |
| 高 | High | Hi | 限值 | |
| 低 | Low | Lo | 限值 | |
| 搅拌 | Mixer | Mix | 设备 |  |
| 冷却塔 | Cooling Tower | CoolT | 设备 |  |
| 循环 | Circulating | Circ | 设备 |  |
| 进料 | Feed | Feed | 设备 |  |
| 出料 | Discharge | Dsch | 设备 |  |
| 总管 | Header | Hdr | 设备 |  |
| 调节 | Regulating | Reg | 设备 |  |
| 开度 | Opening | Opn | 测量 |  |

## 整理规则

| 项 | 值 |
|---|---|
| 排序方式 | 信号类型, 地址 |
| 信号类型顺序 | DI, DO, AI, AO |
| 备用点关键字 | 备用, 预留, spare, reserve |

## 导出设置

| 项 | 值 |
|---|---|
| 博途变量表名 | IO_{signal} |
| CODESYS GVL 名 | GVL_IO |
| CODESYS 写 AT 地址 | 是 |

## 补充说明

<!-- 这一节写给 AI 看，内核不解析。可以写命名习惯、例外情况、客户特殊要求等，例如： -->

- 名称按"设备 + 编号 + 功能 / 状态"的顺序组织，例如"2#循环泵故障" → `DI_CircPmp2_Flt`。
- 描述里的柜号、端子号（如"1AP柜""X1:3"）不进入变量名。
- 翻译新词时优先使用词典里已有的缩写风格，缩写一般 2–5 个字母，首字母大写。
- 拿不准的词先列出来问我，不要自己定。
