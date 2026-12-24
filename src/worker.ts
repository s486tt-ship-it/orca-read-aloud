import type { OrcaWorkerApi } from 'orca/worker'
import { readClipboard } from './clipboard.mjs'
import { initial, type Source, type State, type Control, type Playback } from './protocol'
import { normalize, readConfig, safeConfig, type Config } from './settings'
import { speakReply } from './speech.mjs'
import { watch } from './watch.mjs'

type Session = (() => void) & { control?(input: Control): void; configure?(next: Config): void }
type Speak = (
  text: string, config: Config, status: (message: string) => void,
  done: (code: number) => void, progress: (value: Playback) => void
) => Session
type Monitor = {
  close(): void
  latest(): Promise<string | null>
  latestKey?(): string | undefined
  playing(id?: string): void
  setAuto(enabled: boolean): void
  setSelection?(value: boolean): void
  cancelLatest?(): void
}
type Connect = (
  reply: (id: string, text: string, auto: boolean) => void,
  change: (message: string) => void,
  stop: (id?: string) => void,
  enabled: boolean,
  fail: (message: string) => void,
  start?: (...args: any[]) => any,
  projectChange?: (previous: string, current: string) => void
) => Monitor
const results: Record<number, string> = {
  0: '朗读完成', 2: '播放已中断', 10: '没有可朗读的文字', 11: '没有找到已完成的回复', 12: '没有可用的 Windows 中文语音'
}
let cleanup: (() => void) | undefined

