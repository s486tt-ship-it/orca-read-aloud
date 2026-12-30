import type { OrcaWorkerApi } from 'orca/worker'
import { readClipboard } from './clipboard.mjs'
import { interfaceLanguages, resolveLanguage, speechOptions } from './languages'
import { developmentSync } from './manifest.mjs'
import { translator } from './messages'
import { initial, type Source, type State, type Control, type Playback, type Match } from './protocol'
import {
  normalize, readConfig, readVoices, rememberVoice, safeConfig, voiceStorageKey, type Config, type VoicePreferences
} from './settings'
import { speakReply } from './speech.mjs'
import { watch } from './watch.mjs'
import { history, openHistory, same } from './history.mjs'
import { drainAudio } from './audio.mjs'
import { startMaintenance, stopMaintenance } from '../native/tools.mjs'

type Session = (() => void) & {
  park?(): void
  control?(input: Control): void
  configure?(next: Config): void
  find?(query: string, hit: number): Match | null
  jumpTo?(segment: number, offset?: number): void
}
type Preferences = {
  book?: ReturnType<typeof history>
  voices?: VoicePreferences | null
  sync?: (locale: string) => void
  syncEnabled?: boolean
}
type Speak = (
  text: string, config: Config, status: (message: string) => void,
  done: (code: number, complete?: boolean) => void, progress: (value: Playback) => void
) => Session
type Receipt = { page: string; id: string; version: string; key: string; batch?: number }
type Monitor = {
  close(): void
  latest(): Promise<string | null>
  latestKey?(): string | undefined
  playing(id?: string): void
  highlight?(source?: string, range?: Playback['range'], color?: string, original?: string, session?: object, anchor?: string): void
  release?(job: object): void
  reveal?(): void
  location?(): State['location']
  onLocation?(notify: () => void): void
  setAuto(enabled: boolean): void
  setSelection?(value: boolean): void
  setTrackingFill?(value: boolean): void
  cancelLatest?(): void
  cancelAuto?(hold?: boolean): void
  bindHistory?(book: ReturnType<typeof history>, workspace: () => string, layout: (rows: Receipt[], page: string) => Receipt[]): void
  latestRecord?(): Receipt | undefined
  resetWorkspace?(): void
}
type Connect = (
  reply: (id: string, text: string, auto: boolean, source?: string, receipt?: Receipt) => void,
  change: (message: string, locale?: string) => void,
  stop: (id?: string) => void,
  enabled: boolean,
  fail: (message: string) => void,
  start?: (...args: any[]) => any,
  projectChange?: (previous: string, current: string, catalog?: boolean) => void
) => Monitor
const results: Record<number, string> = {
  0: '朗读完成', 2: '播放已中断', 10: '没有可朗读的文字', 11: '没有找到已完成的回复', 12: '缺少对应的 Windows 语音'
}
let cleanup: (() => void) | undefined

