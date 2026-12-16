import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { evaluateLicenseToken } from '../src/license/verifier.ts'
import { evaluateTrial, TRIAL_DAYS } from '../src/license/trial.ts'
import { formatMachineId } from '../src/license/machine-id.ts'

function makeTestKeys() {
  return generateKeyPairSync('ed25519', {
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  })
}

function issueToken(payload: Record<string, unknown>, privateKeyPem: string): string {
  const payloadB64 = Buffer.from(JSON.stringify(payload)).toString('base64url')
  const sig = sign(null, Buffer.from(payloadB64, 'utf8'), privateKeyPem)
  return `${payloadB64}.${sig.toString('base64url')}`
}

describe('hmi-license', () => {
  const machineId = formatMachineId({
    machineGuid: 'TEST-GUID-001',
    volumeSerial: '1234-ABCD',
    cpuModel: 'TestCPU',
  })

  it('verifies valid Ed25519 license bound to machineId', () => {
    const { privateKey, publicKey } = makeTestKeys()
    const now = Date.parse('2026-12-01T00:00:00Z')
    const token = issueToken({
      schema: 'hmi-license/v1',
      licenseId: 'LIC-001',
      customer: '华东自控科技有限公司',
      edition: 'pro',
      machineId,
      platforms: ['mcgs', 'weintek'],
      issuedAt: '2026-12-01T00:00:00Z',
      expiresAt: '2027-12-01T00:00:00Z',
    }, privateKey)

    const status = evaluateLicenseToken(token, machineId, now, publicKey)
    expect(status.valid).toBe(true)
    expect(status.state).toBe('licensed')
    expect(status.customer).toBe('华东自控科技有限公司')
    expect(status.daysRemaining).toBe(365)
  })

  it('rejects tampered payload, wrong machine, and expired licenses', () => {
    const { privateKey, publicKey } = makeTestKeys()
    const now = Date.parse('2026-12-01T00:00:00Z')
    const validToken = issueToken({
      schema: 'hmi-license/v1',
      licenseId: 'LIC-002',
      customer: 'Client A',
      edition: 'standard',
      machineId,
      platforms: ['mcgs'],
      issuedAt: '2026-11-01T00:00:00Z',
      expiresAt: '2027-11-01T00:00:00Z',
    }, privateKey)

    const [, sig] = validToken.split('.')
    const tamperedPayload = Buffer.from(JSON.stringify({
      schema: 'hmi-license/v1',
      licenseId: 'LIC-002',
      customer: 'Tampered',
      edition: 'pro',
      machineId,
      platforms: ['mcgs', 'weintek'],
      issuedAt: '2026-11-01T00:00:00Z',
      expiresAt: '2099-11-01T00:00:00Z',
    })).toString('base64url')
    expect(evaluateLicenseToken(`${tamperedPayload}.${sig}`, machineId, now, publicKey).state).toBe('license_invalid')

    expect(evaluateLicenseToken(validToken, 'HMIS-0000-0000-0000-0000', now, publicKey).state).toBe('license_machine_mismatch')

    const expiredAt = Date.parse('2027-12-01T00:00:00Z')
    expect(evaluateLicenseToken(validToken, machineId, expiredAt, publicKey).state).toBe('license_expired')
  })

  it('reads licensed modules, treating certificates without them as screen projects only', () => {
    const { privateKey, publicKey } = makeTestKeys()
    const now = Date.parse('2026-12-01T00:00:00Z')
    const base = {
      schema: 'hmi-license/v1', licenseId: 'LIC-003', customer: 'Client B', edition: 'pro', machineId,
      platforms: ['mcgs'], issuedAt: '2026-11-01T00:00:00Z', expiresAt: '2027-11-01T00:00:00Z',
    }
    expect(evaluateLicenseToken(issueToken(base, privateKey), machineId, now, publicKey).products).toEqual(['hmi'])
    const both = evaluateLicenseToken(issueToken({ ...base, products: ['hmi', 'plc'] }, privateKey), machineId, now, publicKey)
    expect(both.valid).toBe(true)
    expect(both.products).toEqual(['hmi', 'plc'])
    expect(evaluateLicenseToken(issueToken({ ...base, products: ['plc'] }, privateKey), machineId, now, publicKey).products).toEqual(['plc'])
    expect(evaluateLicenseToken(issueToken({ ...base, products: ['scada'] }, privateKey), machineId, now, publicKey).state).toBe('license_invalid')
    expect(evaluateLicenseToken(issueToken({ ...base, products: [] }, privateKey), machineId, now, publicKey).state).toBe('license_invalid')
  })

  it('tracks 14-day trial and locks on >24h clock rollback or tampering', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hmi-trial-'))
    try {
      const trialFile = join(dir, 'trial.dat')
      const day0 = Date.parse('2026-12-01T00:00:00Z')
      const s0 = evaluateTrial(trialFile, machineId, day0)
      expect(s0.valid).toBe(true)
      expect(s0.products).toEqual(['hmi', 'plc'])
      expect(s0.state).toBe('trial')
      expect(s0.daysRemaining).toBe(TRIAL_DAYS)

      const day5 = day0 + 5 * 86_400_000
      const s5 = evaluateTrial(trialFile, machineId, day5)
      expect(s5.valid).toBe(true)
      expect(s5.daysRemaining).toBe(TRIAL_DAYS - 5)

      // Clock jumped backwards by 3 days (> 24h tolerance)
      const rollback = day5 - 3 * 86_400_000
      const sRollback = evaluateTrial(trialFile, machineId, rollback)
      expect(sRollback.valid).toBe(false)
      expect(sRollback.state).toBe('trial_clock_tampered')

      // Tamper file manually
      const trialFile2 = join(dir, 'trial2.dat')
      evaluateTrial(trialFile2, machineId, day0)
      writeFileSync(trialFile2, '{"schema":"hmi-trial/v1","machineId":"bad","startedAtMs":0,"lastSeenAtMs":0,"mac":"bad"}')
      expect(evaluateTrial(trialFile2, machineId, day0).state).toBe('trial_clock_tampered')

      // Trial expiry after 14 days
      const trialFile3 = join(dir, 'trial3.dat')
      evaluateTrial(trialFile3, machineId, day0)
      expect(evaluateTrial(trialFile3, machineId, day0 + 15 * 86_400_000).state).toBe('trial_expired')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('resumes the original trial and certificate checks when the build policy is restored', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hmi-offline-policy-'))
    vi.doMock('../src/license/policy.ts', () => ({ LICENSE_POLICY: 'offline' }))
    vi.doMock('../src/license/machine-id.ts', () => ({ getMachineId: () => machineId }))
    try {
      const { HmiLicense } = await import('../src/license/engine.ts')
      const license = new HmiLicense(dir)
      const start = Date.parse('2026-12-01T00:00:00Z')
      expect(license.getStatus(start)).toMatchObject({ state: 'trial', machineId, daysRemaining: TRIAL_DAYS })
      expect(license.getStatus(start + TRIAL_DAYS * 86_400_000)).toMatchObject({ state: 'trial_expired', valid: false })
      writeFileSync(join(dir, 'license', 'active.hmilic'), 'invalid certificate')
      expect(license.getStatus(start)).toMatchObject({ state: 'license_invalid', valid: false })
      expect(() => license.assertFeature('plc')).toThrow('授权限制')
    } finally {
      vi.doUnmock('../src/license/policy.ts')
      vi.doUnmock('../src/license/machine-id.ts')
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
