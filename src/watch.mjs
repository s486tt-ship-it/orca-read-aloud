import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { nativeTools } from '../native/tools.mjs'
import { inbox } from './history.mjs'

// Lazy images can change both the number of UIA object characters and the
// surrounding line breaks. Keep the original offsets and also identify the
// same span in the layout-independent text, without sending the text back.
function sourceMap(text) {
  const offsets = new Uint32Array(text.length + 1)
  const layout = /[\uFFFC\r\n\t ]/
  for (let i = 0; i < text.length; i++) offsets[i + 1] = offsets[i] + Number(!layout.test(text[i]))
  const digest = createHash('sha256').update(text.replace(/[\uFFFC\r\n\t ]/g, ''), 'utf16le').digest('base64')
  return { text, offsets, digest }
}

// Arm only on a live turn. A newly opened history or a scrolled-in row cannot trigger speech.
export function newTurn() {
  // Remember visible history even when a busy frame temporarily lacks its last row.
  const history = new Map()
  let chat, armed = false, candidate, stable = 0, retries = 0
  return (page, status, key, enabled) => {
    if (chat !== page || !enabled || page === '-') {
      chat = page
      armed = false
      stable = 0
    }
    if (!enabled || page === '-') return
    let seen = history.get(page)
    if (!seen) {
      if (history.size >= 32) history.delete(history.keys().next().value)
      seen = new Set()
      history.set(page, seen)
    }
    function remember() {
      if (key === '-' || seen.has(key)) return
      if (seen.size >= 256) seen.delete(seen.values().next().value)
      seen.add(key)
    }
    if (status === 'busy') {
      if (!armed) remember()
      armed = true
      stable = retries = 0
      return
    }
    if (!armed || ++retries > 12) {
      armed = false
      remember()
      return
    }
    if (key === '-' || seen.has(key)) { stable = 0; return }
    if (key !== candidate) { candidate = key; stable = 0 }
    if (++stable >= 3) {
      armed = false
      remember()
      return key
    }
  }
}

