import { spawn } from 'node:child_process'
import { join } from 'node:path'

// Windows PowerShell 5.1 requires STA for the clipboard; base64 keeps Chinese text intact
// regardless of the console code page.
const READ = `$ErrorActionPreference = 'Stop'
$text = Get-Clipboard -Raw
if ($null -eq $text) { $text = '' }
[Console]::Out.Write([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$text)))`

export function decodeClipboard(stdout) {
  const raw = String(stdout || '').trim()
  if (!raw) return ''
  return Buffer.from(raw, 'base64').toString('utf8')
}

export function readClipboard() {
  return new Promise((resolve, reject) => {
    const exe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', READ], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      child.kill()
      reject(new Error('clipboard timeout'))
    }, 5000)
    child.stdout.on('data', chunk => { out += chunk })
    child.on('error', error => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', code => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code !== 0) return reject(new Error(`clipboard exit ${code}`))
      resolve(decodeClipboard(out))
    })
  })
}
