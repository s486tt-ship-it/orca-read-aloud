import { spawn } from 'node:child_process'
import { existsSync, readdirSync, mkdtempSync, rm } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { nativeTools } from '../native/tools.mjs'

const PYTHON = fileURLToPath(new URL('./edge.py', import.meta.url))
let workingPython

function candidates() {
  const paths = new Set()
  const local = process.env.LOCALAPPDATA
  if (local) {
    for (const base of [join(local, 'Python'), join(local, 'Programs', 'Python')]) {
      try {
        for (const name of readdirSync(base).sort().reverse()) {
          const exe = join(base, name, 'python.exe')
          if (existsSync(exe)) paths.add(exe)
        }
      } catch { /* This install location is optional. */ }
    }
  }
  return [...paths, 'python', 'py', 'python3']
}

// Each process handles one request at a time. Exit, timeout and cancellation all settle it.
function channel(command, args, onPosition = () => {}) {
  const child = spawn(command, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
  const lines = createInterface({ input: child.stdout })
  let pending, timer, closed = false, paused = false, started = false
  let cues = []
  function complete(code) {
    clearTimeout(timer)
    const resolve = pending
    pending = undefined
    resolve?.(code)
  }
  function close() {
    if (closed) return
    closed = true
    complete(2)
    child.kill()
  }
  function arm() {
    clearTimeout(timer)
    if (pending && !(paused && started)) timer = setTimeout(close, started ? 8000 : 18000)
  }
  function send(line) {
    if (!closed && child.stdin.writable) child.stdin.write(line + '\n')
  }
  lines.on('line', line => {
    if (closed || !pending) return
    const [kind, a, b] = line.split(' ')
    if (kind === 'CUE') {
      cues.push({ time: Number(a) / 1000, index: Number(b) })
    } else if (kind === 'POS') {
      started = true
      arm()
      onPosition(Number(a) / 1000, Number(b) / 1000, cues)
    } else if (kind === 'END') complete(Number(a))
  })
  child.on('error', close)
  child.stdin.on('error', close)
  child.on('close', () => { closed = true; complete(2) })
  return {
    send, close,
    get cues() { return cues },
    pause(value) {
      paused = value
      send('PAUSE ' + Number(value))
      arm()
    },
    request(line, timings = []) {
      if (closed || pending) return Promise.resolve(2)
      cues = timings
      return new Promise(resolve => {
        pending = resolve
        started = false
        arm()
        send(line)
      })
    }
  }
}

export function createAudio(onPosition) {
  let edge, player, dir, closed = false, serial = 0
  const timings = new Map()
  async function connect() {
    const commands = new Set([workingPython, ...candidates()])
    for (const command of commands) {
      if (closed) return false
      if (!command) continue
      const args = command === 'py' ? ['-3'] : []
      edge = channel(command, [...args, '-u', PYTHON])
      if (await edge.request('PING') === 0) {
        workingPython = command
        return true
      }
      edge.close()
    }
    return false
  }
  return {
    async prepare(text, config) {
      if (closed) return null
      if (!edge && !(await connect())) return null
      if (closed) return null
      if (!dir) dir = mkdtempSync(join(tmpdir(), 'orca-speech-'))
      const path = join(dir, ++serial + '.mp3')
      const code = await edge.request(JSON.stringify({ text, path, voice: config.voice, rate: config.rate }))
      if (code !== 0 || closed) return null
      timings.set(path, edge.cues)
      return path
    },
    play(text, file, config, fraction, paused) {
      if (closed) return Promise.resolve(2)
      if (!player) player = channel(nativeTools().player, ['--play'], onPosition)
      player.send('VOL ' + config.volume)
      player.pause(paused)
      const encoded = Buffer.from(file || text, 'utf8').toString('base64')
      const rate = Math.round(config.rate / 5)
      const offset = Math.min(9999, Math.round(fraction * 10000))
      const fields = [file ? 'FILE' : 'LOCAL', offset, rate, encoded]
      if (!file) fields.push(config.language || 'zh-CN')
      return player.request(fields.join(' '), timings.get(file))
    },
    pause(value) { player?.pause(value) },
    seek(fraction) { player?.send('SEEK ' + Math.round(fraction * 10000)) },
    volume(value) { player?.send('VOL ' + value) },
    release(path) {
      timings.delete(path)
      if (path) rm(path, { force: true }, () => {})
    },
    close() {
      if (closed) return
      closed = true
      edge?.close()
      player?.close()
      if (dir) rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 }, () => {})
    }
  }
}
