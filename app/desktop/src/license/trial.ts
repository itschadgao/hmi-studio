import { createHmac } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { LicenseStatus } from './types.ts'

export const TRIAL_DAYS = 14
const TRIAL_DURATION_MS = TRIAL_DAYS * 86_400_000
const CLOCK_ROLLBACK_TOLERANCE_MS = 24 * 60 * 60 * 1000
const TRIAL_MAC_KEY = 'hmi-studio-trial-seal-v1'

interface TrialRecord {
  readonly schema: 'hmi-trial/v1'
  readonly machineId: string
  readonly startedAtMs: number
  readonly lastSeenAtMs: number
  readonly tampered?: boolean
  readonly mac: string
}

function computeMac(machineId: string, startedAtMs: number, lastSeenAtMs: number, tampered: boolean): string {
  return createHmac('sha256', TRIAL_MAC_KEY)
    .update(`${machineId}|${startedAtMs}|${lastSeenAtMs}|${tampered ? '1' : '0'}`)
    .digest('hex')
}

function writeTrialRecord(filePath: string, record: Omit<TrialRecord, 'mac'>): TrialRecord {
  mkdirSync(dirname(filePath), { recursive: true })
  const signed: TrialRecord = {
    ...record,
    mac: computeMac(record.machineId, record.startedAtMs, record.lastSeenAtMs, Boolean(record.tampered)),
  }
  writeFileSync(filePath, JSON.stringify(signed, null, 2), 'utf8')
  return signed
}

export function evaluateTrial(filePath: string, machineId: string, nowMs: number = Date.now()): LicenseStatus {
  let record: TrialRecord | undefined
  if (existsSync(filePath)) {
    try {
      const raw = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<TrialRecord>
      if (
        raw.schema === 'hmi-trial/v1'
        && typeof raw.machineId === 'string'
        && typeof raw.startedAtMs === 'number'
        && typeof raw.lastSeenAtMs === 'number'
        && typeof raw.mac === 'string'
      ) {
        const expected = computeMac(raw.machineId, raw.startedAtMs, raw.lastSeenAtMs, Boolean(raw.tampered))
        if (raw.mac === expected && raw.machineId === machineId) {
          record = raw as TrialRecord
        }
      }
    } catch {
      record = undefined
    }
    if (!record) {
      return {
        state: 'trial_clock_tampered',
        valid: false,
        machineId,
        edition: 'trial',
        daysRemaining: 0,
        platforms: ['mcgs', 'weintek'],
        products: ['hmi', 'plc'],
        message: '试用凭证异常或被篡改，请输入正式授权码激活',
      }
    }
  } else {
    record = writeTrialRecord(filePath, {
      schema: 'hmi-trial/v1',
      machineId,
      startedAtMs: nowMs,
      lastSeenAtMs: nowMs,
      tampered: false,
    })
  }

  if (record.tampered || nowMs + CLOCK_ROLLBACK_TOLERANCE_MS < record.lastSeenAtMs) {
    writeTrialRecord(filePath, {
      schema: 'hmi-trial/v1',
      machineId,
      startedAtMs: record.startedAtMs,
      lastSeenAtMs: Math.max(record.lastSeenAtMs, nowMs),
      tampered: true,
    })
    return {
      state: 'trial_clock_tampered',
      valid: false,
      machineId,
      edition: 'trial',
      daysRemaining: 0,
      platforms: ['mcgs', 'weintek'],
      products: ['hmi', 'plc'],
      message: '检测到系统时间异常回拨，试用期已锁定，请导入正式授权码',
    }
  }

  if (nowMs > record.lastSeenAtMs) {
    writeTrialRecord(filePath, {
      schema: 'hmi-trial/v1',
      machineId,
      startedAtMs: record.startedAtMs,
      lastSeenAtMs: nowMs,
      tampered: false,
    })
  }

  const expiresAtMs = record.startedAtMs + TRIAL_DURATION_MS
  const remainingMs = expiresAtMs - nowMs
  const expiresAt = new Date(expiresAtMs).toISOString()

  if (remainingMs <= 0) {
    return {
      state: 'trial_expired',
      valid: false,
      machineId,
      edition: 'trial',
      expiresAt,
      daysRemaining: 0,
      platforms: ['mcgs', 'weintek'],
      products: ['hmi', 'plc'],
      message: '14 天免费试用已到期，请激活正式授权后继续新建或导出工程',
    }
  }

  const daysRemaining = Math.max(1, Math.ceil(remainingMs / 86_400_000))
  return {
    state: 'trial',
    valid: true,
    machineId,
    edition: 'trial',
    expiresAt,
    daysRemaining,
    platforms: ['mcgs', 'weintek'],
    products: ['hmi', 'plc'],
    message: `试用版（剩余 ${daysRemaining} 天）`,
  }
}
