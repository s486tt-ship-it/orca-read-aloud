import type { OrcaWorkerApi } from 'orca/worker'
import { readClipboard } from './clipboard.mjs'
import { initial, type Source, type State } from './protocol'
import { clampVolume, RATES, readConfig, type Config } from './settings'
import { speakReply } from './speech.mjs'
import { watch } from './watch.mjs'

type Speak = (text: string, config: Config, status: (message: string) => void, done: (code: number) => void) => () => void
type Monitor = { close(): void; latest(): Promise<string | null>; playing(id?: string): void; setAuto(enabled: boolean): void }
type Connect = (
  reply: (id: string, text: string, auto: boolean) => void,
  change: (message: string) => void,
  stop: (id?: string) => void,
  enabled: boolean,
  fail: (message: string) => void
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
  let state: State = { ...initial, config }
  let active: { cancel: () => void; id?: string; auto: boolean } | undefined
  let monitor: Monitor | undefined

  function update(patch: Partial<State>) {
    state = { ...state, ...patch, config }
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
    return update({ playing: !!active, message })
  }
  function stop() {
    const current = active
    active = undefined
    current?.cancel()
    return report('已停止')
  }
  function begin(text: string, id?: string, auto = false) {
    if (active) return state
    if (!text.trim()) return report(results[10])
    const job: { cancel: () => void; id?: string; auto: boolean } = { cancel: () => {}, id, auto }
    active = job
    monitor?.playing(id)
    update({ playing: true, message: auto ? '自动朗读中' : '正在朗读' })
    bar(state.message, true)
    job.cancel = speak(text, config,
      message => { if (active === job) update({ message }) },
      code => {
        if (active !== job) return
        active = undefined
        report(results[code] ?? '朗读失败')
      })
    return state
  }
  function reply(id: string, text: string, auto: boolean) {
    if (auto && (!config.autoRead || active)) return
    if (active) stop()
    begin(text, id, auto)
  }
  async function readLatest() {
    const text = await monitor?.latest()
    if (!text) return report(results[11])
    return begin(text)
  }
  function apply(next: Config) {
    config = next
    monitor?.setAuto(next.autoRead)
    if (!next.autoRead && active?.auto) stop()
    return update({ config })
  }

  orca.commands.register('toggle', async () => {
    if (active) stop()
    else await readLatest()
  })
  orca.panels.handle('speech.get', () => state)
  orca.panels.handle('speech.stop', stop)
  orca.panels.handle('speech.clipboard', async () => ({ text: await clipboard() }))
  orca.panels.handle('speech.start', (input: Source) => input?.source === 'text' ? begin(String(input.text || '')) : readLatest())
  // A dragged slider sends several patches quickly; queue them so the last one always wins.
  let configuring = Promise.resolve()
  orca.panels.handle('speech.configure', (patch: Partial<Config>) => {
    const result = configuring.then(async () => {
      const next: Config = {
        autoRead: typeof patch.autoRead === 'boolean' ? patch.autoRead : config.autoRead,
        provider: patch.provider === 'local' || patch.provider === 'edge' ? patch.provider : config.provider,
        voice: typeof patch.voice === 'string' && patch.voice ? patch.voice : config.voice,
        rate: typeof patch.rate === 'number' && RATES.includes(patch.rate) ? patch.rate : config.rate,
        volume: clampVolume(patch.volume) ?? config.volume
      }
      for (const key of ['autoRead', 'provider', 'voice', 'rate', 'volume'] as const) {
        if (next[key] !== config[key]) await orca.settings.set(key, next[key])
      }
      return apply(next)
    })
    configuring = result.then(() => {}, () => {})
    return result
  })
  orca.settings.onDidChange(() => { void readConfig(orca.settings).then(apply) })
  if (connect) {
    monitor = connect(reply, connection => {
      if (connection !== state.connection) update({ connection })
    }, id => {
      // A stop for another reply must not interrupt the current one; an untagged
      // speech (panel or Ctrl+Alt+R) has no id and accepts any stop from the overlay.
      if (!active) return
      if (id && active.id && id !== active.id) return
      stop()
    }, config.autoRead, message => {
      if (!active) report(message)
      void orca.log(`朗读提示：${message}`)
    })
  }
  return () => {
    monitor?.close()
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
