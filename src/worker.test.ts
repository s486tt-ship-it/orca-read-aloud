import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { register } from './worker'
import { defaults, readConfig, readVoices, safeConfig } from './settings'
import { interfaceLanguages, languages, resolveLanguage, speechOptions } from './languages'

type Spoken = { text: string; auto?: boolean }
const config = { ...defaults }

test('regional voice choices survive a restart, including an existing Chinese voice and external settings edits', async () => {
  const legacy = 'zh-CN-liaoning-XiaobeiNeural'
  const host = mockHost({ settings: { voice: legacy }, storage: { voicesByLanguage: { 'ja-JP': 'en-US-JennyNeural' } } })
  const calls: string[] = []
  let external!: (value: string) => Promise<void>
  let cleanup!: () => void
  const start = () => mountWorker({
    async default(orca) {
      external = value => orca.settings.set('voice', value)
      cleanup = register(orca, (_text, cfg, _status, done) => {
        calls.push(cfg.voice)
        done(0)
        return () => {}
      }, undefined, await readConfig(orca.settings), undefined, { voices: await readVoices(orca.storage) })
    },
    deactivate() { cleanup() }
  }, { host })
  let worker = await start()
  await worker.request('speech.get', { locale: 'en-GB' })
  await worker.request('speech.configure', { voice: 'en-GB-OliverNeural' })
  await worker.request('speech.get', { locale: 'en-US' })
  await worker.request('speech.configure', { voice: 'en-US-GuyNeural' })
  await worker.deactivate()
  assert.deepEqual(host.data().storage, { voicesByLanguage: {
    'zh-CN': legacy, 'en-GB': 'en-GB-OliverNeural', 'en-US': 'en-US-GuyNeural'
  } })
  worker = await start()
  for (const locale of ['zh', 'en-GB', 'en-US', 'ja']) {
    const { config } = await worker.request('speech.get', { locale })
    await worker.request('speech.start', { source: 'text', text: 'Sample' })
    assert.equal(calls.at(-1), config.voice)
  }
  assert.deepEqual(calls, [legacy, 'en-GB-OliverNeural', 'en-US-GuyNeural', 'ja-JP-NanamiNeural'])
  assert.equal(host.data().settings.voice, 'en-US-GuyNeural')
  await external('ja-JP-KeitaNeural')
  await worker.request('speech.configure', { volume: 90 })
  assert.equal((await worker.request('speech.get')).config.voice, 'ja-JP-KeitaNeural')
  assert.equal((await worker.request('speech.get', { locale: 'zh' })).config.voice, legacy)
  await worker.deactivate()
})

test('unavailable voice history is retried before writing and preserves unrelated languages', async () => {
  const host = mockHost({ storage: { voicesByLanguage: { 'ja-JP': 'ja-JP-KeitaNeural' } } })
  let unavailable = true
  const worker = await mountWorker({ default(orca) {
    register({ ...orca, storage: { ...orca.storage, async get(key) {
      if (unavailable) throw Error('unavailable')
      return orca.storage.get(key)
    } } }, () => () => {}, undefined, defaults, undefined, { voices: null })
  } }, { host })
  assert.equal((await worker.request('speech.configure', { voice: 'zh-CN-YunxiNeural' })).voiceStorageError, true)
  assert.deepEqual(host.data().storage.voicesByLanguage, { 'ja-JP': 'ja-JP-KeitaNeural' })
  unavailable = false
  assert.equal((await worker.request('speech.configure', { voice: 'en-US-GuyNeural' })).voiceStorageError, false)
  assert.deepEqual(host.data().storage.voicesByLanguage, {
    'ja-JP': 'ja-JP-KeitaNeural', 'zh-CN': 'zh-CN-YunxiNeural', 'en-US': 'en-US-GuyNeural'
  })
  await worker.deactivate()
})

