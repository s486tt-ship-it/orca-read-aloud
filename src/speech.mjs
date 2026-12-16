import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const ROOT = join(tmpdir(), 'orca-read-aloud')
const MAX_CHARS = 6000

// A killed player can leave its audio behind; keep the temp folder from growing forever.
function cleanup() {
  try {
    const now = Date.now()
    for (const name of readdirSync(ROOT)) {
      const path = join(ROOT, name)
      try {
        if (now - statSync(path).mtimeMs > 24 * 60 * 60 * 1000) rmSync(path, { recursive: true, force: true })
      } catch {
        // Another reader still holds the file.
      }
    }
  } catch {
    // No folder yet.
  }
}
cleanup()

export function clean(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/\*\*|__|~~/g, '')
    .replace(/^[ \t]*[-*+][ \t]+/gm, '')
    .replace(/^[ \t]*\|.*\|[ \t]*$/gm, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, MAX_CHARS)
}

export function segments(text, max = 220) {
  const cleanText = clean(text)
  if (!cleanText) return []
  const pieces = cleanText.match(/[^。！？!?；;\n]+[。！？!?；;\n]?/g) || [cleanText]
  const result = []
  let buffer = ''
  for (const piece of pieces) {
    const part = piece.trim()
    if (!part) continue
    if (buffer && buffer.length + part.length > max) {
      result.push(buffer)
      buffer = ''
    }
    if (part.length > max) {
      for (let i = 0; i < part.length; i += max) result.push(part.slice(i, i + max))
    } else {
      buffer += (buffer && /[a-zA-Z0-9]$/.test(buffer) ? ' ' : '') + part
    }
  }
  if (buffer.trim()) result.push(buffer.trim())
  return result
}

function pythonCandidates() {
  const local = process.env.LOCALAPPDATA || ''
  const candidates = [['python', []], ['py', ['-3']]]
  if (local) {
    candidates.push([join(local, 'Python', 'bin', 'python.exe'), []])
    const base = join(local, 'Python')
    if (existsSync(base)) {
      for (const name of readdirSync(base)) {
        const exe = join(base, name, 'python.exe')
        if (existsSync(exe)) candidates.push([exe, []])
      }
    }
  }
  candidates.push(['python3', []])
  return candidates
}

let pythonPromise
export function pythonCommand() {
  if (!pythonPromise) {
    pythonPromise = new Promise(resolve => {
      for (const [command, prefix] of pythonCandidates()) {
        try {
          const check = spawnSync(command, [...prefix, '-c', 'import edge_tts'], { timeout: 8000, windowsHide: true })
          if (check.status === 0) return resolve({ command, prefix })
        } catch {
          // Try the next interpreter.
        }
      }
      resolve(null)
    })
  }
  return pythonPromise
}

let readyPromise
export function edgeReady() {
  if (!readyPromise) readyPromise = pythonCommand().then(Boolean)
  return readyPromise
}

function remove(path, options = { force: true }) {
  try {
    rmSync(path, options)
  } catch {
    // A player may still hold the file for a moment; the next run cleans it up.
  }
}

function tempFile(ext) {
  mkdirSync(ROOT, { recursive: true })
  return join(ROOT, `${process.pid}-${Math.random().toString(36).slice(2)}.${ext}`)
}