/** @param {((message: string) => void)=} onFail */
export function watch(onReply, onChange, onStop, enabled, onFail, start = spawn, onProjectChange = (_previous, _current) => {}) {
  const binary = nativeTools().helper
  let child, retry, closed = false, lastChat, failures = 0
  let pendingLatest, sequence = 0, selection = true, playing = ''
  let mark = ''
  // A job survives pauses, empty ranges, tracking settings and workspace switches.
  // The same reply read again is a different job. Never retain its text here.
  const sessions = new WeakMap()
  let session, nextSession = 0, workspaceEpoch = 0
  let notify, location, receipt, locationTimer, nextReveal = 0
  function clearLocation(value = undefined) {
    clearTimeout(locationTimer)
    receipt = undefined
    location = value
  }
  function finishLocation(value) {
    clearLocation(value)
    if (value === 'located') {
      session.detached = false
      locationTimer = setTimeout(() => { clearLocation(); notify?.() }, 2200)
    }
    notify?.()
  }
  function requestLocation() {
    receipt = String(++nextReveal)
    send('REVEAL ' + session.id + ' ' + receipt)
  }
  function sendSession() {
    if (!session) return
    send('SESSION ' + session.id + ' ' + Number(session.detached))
    if (session.returning) send('RESTORE ' + session.id)
  }
  let origin
  let trackingFill = false
  let turn, requestedAuto, manualKey, latestKey, latestRecord, records
  function settleLatest(text = null) {
    if (!pendingLatest) return
    clearTimeout(pendingLatest.timer)
    pendingLatest.resolve(text)
    pendingLatest = undefined
  }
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
    records?.reset()
    turn = newTurn()
    requestedAuto = manualKey = undefined
    child = start(binary, [], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: env() })
    child.on('error', () => onChange('朗读助手启动失败'))
    child.stdin.on('error', () => {})
    const lines = createInterface({ input: child.stdout })
    if (workspaceEpoch) send('WORKSPACE ' + workspaceEpoch)
    send('AUTO ' + Number(enabled))
    send('SELECT ' + Number(selection))
    send('PLAY ' + playing)
    send('FILL ' + Number(trackingFill))
    sendSession()
    if (mark) send(mark)
    const launched = child
    lines.on('line', line => {
      if (closed || child !== launched) return
      const [event, id, status, key, epoch] = line.split(' ')
      if (event === 'PICKED') {
        if (enabled) records?.receive(id, status)
        return
      }
      if (event === 'SELECT' && epoch !== undefined && epoch !== String(workspaceEpoch)) return
      if (event === 'DETACHED') {
        if (session?.id !== id || !session) return
        session.detached = true
        finishLocation('manual')
      } else if (event === 'LOCATED' || event === 'MISSING') {
        if (!session || session.id !== id || !receipt || receipt !== status) return
        finishLocation(event === 'LOCATED' ? 'located' : 'missing')
      } else if (event === 'SCAN') {
        const catalog = / book=([^ ]+)/.exec(line)?.[1]
        if (catalog && !catalog.startsWith(workspaceEpoch + ':')) return
        failures = 0
        if (id === '-' || (lastChat && lastChat !== id)) {
          requestedAuto = manualKey = undefined
          settleLatest()
          if (id !== '-') onProjectChange(lastChat, id, !!catalog)
        }
        if (id !== '-') lastChat = id
        if (status === 'busy' || key !== requestedAuto) requestedAuto = undefined
        if (status === 'busy') manualKey = undefined
        const locale = / locale=([a-zA-Z-]+)(?: |$)/.exec(line)?.[1]
        onChange(id === '-' ? '等待打开聊天窗口' : '已连接当前聊天', locale)
        if (records && catalog && records.ready()) {
          requestedAuto = undefined
          turn('-', 'idle', '-', enabled)
          records.scan(id, status, catalog, enabled, workspaceEpoch)
          return
        }
        records?.reset()
        const read = turn(id, status, key, enabled)
        if (read && read !== manualKey) {
          requestedAuto = read
          send('READ ' + read)
        }
      } else if (event === 'STOP') onStop(id)
      else if (event === 'LATEST') {
        if (!pendingLatest || id !== pendingLatest.id) return
        if (!status || status === '-') return settleLatest()
        latestKey = key
        if (key) manualKey = key
        const text = Buffer.from(status, 'base64').toString('utf8')
        latestRecord = records?.identify(key, text)
        settleLatest(text)
      } else if (event === 'ERROR') onChange('聊天窗口暂时不可用')
      else if (event === 'EMPTY') onFail?.('这条回复没有可朗读的文字')
      else if (event === 'MISS') onFail?.('没能定位这条回复，请在回复可见时重试')
      else if (event === 'MANUAL' || (event === 'SELECT' && selection) || event === 'AUTO') {
        const auto = event === 'AUTO'
        if (!id || !status || (auto && (!enabled || id !== requestedAuto || id === manualKey))) return
        const text = Buffer.from(status, 'base64').toString('utf8')
        if (!text.trim()) return
        if (!auto) manualKey = id
        requestedAuto = undefined
        const replyId = id === '-' ? '' : id
        // The selected text starts at its own origin, not at the start of the reply.
        if (event === 'SELECT') onReply(replyId, text, false, key || '')
        else if (!auto && records) onReply(replyId, text, false, undefined, records.identify(replyId, text))
        else onReply(replyId, text, auto)
      }
    })
    child.on('close', () => {
      settleLatest()
      if (closed) return
      if (receipt) finishLocation('missing')
      onChange('正在重新连接聊天窗口')
      retry = setTimeout(launch, Math.min(30000, 1000 * 2 ** Math.min(5, failures++)))
    })
  }
  launch()
  return {
    playing(id) { playing = id || ''; send('PLAY ' + playing) },
    bindHistory(book, workspace, layout) {
      records = { ...inbox(book, workspace, layout, send, onReply), ready: () => !!workspace() }
    },
    latestRecord: () => latestRecord,
    release(job) {
      const ended = sessions.get(job)
      if (ended?.selection) send('RELEASE ' + ended.id)
      sessions.delete(job)
    },
    highlight(source, range, color = '', original = '', job = undefined, anchor = undefined) {
      const fresh = job && !sessions.has(job)
      if (fresh) sessions.set(job, { id: String(++nextSession), detached: false, selection: anchor })
      const active = job && sessions.get(job)
      if (active !== session) {
        clearLocation()
        session = active
        sendSession()
        if (fresh && active.selection) send('BIND ' + active.id + ' ' + active.selection)
        if (active) mark = ''
      }
      const tint = /^#[0-9a-f]{6}$/i.test(color) ? ' ' + color : ''
      let next = source && range ? 'MARK ' + source + ' ' + range.start + ' ' + range.end + tint : ''
      if (next && original) {
        if (origin?.text !== original) origin = sourceMap(original)
        const { offsets, digest } = origin
        next += (tint ? '' : ' #348BFF') + ' ' + offsets[range.start] + ' ' + offsets[range.end] + ' ' + digest
      } else origin = undefined
      if (mark === next) return
      mark = next
      send(mark || 'MARK -')
      if (!mark) clearLocation()
      else if (receipt) requestLocation()
      else if (location === 'located') clearLocation()
    },
    location() { return mark && session ? location ?? (session.detached ? 'manual' : undefined) : undefined },
    onLocation(callback) { notify = callback },
    reveal() {
      if (closed || !mark) return
      if (!session) return send('REVEAL')
      clearLocation('locating')
      requestLocation()
      locationTimer = setTimeout(() => {
        send('CANCEL ' + session.id + ' ' + receipt)
        finishLocation('missing')
      }, 4000)
      notify?.()
    },
    setTrackingFill(value) {
      if (trackingFill === value) return
      trackingFill = value
      send('FILL ' + Number(value))
    },
    setSelection(value) {
      if (selection === value) return
      selection = value
      send('SELECT ' + Number(value))
    },
    cancelLatest: () => settleLatest(),
    cancelAuto(hold = false) {
      records?.cancel(hold)
      requestedAuto = undefined
      turn('-', 'idle', '-', enabled)
    },
    resetWorkspace() {
      records?.reset()
      // Only a host workspace event parks a job. A SCAN change alone may
      // be a different conversation containing a copy of the same answer.
      send('WORKSPACE ' + ++workspaceEpoch)
      if (session) session.returning = true
      lastChat = manualKey = requestedAuto = undefined
      settleLatest()
      turn('-', 'idle', '-', enabled)
    },
    setAuto(value) {
      if (enabled === value) return
      records?.cancel(!value)
      records?.reset()
      enabled = value
      turn = newTurn()
      requestedAuto = undefined
      send('AUTO ' + Number(value))
    },
    latestKey() { return latestKey },
    latest() {
      if (closed || !child.stdin.writable) return Promise.resolve(null)
      if (pendingLatest) return pendingLatest.promise
      latestKey = undefined
      latestRecord = undefined
      const id = String(++sequence)
      let complete
      const promise = new Promise(/** @param {(text: string | null) => void} resolve */ resolve => { complete = resolve })
      pendingLatest = { id, promise, resolve: complete, timer: setTimeout(settleLatest, 4000) }
      send('LATEST ' + id)
      return promise
    },
    close() {
      closed = true
      clearLocation()
      clearTimeout(retry)
      settleLatest()
      child.stdin.end()
      child.kill()
    }
  }
}
