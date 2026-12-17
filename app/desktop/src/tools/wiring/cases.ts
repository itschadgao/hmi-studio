// Common low-voltage wiring. The drawing and the connection table come from the same list, so they
// cannot disagree. Terminals follow the original manuals (folder in scripts/library-paths.json); page numbers are PDF pages.

/** p24 / n0: supply rails. sig: signal. pe: shield and earth. */
export type Net = 'p24' | 'n0' | 'sig' | 'pe'
/** [id, label, side, row]: pins are stacked from the top of the block on each side. */
export type Pin = [id: string, label: string, side: 'l' | 'r', row?: number]
export interface Device {
  id: string; x: number; y: number; title: string; sub?: string; pins: Pin[]; w?: number; h?: number
  /** coil: relay coil with its flyback diode, cathode on the named side. contact / resistor: inline parts. */
  art?: 'coil-l' | 'coil-r' | 'contact' | 'resistor'
}
export interface Wire {
  net: Net; from: string; to: string
  /** x of the vertical run; omitted when both pins share a height. */
  col?: number
  note: string
  /** Direction of the current while the signal is on. */
  flow?: 'to' | 'from'
}
export interface Terminator { x: number; y1: number; y2: number; label: string }
export interface Variant {
  key: string; name: string; lead: string; height: number
  devices: Device[]; wires: Wire[]; shield?: { x: number; y1: number; y2: number }; terminators?: Terminator[]
  tips: string[]; sources: string[]
}
export interface WiringCase { key: string; group: string; title: string; hint: string; variants: Variant[]; mistakes: string[] }

export const pitch = 34
const head = 63
export const widthOf = (d: Device) => d.w ?? 160
export const rowOf = (d: Device, pin: Pin) => pin[3] ?? d.pins.filter(p => p[2] === pin[2]).indexOf(pin)
export const heightOf = (d: Device) => d.art === 'resistor' ? 22 : d.h ?? head + pitch * Math.max(...d.pins.map(p => rowOf(d, p))) + 21

/** Resolves "device.pin"; "shield" is the lower end of the cable shield. */
export function locate(v: Variant, ref: string): { x: number; y: number; side: 'l' | 'r' | 'b'; label: string } {
  if (ref === 'shield' && v.shield) return { x: v.shield.x, y: v.shield.y2, side: 'b', label: '电缆屏蔽层' }
  const [id, pinId] = ref.split('.')
  const d = v.devices.find(item => item.id === id), pin = d?.pins.find(p => p[0] === pinId)
  if (!d || !pin) throw new Error('Unknown terminal ' + ref)
  return {
    x: d.x + (pin[2] === 'r' ? widthOf(d) : 0), side: pin[2], label: (d.title + ' ' + pin[1]).trim().replace(/ {2,}/g, ' '),
    y: d.y + (d.art === 'resistor' ? 11 : head + pitch * rowOf(d, pin)),
  }
}

/** Corner points of a wire: straight, or horizontal – vertical – horizontal. */
export function route(v: Variant, wire: Wire): [number, number][] {
  const a = locate(v, wire.from), b = locate(v, wire.to)
  if (a.side === 'b') return [[a.x, a.y], [a.x, b.y], [b.x, b.y]]
  if (wire.col === undefined) return [[a.x, a.y], [b.x, b.y]]
  return [[a.x, a.y], [wire.col, a.y], [wire.col, b.y], [b.x, b.y]]
}

const supply = (y: number, id = 'ps', title = 'DC 24V 电源'): Device =>
  ({ id, x: 16, y, title, pins: [['p', '+24V', 'r'], ['n', '0V', 'r']] })

const ts = 'TS600 系列智能型 PLC 产品手册 V1.4，PDF 第 15 页'
const da180 = (page: string) => 'DA180 系列伺服驱动器说明书 V1.2，PDF 第 ' + page + ' 页'
const da200 = (page: string) => 'DA200A-F PN 通讯技术手册 V1.4，PDF 第 ' + page + ' 页'
const da200a = (page: string) => 'DA200A 系列交流伺服系统样本 V2.1，PDF 第 ' + page + ' 页'
const gd350 = (page: string) => 'GD350 用户手册 V2.1，PDF 第 ' + page + ' 页'

// ---------- Digital inputs ----------

const tsInput: Device = { id: 'in', x: 544, y: 100, title: 'TS635 输入', sub: '1600D 端子', pins: [['x', 'X0', 'l'], ['c', 'SS0  公共端', 'l']] }
const servoInput: Device = { id: 'in', x: 544, y: 100, title: 'DA200A / DA180', sub: 'CN1 开关量输入', pins: [['x', '16  DI1', 'l'], ['c', '2  COM+', 'l']] }

