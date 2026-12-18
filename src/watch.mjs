import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

// Arm only on a live turn. A newly opened history or a scrolled-in row cannot trigger speech.
export function newTurn() {
  let chat, armed = false, candidate, stable = 0, previous, retries = 0
  return (page, status, key, enabled) => {
    if (chat !== page || !enabled || page === '-') {
      chat = page
      armed = false
      previous = undefined
      stable = 0
    }
    if (!enabled || page === '-') return
    if (status === 'busy') {
      if (!armed) previous = key
      armed = true
      stable = retries = 0
      return
    }
    if (!armed) return
    if (++retries > 12) { armed = false; return }
    if (key === '-' || key === previous) { stable = 0; return }
    if (key !== candidate) { candidate = key; stable = 0 }
    if (++stable >= 3) {
      armed = false
      return key
    }
  }
}

export function watch(onReply, onChange, onStop, enabled, onFail = () => {}) {
  const binary = fileURLToPath(new URL('../native/ReplyButtons.exe', import.meta.url))
  let child, retry, closed = false, lastChat, failures = 0
  let pendingLatest
  function send(line) {
    if (child?.stdin.writable) child.stdin.write(line + '\n')
  }
  function env() {
    // The helper writes a small, self-trimming log that makes "click did nothing" diagnosable.
    try {
      const dir = join(tmpdir(), 'orca-read-aloud')
      mkdirSync(dir, { recursive: true })
      return { ...process.env, READALOUD_LOG: process.env.READALOUD_LOG || join(dir, 'helper.log') }
    } catch {
      return process.env
    }
  }
  function launch() {
    const turn = newTurn()
    child = spawn(binary, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: env() })
    child.on('error', () => onChange('朗读助手启动失败'))
    child.stdin.on('error', () => {})
    const lines = createInterface({ input: child.stdout })
    send('AUTO ' + Number(enabled))
    lines.on('line', line => {
      if (closed) return
      const [event, id, status, key] = line.split(' ')
      if (event === 'SCAN') {
        failures = 0
        if (lastChat && lastChat !== id) onStop()
        lastChat = id
        onChange(id === '-' ? '等待打开聊天窗口' : '已连接当前聊天')
        const read = turn(id, status, key, enabled)
        if (read) send('READ ' + read)
      } else if (event === 'STOP') onStop(id)
      else if (event === 'LATEST') {
        const resolve = pendingLatest
        pendingLatest = undefined
        resolve?.(id && id !== '-' ? Buffer.from(status || '', 'base64').toString('utf8') : null)
      } else if (event === 'ERROR') onChange('聊天窗口暂时不可用')
      else if (event === 'EMPTY') onFail('这条回复没有可朗读的文字')
      else if (event === 'MISS') onFail('没能定位这条回复，请在回复可见时重试')
      else if (event === 'SELECT') {
        const text = Buffer.from(status || '', 'base64').toString('utf8')
        if (text.trim()) onReply(id && id !== '-' ? id : '', text, false)
      } else if (event === 'MANUAL' || (enabled && event === 'AUTO')) {
        onReply(id, Buffer.from(status, 'base64').toString('utf8'), event === 'AUTO')
      }
    })
    child.on('close', () => {
      if (closed) return
      onChange('正在重新连接聊天窗口')
      retry = setTimeout(launch, Math.min(30000, 1000 * 2 ** Math.min(5, failures++)))
    })
  }
  launch()
  return {
    playing(id) { send('PLAY ' + (id || '')) },
    setAuto(value) { enabled = value; send('AUTO ' + Number(value)) },
    latest() {
      return new Promise(resolve => {
        pendingLatest = resolve
        send('LATEST')
        setTimeout(() => {
          if (pendingLatest === resolve) {
            pendingLatest = undefined
            resolve(null)
          }
        }, 4000)
      })
    },
    close() { closed = true; clearTimeout(retry); pendingLatest = undefined; child.stdin.end(); child.kill() }
  }
}
