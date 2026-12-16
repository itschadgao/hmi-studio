'use strict'
const { execFile } = require('node:child_process')
const { join } = require('node:path')

// Binary data crosses a private pipe only. Do not put keys or GitHub credentials on the command line.
function transform(input, purpose, decrypt) {
  const invalid = () => new Error('Windows 用户加密服务不可用。请使用原 Windows 用户，或重新配置更新授权。')
  if (process.platform !== 'win32' || !Buffer.isBuffer(input) || !input.length || input.length > 8192 ||
      !['publishing', 'reading'].includes(purpose)) throw invalid()
  const powershell = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const command = [
    "$ErrorActionPreference='Stop'", 'Add-Type -AssemblyName System.Security',
    "$bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd())",
    "$context=[Text.Encoding]::UTF8.GetBytes('HMIStudio-Updates-v1-" + purpose + "')",
    '$result=[Security.Cryptography.ProtectedData]::' + (decrypt ? 'Unprotect' : 'Protect') +
      '($bytes,$context,[Security.Cryptography.DataProtectionScope]::CurrentUser)',
    '[Console]::Out.Write([Convert]::ToBase64String($result))',
  ].join(';')
  return new Promise((resolve, reject) => {
    const proc = execFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', command],
      { windowsHide: true, timeout: 15000, maxBuffer: 32768, encoding: 'ascii' }, (error, output) => {
        if (error || !/^[A-Za-z0-9+/]+={0,2}$/.test(output)) return reject(invalid())
        resolve(Buffer.from(output, 'base64'))
      })
    proc.stdin.on('error', () => reject(invalid()))
    proc.stdin.end(input.toString('base64'))
  })
}
module.exports = {
  protect: (data, purpose) => transform(data, purpose, false),
  unprotect: (data, purpose) => transform(data, purpose, true),
}
