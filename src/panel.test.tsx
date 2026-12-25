import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import { initial } from './protocol'
import { defaults } from './settings'
import { interfaceLanguages } from './languages'
import { translator } from './messages'

test('picker labels use one interface language and the development switch follows the host', async () => {
  const current = { ...initial, orcaLocale: 'en-GB', syncSettings: false,
    config: { ...defaults, language: 'zh-CN', voice: 'zh-CN-YunxiNeural' } }
  const host = mockHost({ requests: {
    'speech.get': () => current,
    'speech.syncSettings': ({ enabled }) => ({ ...current, syncSettings: enabled }),
    'speech.configure': patch => ({ ...current, config: { ...current.config, ...patch } })
  } })
  const view = await mount(panel, { host, locale: 'en-GB' })
  await view.toggle({ label: 'Advanced' })
  const labels = JSON.stringify(view.tree())
  assert.ok(!/\p{Script=Han}/u.test(labels))
  assert.ok(labels.includes('Yunxi'))
  assert.ok(labels.includes('English (United Kingdom)'))
  const toggle = { label: 'Use Orca’s language in plugin settings' }
  await view.toggle(toggle)
  assert.equal(view.valueOf(toggle), true)
  await view.select({ label: 'Panel language' }, 'zh-CN')
  assert.ok(JSON.stringify(view.find({ label: '朗读语言' })?.props.options).includes('英语（英国）'))
  assert.ok(JSON.stringify(view.find({ label: 'Edge 语音' })?.props.options).includes('云希'))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('the next reply button only appears with a pending reply', async () => {
  const actions: string[] = []
  const host = mockHost({ requests: {
    'speech.get': () => ({ ...initial, playing: true, queued: 1 }),
    'speech.control': ({ action }) => { actions.push(action); return { ...initial, playing: true } }
  } })
  const view = await mount(panel, { host, locale: 'en' })
  await view.press({ text: 'Next reply' })
  assert.deepEqual(actions, ['nextReply'])
  assert.equal(view.find({ text: 'Next reply' }), null)
  await view.toggle({ label: 'Advanced' })
  assert.equal(view.find({ label: 'Use Orca’s language in plugin settings' }), null)
  await view.unmount()
})

test('all Orca interface languages render playback and offline controls with matching localized labels', async () => {
  const labels: Record<string, string> = {
    'zh-CN': '朗读语言', 'zh-TW': '朗讀語言', 'en-US': 'Reading language', 'ja-JP': '読み上げ言語',
    'ko-KR': '읽기 언어', 'de-DE': 'Vorlesesprache', 'es-ES': 'Idioma de lectura', 'fr-FR': 'Langue de lecture',
    'pt-BR': 'Idioma de leitura', 'ru-RU': 'Язык чтения', 'tr-TR': 'Okuma dili'
  }
  for (const { value: locale } of interfaceLanguages) {
    const t = translator('auto', locale)
    const playing = { ...initial, playing: true, message: 'Windows 本地语音',
      config: { ...defaults, offlineOnly: true, volume: 300 },
      playback: { index: 0, count: 2, elapsed: 1, duration: 12, paused: false, preview: 'Sample', engine: 'local' as const } }
    const host = mockHost({ requests: { 'speech.get': () => playing } })
    const view = await mount(panel, { host, locale, theme: 'dark' })
    assert.equal(view.valueOf({ label: labels[locale] }), 'auto')
    assert.equal(view.valueOf({ label: t('音量（%）') }), 300)
    assert.equal(view.valueOf({ label: t('朗读追踪') }), true)
    assert.equal(view.valueOf({ label: t('框选颜色') }), '#348BFF')
    assert.ok(view.find({ text: t('暂停') }))
    assert.ok(view.find({ text: t('停止') }))
    assert.equal(view.find({ label: t('Edge 语音') }), null)
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    await view.unmount()
  }
})

test('tracking is on by default, keeps color when toggled and leaves the panel preview unframed', async () => {
  const current = { ...initial, playing: true, config: { ...defaults },
    playback: { index: 0, count: 1, elapsed: 1, duration: 5, paused: false,
      preview: '第一句。第二句。', phrase: '第二句。', engine: defaults.provider } }
  const host = mockHost({ requests: {
    'speech.get': () => current,
    'speech.configure': patch => {
      current.config = { ...current.config, ...patch }
      return { ...current }
    }
  } })
  const view = await mount(panel, { locale: 'zh-CN', host })
  assert.ok(view.find({ text: '第一句。第二句。' }))
  assert.equal(view.find({ text: '第二句。' }), null)
  await view.select({ label: '框选颜色' }, '#AB75FF')
  await view.toggle({ label: '朗读追踪' })
  assert.equal(view.find({ label: '框选颜色' }), null)
  assert.equal(view.valueOf({ label: '朗读回复' }), true)
  await view.toggle({ label: '朗读追踪' })
  assert.equal(view.valueOf({ label: '框选颜色' }), '#AB75FF')
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('reads the latest reply and saves voice settings', async () => {
  const sources: unknown[] = []
  const patches: unknown[] = []
  let clipboard = '第一次剪贴板内容'
  const host = mockHost({ requests: {
    'speech.get': () => initial,
    'speech.start': input => { sources.push(input); return { ...initial, playing: true, message: '正在朗读' } },
    'speech.stop': () => ({ ...initial, message: '已停止' }),
    'speech.clipboard': () => ({ text: clipboard }),
    'speech.configure': patch => {
      patches.push(patch)
      return { ...initial, config: { ...defaults, ...patch } }
    }
  } })
  const view = await mount(panel, { locale: 'zh-CN', host })
  assert.equal(view.find({ role: 'status' })?.text, '准备就绪')
  await view.toggle({ label: '朗读回复' })
  await view.select({ label: 'Edge 语音' }, 'zh-CN-YunxiNeural')
  await view.select({ label: '语速' }, '20')
  await view.slide({ label: '音量（%）' }, 150)
  await view.select({ label: '语音合成提供方' }, 'local')
  await view.press({ text: '朗读上一条回复' })
  await view.press({ text: '停止' })
  assert.deepEqual(patches, [{ autoRead: false }, { voice: 'zh-CN-YunxiNeural' }, { rate: 20 }, { volume: 150 }, { provider: 'local' }])
  assert.deepEqual(sources, [{ source: 'latest' }])
  assert.equal(view.find({ role: 'status' })?.text, '已停止')
  await view.unmount()
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('paste overwrites the text box every time and reads typed text', async () => {
  const sources: unknown[] = []
  let clipboard = '第一次剪贴板内容'
  const host = mockHost({ requests: {
    'speech.get': () => initial,
    'speech.start': input => { sources.push(input); return { ...initial, playing: true, message: '正在朗读' } },
    'speech.clipboard': () => ({ text: clipboard })
  } })
  const view = await mount(panel, { locale: 'zh-CN', host })
  await view.type({ label: '朗读文字' }, '手动输入的内容', { replace: true })
  assert.equal(view.valueOf({ label: '朗读文字' }), '手动输入的内容')
  await view.press({ text: '一键粘贴' })
  assert.equal(view.valueOf({ label: '朗读文字' }), '第一次剪贴板内容')
  clipboard = '第二次剪贴板内容'
  await view.press({ text: '一键粘贴' })
  assert.equal(view.valueOf({ label: '朗读文字' }), '第二次剪贴板内容')
  await view.press({ text: '朗读文字' })
  assert.deepEqual(sources, [{ source: 'text', text: '第二次剪贴板内容' }])
  await view.unmount()
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
})

test('the player routes pause, resume, jumps, seeking, queue and live volume changes', async () => {
  const controls: unknown[] = []
  const volumes: number[] = []
  const current = { ...initial, playing: true, queued: 2, config: { ...defaults, volume: 140 },
    playback: { index: 1, count: 5, elapsed: 32, duration: 110, paused: false, preview: '第二段', engine: defaults.provider } }
  const host = mockHost({ requests: {
    'speech.get': () => current,
    'speech.control': input => {
      controls.push(input)
      if (input.action === 'pause') current.playback.paused = true
      if (input.action === 'resume') current.playback.paused = false
      if (input.action === 'clearQueue') current.queued = 0
      return { ...current, playback: { ...current.playback } }
    },
    'speech.configure': patch => {
      current.config = { ...current.config, ...patch }
      volumes.push(current.config.volume)
      return { ...current }
    },
    'speech.stop': () => ({ ...initial, message: '已停止' })
  } })
  const view = await mount(panel, { locale: 'zh-CN', host, theme: 'dark' })
  await view.press({ text: '暂停' })
  assert.equal(view.find({ role: 'status' })?.text, '已暂停')
  await view.press({ text: '上一段' })
  await view.press({ text: '下一段' })
  await view.press({ text: '继续' })
  await view.press({ text: '−10 秒' })
  await view.press({ text: '+10 秒' })
  await view.slide({ label: '播放进度' }, 65)
  await view.press({ label: '从头播放' })
  await view.press({ text: '清空队列' })
  assert.equal(view.find({ text: '清空队列' }), null)
  await view.press({ text: '静音' })
  await view.press({ text: '恢复声音' })
  await view.press({ label: '重置音量为 100%' })
  await view.slide({ label: '音量（%）' }, 180)
  await view.press({ text: '停止' })
  assert.equal(view.find({ role: 'status' })?.text, '已停止')
  assert.deepEqual(volumes, [0, 140, 100, 180])
  assert.deepEqual(controls, [
    { action: 'pause' }, { action: 'previous' }, { action: 'next' }, { action: 'resume' },
    { action: 'skip', value: -10 }, { action: 'skip', value: 10 }, { action: 'seek', value: 65 },
    { action: 'restart' }, { action: 'clearQueue' }
  ])
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('workspace controls expose suspension and keep the current transport and offline lock usable', async () => {
  const actions: string[] = []
  const active = { ...initial, playing: true, suspended: 1, message: '已返回项目，朗读保持暂停',
    playback: { index: 1, count: 4, elapsed: 25, duration: 80, paused: true, preview: '当前的样例段落', engine: defaults.provider } }
  const host = mockHost({ requests: {
    'speech.get': () => active,
    'speech.control': input => { actions.push(input.action); return initial },
    'speech.configure': patch => ({ ...active, config: { ...defaults, ...patch } })
  } })
  const view = await mount(panel, { locale: 'zh-CN', host, theme: 'dark' })
  assert.ok(view.find({ text: /切回可续播/ }))
  assert.ok(view.find({ text: /已保留手动暂停/ }))
  assert.ok(view.find({ text: '继续' }))
  await view.press({ label: '展开当前段' })
  assert.equal(view.find({ text: '当前的样例段落' })?.props.truncate, false)
  await view.press({ label: '收起当前段' })
  await view.toggle({ label: '仅允许离线朗读' })
  assert.equal(view.find({ label: '语音合成提供方' })?.disabled, true)
  assert.equal(view.find({ label: 'Edge 语音' }), null)
  await view.press({ text: '全部停止' })
  assert.deepEqual(actions, ['stopAll'])
  assert.equal(view.find({ text: '全部停止' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('the panel keeps the interrupted position available through Resume', async () => {
  const actions: string[] = []
  const active = { ...initial, playing: true, message: '播放中断，请点继续',
    playback: { index: 1, count: 4, elapsed: 25, duration: 80, paused: true, preview: '断点段落', engine: defaults.provider } }
  const host = mockHost({ requests: {
    'speech.get': () => active,
    'speech.control': input => {
      actions.push(input.action)
      active.playback.paused = false
      active.message = '正在朗读'
      return { ...active, playback: { ...active.playback } }
    }
  } })
  const view = await mount(panel, { locale: 'zh-CN', host, theme: 'dark' })
  assert.equal(view.find({ role: 'status' })?.text, '播放中断，请点继续')
  await view.press({ text: '继续' })
  assert.deepEqual(actions, ['resume'])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('a failed offline write can be retried and a reopened panel restores the last nonzero volume', async () => {
  const current = { ...initial, offlineError: true, resumeVolume: 130, config: { ...defaults, offlineOnly: true, volume: 0 } }
  const writes: unknown[] = []
  const host = mockHost({ requests: {
    'speech.get': () => current,
    'speech.configure': patch => {
      writes.push(patch)
      return { ...current, offlineError: false, config: { ...current.config, ...patch } }
    }
  } })
  const view = await mount(panel, { locale: 'zh-CN', host })
  await view.press({ text: '重试保存' })
  assert.equal(view.find({ text: '重试保存' }), null)
  await view.press({ text: '恢复声音' })
  assert.deepEqual(writes, [{ offlineOnly: true }, { volume: 130 }])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('the panel follows Orca and filters voices and preview text when the reading language changes', async () => {
  const current = { ...initial, config: { ...defaults } }
  let locale = ''
  const samples: string[] = []
  const host = mockHost({ requests: {
    'speech.get': input => { locale = input?.locale ?? ''; return current },
    'speech.configure': patch => {
      current.config = { ...current.config, ...patch }
      return { ...current }
    },
    'speech.start': input => {
      if (input.source === 'text') samples.push(input.text)
      return current
    }
  } })
  const view = await mount(panel, { host, locale: 'en-GB' })
  assert.equal(locale, 'en-GB')
  assert.equal(view.valueOf({ label: 'Reading language' }), 'auto')
  assert.equal(view.valueOf({ label: 'Edge voice' }), 'en-GB-HollieNeural')
  await view.press({ text: 'Preview voice' })
  await view.select({ label: 'Reading language' }, 'ja-JP')
  assert.equal(view.valueOf({ label: 'Edge voice' }), 'ja-JP-NanamiNeural')
  await view.select({ label: 'Edge voice' }, 'ja-JP-KeitaNeural')
  await view.press({ text: 'Preview voice' })
  assert.ok(samples[0].startsWith('Hello'))
  assert.ok(samples[1].startsWith('こんにちは'))
  await view.slide({ label: 'Volume (%)' }, 300)
  await view.press({ text: 'Mute' })
  await view.press({ text: 'Unmute' })
  assert.equal(current.config.volume, 300)
  await view.toggle({ label: 'Advanced' })
  await view.select({ label: 'Panel language' }, 'zh-CN')
  assert.equal(view.valueOf({ label: '朗读语言' }), 'ja-JP')
  assert.equal(view.valueOf({ label: 'Edge 语音' }), 'ja-JP-KeitaNeural')
  await view.select({ label: '朗读语言' }, 'auto')
  assert.equal(view.valueOf({ label: 'Edge 语音' }), 'en-GB-HollieNeural')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