test('host language sync waits for suspended playback and ignores the manual panel language', async () => {
  const synced: string[] = []
  let cleanup!: () => void
  const worker = await mountWorker({ default(orca) {
    cleanup = register(orca, () => () => {}, undefined, defaults, undefined, { sync: tag => synced.push(tag) })
  }, deactivate() { cleanup() } })
  const switchTo = async (id: string) => worker.emit('workspace.changed', {
    context: { workspaceId: id, displayName: id, branch: 'main', terminals: [] }
  })
  await switchTo('A')
  await worker.request('speech.get', { locale: 'zh' })
  await worker.request('speech.syncSettings', { enabled: true })
  await worker.request('speech.start', { source: 'text', text: 'Sample' })
  await worker.request('speech.get', { locale: 'en-GB' })
  await switchTo('B')
  await worker.request('speech.configure', { uiLanguage: 'ja-JP' })
  await new Promise(resolve => setTimeout(resolve, 1300))
  assert.deepEqual(synced, [])
  await worker.request('speech.control', { action: 'stopAll' })
  await new Promise(resolve => setTimeout(resolve, 1300))
  assert.deepEqual(synced, ['en-GB'])
  assert.equal(worker.host.data().storage.syncSettings, true)
  await worker.request('speech.syncSettings', { enabled: false })
  assert.equal(worker.host.data().storage.syncSettings, false)
  await worker.deactivate()
})

test('skip reply detaches the current session and consumes exactly one item, even on a late completion', async () => {
  const spoken: string[] = []
  const done: ((code: number) => void)[] = []
  let reply!: (id: string, text: string, auto: boolean) => void
  let cancelled = 0
  const worker = await mountWorker({ default(orca) {
    register(orca, (text, _cfg, _status, finish) => {
      spoken.push(text)
      done.push(finish)
      return () => { cancelled++; finish(2) }
    }, onReply => {
      reply = onReply
      return { latest: async () => null, close() {}, setAuto() {}, playing() {} }
    }, { ...defaults, arrival: 'queue' })
  } })
  for (const text of ['A', 'B', 'C']) reply(text, text, true)
  const next = () => worker.request('speech.control', { action: 'nextReply' })
  assert.equal((await next()).queued, 1)
  done[0](0)
  assert.deepEqual(spoken, ['A', 'B'])
  done[1](0)
  assert.equal((await next()).queued, 0)
  assert.deepEqual(spoken, ['A', 'B', 'C'])
  assert.equal(cancelled, 1)
  done[2](0)
  assert.equal((await worker.request('speech.get')).playing, false)
  await worker.deactivate()
})

test('Orca locale, manual overrides, saved Chinese voices and regional tags resolve independently', async () => {
  assert.equal(resolveLanguage('zh-Hant').value, 'zh-TW')
  assert.equal(resolveLanguage('zh_Hant_hk').value, 'zh-HK')
  assert.equal(resolveLanguage('zh-HK', interfaceLanguages).value, 'zh-TW')
  assert.equal(resolveLanguage('pt').value, 'pt-BR')
  assert.equal(resolveLanguage('pt-PT').value, 'pt-PT')
  assert.equal(resolveLanguage('unknown').value, 'en-US')
  for (const { value, preview } of languages) {
    const options = speechOptions(defaults, value)
    assert.ok(preview.length > 0)
    assert.equal(options.language.value, value)
    assert.ok(options.voices.length >= 2)
    assert.ok(options.voices.every(item => item.value.startsWith(value + '-')))
  }
  const legacy = await readConfig({ async get() { return { voice: 'zh-CN-liaoning-XiaobeiNeural', volume: 200 } } })
  const calls: string[] = []
  const worker = await mountWorker({ default(orca) {
    register(orca, (_text, cfg, _status, done) => {
      calls.push(cfg.voice)
      done(0)
      return () => {}
    }, undefined, legacy)
  } }, { host: mockHost({ settings: legacy }) })
  const read = () => worker.request('speech.start', { source: 'text', text: 'Sample' })
  const start = await worker.request('speech.get', { locale: 'en-GB' })
  assert.equal(start.config.language, 'auto')
  assert.equal(start.config.volume, 200)
  await read()
  await worker.request('speech.configure', { language: 'ja-JP', uiLanguage: 'en-US' })
  await worker.request('speech.get', { locale: 'zh' })
  await read()
  await worker.request('speech.configure', { language: 'invalid' })
  assert.equal(worker.host.data().settings.language, 'ja-JP')
  assert.equal(worker.host.data().settings.uiLanguage, 'en-US')
  await worker.request('speech.configure', { language: 'auto' })
  await read()
  assert.deepEqual(calls, ['en-GB-HollieNeural', 'ja-JP-NanamiNeural', legacy.voice])
  assert.equal(worker.host.data().settings.voice, legacy.voice)
  await worker.deactivate()
})