function sensorInput(type: 'PNP' | 'NPN', target: 'plc' | 'servo'): Variant {
  const pnp = type === 'PNP', plc = target === 'plc'
  return {
    key: target, name: plc ? '接 TS635 PLC' : '接 DA200A / DA180 伺服', height: 322,
    lead: pnp ? '传感器动作时输出 +24V，公共端接 0V。' : '传感器动作时输出 0V，公共端接 +24V。',
    devices: [supply(16), {
      id: 's', x: 16, y: 150, title: type + ' 三线传感器', sub: '接近开关、光电开关',
      pins: [['br', '棕  电源 +', 'r'], ['bk', '黑  输出', 'r'], ['bl', '蓝  电源 −', 'r']],
    }, plc ? tsInput : servoInput],
    wires: [
      { net: 'p24', from: 'ps.p', to: 's.br', col: 210, note: '传感器供电' },
      { net: 'n0', from: 'ps.n', to: 's.bl', col: 236, note: '传感器供电' },
      { net: 'sig', from: 's.bk', to: 'in.x', col: 380, note: pnp ? '动作时为 +24V' : '动作时为 0V', flow: pnp ? 'to' : 'from' },
      { net: pnp ? 'n0' : 'p24', from: pnp ? 'ps.n' : 'ps.p', to: 'in.c', col: 470, note: pnp ? 'PNP 接法，公共端接 0V' : 'NPN 接法，公共端接 +24V' },
    ],
    tips: [
      pnp ? '电流从传感器流进输入点，再从公共端回到 0V。' : '电流从输入点流出，经传感器回到 0V。',
      '各厂家的“源型 / 漏型”叫法不一致，请按电流方向和公共端电压核对，不要只看名称。',
      plc ? '手册图中 SS0 和 SS1 接在一起。用到 X10–X17 时，SS1 也要接同一侧。'
        : pnp ? '端子名叫 COM+，但 PNP 接法时它接 0V。手册称这种接法为“高有效”。' : '手册称这种接法为“低有效”。',
      ...(plc ? [] : ['输入电源范围为 DC 12–24V。NPN 和 PNP 不能在同一组输入里混用。']),
    ],
    sources: plc ? [ts + ' · 接线图 1600D'] : [da200('12') + ' · 自备电源接法', da180('52') + ' · 4.5.1'],
  }
}

function contactInput(common: 'n' | 'p'): Variant {
  const low = common === 'n'
  return {
    key: low ? 'high' : 'low', name: low ? '公共端接 0V' : '公共端接 +24V', height: 290,
    lead: low ? '与 PNP 传感器同一组输入时用这种接法。' : '与 NPN 传感器同一组输入时用这种接法。',
    devices: [supply(16), { id: 's', x: 16, y: 150, title: '按钮 / 限位开关', sub: '无源触点', pins: [['a', '触点 1', 'r'], ['b', '触点 2', 'r']] }, tsInput],
    wires: [
      { net: low ? 'p24' : 'n0', from: low ? 'ps.p' : 'ps.n', to: 's.a', col: 210, note: low ? '触点一端接 +24V' : '触点一端接 0V' },
      { net: 'sig', from: 's.b', to: 'in.x', col: 380, note: '闭合时输入接通', flow: low ? 'to' : 'from' },
      { net: low ? 'n0' : 'p24', from: low ? 'ps.n' : 'ps.p', to: 'in.c', col: 470, note: low ? '公共端接 0V' : '公共端接 +24V' },
    ],
    tips: [
      '无源触点没有极性，两种接法都能用，跟随同组传感器的类型选择。',
      low ? '两线制传感器：正极线（常为棕色）接 +24V，另一根接 X0。' : '两线制传感器：正极线（常为棕色）接 X0，另一根接 0V。',
      '两线制传感器断开时仍有漏电流。输入灯常亮或微亮时，核对漏电流和输入的关断电流。',
    ],
    sources: [ts + ' · 接线图 1600D'],
  }
}

// ---------- Digital outputs ----------

