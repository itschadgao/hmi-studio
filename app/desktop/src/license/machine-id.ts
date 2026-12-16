import { execFileSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { cpus, hostname } from 'node:os'

export interface HardwareSignals {
  readonly machineGuid: string
  readonly volumeSerial: string
  readonly cpuModel: string
}

const FINGERPRINT_SALT = 'hmi-studio-machine-v1'

function readWindowsMachineGuid(): string {
  if (process.platform !== 'win32') return hostname()
  try {
    const out = execFileSync(
      'reg.exe',
      ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'],
      { encoding: 'utf8', windowsHide: true, timeout: 3000 },
    )
    const match = /MachineGuid\s+REG_SZ\s+([^\r\n]+)/i.exec(out)
    if (match?.[1]) return match[1].trim()
  } catch {
    // Fall back to hostname when registry access is unavailable in restricted sandboxes.
  }
  return hostname()
}

function readWindowsVolumeSerial(): string {
  if (process.platform !== 'win32') return 'non-win32'
  try {
    const drive = process.env.SystemDrive || 'C:'
    const out = execFileSync(
      'cmd.exe',
      ['/d', '/c', 'vol', drive],
      { encoding: 'utf8', windowsHide: true, timeout: 3000 },
    )
    const match = /([0-9A-F]{4}-[0-9A-F]{4})/i.exec(out)
    if (match?.[1]) return match[1].toUpperCase()
  } catch {
    // Fallback when vol fails.
  }
  return 'unknown-vol'
}

export function collectHardwareSignals(): HardwareSignals {
  return {
    machineGuid: readWindowsMachineGuid(),
    volumeSerial: readWindowsVolumeSerial(),
    cpuModel: cpus()[0]?.model.trim() || 'generic-cpu',
  }
}

export function formatMachineId(signals: HardwareSignals): string {
  const raw = `${signals.machineGuid}|${signals.volumeSerial}|${signals.cpuModel}`
  const hex = createHmac('sha256', FINGERPRINT_SALT).update(raw).digest('hex').slice(0, 16).toUpperCase()
  return `HMIS-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}`
}

export function getMachineId(collector: () => HardwareSignals = collectHardwareSignals): string {
  return formatMachineId(collector())
}