test('auto reads a finished reply once, respects the switch, and stops on request', async () => {
  const spoken: Spoken[] = []
  const finishes: ((code: number) => void)[] = []
  let cancels = 0
  let reply!: (id: string, text: string, auto: boolean) => void
  let monitorAuto = true
  let resolveLatest: ((text: string | null) => void) | undefined
  const worker = await mountWorker({ default(orca) {
    register(orca, (text, cfg, status, done) => {
      spoken.push({ text })
      status(cfg.provider === 'edge' ? '正在使用 Edge 在线语音' : '正在使用 Windows 本地语音')
      finishes.push(done)
      return () => { cancels++ }
    }, (onReply, _change, _stop, enabled) => {
      reply = onReply
      monitorAuto = enabled
      return {
        close() {}, playing() {}, setAuto(value: boolean) { monitorAuto = value },
        latest() { return new Promise(resolve => { resolveLatest = resolve }) }
      }
    }, config)
  } })
  assert.equal((await worker.request('speech.get')).config.autoRead, true)
  assert.equal(monitorAuto, true)
  reply('one', '第一条回复', true)
  assert.deepEqual(spoken, [{ text: '第一条回复' }])
  reply('two', '播放中不打断', true)
  assert.equal(spoken.length, 1)
  finishes[0](0)
  assert.equal((await worker.request('speech.get')).message, '朗读完成')
  reply('two', '第二条回复', true)
  assert.equal(spoken.length, 2)
  await worker.request('speech.stop')
  assert.equal(cancels, 1)
  assert.equal((await worker.request('speech.get')).message, '已停止')
  finishes[1](0)
  assert.equal((await worker.request('speech.get')).playing, false)
  await worker.request('speech.configure', { autoRead: false })
  assert.equal(monitorAuto, false)
  assert.equal(worker.host.data().settings.autoRead, false)
  reply('three', '关闭后不读', true)
  assert.equal(spoken.length, 2)
  reply('three', '手动仍可读', false)
  assert.equal(spoken.length, 3)
  await worker.request('speech.stop')
  const latest = worker.request('speech.start', { source: 'latest' })
  resolveLatest?.('最近一条回复')
  await latest
  assert.deepEqual(spoken[3], { text: '最近一条回复' })
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('provider, voice, rate and volume changes are saved and used by the next reply', async () => {
  const configs: unknown[] = []
  const worker = await mountWorker({ default(orca) {
    register(orca, (_text, cfg, _status, done) => { configs.push(cfg); done(0); return () => {} }, undefined, config)
  } })
  await worker.request('speech.configure', { provider: 'local', voice: 'zh-CN-YunxiNeural', rate: 20, volume: 160 })
  await worker.request('speech.start', { source: 'text', text: '试听' })
  assert.deepEqual(configs, [{ autoRead: true, provider: 'local', voice: 'zh-CN-YunxiNeural', rate: 20, volume: 160,
    mode: 'smart', arrival: 'skip', selection: true, tracking: true, trackingColor: '#348BFF', trackingFill: false,
    offlineOnly: false, language: 'zh-CN', uiLanguage: 'auto' }])
  assert.deepEqual(worker.host.data().settings, { provider: 'local', voice: 'zh-CN-YunxiNeural', rate: 20, volume: 160 })
  await worker.request('speech.configure', { rate: 15 })
  assert.equal((await worker.request('speech.get')).config.rate, 20)
  await worker.request('speech.configure', { volume: 250 })
  assert.equal((await worker.request('speech.get')).config.volume, 250)
  assert.equal(worker.host.data().settings.volume, 250)
  await worker.request('speech.configure', { volume: 350 })
  assert.equal((await worker.request('speech.get')).config.volume, 300)
  assert.equal(worker.host.data().settings.volume, 300)
  await worker.request('speech.configure', { volume: Number.NaN })
  assert.equal((await worker.request('speech.get')).config.volume, 300)
  await worker.request('speech.configure', { volume: -5 })
  assert.equal((await worker.request('speech.get')).config.volume, 0)
  await worker.deactivate()
})

test('reads clipboard text for the panel, and reports a failed read', async () => {
  let text = '剪贴板里的中文'
  let fail = false
  const spoken: string[] = []
  const worker = await mountWorker({ default(orca) {
    register(orca, (value, _cfg, _status, done) => { spoken.push(value); done(0); return () => {} }, undefined, config,
      async () => { if (fail) throw new Error('clipboard'); return text })
  } })
  assert.deepEqual(await worker.request('speech.clipboard'), { text: '剪贴板里的中文' })
  text = '第二次'
  assert.deepEqual(await worker.request('speech.clipboard'), { text: '第二次' })
  await worker.request('speech.start', { source: 'text', text })
  assert.deepEqual(spoken, ['第二次'])
  fail = true
  let error = ''
  try { await worker.request('speech.clipboard') } catch (e) { error = String(e) }
  assert.ok(error.includes('clipboard'))
  await worker.deactivate()
})

test('chat tracking persists, rejects invalid values and keeps legacy Ctrl selection independent', async () => {
  const host = mockHost({ settings: { selection: false } })
  let cleanup!: () => void
  const start = () => mountWorker({
    async default(orca) {
      cleanup = register(orca, () => () => {}, undefined, await readConfig(orca.settings))
    },
    deactivate() { cleanup() }
  }, { host })
  let worker = await start()
  assert.equal((await worker.request('speech.get')).config.tracking, true)
  assert.equal((await worker.request('speech.get')).config.trackingFill, false)
  await worker.request('speech.configure', { tracking: false, trackingColor: '#F6C327', trackingFill: true })
  await worker.request('speech.configure', { trackingColor: '#FF0000\nMARK row 0 2' })
  await worker.deactivate()
  worker = await start()
  const saved = (await worker.request('speech.get')).config
  assert.equal(saved.tracking, false)
  assert.equal(saved.trackingColor, '#F6C327')
  assert.equal(saved.trackingFill, true)
  assert.equal(saved.selection, false)
  await worker.request('speech.configure', { trackingFill: false })
  assert.equal(host.data().settings.trackingFill, false)
  await worker.deactivate()
})

test('missing settings fail closed, existing preferences and legacy settings survive', async () => {
  const failure = { async get(): Promise<Record<string, unknown>> { throw Error('settings unavailable') } }
  const first = await readConfig(failure)
  assert.equal(first.provider, 'local')
  assert.equal(first.offlineOnly, true)
  assert.equal(first.autoRead, false)
  assert.equal(first.selection, false)
  assert.equal(first.tracking, false)
  const legacy = await readConfig({ async get() { return { provider: 'local', autoRead: false, volume: 70, rate: -10 } } })
  assert.deepEqual(legacy, { ...defaults, provider: 'local', autoRead: false, volume: 70, rate: -10 })
  assert.deepEqual(await readConfig(failure, legacy), legacy)
  let cleanup!: () => void
  const worker = await mountWorker({ default(orca) {
    cleanup = register(orca, () => () => {}, undefined, safeConfig)
  }, deactivate() { cleanup() } })
  assert.equal((await worker.request('speech.get')).settingsError, true)
  await worker.deactivate()
})

test('pending hotkey requests can be stopped without a late reply restarting audio', async () => {
  let finish!: (text: string) => void
  const spoken: string[] = []
  const worker = await mountWorker({ default(orca) {
    register(orca, text => { spoken.push(text); return () => {} }, () => ({
      latest() { return new Promise(resolve => { finish = resolve }) },
      close() {}, setAuto() {}, playing() {}
    }))
  } })
  const pending = worker.command('toggle')
  assert.equal((await worker.request('speech.get')).fetching, true)
  await worker.command('toggle')
  finish('已取消的朗读')
  await pending
  assert.deepEqual(spoken, [])
  assert.equal((await worker.request('speech.get')).fetching, false)
  assert.equal((await worker.request('speech.get')).message, '已停止')
  await worker.deactivate()
})

test('queue deduplicates, advances in order, follows settings and clears on chat change', async () => {
  const spoken: string[] = []
  let reply!: (id: string, text: string, auto: boolean) => void
  let changeChat!: () => void
  let finish!: (code: number) => void
  const worker = await mountWorker({ default(orca) {
    register(orca, (text, _cfg, _status, done) => {
      spoken.push(text)
      finish = done
      return () => {}
    }, (onReply, _change, onStop) => {
      reply = onReply
      changeChat = onStop
      return { latest: async () => null, close() {}, setAuto() {}, playing() {} }
    })
  } })
  await worker.request('speech.configure', { arrival: 'queue' })
  reply('a', '第一条', true)
  reply('a', '第一条', true)
  reply('b', '第二条', true)
  reply('b', '第二条', true)
  reply('c', '第三条', true)
  assert.equal((await worker.request('speech.get')).queued, 2)
  finish(0)
  assert.deepEqual(spoken, ['第一条', '第二条'])
  assert.equal((await worker.request('speech.get')).queued, 1)
  changeChat()
  finish(0)
  assert.equal((await worker.request('speech.get')).queued, 0)
  assert.equal((await worker.request('speech.get')).playing, false)
  await worker.request('speech.configure', { arrival: 'replace' })
  reply('d', '新自动', true)
  reply('e', '最新自动', true)
  reply('f', '手动打断', false)
  reply('g', '手动优先', true)
  assert.deepEqual(spoken, ['第一条', '第二条', '新自动', '最新自动', '手动打断'])
  await worker.request('speech.stop')
  await worker.deactivate()
})

test('pauses active reading on project switch and resumes on return', async () => {
  const controls: string[] = []
  let reply!: (id: string, text: string, auto: boolean) => void
  let projectChange!: (previous: string, current: string) => void
  const worker = await mountWorker({ default(orca) {
    register(orca, (_text, _cfg, _status, _done, _progress) => {
      const session = (() => {}) as (() => void) & { control(input: { action: string }): void; configure(): void }
      session.control = input => controls.push(input.action)
      session.configure = () => {}
      return session
    }, (onReply, _change, _stop, _enabled, _fail, _start, change) => {
      reply = onReply
      projectChange = change!
      return { latest: async () => null, close() {}, setAuto() {}, playing() {} }
    }, config)
  } })
  reply('a', '正在朗读', false)
  projectChange('project-a', 'project-b')
  assert.deepEqual(controls, ['pause'])
  assert.equal((await worker.request('speech.get')).message, '切换项目，朗读已暂停')
  projectChange('project-b', 'project-a')
  assert.deepEqual(controls, ['pause', 'resume'])
  assert.equal((await worker.request('speech.get')).message, '已恢复朗读')
  await worker.request('speech.stop')
  await worker.deactivate()
})