function relayOutput(kind: 'npn' | 'pnp' | 'servo'): Variant {
  const pnp = kind === 'pnp', servo = kind === 'servo'
  const out: Device = servo
    ? { id: 'out', x: 544, y: 16, title: 'DA200A / DA180', sub: 'CN1 开关量输出', pins: [['y', '14  DO1+', 'l'], ['c', '5  DO1−', 'l', 2]] }
    : {
        id: 'out', x: 544, y: 16, title: pnp ? 'TS633P / TS634P' : 'TS635 输出', sub: pnp ? '0016DP · PNP 晶体管' : '0016DN · NPN 晶体管',
        pins: [['y', 'Y0', 'l'], ['c', 'COM0', 'l', 2]],
      }
  return {
    key: kind, name: servo ? '伺服 DO 输出' : pnp ? 'PNP 输出（TS633P 等）' : 'NPN 输出（TS635）', height: 184,
    lead: pnp ? '输出点送出 +24V，负载另一端接 0V。' : '输出点接通到 0V，负载另一端接 +24V。',
    devices: [supply(16), {
      id: 'k', x: 290, y: 16, w: 140, h: 112, title: '中间继电器线圈', art: pnp ? 'coil-r' : 'coil-l',
      pins: pnp ? [['b', 'A2', 'l'], ['a', 'A1', 'r']] : [['a', 'A1', 'l'], ['b', 'A2', 'r']],
    }, out],
    wires: pnp ? [
      { net: 'sig', from: 'out.y', to: 'k.a', note: '动作时为 +24V', flow: 'to' },
      { net: 'n0', from: 'ps.n', to: 'k.b', col: 250, note: '线圈负端' },
      { net: 'p24', from: 'ps.p', to: 'out.c', col: 215, note: 'PNP 输出的公共端接 +24V' },
    ] : [
      { net: 'p24', from: 'ps.p', to: 'k.a', note: '线圈正端' },
      { net: 'sig', from: 'k.b', to: 'out.y', note: '动作时接通到 0V', flow: 'to' },
      { net: 'n0', from: 'ps.n', to: 'out.c', col: 230, note: servo ? '输出负端接 0V' : 'NPN 输出的公共端接 0V' },
    ],
    tips: [
      pnp ? '线圈两端必须并联续流二极管，带色环的阴极接 A1，也就是 Y0 一侧。装反会短路，烧坏输出点。'
        : '线圈两端必须并联续流二极管，带色环的阴极接 A1，也就是 +24V 一侧。装反会短路，烧坏输出点。',
      ...(servo ? ['每个输出最大 30V、50mA。电流更大的负载用继电器转接。', '接光耦输入时必须串联限流电阻。', 'DA200A 自带的 24V（40 脚和 1 脚）容量很小：标准型 50mA，PN 型 100mA。带继电器请另接电源。']
        : ['负载电流不能超过输出点和公共端的额定值。电磁阀、接触器等较大的负载用继电器转接。', '手册图中 COM0 和 COM1 接在一起。用到 Y10–Y17 时，COM1 也要接。']),
    ],
    sources: servo ? [da200('13–14') + ' · 开关量输出', da180('55') + ' · 4.5.4', da200a('34') + ' · 内部电源容量'] : [ts + ' · 接线图 ' + (pnp ? '0016DP' : '0016DN')],
  }
}

// ---------- Pulse and encoder ----------

const differential: Variant = {
  key: 'diff', name: '差分脉冲 + 方向', height: 254, lead: '两根线一对，接收端看两线的电压差。抗干扰好，优先选用。',
  devices: [
    { id: 'c', x: 16, y: 16, title: '运动控制器', sub: '5V 差分（线驱动）输出', pins: [['pp', 'PULSE+', 'r'], ['pn', 'PULSE−', 'r'], ['sp', 'SIGN+', 'r'], ['sn', 'SIGN−', 'r']] },
    { id: 'd', x: 544, y: 16, title: 'DA200A / DA180', sub: 'CN1 脉冲输入', pins: [['pp', '23  PULS+', 'l'], ['pn', '24  PULS−', 'l'], ['sp', '32  SIGN+', 'l'], ['sn', '33  SIGN−', 'l'], ['fg', 'FG  外壳', 'l']] },
  ],
  shield: { x: 360, y1: 60, y2: 198 },
  wires: [
    { net: 'sig', from: 'c.pp', to: 'd.pp', note: '脉冲对，双绞' },
    { net: 'sig', from: 'c.pn', to: 'd.pn', note: '脉冲对，双绞' },
    { net: 'sig', from: 'c.sp', to: 'd.sp', note: '方向对，双绞' },
    { net: 'sig', from: 'c.sn', to: 'd.sn', note: '方向对，双绞' },
    { net: 'pe', from: 'shield', to: 'd.fg', note: '屏蔽层接驱动器外壳' },
  ],
  tips: [
    '信号电压 ±5V，最高 4MHz。线长最好小于 3m。',
    'PULS+ 和 PULS− 用同一对双绞线，SIGN+ 和 SIGN− 用另一对，不要交叉配对。',
    '脉冲形式（脉冲 + 方向、正反脉冲、AB 相）两边要设成一致。电机方向反了，优先改方向参数。',
    'DA200A 只有脉冲型（-E）和 CANopen 型（-C）有这些端子。EtherCAT（-N）和 PROFINET（-F）型不能这样接。',
  ],
  sources: [da180('51–52') + ' · 4.4.5、4.5.2 接法 1', da200a('32、34') + ' · CN1 与位置模式配线图'],
}