export function register(
  orca: OrcaWorkerApi,
  speak: Speak,
  connect?: Connect,
  start: Config = initial.config,
  clipboard: () => Promise<string> = readClipboard
) {
  let config = start
  let state: State = { ...initial, config, settingsError: start === safeConfig }
  type Job = { cancel: Session; id?: string; auto: boolean }
  let active: Job | undefined
  let monitor: Monitor | undefined
  let disposed = false
  let suspendedProject: string | undefined
  let suspendedPaused = false
  let request = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  const queue: { id: string; text: string }[] = []

  function update(patch: Partial<State>) {
    if (disposed) return state
    state = { ...state, ...patch, config, queued: queue.length, revision: state.revision + 1 }
    orca.panels.post('speech.changed', state)
    return state
  }
  function bar(message: string, playing: boolean) {
    const failed = !playing && !['已停止', '朗读完成', '准备就绪'].includes(message)
    void orca.host.call('statusBar.update', {
      id: 'reader', icon: playing ? 'stop' : 'play', text: playing ? '停止' : '朗读',
      tone: playing ? 'accent' : failed ? 'warning' : 'neutral',
      tooltip: playing ? `正在朗读：${message} · 点击停止 (Ctrl+Alt+R)` : `${message} · 朗读上一条回复 (Ctrl+Alt+R)`
    }).catch(() => orca.log('无法更新朗读状态栏'))
  }
  function report(message: string) {
    monitor?.playing(active?.id)
    bar(message, !!active)
    return update({ playing: !!active, fetching: false, playback: null, message })
  }
  function stop() {
    request++
    monitor?.cancelLatest?.()
    queue.length = 0
    suspendedProject = undefined
    suspendedPaused = false
    const current = active
    active = undefined
    current?.cancel()
    return report('已停止')
  }
  function begin(text: string, id?: string, auto = false): State {
    if (active || disposed) return state
    if (!text.trim()) return report(results[10])
    const job: Job = { cancel: () => {}, id, auto }
    active = job
    report(auto ? '自动朗读中' : '正在朗读')
    job.cancel = speak(text, config,
      message => {
        if (active === job && message !== state.message) update({ message })
      },
      code => {
        if (active !== job) return
        active = undefined
        suspendedProject = undefined
        suspendedPaused = false
        if (code !== 0 && code !== 10) queue.length = 0
        const next = queue.shift()
        if (next) begin(next.text, next.id, true)
        else report(results[code] ?? '朗读失败')
      },
      playback => { if (active === job) update({ playback }) })
    return state
  }
  function reply(id: string, text: string, auto: boolean) {
    if (disposed || !text.trim()) return
    if (auto) {
      if (!config.autoRead || state.fetching || active?.id === id) return
      if (active && config.arrival === 'queue') {
        if (!queue.some(item => item.id === id)) queue.push({ id, text })
        update({})
        return
      }
      if (active && !(config.arrival === 'replace' && active.auto)) return
    }
    if (active || state.fetching) stop()
    begin(text, id, auto)
  }
  async function readLatest() {
    if (active || state.fetching) return state
    const token = ++request
    update({ fetching: true, message: '正在获取回复' })
    const text = await monitor?.latest().catch(() => null)
    if (disposed || token !== request) return state
    return text ? begin(text, monitor?.latestKey?.() ?? '') : report(results[11])
  }
  function apply(next: Config) {
    config = next
    monitor?.setAuto(next.autoRead)
    monitor?.setSelection?.(next.selection)
    if (!next.autoRead || next.arrival !== 'queue') queue.length = 0
    if (!next.autoRead && active?.auto) stop()
    else active?.cancel.configure?.(next)
    return update({})
  }
  function projectChange(previous: string, current: string) {
    if (!active || disposed) return
    if (current === suspendedProject) {
      suspendedProject = undefined
      if (!suspendedPaused) {
        active.cancel.control?.({ action: 'resume' })
        update({ message: '已恢复朗读' })
      } else update({ message: '已返回项目，朗读保持暂停' })
      suspendedPaused = false
      return
    }
    if (previous !== current && suspendedProject === undefined) {
      suspendedProject = previous
      suspendedPaused = state.playback?.paused ?? false
      if (!suspendedPaused) active.cancel.control?.({ action: 'pause' })
      update({ message: '切换项目，朗读已暂停' })
    }
  }

  orca.commands.register('toggle', async () => {
    if (active || state.fetching) stop()
    else await readLatest()
  })
  orca.panels.handle('speech.get', () => state)
  orca.panels.handle('speech.stop', stop)
  orca.panels.handle('speech.control', (input: Control) => {
    if (input.action === 'clearQueue') {
      queue.length = 0
      return update({})
    }
    active?.cancel.control?.(input)
    return state
  })
  orca.panels.handle('speech.clipboard', async () => ({ text: await clipboard() }))
  orca.panels.handle('speech.start', (input: Source) => {
    if (input?.source !== 'text') return readLatest()
    if (state.fetching) stop()
    return begin(String(input.text || ''))
  })

  // Serialize host notifications with panel writes, including readbacks from our own writes.
  let configuring = Promise.resolve()
  function schedule(operation: () => Promise<State>) {
    const result = configuring.then(() => disposed ? state : operation())
    configuring = result.then(() => {}, () => {})
    return result
  }
  function refresh() {
    return schedule(async () => {
      const next = await readConfig(orca.settings, config)
      if (disposed) return state
      clearTimeout(retry)
      if (next === config) {
        retry = setTimeout(refresh, 5000)
        return update({ settingsError: true })
      }
      if (state.settingsError) update({ settingsError: false })
      return apply(next)
    })
  }
  orca.panels.handle('speech.configure', (patch: Partial<Config>) => schedule(async () => {
    const next = normalize(patch, config)
    // Enforce an offline request before awaiting the host's persistence round trip.
    if (next.offlineOnly || next.provider === 'local') active?.cancel.configure?.(next)
    try {
      for (const key of Object.keys(next) as (keyof Config)[]) {
        if (next[key] !== config[key]) await orca.settings.set(key, next[key])
      }
    } catch (error) {
      void refresh()
      throw error
    }
    return apply(next)
  }))
  orca.settings.onDidChange(() => { void refresh() })
  if (state.settingsError) retry = setTimeout(refresh, 5000)
  if (connect) {
    monitor = connect(reply, connection => {
      if (connection !== state.connection) update({ connection })
    }, id => {
      if (id && active?.id && id !== active.id) return
      if (!id && active && active.id === undefined) {
        queue.length = 0
        update({})
        return
      }
      if (active || state.fetching) stop()
    }, config.autoRead, message => {
      if (!active && !state.fetching) report(message)
      void orca.log('朗读提示：' + message)
    }, undefined, projectChange)
    monitor.setSelection?.(config.selection)
  }
  return () => {
    disposed = true
    clearTimeout(retry)
    monitor?.close()
    queue.length = 0
    const current = active
    active = undefined
    current?.cancel()
  }
}

export default async function activate(orca: OrcaWorkerApi) {
  const config = await readConfig(orca.settings)
  cleanup = register(orca, speakReply, watch, config)
}

export function deactivate() {
  cleanup?.()
  cleanup = undefined
}
