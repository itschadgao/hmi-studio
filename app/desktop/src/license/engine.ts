import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { getMachineId } from './machine-id.ts'
import { LICENSE_POLICY } from './policy.ts'
import { evaluateTrial } from './trial.ts'
import { evaluateLicenseToken, verifyLicenseSignature } from './verifier.ts'
import { LICENSED_PRODUCTS, type LicenseStatus, type LicensedFeature } from './types.ts'

function resolveLicenseDir(configuredDir?: string): string {
  const base =
    configuredDir
    || process.env.HMI_STUDIO_DATA
    || join(process.env.LOCALAPPDATA || process.env.HOME || '.', 'HMIStudio')
  return join(base, 'license')
}

export class HmiLicense {
  private readonly licenseDir: string
  private cachedMachineId?: string

  constructor(dataDir?: string) {
    this.licenseDir = resolveLicenseDir(dataDir)
  }

  private get machineId(): string {
    return this.cachedMachineId ??= getMachineId()
  }

  private get licenseFile(): string {
    return join(this.licenseDir, 'active.hmilic')
  }

  private get trialFile(): string {
    return join(this.licenseDir, 'trial.dat')
  }

  getStatus(nowMs?: number): LicenseStatus {
    if (LICENSE_POLICY === 'unlimited') {
      return {
        state: 'unlimited',
        valid: true,
        edition: 'unlimited',
        platforms: [],
        products: [...LICENSED_PRODUCTS],
        message: '画面组态、IO 点表及相关工程功能已开放，无需激活。',
      }
    }

    nowMs ??= Date.now()
    if (existsSync(this.licenseFile)) {
      try {
        const raw = readFileSync(this.licenseFile, 'utf8')
        return evaluateLicenseToken(raw, this.machineId, nowMs)
      } catch (error) {
        return {
          state: 'license_invalid',
          valid: false,
          machineId: this.machineId,
          edition: 'trial',
          platforms: [],
          products: [],
          message: error instanceof Error ? error.message : String(error),
        }
      }
    }
    return evaluateTrial(this.trialFile, this.machineId, nowMs)
  }

  activate(tokenOrJson: string, nowMs?: number): LicenseStatus {
    if (LICENSE_POLICY === 'unlimited') throw new Error('当前为无限期使用，已暂停授权文件管理。')
    const { payload, token } = verifyLicenseSignature(tokenOrJson)
    const status = evaluateLicenseToken(token, this.machineId, nowMs)
    if (!status.valid) {
      throw new Error(status.message)
    }
    mkdirSync(this.licenseDir, { recursive: true })
    writeFileSync(
      this.licenseFile,
      JSON.stringify(
        {
          schema: payload.schema,
          customer: payload.customer,
          edition: payload.edition,
          machineId: payload.machineId,
          expiresAt: payload.expiresAt,
          token,
        },
        null,
        2,
      ),
      'utf8',
    )
    return status
  }

  deactivate(): LicenseStatus {
    if (LICENSE_POLICY === 'unlimited') throw new Error('当前为无限期使用，已暂停授权文件管理。')
    rmSync(this.licenseFile, { force: true })
    return this.getStatus()
  }

  assertFeature(feature: LicensedFeature): void {
    const status = this.getStatus()
    const actionLabel = feature === 'export' ? '导出原生工程' : feature === 'plc' ? '修改 IO 点表' : '新建 HMI 工程'
    if (!status.valid) throw new Error(`授权限制：当前无法${actionLabel}（${status.message}）`)
    const product = feature === 'plc' ? 'plc' : 'hmi'
    if (!status.products.includes(product)) {
      throw new Error(`授权限制：当前授权不含${product === 'plc' ? ' IO 点表' : '画面组态'}模块，无法${actionLabel}，请联系供应商增加模块`)
    }
  }
}
