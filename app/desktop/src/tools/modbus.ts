// Modbus polling cycle: how long one round over every station takes, frame by frame.

export type Protocol = 'rtu' | 'tcp'
export type Parity = 'none' | 'even' | 'odd'
export interface Link {
  protocol: Protocol
  baud: number
  parity: Parity
  stopBits: 1 | 2
  /** Time the slave needs before it answers, ms. */
  slaveDelay: number
  /** Pause the master leaves between frames (the panel's communication interval), ms. */
  pollGap: number
  timeout: number
  retries: number
  /** Most registers the master puts in one read frame (the protocol allows 125). */
  maxRegs: number
  /** Network round trip for Modbus TCP, ms. */
  tcpLatency: number
}
export interface Station {
  id: string
  name: string
  regs: number
  /** How many separate address ranges the registers sit in. */
  regBlocks: number
  bits: number
  bitBlocks: number
  /** Registers written every round. */
  writes: number
  offline: boolean
}

export const MAX_BITS = 2000
export const MAX_WRITE = 123
const MAX_READ_REGISTERS = 125

/** Modbus CRC-16, with the low byte transmitted first. */
export function modbusCrc(bytes: readonly number[]) {
  let crc = 0xffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xa001 : 0)
  }
  return crc
}

export function rtuRegisterRequest(station: number, fn: 3 | 6, addressHex: string, data: number) {
  if (!Number.isInteger(station) || station < 1 || station > 247) return { error: '从站地址须为 1–247 的整数。' }
  const address = addressHex.trim()
  if (!/^[0-9a-f]{4}$/i.test(address)) return { error: '地址须填写 4 位十六进制数字。' }
  const offset = Number.parseInt(address, 16)
  if (fn === 3) {
    if (!Number.isInteger(data) || data < 1 || data > MAX_READ_REGISTERS) return { error: '读取个数须为 1–125 的整数。' }
    if (offset + data > 0x10000) return { error: '读取范围超出 0xFFFF。' }
  } else if (!Number.isInteger(data) || data < 0 || data > 0xffff) {
    return { error: '写入数值须为 0–65535 的整数。' }
  }
  const bytes = [station, fn, offset >> 8, offset & 0xff, data >> 8, data & 0xff]
  const crc = modbusCrc(bytes)
  return { bytes: [...bytes, crc & 0xff, crc >> 8] }
}

/** Bits on the wire per byte: start, 8 data, parity, stop. */
export const charBits = (l: Link) => 1 + 8 + (l.parity === 'none' ? 0 : 1) + l.stopBits
/** One character in ms. */
export const charTime = (l: Link) => charBits(l) / l.baud * 1000
/** The silent interval that ends an RTU frame: 3.5 characters, fixed at 1.75 ms above 19200 baud. */
export const frameGap = (l: Link) => l.baud > 19200 ? 1.75 : 3.5 * charTime(l)

export interface Frame { kind: 'read-regs' | 'read-bits' | 'write'; request: number; response: number }

/** Frames one station needs per round: each address range is read in frames of at most maxRegs / 2000 bits. */
export function framesOf(s: Station, l: Link): Frame[] {
  const frames: Frame[] = []
  const split = (total: number, blocks: number, max: number) => {
    if (total <= 0) return []
    const b = Math.max(1, Math.min(blocks, total))
    // Each extra frame consumes a full frame's worth beyond the first address in its range.
    // Assigning the surplus to one range attains the upper bound.
    let left = total - b + 1
    const sizes: number[] = []
    while (left > 0) { const n = Math.min(left, max); sizes.push(n); left -= n }
    for (let i = 1; i < b; i++) sizes.push(1)
    return sizes
  }
  for (const n of split(s.regs, s.regBlocks, Math.max(1, Math.min(MAX_READ_REGISTERS, l.maxRegs)))) frames.push({ kind: 'read-regs', request: 8, response: 5 + 2 * n })
  for (const n of split(s.bits, s.bitBlocks, MAX_BITS)) frames.push({ kind: 'read-bits', request: 8, response: 5 + Math.ceil(n / 8) })
  for (const n of split(s.writes, 1, MAX_WRITE)) frames.push({ kind: 'write', request: 9 + 2 * n, response: 8 })
  return frames
}

export interface FrameTime { send: number; gap: number; slave: number; receive: number; poll: number; timeout: number }
const zero = (): FrameTime => ({ send: 0, gap: 0, slave: 0, receive: 0, poll: 0, timeout: 0 })
export const totalOf = (t: FrameTime) => t.send + t.gap + t.slave + t.receive + t.poll + t.timeout

