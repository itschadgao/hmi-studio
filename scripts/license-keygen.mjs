#!/usr/bin/env node
/**
 * HMI Studio offline Ed25519 license keypair generator, issuer, and verifier.
 * Zero external dependencies — uses built-in node:crypto.
 */

import { generateKeyPairSync, sign, verify } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'

const LICENSE_SCHEMA = 'hmi-license/v1'
// hmi: screen projects; plc: IO point tables. Certificates without the field count as hmi only.
const PRODUCTS = ['hmi', 'plc']

function toBase64Url(input) {
  return Buffer.from(input).toString('base64url')
}

function fromBase64Url(input) {
  return Buffer.from(input, 'base64url')
}

export function encodeLicense(payload, privateKeyPem) {
  const canonical = JSON.stringify(payload)
  const payloadB64 = toBase64Url(canonical)
  const signature = sign(null, Buffer.from(payloadB64, 'utf8'), privateKeyPem)
  return `${payloadB64}.${toBase64Url(signature)}`
}

export function decodeAndVerifyLicense(tokenOrJson, publicKeyPem) {
  let token = tokenOrJson.trim()
  if (token.startsWith('{')) {
    const parsed = JSON.parse(token)
    if (typeof parsed.token !== 'string') {
      throw new Error('Invalid .hmilic file: missing token field')
    }
    token = parsed.token.trim()
  }
  const parts = token.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error('Invalid license token format')
  }
  const [payloadB64, sigB64] = parts
  const ok = verify(null, Buffer.from(payloadB64, 'utf8'), publicKeyPem, fromBase64Url(sigB64))
  if (!ok) {
    throw new Error('License signature verification failed')
  }
  const payload = JSON.parse(fromBase64Url(payloadB64).toString('utf8'))
  if (payload?.schema !== LICENSE_SCHEMA) {
    throw new Error(`Unsupported license schema: ${String(payload?.schema)}`)
  }
  return { payload, token }
}

function parseFlags(argv) {
  const flags = {}
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (!arg.startsWith('--')) continue
    const key = arg.slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) {
      flags[key] = 'true'
    } else {
      flags[key] = next
      i += 1
    }
  }
  return flags
}

function main() {
  const [command, ...rest] = process.argv.slice(2)
  const flags = parseFlags(rest)

  if (command === 'init-keys') {
    const outDir = resolve(flags.out || 'secrets/license-keys')
    mkdirSync(outDir, { recursive: true })
    const { privateKey, publicKey } = generateKeyPairSync('ed25519', {
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    })
    const privPath = resolve(outDir, 'private.pem')
    const pubPath = resolve(outDir, 'public.pem')
    writeFileSync(privPath, privateKey, { encoding: 'utf8', mode: 0o600 })
    writeFileSync(pubPath, publicKey, 'utf8')
    console.log(`Private key written: ${privPath}`)
    console.log(`Public key written:  ${pubPath}`)
    console.log('\nEmbed ONLY this public key in the client/host verifier:\n')
    console.log(`export const HMI_LICENSE_PUBLIC_KEY_PEM = ${JSON.stringify(publicKey)}`)
    return
  }

  if (command === 'issue') {
    const privPath = resolve(flags['private-key'] || 'secrets/license-keys/private.pem')
    const customer = flags.customer
    const machineId = flags['machine-id']
    const edition = flags.edition || 'pro'
    const platforms = (flags.platforms || 'mcgs,weintek')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean)
    const products = [...new Set((flags.products || 'hmi').split(',').map(s => s.trim().toLowerCase()).filter(Boolean))]
    if (products.length === 0 || products.some(p => !PRODUCTS.includes(p))) {
      throw new Error(`--products must be a comma-separated subset of ${PRODUCTS.join(',')}`)
    }
    const days = Number(flags.days || '365')
    if (!customer) throw new Error('--customer is required')
    if (!machineId) throw new Error('--machine-id is required')
    if (!Number.isFinite(days) || days <= 0) throw new Error('--days must be a positive number')

    const now = new Date()
    const expires = new Date(now.getTime() + days * 24 * 60 * 60 * 1000)
    const payload = {
      schema: LICENSE_SCHEMA,
      licenseId: flags['license-id'] || `LIC-${now.getUTCFullYear()}-${Math.random().toString(16).slice(2, 8).toUpperCase()}`,
      customer,
      edition,
      machineId: machineId.trim().toUpperCase(),
      platforms,
      products,
      issuedAt: now.toISOString(),
      expiresAt: expires.toISOString(),
    }
    const privateKeyPem = readFileSync(privPath, 'utf8')
    const token = encodeLicense(payload, privateKeyPem)
    const document = {
      schema: LICENSE_SCHEMA,
      customer: payload.customer,
      edition: payload.edition,
      products: payload.products,
      machineId: payload.machineId,
      expiresAt: payload.expiresAt,
      token,
    }
    if (flags.out) {
      const outPath = resolve(flags.out)
      mkdirSync(dirname(outPath), { recursive: true })
      writeFileSync(outPath, JSON.stringify(document, null, 2), 'utf8')
      console.log(`License file written: ${outPath}`)
    }
    console.log(`Activation Code:\n${token}`)
    return
  }

  if (command === 'verify') {
    const pubPath = resolve(flags['public-key'] || 'secrets/license-keys/public.pem')
    const input = flags.license
    if (!input) throw new Error('--license <path-or-token> is required')
    const publicKeyPem = readFileSync(pubPath, 'utf8')
    let raw = input
    try {
      raw = readFileSync(resolve(input), 'utf8')
    } catch {
      // treat input directly as activation token
    }
    const { payload } = decodeAndVerifyLicense(raw, publicKeyPem)
    console.log(JSON.stringify(payload, null, 2))
    return
  }

  console.error('Usage: node license-keygen.mjs <init-keys|issue|verify> [options]')
  process.exitCode = 1
}

const isMain = process.argv[1] && import.meta.url === new URL(`file:///${process.argv[1].replaceAll('\\', '/')}`).href
if (isMain) {
  main()
}
