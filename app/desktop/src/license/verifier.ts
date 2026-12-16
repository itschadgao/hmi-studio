import { verify } from 'node:crypto'
import { HMI_LICENSE_PUBLIC_KEY_PEM } from './public-key.ts'
import { LICENSED_PRODUCTS, type LicensePayload, type LicensedProduct, type LicenseStatus } from './types.ts'

export function licensedProducts(payload: LicensePayload): readonly LicensedProduct[] {
  return payload.products ?? ['hmi']
}

export function extractLicenseToken(input: string): string {
  const trimmed = input.trim()
  if (trimmed.length === 0) throw new Error('授权内容不能为空')
  if (trimmed.startsWith('{')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(trimmed)
    } catch {
      throw new Error('授权文件格式无效（非合法 JSON）')
    }
    if (typeof parsed !== 'object' || parsed === null || !('token' in parsed) || typeof parsed.token !== 'string') {
      throw new Error('授权文件缺少 token 字段')
    }
    return parsed.token.trim()
  }
  return trimmed
}

export function verifyLicenseSignature(
  tokenOrJson: string,
  publicKeyPem: string = HMI_LICENSE_PUBLIC_KEY_PEM,
): { readonly payload: LicensePayload; readonly token: string } {
  const token = extractLicenseToken(tokenOrJson)
  const parts = token.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error('激活码格式无效')
  }
  const [payloadB64, sigB64] = parts
  const signatureOk = verify(
    null,
    Buffer.from(payloadB64, 'utf8'),
    publicKeyPem,
    Buffer.from(sigB64, 'base64url'),
  )
  if (!signatureOk) {
    throw new Error('授权签名无效，请确认授权文件未被修改')
  }
  let payload: unknown
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'))
  } catch {
    throw new Error('授权载荷解析失败')
  }
  if (!isValidPayload(payload)) {
    throw new Error('授权字段结构不符合 hmi-license/v1 规范')
  }
  return { payload, token }
}

function isValidPayload(value: unknown): value is LicensePayload {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return (
    record.schema === 'hmi-license/v1'
    && typeof record.licenseId === 'string'
    && record.licenseId.length > 0
    && typeof record.customer === 'string'
    && record.customer.length > 0
    && (record.edition === 'standard' || record.edition === 'pro')
    && typeof record.machineId === 'string'
    && record.machineId.length > 0
    && Array.isArray(record.platforms)
    && record.platforms.every(p => typeof p === 'string')
    && (record.products === undefined || Array.isArray(record.products) && record.products.length > 0
      && record.products.every(p => LICENSED_PRODUCTS.includes(p as LicensedProduct)))
    && typeof record.issuedAt === 'string'
    && typeof record.expiresAt === 'string'
  )
}

export function evaluateLicenseToken(
  tokenOrJson: string,
  machineId: string,
  nowMs: number = Date.now(),
  publicKeyPem: string = HMI_LICENSE_PUBLIC_KEY_PEM,
): LicenseStatus {
  let payload: LicensePayload
  try {
    payload = verifyLicenseSignature(tokenOrJson, publicKeyPem).payload
  } catch (error) {
    return {
      state: 'license_invalid',
      valid: false,
      machineId,
      edition: 'trial',
      platforms: [],
      products: [],
      message: error instanceof Error ? error.message : String(error),
    }
  }

  if (payload.machineId.trim().toUpperCase() !== machineId.trim().toUpperCase()) {
    return {
      state: 'license_machine_mismatch',
      valid: false,
      machineId,
      edition: payload.edition,
      customer: payload.customer,
      licenseId: payload.licenseId,
      expiresAt: payload.expiresAt,
      platforms: payload.platforms,
      products: licensedProducts(payload),
      message: `授权机器码不匹配（授权绑定 ${payload.machineId}，本机为 ${machineId}）`,
    }
  }

  const expiresMs = Date.parse(payload.expiresAt)
  if (!Number.isFinite(expiresMs)) {
    return {
      state: 'license_invalid',
      valid: false,
      machineId,
      edition: 'trial',
      platforms: [],
      products: [],
      message: '授权有效期格式无效',
    }
  }

  const remainingMs = expiresMs - nowMs
  if (remainingMs <= 0) {
    return {
      state: 'license_expired',
      valid: false,
      machineId,
      edition: payload.edition,
      customer: payload.customer,
      licenseId: payload.licenseId,
      expiresAt: payload.expiresAt,
      daysRemaining: 0,
      platforms: payload.platforms,
      products: licensedProducts(payload),
      message: `商业授权已于 ${payload.expiresAt.slice(0, 10)} 到期，请联系供应商续期`,
    }
  }

  const daysRemaining = Math.max(1, Math.ceil(remainingMs / 86_400_000))
  return {
    state: 'licensed',
    valid: true,
    machineId,
    edition: payload.edition,
    customer: payload.customer,
    licenseId: payload.licenseId,
    expiresAt: payload.expiresAt,
    daysRemaining,
    platforms: payload.platforms,
    products: licensedProducts(payload),
    message: `已授权给 ${payload.customer}（剩余 ${daysRemaining} 天）`,
  }
}