export async function synthesizeEdge(text, voice, rate, signal) {
  const python = await pythonCommand()
  if (!python) throw new Error('python')
  const textFile = tempFile('txt')
  const audioFile = tempFile('mp3')
  writeFileSync(textFile, text, 'utf8')
  const args = [...python.prefix, '-m', 'edge_tts', '--voice', voice, '--rate', `${rate >= 0 ? '+' : ''}${rate}%`, '--file', textFile, '--write-media', audioFile, '--no-progress']
  await new Promise((resolve, reject) => {
    const child = spawn(python.command, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    let error = ''
    child.stderr.on('data', chunk => { error = (error + chunk).slice(-500) })
    const abort = () => child.kill()
    signal?.addEventListener('abort', abort, { once: true })
    child.on('error', reject)
    child.on('close', code => {
      signal?.removeEventListener('abort', abort)
      remove(textFile)
      if (signal?.aborted) return reject(new Error('cancelled'))
      if (code === 0 && existsSync(audioFile)) return resolve()
      remove(audioFile)
      reject(new Error(error.trim() || `edge_tts ${code}`))
    })
  })
  return audioFile
}

const PLAYER = `$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -AssemblyName PresentationCore, WindowsBase
$player = New-Object System.Windows.Media.MediaPlayer
$player.Volume = if ($null -ne $request.volume) { [double]$request.volume } else { 1 }
$player.Open([uri]$request.file)
$player.Play()
$limit = [DateTime]::UtcNow.AddSeconds(10)
while (-not $player.NaturalDuration.HasTimeSpan -and [DateTime]::UtcNow -lt $limit) { [Threading.Thread]::Sleep(60) }
if (-not $player.NaturalDuration.HasTimeSpan) { exit 3 }
$duration = $player.NaturalDuration.TimeSpan.TotalSeconds
$end = [DateTime]::UtcNow.AddSeconds($duration + 3)
while ([DateTime]::UtcNow -lt $end) {
  if ($player.Position.TotalSeconds -ge $duration - 0.12) { exit 0 }
  [Threading.Thread]::Sleep(70)
}
exit 2`

export function playFile(file, done, volume = 1) {
  const exe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', PLAYER], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] })
  child.on('error', () => {})
  child.stdin.on('error', () => {})
  child.once('close', code => done(code ?? 2))
  child.stdin.end(JSON.stringify({ file, volume }), 'utf8')
  return () => child.kill()
}

const LOCAL = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
$request = [Console]::In.ReadToEnd() | ConvertFrom-Json
if ([string]::IsNullOrWhiteSpace($request.text)) { exit 10 }
Add-Type -AssemblyName System.Speech
$reader = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
  $voice = $reader.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -eq 'zh-CN' } | Select-Object -First 1
  if (-not $voice) { exit 11 }
  $reader.SelectVoice($voice.VoiceInfo.Name)
  $reader.Rate = [int]$request.rate
  $reader.SetOutputToDefaultAudioDevice()
  $reader.Speak([string]$request.text)
} finally { $reader.Dispose() }`

export function speakLocal(text, rate, done) {
  const exe = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const child = spawn(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', LOCAL], { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'] })
  child.on('error', () => {})
  child.stdin.on('error', () => {})
  child.once('close', code => done(code ?? 2))
  child.stdin.end(JSON.stringify({ text, rate: Math.max(-10, Math.min(10, Math.round(rate / 3))) }), 'utf8')
  return () => child.kill()
}

// Synthesize the next segment while the current one plays, so speech starts quickly.
export function speakReply(text, config, status, done) {
  let cancelled = false
  const cancels = new Set()
  const files = new Set()
  const controller = new AbortController()
  const finish = code => {
    if (cancelled) return
    cancelled = true
    controller.abort()
    cancels.clear()
    done(code)
  }
  const stop = () => {
    cancelled = true
    controller.abort()
    for (const cancel of cancels) cancel()
    cancels.clear()
  }
  const local = () => {
    status('已改用 Windows 本地语音')
    // 11 = no Chinese system voice; 12 tells the panel so, instead of "no reply found".
    const cancel = speakLocal(clean(text), config.rate, code => finish(code === 11 ? 12 : code))
    cancels.add(cancel)
  }
  ;(async () => {
    const parts = segments(text)
    if (!parts.length) return finish(10)
    if (config.provider !== 'edge') {
      status('正在使用 Windows 本地语音')
      return local()
    }
    if (!(await edgeReady())) {
      if (!cancelled) local()
      return
    }
    status('正在使用 Edge 在线语音')
    try {
      let next = synthesizeEdge(parts[0], config.voice, config.rate, controller.signal)
      for (let index = 0; index < parts.length; index++) {
        const file = await next
        files.add(file)
        if (cancelled) {
          remove(file)
          return
        }
        const played = new Promise(resolve => {
          const cancel = playFile(file, resolve)
          cancels.add(cancel)
        })
        next = index + 1 < parts.length ? synthesizeEdge(parts[index + 1], config.voice, config.rate, controller.signal) : Promise.resolve(null)
        const code = await played
        remove(file)
        files.delete(file)
        if (cancelled) return
        if (code !== 0) throw new Error(`player ${code}`)
      }
      finish(0)
    } catch (error) {
      if (cancelled) return
      for (const file of files) remove(file)
      files.clear()
      if (String(error?.message).includes('python')) status('未安装在线语音，已改用本地语音')
      else status('Edge 语音暂不可用，已改用本地语音')
      local()
    }
  })()
  return stop
}