function openCollector(kind: 'npn' | 'pnp' | 'res'): Variant {
  const pnp = kind === 'pnp', res = kind === 'res'
  const devices: Device[] = [
    {
      id: 'c', x: 16, y: 16, title: pnp ? 'TS633P / TS634P' : 'TS635 输出', sub: pnp ? 'PNP 晶体管输出' : 'NPN 晶体管输出',
      pins: [['y0', 'Y0  脉冲', 'r'], ['y1', 'Y1  方向', 'r'], ['com', 'COM0', 'r']],
    },
    supply(190),
    {
      id: 'd', x: 544, y: 16, title: 'DA200A / DA180', sub: 'CN1 脉冲输入',
      pins: [['pp', res ? '23  PULS+' : '38  OCP', 'l'], ['pn', '24  PULS−', 'l'], ['sp', res ? '32  SIGN+' : '31  OCS', 'l'], ['sn', '33  SIGN−', 'l'], ['fg', 'FG  外壳', 'l']],
    },
  ]
  if (res) devices.push(
    { id: 'r1', x: 336, y: 102, w: 54, title: '限流电阻 R1', art: 'resistor', pins: [['a', '', 'l'], ['b', '', 'r']] },
    { id: 'r2', x: 336, y: 170, w: 54, title: '限流电阻 R2', art: 'resistor', pins: [['a', '', 'l'], ['b', '', 'r']] },
  )
  const shieldWire: Wire = { net: 'pe', from: 'shield', to: 'd.fg', note: '屏蔽层接驱动器外壳' }
  const sink: Wire[] = [
    { net: 'p24', from: 'ps.p', to: 'd.pp', col: 310, note: res ? '脉冲输入正端' : '驱动器内部已有限流电阻' },
    { net: 'p24', from: 'd.pp', to: 'd.sp', col: 515, note: '两个正端并接' },
    { net: 'n0', from: 'ps.n', to: 'c.com', col: 200, note: 'NPN 公共端接 0V' },
  ]
  const wires: Wire[] = pnp ? [
    { net: 'sig', from: 'c.y0', to: 'd.pp', note: '脉冲', flow: 'to' },
    { net: 'sig', from: 'c.y1', to: 'd.sp', col: 260, note: '方向', flow: 'to' },
    { net: 'p24', from: 'ps.p', to: 'c.com', col: 200, note: 'PNP 公共端接 +24V' },
    { net: 'n0', from: 'ps.n', to: 'd.pn', col: 340, note: '脉冲输入负端' },
    { net: 'n0', from: 'd.pn', to: 'd.sn', col: 515, note: '两个负端并接' },
  ] : res ? [
    { net: 'sig', from: 'c.y0', to: 'r1.a', col: 260, note: '脉冲', flow: 'from' },
    { net: 'sig', from: 'r1.b', to: 'd.pn', note: 'R1：24V 用 2kΩ，12V 用 1kΩ', flow: 'from' },
    { net: 'sig', from: 'c.y1', to: 'r2.a', col: 226, note: '方向', flow: 'from' },
    { net: 'sig', from: 'r2.b', to: 'd.sn', note: 'R2：与 R1 相同', flow: 'from' },
    ...sink,
  ] : [
    { net: 'sig', from: 'c.y0', to: 'd.pn', col: 260, note: '脉冲', flow: 'from' },
    { net: 'sig', from: 'c.y1', to: 'd.sn', col: 226, note: '方向', flow: 'from' },
    ...sink,
  ]
  return {
    key: kind, name: pnp ? 'PNP，24V 直接接' : res ? 'NPN，外接限流电阻' : 'NPN，24V 直接接', height: 326,
    lead: res ? '驱动器没有 OCP / OCS 端子，或使用 12V 电源时用这种接法。' : pnp ? 'PNP 输出接到 OCP、OCS，负端并接 0V。' : 'OCP、OCS 接 +24V，NPN 输出接到负端。',
    devices, shield: { x: res ? 450 : 420, y1: 60, y2: 198 }, wires: [...wires, shieldWire],
    tips: [
      ...(res ? ['24V 用 2kΩ、1/3W，12V 用 1kΩ、1/4W，每路各一只，使电流约为 10mA。', 'PNP 输出时，电阻改串在 Y0 到 PULS+、Y1 到 SIGN+ 之间，PULS− 和 SIGN− 接 0V。']
        : [pnp ? 'OCP 和 OCS 可以直接接收 24V 信号，不需要外接电阻。不要把 Y0、Y1 直接接到 PULS+ 或 SIGN+。'
          : '24V 接到 OCP 和 OCS，不需要外接电阻。没有串电阻时，不要把 24V 接到 PULS+ 或 SIGN+。']),
      '最高 200kHz，线长最好小于 3m，使用屏蔽双绞线。频率更高或距离更长时改用差分。',
      'Y0、Y1 只是示例。哪个点发脉冲、哪个点给方向，以 PLC 轴组态为准。',
      'DA200A 只有脉冲型（-E）和 CANopen 型（-C）有这些端子。EtherCAT（-N）和 PROFINET（-F）型不能这样接。',
    ],
    sources: [da180(res ? '53–54' : '53') + ' · 4.5.2 接法 ' + (res ? '3' : '2'), ts + ' · 输出类型与公共端', da200a('32、34') + ' · CN1 与位置模式配线图'],
  }
}