export function register(
  orca: OrcaWorkerApi,
  speak: Speak,
  connect?: Connect,
  start: Config = initial.config,
  clipboard: () => Promise<string> = readClipboard,
  preferences: Preferences = {}
) {
  const book = preferences.book ?? history()
  type Entry = { id: string; text: string; receipt?: Receipt }
  let nextJob = 0
  type Job = {
    number: number; cancel: Session; id?: string; source?: string; original?: string
    auto: boolean; manualPause: boolean; playback: Playback | null; receipt?: Receipt
    waitingForPage?: boolean
  }
  type Reader = { job?: Job; queue: Entry[] }
  let voices = { ...preferences.voices }
  if (start !== safeConfig) rememberVoice(voices, start.voice)
  let saved = start
  let orcaLocale = ''
  let monitor: Monitor | undefined
  let disposed = false
  let request = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  let focus: Reader = { queue: [] }
  const background = new Map<string, Reader>()
  let workspace: string | undefined
  let historyWorkspace = ''
  let pendingLocks = 0
  let checkingProvider = false
  let offlineError = false
  let chatTimer: ReturnType<typeof setTimeout> | undefined
  let syncTimer: ReturnType<typeof setTimeout> | undefined
  let syncedLocale = ''
  let previousQueue: Entry[] | undefined
  let config = effectiveConfig()
  let state: State = {
    ...initial, config, resumeVolume: start.volume || 100, settingsError: start === safeConfig,
    voiceStorageError: preferences.voices === null,
    ...(preferences.sync ? { syncSettings: !!preferences.syncEnabled } : {})
  }

  // Keep the last explicit host setting intact when another locale becomes active.
  function effectiveConfig(): Config {
    const { voice } = speechOptions(saved, orcaLocale || 'zh-CN', voices)
    const offlineOnly = saved.offlineOnly || pendingLocks > 0 || checkingProvider || offlineError
    return { ...saved, voice: voice.value, offlineOnly }
  }
  function playbackConfig(): Config {
    const language = config.language === 'auto' ? resolveLanguage(orcaLocale || 'zh-CN').value : config.language
    return { ...config, language }
  }
  function update(patch: Partial<State>) {
    if (disposed) return state
    state = {
      ...state, ...patch, config, orcaLocale, playing: !!focus.job, playback: focus.job?.playback ?? null,
      location: monitor?.location?.(),
      canLocate: !!(config.tracking && focus.job?.source && focus.job.playback?.range && monitor?.reveal),
      queued: focus.queue.length, suspended: background.size, revision: state.revision + 1,
      resumeVolume: config.volume || state.resumeVolume,
      offlinePending: pendingLocks > 0 || checkingProvider, offlineError
    }
    // Orca IPC rejects even optional keys if their value is undefined.
    if (state.location === undefined) delete state.location
    if (focus.job) state.jobId = focus.job.number
    else delete state.jobId
    orca.panels.post('speech.changed', state)
    if (preferences.sync && state.syncSettings && orcaLocale !== syncedLocale) scheduleSync(preferences.sync)
    return state
  }
  function bar(message: string, playing: boolean) {
    const t = translator(config.uiLanguage, orcaLocale || 'zh-CN')
    const paused = focus.job?.playback?.paused
    const failed = !playing && !['已停止', '朗读完成', '准备就绪', '切换项目，朗读已暂停'].includes(message)
    void orca.host.call('statusBar.update', {
      id: 'reader', icon: playing ? 'stop' : 'play', text: t(playing ? '停止' : '朗读'),
      tone: paused || failed ? 'warning' : playing ? 'accent' : 'neutral',
      tooltip: t(paused && message !== '播放中断，请点继续' ? '已暂停' : message) + ' · ' + t(playing ? '停止' : '朗读上一条回复') + ' (Ctrl+Alt+R)'
    }).catch(() => orca.log('无法更新朗读状态栏'))
  }
  function syncHighlight() {
    const job = config.tracking ? focus.job : undefined
    monitor?.highlight?.(job?.source, job?.playback?.range, config.trackingColor, job?.original, focus.job,
      focus.job?.source?.startsWith('@') ? focus.job.source : undefined)
  }
  function report(message: string) {
    monitor?.playing(focus.job?.id)
    syncHighlight()
    bar(message, !!focus.job)
    return update({ fetching: false, message })
  }
  function hold(reader: Reader) {
    if (reader.job?.receipt) book.finish(reader.job.receipt, false)
    for (const entry of reader.queue) if (entry.receipt) book.finish(entry.receipt, false)
  }
  function discard(reader: Reader) {
    const job = reader.job
    reader.job = undefined
    reader.queue.length = 0
    if (job) monitor?.release?.(job)
    job?.cancel()
  }
  function clearQueue() {
    clearTimeout(chatTimer)
    previousQueue = undefined
    focus.queue.length = 0
  }
  function stop(holdPending: boolean = true) {
    request++
    if (holdPending) hold(focus)
    clearQueue()
    monitor?.cancelLatest?.()
    monitor?.cancelAuto?.(holdPending)
    discard(focus)
    return report('已停止')
  }
  function advance(code: number) {
    const next = focus.queue.shift()
    return next ? begin(next.text, next.id, true, next.id, next.receipt) : report(results[code] ?? '朗读失败')
  }
  function parkOthers() {
    for (const reader of background.values()) reader.job?.cancel.park?.()
  }
  function begin(text: string, id?: string, auto = false, source = id, receipt?: Receipt): State {
    if (focus.job || disposed) return state
    if (!text.trim()) return report(results[10])
    // Preserve the paused session but release its devices if another workspace actually plays.
    parkOthers()
    const owner = focus
    const job: Job = { number: ++nextJob, cancel: () => {}, id, source, receipt, original: source ? text : undefined, auto, manualPause: false, playback: null }
    owner.job = job
    report(auto ? '自动朗读中' : '正在朗读')
    job.cancel = speak(text, playbackConfig(),
      message => {
        if (focus.job === job && message !== state.message) update({ message })
      },
      (code, complete) => {
        if (owner.job !== job || disposed) return
        // 失败仍可在下次进入会话时尝试，当前帧不循环重试。
        if (receipt && (code === 0 || code === 10)) book.finish(receipt, code === 0 && complete === true)
        monitor?.release?.(job)
        owner.job = undefined
        if (code !== 0 && code !== 10) owner.queue.length = 0
        if (focus === owner) advance(code)
        else if (!owner.queue.length) {
          for (const [key, reader] of background) if (reader === owner) background.delete(key)
          update({})
        }
      },
      playback => {
        if (owner.job !== job) return
        const changed = job.playback?.paused !== playback.paused
        job.playback = playback
        if (focus !== owner) return
        syncHighlight()
        if (changed) bar(state.message, true)
        update({})
      })
    return state
  }
  function layout(rows: Receipt[], page: string) {
    const { job } = focus
    const current = rows.find(row => same(row, job?.receipt))
    if (job?.auto && job.receipt && (job.receipt.page !== page || (job.waitingForPage && rows.length && !current))) {
      // 同一项目内已切到别的聊天。保留未完成的记录，回原对话重新核对后再读。
      if (job.manualPause) book.finish(job.receipt, false)
      stop(false)
      return []
    }
    // 只有同一对话、同一消息及版本均吻合，才复用待播和定位信息。
    let changed = false
    if (previousQueue?.some(entry => rows.some(row => same(row, entry.receipt)))) {
      clearTimeout(chatTimer)
      focus.queue = previousQueue
      previousQueue = undefined
      changed = true
    }
    if (job && current && current.key !== job.id) {
      job.source = job.id = current.key
      monitor?.playing(job.id)
      syncHighlight()
    }
    if (job?.waitingForPage && current) {
      job.waitingForPage = false
      if (!job.manualPause && !job.playback?.interruption) {
        parkOthers()
        job.cancel.control?.({ action: 'resume' })
        report('已恢复朗读')
      }
    }
    for (let index = 0; index < focus.queue.length; index++) {
      const entry = focus.queue[index]
      const ref = entry.receipt
      if (!ref) continue
      const row = rows.find(row => row.page === ref.page && row.id === ref.id)
      if (same(row, ref) && row) entry.id = row.key
      else if (rows.length || page !== ref.page) {
        // 先撤下过期行及后续行。重新按顺序取文，前一条即使此刻播完也不能越过新版。
        focus.queue.splice(index)
        monitor?.cancelAuto?.()
        changed = true
        break
      }
    }
    if (changed) update({})
    return [job, ...focus.queue].flatMap(entry => entry?.receipt ? [entry.receipt] : [])
  }
  function reply(id: string, text: string, auto: boolean, source?: string, receipt?: Receipt) {
    if (disposed || !text.trim()) return
    const { job, queue } = focus
    if (auto) {
      if (state.fetching && receipt) monitor?.cancelAuto?.()
      if (!config.autoRead || state.fetching || (receipt ? same(job?.receipt, receipt) : job?.id === id)) return
      const batch = receipt?.batch !== undefined && receipt.page === job?.receipt?.page &&
        (receipt.batch === job.receipt.batch || receipt.id === job.receipt.id)
      if (job && (config.arrival === 'queue' || batch)) {
        if (!queue.some(item => receipt ? same(item.receipt, receipt) : item.id === id)) queue.push({ id, text, receipt })
        update({})
        return
      }
      if (job && !(config.arrival === 'replace' && job.auto && !job.manualPause && !job.playback?.interruption)) {
        if (receipt) book.finish(receipt, false)
        return
      }
    }
    if (job || state.fetching) {
      if (auto) hold(focus)
      // 点另一条重读只中断当前播放器，未读项仍可按顺序重新取回。
      stop(false)
    }
    begin(text, id, auto, source, receipt)
  }
  async function readLatest() {
    if (focus.job || state.fetching) return state
    const token = ++request
    update({ fetching: true, message: '正在获取回复' })
    const text = await monitor?.latest().catch(() => null)
    if (disposed || token !== request) return state
    return text ? begin(text, monitor?.latestKey?.() ?? '', false, undefined, monitor?.latestRecord?.()) : report(results[11])
  }
  function switchReader(previous: string, current: string) {
    if (disposed || previous === current) return
    clearTimeout(chatTimer)
    request++
    monitor?.cancelLatest?.()
    monitor?.cancelAuto?.()
    const leaving = focus
    if (previousQueue) leaving.queue = previousQueue
    previousQueue = undefined
    focus = background.get(current) ?? { queue: [] }
    background.delete(current)
    if (leaving.job || leaving.queue.length) {
      background.set(previous, leaving)
      if (leaving.job && !leaving.job.manualPause) leaving.job.cancel.control?.({ action: 'pause' })
    }
    const job = focus.job
    if (job) {
      if (job.auto && job.receipt) {
        // 工作区事件早于聊天扫描，不能先放出上一会话的音频。
        job.waitingForPage = true
      } else if (!job.manualPause && !job.playback?.interruption) {
        parkOthers()
        job.cancel.control?.({ action: 'resume' })
      }
      report(job.playback?.interruption === 'voice' ? results[12] : job.playback?.interruption ? '播放中断，请点继续'
        : job.manualPause || job.waitingForPage ? '已返回项目，朗读保持暂停' : '已恢复朗读')
    } else if (focus.queue.length) advance(0)
    else report(background.size ? '切换项目，朗读已暂停' : '准备就绪')
  }
  // The host sends the initial focus and repeats it on terminal renames. UIA IDs can
  // change every time the chat is mounted, so they are only a fallback for older hosts.
  const workspaceChange = orca.events.on('workspace.changed', ({ context }) => {
    // 旧宿主的同名文件夹可共用显示名，不能把它当成持久化记录的工作区标识。
    historyWorkspace = context?.workspaceId || ''
    const next = context?.workspaceId || (context?.displayName ? 'folder:' + context.displayName : '')
    if (disposed || (workspace === undefined && !next) || workspace === next) return
    const previous = workspace
    workspace = next
    if (previous !== undefined) {
      monitor?.resetWorkspace?.()
      switchReader(previous, workspace)
    }
  })
  const workspaceRemoved = orca.events.on('workspace.removed', ({ workspaceId }) => {
    if (disposed) return
    if (workspace === workspaceId) stop()
    const reader = background.get(workspaceId)
    if (reader) {
      background.delete(workspaceId)
      discard(reader)
      update({})
    }
  })
  function chatChange(previous: string, current: string, catalog?: boolean) {
    if (workspace === undefined) return switchReader(previous, current)
    if (!catalog && focus.job?.auto && focus.job.receipt) {
      stop(false)
      return
    }
    // UIA can switch first. Detach the old queue immediately, but allow the host
    // two foreground scans to associate it with the workspace we just left.
    if (!focus.queue.length) return
    clearTimeout(chatTimer)
    previousQueue = focus.queue
    focus.queue = []
    chatTimer = setTimeout(() => { previousQueue = undefined }, 400)
    update({})
  }

  orca.commands.register('toggle', async () => {
    if (focus.job || state.fetching) stop()
    else await readLatest()
  })
  function setLocale(tag: string, fromChat = false) {
    // UIA only knows Orca's translation family. Keep a more specific panel locale such as en-GB.
    if (disposed || !tag || tag === orcaLocale || !/^[a-z]{2,3}([-_][a-z0-9]{2,8})*$/i.test(tag)) return
    if (fromChat && orcaLocale && resolveLanguage(tag, interfaceLanguages) === resolveLanguage(orcaLocale, interfaceLanguages)) return
    orcaLocale = tag
    bar(state.message, !!focus.job)
    apply()
  }
  orca.panels.handle('speech.get', input => {
    if (typeof input?.locale === 'string') setLocale(input.locale)
    return state
  })
  orca.panels.handle('speech.syncSettings', ({ enabled }) => schedule(async () => {
    if (!preferences.sync || typeof enabled !== 'boolean') return state
    await orca.storage.set('syncSettings', enabled)
    syncedLocale = ''
    clearTimeout(syncTimer)
    return update({ syncSettings: enabled, syncError: false })
  }))
  orca.panels.handle('speech.find', ({ jobId, query, hit }) => {
    const job = focus.job
    return job && job.number === jobId ? job.cancel.find?.(query, hit) ?? null : null
  })
  orca.panels.handle('speech.jump', ({ jobId, segment, offset }) => {
    const job = focus.job
    if (job && job.number === jobId) job.cancel.jumpTo?.(segment, offset)
    return state
  })
  orca.panels.handle('speech.stop', () => stop())
  orca.commands.register('pauseResume', () => {
    const job = focus.job
    if (job) control({ action: job.playback?.paused || job.manualPause ? 'resume' : 'pause' })
  })
  orca.panels.handle('speech.control', control)
  function control(input: Control) {
    if (input.action === 'reveal') {
      if (state.canLocate) monitor?.reveal?.()
      return state
    }
    if (input.action === 'stopAll') {
      for (const reader of background.values()) {
        hold(reader)
        discard(reader)
      }
      background.clear()
      return stop()
    }
    if (input.action === 'clearQueue') {
      for (const entry of focus.queue) if (entry.receipt) book.finish(entry.receipt, false)
      clearQueue()
      return update({})
    }
    const job = focus.job
    if (input.action === 'nextReply') {
      if (!job || !focus.queue.length) return state
      // Detach first. A cancelled player's final callback must not dequeue again.
      focus.job = undefined
      if (job.receipt) book.finish(job.receipt, false)
      monitor?.release?.(job)
      job.cancel()
      return advance(0)
    }
    if (job && input.action === 'resume') parkOthers()
    if (job && (input.action === 'pause' || input.action === 'resume')) job.manualPause = input.action === 'pause'
    job?.cancel.control?.(input)
    return state
  }
  orca.panels.handle('speech.clipboard', async () => ({ text: await clipboard() }))
  orca.panels.handle('speech.start', (input: Source) => {
    if (input?.source !== 'text') return readLatest()
    if (state.fetching) stop()
    return begin(String(input.text || ''))
  })

  function apply() {
    if (disposed) return state
    const previousUI = config.uiLanguage
    const previousArrival = config.arrival
    config = effectiveConfig()
    if (config.uiLanguage !== previousUI) bar(state.message, !!focus.job)
    const playback = playbackConfig()
    monitor?.setAuto(config.autoRead)
    monitor?.setSelection?.(config.selection)
    monitor?.setTrackingFill?.(config.trackingFill)
    for (const [key, reader] of background) {
      if (!config.autoRead || (config.arrival !== previousArrival && config.arrival !== 'queue')) reader.queue.length = 0
      if ((!config.autoRead && reader.job?.auto) || (!reader.job && !reader.queue.length)) {
        background.delete(key)
        discard(reader)
      } else reader.job?.cancel.configure?.(playback)
    }
    if (!config.autoRead || (config.arrival !== previousArrival && config.arrival !== 'queue')) clearQueue()
    if (!config.autoRead && focus.job?.auto) return stop()
    focus.job?.cancel.configure?.(playback)
    syncHighlight()
    return update({})
  }
  // Keep persisted settings separate from an offline request waiting for a host write.
  let configuring = Promise.resolve()
  function schedule(operation: () => Promise<State>) {
    const result = configuring.then(() => disposed ? state : operation())
    configuring = result.then(() => {}, () => {})
    return result
  }
  // Development manifests are watched. Wait for a stable host locale, no active
  // or suspended playback, and completion of queued settings writes before reload.
  function canSync() {
    return state.syncSettings && !state.syncError && !focus.job && !state.fetching && !background.size &&
      !state.offlinePending && !offlineError && !state.settingsError && !state.voiceStorageError
  }
  function scheduleSync(sync: (locale: string) => void) {
    clearTimeout(syncTimer)
    if (!canSync()) return
    const locale = orcaLocale
    syncTimer = setTimeout(() => {
      void schedule(async () => {
        if (!canSync() || locale !== orcaLocale || syncedLocale === locale) return state
        try {
          sync(locale)
          syncedLocale = locale
        } catch {
          update({ syncError: true })
        }
        return state
      })
    }, 1200)
  }
  // Host edits and panel writes share the same queue. A failed history read must
  // never replace the user's other languages with a partial map.
  async function acceptSettings(next: Config) {
    const voiceChanged = next.voice !== saved.voice || (state.settingsError && saved === safeConfig)
    saved = next
    if (!voiceChanged) return
    rememberVoice(voices, next.voice)
    if (state.voiceStorageError) {
      const restored = await readVoices(orca.storage)
      if (!restored || disposed) return
      voices = { ...restored, ...voices }
    }
    try {
      await orca.storage.set(voiceStorageKey, { ...voices })
      if (state.voiceStorageError) update({ voiceStorageError: false })
    } catch {
      update({ voiceStorageError: true })
    }
  }
  function refresh() {
    return schedule(async () => {
      const next = await readConfig(orca.settings, saved)
      if (disposed) return state
      clearTimeout(retry)
      if (next === saved) {
        retry = setTimeout(refresh, 5000)
        return update({ settingsError: true })
      }
      checkingProvider = false
      await acceptSettings(next)
      if (state.settingsError) update({ settingsError: false })
      return apply()
    })
  }
  orca.panels.handle('speech.configure', (patch: Partial<Config>) => {
    const lock = patch.offlineOnly === true || patch.provider === 'local'
    if (lock) {
      pendingLocks++
      apply()
    }
    return schedule(async () => {
      const next = normalize(patch, saved)
      try {
        for (const key of Object.keys(next) as (keyof Config)[]) {
          if (next[key] !== saved[key]) await orca.settings.set(key, next[key])
        }
        await acceptSettings(next)
        if (lock || patch.offlineOnly === false || patch.provider === 'edge') offlineError = false
      } catch (error) {
        if (lock) offlineError = true
        void refresh()
        throw error
      } finally {
        if (lock) pendingLocks--
        apply()
      }
      return state
    })
  })
  const settingsChange = orca.settings.onDidChange(({ key }) => {
    if ((key === 'offlineOnly' || key === 'provider') && !config.offlineOnly && config.provider === 'edge') {
      checkingProvider = true
      apply()
    }
    void refresh()
  })
  if (state.settingsError) retry = setTimeout(refresh, 5000)
  if (connect) {
    monitor = connect(reply, (connection, locale) => {
      if (locale) setLocale(locale, true)
      if (connection !== state.connection) update({ connection })
    }, id => {
      if (id && focus.job?.id !== id) return
      if (focus.job || state.fetching) stop()
    }, config.autoRead, message => {
      if (!focus.job && !state.fetching) report(message)
      void orca.log('朗读提示：' + message)
    }, undefined, chatChange)
    monitor.bindHistory?.(book, () => historyWorkspace, layout)
    monitor.onLocation?.(() => update({}))
    monitor.setSelection?.(config.selection)
    monitor.setTrackingFill?.(config.trackingFill)
    if (config.uiLanguage !== 'auto') bar(state.message, !!focus.job)
  }
  return () => {
    disposed = true
    clearTimeout(retry)
    clearTimeout(chatTimer)
    clearTimeout(syncTimer)
    workspaceChange.dispose()
    workspaceRemoved.dispose()
    settingsChange.dispose()
    discard(focus)
    for (const reader of background.values()) discard(reader)
    background.clear()
    monitor?.close()
    return book.flush()
  }
}

export default async function activate(orca: OrcaWorkerApi) {
  const sync = developmentSync()
  const [config, voices, syncEnabled, book] = await Promise.all([
    readConfig(orca.settings), readVoices(orca.storage),
    sync && orca.storage.get('syncSettings').catch(() => false),
    openHistory(orca.storage, () => { void orca.log('本地朗读记录暂时不可用') })
  ])
  cleanup = register(orca, speakReply, watch, config, readClipboard, { voices, book, sync, syncEnabled: syncEnabled === true })
  startMaintenance((message: string) => { void orca.log(message) })
}

export async function deactivate() {
  await cleanup?.()
  cleanup = undefined
  await drainAudio()
  stopMaintenance()
}
