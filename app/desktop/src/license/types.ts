export type LicenseEdition = 'unlimited' | 'trial' | 'standard' | 'pro'

export type LicenseStateKind =
  | 'unlimited'
  | 'licensed'
  | 'trial'
  | 'trial_expired'
  | 'trial_clock_tampered'
  | 'license_expired'
  | 'license_machine_mismatch'
  | 'license_invalid'

/** Modules a certificate unlocks. Certificates issued before modules existed carry only 'hmi'. */
export type LicensedProduct = 'hmi' | 'plc'

export const LICENSED_PRODUCTS: readonly LicensedProduct[] = ['hmi', 'plc']

export type LicensedFeature = 'create' | 'export' | 'plc'

export interface LicensePayload {
  readonly schema: 'hmi-license/v1'
  readonly licenseId: string
  readonly customer: string
  readonly edition: 'standard' | 'pro'
  readonly machineId: string
  readonly platforms: readonly string[]
  readonly products?: readonly LicensedProduct[]
  readonly issuedAt: string
  readonly expiresAt: string
}

export interface LicenseStatus {
  readonly state: LicenseStateKind
  readonly valid: boolean
  readonly machineId?: string
  readonly edition: LicenseEdition
  readonly customer?: string
  readonly licenseId?: string
  readonly expiresAt?: string
  readonly daysRemaining?: number
  /** An empty list leaves platform access unrestricted when valid. */
  readonly platforms: readonly string[]
  readonly products: readonly LicensedProduct[]
  readonly message: string
}