const stacked = (side: 'l' | 'r', names: string[]): Pin[] => names.map((name, i) => ['p' + i, name, side])
const encoder: Variant = {
  key: 'abz', name: 'A / B / Z 差分', height: 322, lead: '伺服分频输出接到高速计数模块，差分编码器接法相同。',
  devices: [
    { id: 'd', x: 16, y: 16, title: 'DA200A / DA180', sub: 'CN1 分频输出', pins: stacked('r', ['44  OA+', '43  OA−', '41  OB+', '42  OB−', '28  OZ+', '27  OZ−', '6  GND']) },
    { id: 'm', x: 544, y: 16, title: '高速计数模块', sub: '5V 差分输入', pins: stacked('l', ['A+', 'A−', 'B+', 'B−', 'Z+', 'Z−', 'GND']) },
  ],
  shield: { x: 340, y1: 60, y2: 300 },
  terminators: [79, 147, 215].map(y => ({ x: 488, y1: y, y2: y + pitch, label: '220Ω' })),
  wires: ['A 相', 'A 相', 'B 相', 'B 相', 'Z 相', 'Z 相', ''].map((phase, i): Wire => ({
    net: phase ? 'sig' : 'n0', from: 'd.p' + i, to: 'm.p' + i, note: phase ? phase + '，双绞' : '两侧信号地相连',
  })),
  tips: [
    '每一对在接收端并联约 220Ω 终端电阻。计数模块内部已有终端时不要重复加。',
    '这些输出没有隔离，信号地必须相连，并避免与动力线同槽。',
    '计数模块要选 5V 差分型，例如 FL6121。24V 单端模块（FL6112）不能直接接。',
    '屏蔽层按接收设备的手册接地。计数方向反了，对调 A 相和 B 相，或改计数方向参数。',
  ],
  sources: [da180('51、56') + ' · 4.4.7、4.5.5', da200('10') + ' · 表 1-3', 'TS600 系列智能型 PLC 产品手册 V1.4，PDF 第 19 页 · 计数模块'],
}

// ---------- Analog ----------

const analogIn: Device = { id: 'ai', x: 544, y: 100, title: 'GD350 变频器', sub: '模拟量输入', pins: [['v', '+10V', 'l'], ['i', 'AI1', 'l'], ['g', 'GND', 'l'], ['pe', 'PE', 'l']] }
const shieldToPe: Wire = { net: 'pe', from: 'shield', to: 'ai.pe', note: '屏蔽层接 PE' }

const potentiometer: Variant = {
  key: 'pot', name: '电位器调速', height: 220, lead: '用变频器自带的 +10V 供电，滑动端接 AI1。',
  devices: [{ id: 't', x: 16, y: 16, title: '电位器', sub: '三个端子', pins: [['a', '固定端 1', 'r'], ['s', '滑动端', 'r'], ['b', '固定端 2', 'r']] }, { ...analogIn, y: 16 }],
  shield: { x: 450, y1: 60, y2: 164 },
  wires: [
    { net: 'p24', from: 't.a', to: 'ai.v', note: '+10V，由变频器提供' },
    { net: 'sig', from: 't.s', to: 'ai.i', note: '0–10V 给定', flow: 'to' },
    { net: 'n0', from: 't.b', to: 'ai.g', note: '参考地' },
    shieldToPe,
  ],
  tips: ['滑动端只能接 AI1。接到 +10V 或 GND 会在调节时短路 10V，长时间会烧坏控制板。', 'AI1 要设成电压输入（P05.50）。', '旋转方向反了，对调两个固定端，滑动端不动。'],
  sources: [gd350('41–42') + ' · 图 4-6、4.4.2'],
}

function transmitter(kind: '2w' | '3w' | '4w'): Variant {
  const pins: Pin[] = kind === '2w' ? [['p', '+', 'r'], ['s', '−', 'r']]
    : kind === '3w' ? [['p', '电源 +', 'r'], ['s', '信号输出', 'r'], ['n', '电源 −', 'r']]
      : [['p', '电源 +', 'r'], ['n', '电源 −', 'r'], ['s', '信号 +', 'r'], ['g', '信号 −', 'r']]
  const label = { '2w': '两线制', '3w': '三线制', '4w': '四线制' }[kind]
  const wires: Wire[] = [{ net: 'p24', from: 'ps.p', to: 't.p', col: 210, note: '变送器供电' }]
  if (kind !== '2w') wires.push({ net: 'n0', from: 'ps.n', to: 't.n', col: 236, note: '变送器供电' })
  wires.push({ net: 'sig', from: 't.s', to: 'ai.i', col: 380, note: kind === '2w' ? '4–20mA 信号' : '电流或电压信号', flow: 'to' })
  wires.push(kind === '4w' ? { net: 'n0', from: 't.g', to: 'ai.g', col: 410, note: '信号负端' }
    : { net: 'n0', from: 'ps.n', to: 'ai.g', col: 330, note: '公共 0V，必须相连' })
  return {
    key: kind, name: kind === '2w' ? '两线制 4–20mA' : label, height: kind === '4w' ? 372 : kind === '3w' ? 340 : 306,
    lead: { '2w': '变送器串在回路里，两根线同时供电和传信号。', '3w': '供电和信号共用 0V，可以是电流或电压信号。', '4w': '供电和信号分开，信号自带正负两根线。' }[kind],
    devices: [supply(16), { id: 't', x: 16, y: 170, title: label + '变送器', sub: '压力、液位、流量等', pins }, analogIn],
    shield: { x: 450, y1: 178, y2: 248 }, wires: [...wires, shieldToPe],
    tips: [
      'AI1 可接 0–10V 或 0–20mA，用 P05.50 选择，必须和变送器一致。4–20mA 还要设置下限，使 4mA 对应 0%。',
      {
        '2w': '24V 减去 AI1 的压降（250Ω 在 20mA 时为 5V）和线路压降后，仍要大于变送器的最低工作电压。',
        '3w': '0V 在变送器和变频器之间必须相连，否则读数漂移或没有信号。',
        '4w': '四线制自己输出信号，不要再把 24V 串进信号回路。',
      }[kind],
      '接 PLC 时，同样把信号接通道正端，公共端接通道负端。端子名查对应模块手册。',
    ],
    sources: [gd350('41–42') + ' · 图 4-6、4.4.2', '变送器一侧为通用接法，以变送器说明书为准'],
  }
}