/** Time of one exchange, split into the parts the bar shows. TCP drops the CRC and address (−3 bytes) and adds the 7-byte header. */
export function frameTime(f: Frame, l: Link): FrameTime {
  if (l.protocol === 'tcp') {
    const wire = (bytes: number) => (bytes + 4 + 54) * 8 / 100e6 * 1000 // MBAP + Ethernet/IP/TCP headers at 100 Mbit/s
    return { send: wire(f.request), gap: l.tcpLatency, slave: l.slaveDelay, receive: wire(f.response), poll: l.pollGap, timeout: 0 }
  }
  const c = charTime(l)
  return { send: f.request * c, gap: 2 * frameGap(l), slave: l.slaveDelay, receive: f.response * c, poll: l.pollGap, timeout: 0 }
}

export interface StationTime { id: string; name: string; frames: number; bytes: number; parts: FrameTime; total: number; offline: boolean }
export interface Cycle { total: number; stations: StationTime[]; frames: number; busy: number }

/** One round: online stations frame by frame; an offline station costs one try plus its retries, each ending in a timeout. */
export function pollCycle(stations: Station[], l: Link): Cycle {
  const rows = stations.map<StationTime>(s => {
    const frames = framesOf(s, l)
    const parts = zero()
    if (s.offline) {
      const first = frames[0]
      const attempts = first ? 1 + l.retries : 0
      if (first) {
        parts.send = frameTime(first, l).send * attempts
        parts.timeout = l.timeout * attempts
        parts.poll = l.pollGap
      }
      return { id: s.id, name: s.name, frames: attempts, bytes: (first?.request ?? 0) * attempts, parts, total: totalOf(parts), offline: true }
    }
    for (const f of frames) {
      const t = frameTime(f, l)
      for (const k of Object.keys(parts) as (keyof FrameTime)[]) parts[k] += t[k]
    }
    return { id: s.id, name: s.name, frames: frames.length, bytes: frames.reduce((a, f) => a + f.request + f.response, 0), parts, total: totalOf(parts), offline: false }
  })
  const total = rows.reduce((a, r) => a + r.total, 0)
  const busy = rows.reduce((a, r) => a + r.parts.send + r.parts.receive, 0)
  return { total, stations: rows, frames: rows.reduce((a, r) => a + r.frames, 0), busy: total > 0 ? busy / total : 0 }
}

export function linkIssue(l: Link, stations: Station[]): string | null {
  if (l.protocol === 'rtu' && !(l.baud >= 300)) return '波特率要不小于 300。'
  if (!(l.slaveDelay >= 0 && l.pollGap >= 0 && l.timeout >= 0 && l.retries >= 0)) return '从站响应、通讯间隔、超时和重试次数不能为负。'
  if (!(l.maxRegs >= 1)) return '每帧最多字数要不小于 1。'
  if (l.protocol === 'tcp' && !(l.tcpLatency >= 0)) return '网络往返时间不能为负。'
  if (!stations.length) return '至少要有一个站。'
  const bad = stations.find(s => [s.regs, s.regBlocks, s.bits, s.bitBlocks, s.writes].some(n => !(Number.isInteger(n) && n >= 0)))
  return bad ? `站“${bad.name}”的数量要填 0 或正整数。` : null
}

export interface Alternative { key: string; label: string; cycle: number }
/** The usual fixes, each on its own, against the same stations. */
export function alternatives(stations: Station[], l: Link): Alternative[] {
  const out: Alternative[] = []
  const add = (key: string, label: string, s: Station[], link: Link) => out.push({ key, label, cycle: pollCycle(s, link).total })
  if (stations.some(s => s.regBlocks > 1 || s.bitBlocks > 1)) {
    add('merge', '每站地址合并为一个连续段', stations.map(s => ({ ...s, regBlocks: 1, bitBlocks: 1 })), l)
  }
  if (l.protocol === 'rtu' && l.baud < 115200) {
    const next = [19200, 38400, 57600, 115200].find(b => b > l.baud)!
    add('baud', `波特率提高到 ${next}`, stations, { ...l, baud: next })
  }
  if (stations.some(s => s.offline)) add('online', '离线站恢复在线', stations.map(s => ({ ...s, offline: false })), l)
  if (l.pollGap > 0) add('gap', '通讯间隔改为 0', stations, { ...l, pollGap: 0 })
  return out
}
