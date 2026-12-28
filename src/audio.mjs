import { spawn } from 'node:child_process'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { nativeTools, reserveAudio } from '../native/tools.mjs'

const PYTHON = fileURLToPath(new URL('./edge.py', import.meta.url))
// 仅 LOCAL 正常合成后没有 PCM，进程仍可接收下一段。退出、超时和解码失败仍为 2。
export const EMPTY_LOCAL_AUDIO = 13
let workingPython
const closing = new Set()

export async function drainAudio() {
  await Promise.all([...closing])
}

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
  const exited = new Promise(resolve => child.once('close', resolve))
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
    if (!closed) {
      closed = true
      complete(2)
      child.stdin.destroy()
      child.kill()
    }
    return exited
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
    // END follows the file's close. On cancellation/error wait for the
    // process and its pipes too, without stalling the next reading.
    settled() { return closed ? exited : undefined },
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
  let edge, player, closed = false, done
  const files = new Map()
  function release(path) {
    const entry = files.get(path)
    if (!entry) return
    // Only files reserved by this instance can be released, exactly once.
    entry.removing ??= Promise.resolve(entry.busy).then(() => entry.release())
      .finally(() => files.delete(path))
    return entry.removing
  }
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
      await edge.close()
      edge = undefined
    }
    return false
  }
  return {
    async prepare(text, config) {
      if (closed) return null
      if (!edge && !(await connect())) return null
      if (closed) return null
      const entry = reserveAudio()
      const { path, key } = entry
      files.set(path, entry)
      try {
        const request = JSON.stringify({ text, path, key, voice: config.voice, rate: config.rate })
        entry.busy = edge.request(request).then(async code => {
          await edge.settled()
          return code
        })
        const code = await entry.busy
        if (code !== 0 || closed || !statSync(path).size) return null
        entry.cues = edge.cues
        return path
      } finally {
        if (!entry.cues && !closed) release(path)
      }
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
      const entry = files.get(file)
      const playing = player.request(fields.join(' '), entry?.cues)
      if (entry) entry.busy = playing.then(() => player.settled())
      return playing
    },
    pause(value) { player?.pause(value) },
    seek(fraction) { player?.send('SEEK ' + Math.round(fraction * 10000)) },
    volume(value) { player?.send('VOL ' + value) },
    release,
    close() {
      if (closed) return done
      closed = true
      done = Promise.all([edge?.close(), player?.close()])
        .then(() => Promise.all([...files.keys()].map(release)))
        .finally(() => closing.delete(done))
      closing.add(done)
      return done
    }
  }
}