// ---------- Inverter inputs, RS485, brake ----------

function inverterInput(type: 'NPN' | 'PNP', own: boolean): Variant {
  const npn = type === 'NPN'
  const power: Wire[] = own ? npn ? [
    { net: 'n0', from: 's.b', to: 'v.c', note: '触点公共端接 COM' },
    { net: 'p24', from: 'v.p', to: 'v.w', col: 512, note: 'U 型短接片' },
  ] : [
    { net: 'p24', from: 's.b', to: 'v.p', col: 400, note: '触点公共端接 +24V' },
    { net: 'n0', from: 'v.c', to: 'v.w', col: 512, note: 'U 型短接片' },
  ] : [
    { net: npn ? 'n0' : 'p24', from: 's.b', to: npn ? 'ps.n' : 'ps.p', col: 210, note: '触点公共端' },
    { net: npn ? 'p24' : 'n0', from: npn ? 'ps.p' : 'ps.n', to: 'v.w', col: 400, note: '输入公共端' },
  ]
  return {
    key: type + (own ? '-in' : '-ext'), name: type + (own ? ' · 内部电源' : ' · 外部电源'), height: own ? 218 : 324,
    lead: own ? npn ? '出厂默认。短接片连接 +24V 和 PW，触点闭合时 S1 接到 COM。' : '短接片改到 COM 和 PW，触点闭合时 S1 接到 +24V。'
      : npn ? '拆掉 PW 上的短接片，外部电源正极接 PW。' : '拆掉 PW 上的短接片，外部电源负极接 PW。',
    devices: [
      { id: 's', x: 16, y: 16, title: '启动触点', sub: '按钮、继电器或 ' + type + ' 输出', pins: [['a', '触点 1', 'r'], ['b', '触点 2', 'r']] },
      ...(own ? [] : [supply(190, 'ps', '外部 DC 24V')]),
      { id: 'v', x: 544, y: 16, title: 'GD350 变频器', sub: '开关量输入', pins: [['s', 'S1', 'l'], ['c', 'COM', 'l'], ['w', 'PW', 'l'], ['p', '+24V', 'l']] },
    ],
    wires: [{ net: 'sig', from: 's.a', to: 'v.s', note: '启动信号', flow: npn ? 'from' : 'to' }, ...power],
    tips: [
      '先断电再改短接片。PW 同一时间只能接一处：+24V、COM 或外部电源。',
      'S1–S4 接受 12–30V，NPN 和 PNP 都支持。端子功能用参数设定。',
      ...(own ? ['内部 +24V 最大输出 200mA。'] : []),
      ...(own && npn ? ['多台变频器的 S 端子不能直接并接，需要按手册图 4-11 加二极管。'] : []),
    ],
    sources: [gd350('43–44') + ' · 图 ' + (npn ? '4-10' : '4-12')],
  }
}

const rs485: Variant = {
  key: '485', name: '总线两端', height: 220, lead: '所有设备手拉手串成一条线，只在最两端接终端电阻。',
  devices: [
    { id: 'm', x: 16, y: 16, title: 'TS600 PLC', sub: '主站 · COM1', pins: [['a', 'A1（485+）', 'r'], ['b', 'B1（485−）', 'r'], ['g', 'GND', 'r'], ['pe', 'PE', 'r']] },
    { id: 's', x: 544, y: 16, title: '末端从站', sub: '例：GD350 变频器', pins: [['a', '485+', 'l'], ['b', '485−', 'l'], ['g', '参考地（如有）', 'l'], ['pe', 'PE', 'l']] },
  ],
  shield: { x: 360, y1: 60, y2: 166 },
  terminators: [{ x: 226, y1: 79, y2: 113, label: '120Ω' }, { x: 488, y1: 79, y2: 113, label: '120Ω' }],
  wires: [
    { net: 'sig', from: 'm.a', to: 's.a', note: '正接正，与 485− 双绞' },
    { net: 'sig', from: 'm.b', to: 's.b', note: '负接负，与 485+ 双绞' },
    { net: 'n0', from: 'm.g', to: 's.g', note: '参考地相连' },
    { net: 'pe', from: 'm.pe', to: 's.pe', note: '屏蔽层、保护地' },
  ],
  tips: [
    'TS600 的终端电阻用拨码开关接入，GD350 用 SW3 接入。中间的设备都要断开。',
    '各厂家的 A、B 标法可能相反，请以 + / − 为准。完全没有通讯时，可以先对调两根线试。',
    '中间从站直接从总线上过，支线小于 3m。TS600 一条总线最多接 31 个节点。',
    '波特率、数据位、校验和停止位要一致，每台设备的站号不能重复。',
  ],
  sources: ['TS600 编程与应用手册 V1.4，PDF 第 59 页 · 6.4', gd350('43') + ' · 485 端子'],
}

const brakeDirect: Variant = {
  key: 'cn8', name: 'DA200A，CN8 直接接', height: 184, lead: '驱动器内置抱闸功率输出，不需要外接继电器。',
  devices: [
    supply(16, 'pb', '抱闸专用 DC 24V'),
    { id: 'd', x: 280, y: 16, w: 170, title: 'DA200A 高配版', sub: 'CN8 电机抱闸端口', pins: [['p', '1  24V_BK', 'l'], ['n', '2  COM', 'l'], ['bp', '3  BK+', 'r'], ['bn', '4  BK−', 'r']] },
    { id: 'm', x: 544, y: 16, title: '电机抱闸线圈', sub: '电机动力线内', pins: [['a', 'BK+', 'l'], ['b', 'BK−', 'l']] },
  ],
  wires: [
    { net: 'p24', from: 'pb.p', to: 'd.p', note: '抱闸外接 24V 电源' },
    { net: 'n0', from: 'pb.n', to: 'd.n', note: '抱闸外接 24V 地' },
    { net: 'sig', from: 'd.bp', to: 'm.a', note: '得电松闸', flow: 'to' },
    { net: 'sig', from: 'd.bn', to: 'm.b', note: '抱闸回路返回', flow: 'from' },
  ],
  tips: [
    '先核对铭牌型号。只有带抱闸功率输出的高配版才有 CN8 输出，标准版要用继电器接法。',
    'CN8 的 24V 必须由外部供给，驱动器自带的 24V 带不动抱闸。',
    '样本没有给出 CN8 的最大电流。电机抱闸电流较大时，先向厂家确认。',
    '电机侧端子：40、60、80 机座为 X2.A（BK+）、X2.B（BK−），100、130、180 机座为 X2.1、X2.2。',
    '抱闸只用来保持静止，不能用来正常停车。',
  ],
  sources: [da200a('13、25、32') + ' · 功能选项、动力电缆、CN8 端口', da180('56') + ' · 抱闸使用要求'],
}

const brake: Variant = {
  key: 'brake', name: 'DA180，经继电器', height: 346, lead: '驱动器只控制中间继电器，由继电器触点接通抱闸线圈。',
  devices: [
    supply(16, 'ps', '控制用 DC 24V'),
    { id: 'k', x: 290, y: 16, w: 140, h: 112, title: '继电器 RY 线圈', art: 'coil-l', pins: [['a', 'A1', 'l'], ['b', 'A2', 'r']] },
    { id: 'd', x: 544, y: 16, title: 'DA180 伺服', sub: 'CN1 抱闸输出', pins: [['p', '9  BRK+', 'l'], ['n', '26  BRK−', 'l', 2]] },
    supply(212, 'pb', '抱闸专用 DC 24V'),
    { id: 'c', x: 222, y: 212, w: 124, title: 'RY 常开触点', art: 'contact', pins: [['a', '', 'l'], ['b', '', 'r']] },
    { id: 'e', x: 380, y: 212, w: 124, title: '急停触点', art: 'contact', pins: [['a', '', 'l'], ['b', '', 'r']] },
    { id: 'm', x: 544, y: 212, title: '电机抱闸线圈', sub: '并联浪涌吸收器', pins: [['a', '线圈 1', 'l'], ['b', '线圈 2', 'l']] },
  ],
  wires: [
    { net: 'p24', from: 'ps.p', to: 'k.a', note: '继电器线圈正端' },
    { net: 'sig', from: 'k.b', to: 'd.p', note: '松闸时接通', flow: 'to' },
    { net: 'n0', from: 'ps.n', to: 'd.n', col: 230, note: '输出负端接 0V' },
    { net: 'p24', from: 'pb.p', to: 'c.a', note: '抱闸回路电源' },
    { net: 'p24', from: 'c.b', to: 'e.a', note: '两个触点串联' },
    { net: 'p24', from: 'e.b', to: 'm.a', note: '得电松闸', flow: 'to' },
    { net: 'n0', from: 'pb.n', to: 'm.b', note: '抱闸回路返回' },
  ],
  tips: [
    '抱闸必须用单独的 24V 电源，不能和控制信号、继电器线圈共用。',
    '继电器线圈并联续流二极管，阴极朝 +24V。抱闸线圈两端装浪涌吸收器，手册图中还有 5A 保险丝，按原图安装。',
    '抱闸只用来保持静止，不能用来正常停车。垂直轴还要另装外部制动装置。',
    'DA200A 标准版同样用继电器接法：把一路 DO 设为抱闸解除（BRK），代替图中的 BRK+ 和 BRK−。',
  ],
  sources: [da180('56') + ' · 4.5.6', da200('11') + ' · 表 1-4'],
}

export const wiringCases: WiringCase[] = [
  { key: 'pnp', group: '开关量', title: 'PNP 传感器', hint: '公共端接 0V', variants: [sensorInput('PNP', 'plc'), sensorInput('PNP', 'servo')],
    mistakes: ['公共端误接 +24V：传感器灯亮，输入点没有反应。', '棕、蓝接反：传感器不工作，可能损坏。'] },
  { key: 'npn', group: '开关量', title: 'NPN 传感器', hint: '公共端接 +24V', variants: [sensorInput('NPN', 'plc'), sensorInput('NPN', 'servo')],
    mistakes: ['公共端误接 0V：传感器灯亮，输入点没有反应。', '同一公共端下混接 PNP 和 NPN：总有一种不动作。'] },
  { key: 'contact', group: '开关量', title: '按钮与限位', hint: '无源触点、两线制', variants: [contactInput('n'), contactInput('p')],
    mistakes: ['把 24V 和 0V 分别接到触点两端：闭合时电源短路。'] },
  { key: 'relay', group: '开关量', title: '输出带继电器', hint: 'NPN、PNP、伺服 DO', variants: [relayOutput('npn'), relayOutput('pnp'), relayOutput('servo')],
    mistakes: ['续流二极管装反：输出一动作就短路。', '没有装二极管：断开时的高压会逐渐损坏输出点。'] },
  { key: 'diff', group: '脉冲与编码器', title: '差分脉冲', hint: '最高 4MHz', variants: [differential],
    mistakes: ['一对线只接一根：不动，或时好时坏、丢脉冲。', '24V 集电极开路输出直接接差分端子：会损坏驱动器。'] },
  { key: 'oc', group: '脉冲与编码器', title: '集电极开路脉冲', hint: 'NPN、PNP，24V', variants: [openCollector('npn'), openCollector('pnp'), openCollector('res')],
    mistakes: ['24V 接到 PULS+ 又没有串电阻：烧坏输入光耦。', '线太长或频率太高：低速正常，高速丢脉冲。'] },
  { key: 'encoder', group: '脉冲与编码器', title: '编码器 A/B/Z', hint: '差分接高速计数', variants: [encoder],
    mistakes: ['信号地没有连：计数时有时无。', '没有终端电阻：高速时计数偏多或偏少。'] },
  { key: 'analog', group: '模拟量', title: '变送器与电位器', hint: '4–20mA、0–10V', variants: [transmitter('2w'), transmitter('3w'), transmitter('4w'), potentiometer],
    mistakes: ['输入类型设错：电流信号按电压读，数值明显不对。', '两线制漏接 0V 到 GND：没有回路，读数为零。'] },
  { key: 'inverter', group: '变频器与通讯', title: '变频器启停', hint: '短接片与 NPN/PNP', variants: [inverterInput('NPN', true), inverterInput('PNP', true), inverterInput('NPN', false), inverterInput('PNP', false)],
    mistakes: ['用外部电源却没拆短接片：内外电源并在一起。', '只改接线没改短接片：端子没有反应。'] },
  { key: 'rs485', group: '变频器与通讯', title: 'RS485 通讯', hint: '手拉手与终端电阻', variants: [rs485],
    mistakes: ['星形接线或支线太长：偶尔掉站。', '每台都接了终端电阻：信号被拉低，通讯不稳。'] },
  { key: 'brake', group: '伺服抱闸', title: '电机抱闸', hint: 'CN8 直接接、经继电器', variants: [brakeDirect, brake],
    mistakes: ['用 CN1 的 DO 或 BRK 输出直接带抱闸：电流超过输出能力，烧坏输出。', '与控制电源共用：抱闸动作时控制系统误动作。'] },
]

/** Plain text for a ticket or a message. */
export function wiringText(c: WiringCase, v: Variant): string {
  return [`${c.title} · ${v.name}`, v.lead,
    ...v.wires.map((w, i) => `${i + 1}. ${locate(v, w.from).label} → ${locate(v, w.to).label}（${w.note}）`),
    '注意：', ...v.tips.map(t => '- ' + t), '出处：' + v.sources.join('；'), '接线前请断电，并核对实机型号对应的手册。'].join('\n')
}
