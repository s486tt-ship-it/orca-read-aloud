import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import { initial } from './protocol'
import { defaults, MODES } from './settings'
import { interfaceLanguages, languageLabel } from './languages'
import { translator } from './messages'

test('home keeps custom text, privacy and playback visible while settings switch without losing drafts', async () => {
  const ready = { ...initial, connection: '已连接当前聊天' }
  const host = mockHost({ requests: { 'speech.get': () => ready } })
  const view = await mount(panel, { host, locale: 'zh-CN' })
  assert.equal(view.findAll({ type: 'Select' }).length, 0)
  assert.equal(view.findAll({ type: 'Textarea' }).length, 1)
  assert.equal(view.findAll({ type: 'Collapsible' }).length, 2)
  assert.ok(view.find({ type: 'Heading', text: '自定义文字' }))
  assert.equal(view.find({ text: '朗读文字' })?.disabled, true)
  assert.ok(view.find({ text: '一键粘贴' }))
  assert.equal(view.find({ text: '清空' })?.disabled, true)
  assert.equal(view.find({ text: '已连接当前聊天' }), null)
  assert.ok(view.find({ text: '朗读上一条回复' }))
  assert.ok(view.find({ text: '在线朗读会将文字发送到微软语音服务' }))
  assert.equal(view.find({ label: '语音设置' })?.props.description, '简体中文 · 晓晓 · 正常')
  assert.equal(view.find({ label: '高级设置' })?.props.description, '朗读追踪 · 智能')
  assert.equal(view.find({ label: '重置音量为 100%' }), null)
  await view.type({ label: '朗读文字' }, '保留草稿', { replace: true })
  await view.toggle({ label: '高级设置' })
  assert.equal(view.valueOf({ label: '朗读文字' }), '保留草稿')
  assert.equal(view.find({ text: '朗读文字' })?.disabled, false)
  assert.ok(view.find({ label: '朗读模式' }))
  assert.ok(view.find({ label: '播放时收到新回复' }))
  assert.ok(view.find({ label: 'Ctrl 选中朗读' }))
  await view.toggle({ label: '语音设置' })
  assert.equal(view.find({ label: '朗读模式' }), null)
  assert.ok(view.find({ text: '试听音色' }))
  await view.post('speech.changed', { ...ready, revision: 1, playing: true, message: '正在准备语音' })
  assert.equal(view.find({ text: '试听音色' })?.disabled, true)
  assert.ok(view.find({ text: '停止' }))
  assert.equal(view.valueOf({ label: '朗读文字' }), '保留草稿')
  assert.equal(view.find({ text: '朗读文字' })?.disabled, true)
  await view.toggle({ label: '语音设置' })
  assert.equal(view.find({ label: '朗读语言' }), null)
  assert.equal(view.valueOf({ label: '朗读文字' }), '保留草稿')
  await view.post('speech.changed', { ...ready, revision: 2, connection: '正在重新连接聊天窗口',
    config: { ...defaults, offlineOnly: true, rate: 10 } })
  assert.equal(view.find({ text: '正在重新连接聊天窗口' })?.props.tone, 'warning')
  assert.ok(view.find({ text: '仅在本机合成语音' }))
  assert.equal(view.find({ text: '朗读文字' })?.disabled, false)
  await view.press({ text: '清空' })
  assert.equal(view.valueOf({ label: '朗读文字' }), '')
  assert.equal(view.find({ text: '朗读文字' })?.disabled, true)
  assert.equal(view.find({ label: '语音设置' })?.props.description, '简体中文 · Windows · +10%')
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('playback updates keep the current controls open and a new session starts compact', async () => {
  const reading = { ...initial, playing: true, message: 'Edge 在线语音',
    playback: { index: 0, count: 2, elapsed: 2, duration: 30, paused: false, preview: '样例', engine: defaults.provider } }
  const host = mockHost({ requests: { 'speech.get': () => reading } })
  const view = await mount(panel, { host, locale: 'zh-CN' })
  assert.equal(view.find({ role: 'status' })?.text, '正在朗读')
  assert.equal(view.find({ label: '语音设置' })?.props.description, undefined)
  await view.press({ label: '更多播放控制' })
  await view.press({ label: '展开当前段' })
  await view.toggle({ label: '高级设置' })
  await view.post('speech.changed', { ...reading, revision: 1, message: '在线异常，已切换本地语音',
    playback: { ...reading.playback, elapsed: 3, engine: 'local' } })
  assert.ok(view.find({ text: '下一段' }))
  assert.ok(view.find({ label: '收起当前段' }))
  assert.ok(view.find({ label: '选框填充' }))
  assert.equal(view.find({ role: 'status' })?.text, '在线异常，已切换本地语音')
  await view.post('speech.changed', { ...initial, revision: 2 })
  await view.post('speech.changed', { ...reading, revision: 3 })
  assert.equal(view.find({ text: '下一段' }), null)
  assert.ok(view.find({ label: '展开当前段' }))
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('picker labels use one interface language and the development switch follows the host', async () => {
  const current = { ...initial, orcaLocale: 'en-GB', syncSettings: false,
    config: { ...defaults, language: 'zh-CN', voice: 'zh-CN-YunxiNeural' } }
  const host = mockHost({ requests: {
    'speech.get': () => current,
    'speech.syncSettings': ({ enabled }) => ({ ...current, syncSettings: enabled }),
    'speech.configure': patch => ({ ...current, config: { ...current.config, ...patch } })
  } })
  const view = await mount(panel, { host, locale: 'en-GB' })
  await view.toggle({ label: 'Voice settings' })
  const labels = JSON.stringify(view.tree())
  assert.ok(!/\p{Script=Han}/u.test(labels))
  assert.ok(labels.includes('Yunxi'))
  assert.ok(labels.includes('English (United Kingdom)'))
  await view.toggle({ label: 'Advanced' })
  assert.ok(!/\p{Script=Han}/u.test(JSON.stringify(view.tree())))
  const toggle = { label: 'Use Orca’s language in plugin settings' }
  await view.toggle(toggle)
  assert.equal(view.valueOf(toggle), true)
  await view.select({ label: 'Panel language' }, 'zh-CN')
  await view.toggle({ label: '语音设置' })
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
  assert.ok(view.find({ text: 'Queued 1' }))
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
  for (const language of interfaceLanguages) {
    const locale = language.value
    const t = translator('auto', locale)
    const playing = { ...initial, playing: true, canLocate: true, message: 'Windows 本地语音',
      config: { ...defaults, offlineOnly: true, volume: 300 },
      playback: { index: 0, count: 2, elapsed: 1, duration: 12, paused: false, preview: 'Sample', engine: 'local' as const } }
    const host = mockHost({ requests: { 'speech.get': () => playing } })
    const view = await mount(panel, { host, locale, theme: 'dark' })
    assert.equal(view.find({ label: labels[locale] }), null)
    assert.ok(view.find({ type: 'Heading', text: t('自定义文字') }))
    assert.ok(view.find({ type: 'Textarea', label: t('朗读文字') }))
    await view.press({ label: t('放大输入框') })
    assert.equal(view.find({ type: 'Textarea' })?.props.rows, 8)
    await view.press({ label: t('还原输入框') })
    assert.equal(view.find({ type: 'Textarea' })?.props.rows, 3)
    assert.ok(view.find({ text: t('一键粘贴') }))
    assert.ok(view.find({ text: t('清空') }))
    assert.ok(view.find({ label: t('更多播放控制') }))
    assert.ok(view.find({ text: t('回到朗读位置') }))
    assert.equal(view.find({ role: 'status' })?.text, t('正在朗读'))
    await view.toggle({ label: t('语音设置') })
    assert.equal(view.valueOf({ label: labels[locale] }), 'auto')
    assert.ok(view.find({ type: 'Text', text: languageLabel(language, locale) }))
    assert.equal(view.find({ label: t('Edge 语音') }), null)
    await view.toggle({ label: t('高级设置') })
    assert.ok(view.find({ type: 'Text', text: t(MODES[0].label).split(' · ')[1] }))
    assert.equal(view.valueOf({ label: t('音量（%）') }), 300)
    assert.equal(view.valueOf({ label: t('朗读追踪') }), true)
    assert.equal(view.valueOf({ label: t('框选颜色') }), '#348BFF')
    assert.equal(view.valueOf({ label: t('选框填充') }), false)
    assert.ok(view.find({ text: t('暂停') }))
    assert.ok(view.find({ text: t('停止') }))
    assert.equal(view.find({ label: t('Edge 语音') }), null)
    assert.deepEqual(view.errors, [])
    assert.deepEqual(view.warnings, [])
    await view.unmount()
  }
})

test('the selected reading mode explains itself outside the narrow picker', async () => {
  const host = mockHost({ requests: {
    'speech.get': () => initial,
    'speech.configure': patch => ({ ...initial, config: { ...defaults, ...patch } })
  } })
  const view = await mount(panel, { host, locale: 'zh-CN' })
  await view.toggle({ label: '高级设置' })
  const mode = { label: '朗读模式' }
  assert.deepEqual(view.find(mode)?.props.options, MODES.map(({ value, label }) => ({ value, label: label.split(' · ')[0] })))
  for (const { value, label } of MODES) {
    await view.select(mode, value)
    assert.equal(view.valueOf(mode), value)
    assert.ok(view.find({ text: label.split(' · ')[1] }))
  }
  const arrival = { type: 'RadioGroup', label: '播放时收到新回复' }
  for (const value of ['queue', 'replace', 'skip']) {
    await view.select(arrival, value)
    assert.equal(view.valueOf(arrival), value)
  }
  assert.deepEqual(view.errors, [])
  await view.unmount()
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
  assert.equal(view.find({ label: '框选颜色' }), null)
  await view.toggle({ label: '高级设置' })
  await view.select({ label: '框选颜色' }, '#AB75FF')
  const fill = { label: '选框填充' }
  await view.toggle(fill)
  assert.equal(view.valueOf(fill), true)
  await view.toggle({ label: '朗读追踪' })
  assert.equal(view.find({ label: '框选颜色' }), null)
  assert.equal(view.find(fill), null)
  assert.equal(view.valueOf({ label: '朗读回复' }), true)
  await view.toggle({ label: '朗读追踪' })
  assert.equal(view.valueOf(fill), true)
  await view.toggle(fill)
  assert.equal(view.valueOf(fill), false)
  assert.equal(view.valueOf({ label: '朗读追踪' }), true)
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
  await view.toggle({ label: '语音设置' })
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

test('a larger editor keeps the draft and supports one undo after replacing or clearing text', async () => {
  const host = mockHost({ requests: {
    'speech.get': () => initial,
    'speech.clipboard': () => ({ text: '替换后的内容' })
  } })
  const view = await mount(panel, { host, locale: 'zh-CN' })
  const field = { label: '朗读文字' }
  const undo = { text: '撤销' }
  await view.type(field, '第一行\n第二行', { replace: true })
  await view.press({ label: '放大输入框' })
  await view.toggle({ label: '语音设置' })
  assert.equal(view.find(field)?.props.rows, 8)
  assert.equal(view.valueOf(field), '第一行\n第二行')
  assert.equal(view.find({ text: '一键粘贴' })?.props.tooltip, '粘贴将覆盖当前文字')
  await view.press({ text: '一键粘贴' })
  assert.ok(view.find({ text: '已替换文字' }))
  assert.equal(view.valueOf(field), '替换后的内容')
  await view.press(undo)
  assert.equal(view.valueOf(field), '第一行\n第二行')
  assert.equal(view.find(undo), null)
  await view.press({ text: '清空' })
  assert.equal(view.valueOf(field), '')
  assert.ok(view.find({ text: '已清空文字' }))
  await view.press({ label: '还原输入框' })
  assert.equal(view.find(field)?.props.rows, 3)
  await view.press(undo)
  assert.equal(view.valueOf(field), '第一行\n第二行')
  await view.press({ text: '清空' })
  await view.type(field, '新草稿', { replace: true })
  assert.equal(view.find(undo), null)
  assert.deepEqual(view.persisted.plugin, {})
  assert.deepEqual(view.persisted.workspace, {})
  assert.deepEqual(host.data().storage, {})
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('empty or failed clipboard reads preserve the draft and show feedback even during an offline error', async () => {
  let fail = false
  const host = mockHost({ requests: {
    'speech.get': () => ({ ...initial, offlineError: true, config: { ...defaults, offlineOnly: true } }),
    'speech.clipboard': () => {
      if (fail) throw new Error('clipboard')
      return { text: '  \r\n' }
    }
  } })
  const view = await mount(panel, { host, locale: 'zh-CN' })
  const field = { label: '朗读文字' }
  await view.type(field, '保留文字', { replace: true })
  await view.press({ text: '一键粘贴' })
  assert.equal(view.valueOf(field), '保留文字')
  assert.ok(view.find({ text: '剪贴板为空' }))
  assert.ok(view.find({ text: '重试保存' }))
  fail = true
  await view.press({ text: '一键粘贴' })
  assert.equal(view.valueOf(field), '保留文字')
  assert.ok(view.find({ text: '无法读取剪贴板，请手动粘贴' }))
  assert.equal(view.find({ text: '剪贴板为空' }), null)
  await view.type(field, '手动输入', { replace: true })
  assert.equal(view.find({ text: '无法读取剪贴板，请手动粘贴' }), null)
  assert.equal(view.find({ text: '撤销' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('editing while a paste is pending cancels the late clipboard result', async () => {
  let finish!: (value: { text: string }) => void
  const pending = new Promise<{ text: string }>(resolve => { finish = resolve })
  const host = mockHost({ requests: {
    'speech.get': () => initial,
    'speech.clipboard': () => pending
  } })
  const view = await mount(panel, { host, locale: 'zh-CN' })
  const field = { label: '朗读文字' }
  await view.type(field, '原稿', { replace: true })
  async function waitForRender(ready: () => boolean) {
    const deadline = Date.now() + 1000
    while (!ready() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5))
    assert.ok(ready())
  }
  const paste = view.press({ text: '一键粘贴' })
  let typing: Promise<void> | undefined
  try {
    await waitForRender(() => !!view.find({ text: '粘贴中…' }))
    assert.equal(view.find({ text: '粘贴中…' })?.disabled, true)
    assert.equal(view.find({ text: '朗读文字' })?.disabled, true)
    typing = view.type(field, '新内容', { replace: true })
    await waitForRender(() => view.valueOf(field) === '新内容')
  } finally {
    finish({ text: '过期的剪贴板内容' })
    await Promise.all([paste, typing])
  }
  assert.equal(view.valueOf(field), '新内容')
  assert.equal(view.find({ text: '一键粘贴' })?.disabled, false)
  assert.equal(view.find({ text: '朗读文字' })?.disabled, false)
  assert.equal(view.find({ text: '撤销' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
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
  assert.equal(view.find({ text: '上一段' }), null)
  assert.ok(view.find({ text: '停止' }))
  await view.press({ text: '暂停' })
  assert.equal(view.find({ role: 'status' })?.text, '已暂停')
  await view.type({ label: '朗读文字' }, '下一篇', { replace: true })
  assert.equal(view.find({ text: '朗读文字' })?.disabled, true)
  await view.press({ label: '更多播放控制' })
  await view.press({ text: '上一段' })
  await view.press({ text: '下一段' })
  await view.press({ text: '继续' })
  await view.press({ text: '−10 秒' })
  await view.press({ text: '+10 秒' })
  await view.slide({ label: '播放进度' }, 65)
  await view.press({ label: '从头播放' })
  await view.press({ label: '更多播放控制' })
  assert.equal(view.find({ label: '从头播放' }), null)
  await view.press({ text: '清空队列' })
  assert.equal(view.find({ text: '清空队列' }), null)
  await view.press({ text: '静音' })
  await view.press({ text: '恢复声音' })
  await view.press({ label: '重置音量为 100%' })
  await view.slide({ label: '音量（%）' }, 180)
  await view.press({ text: '停止' })
  assert.equal(view.find({ role: 'status' })?.text, '已停止')
  assert.equal(view.valueOf({ label: '朗读文字' }), '下一篇')
  assert.equal(view.find({ text: '朗读文字' })?.disabled, false)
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
  await view.toggle({ label: '语音设置' })
  assert.equal(view.find({ label: '语音合成提供方' })?.disabled, true)
  assert.equal(view.find({ label: 'Edge 语音' }), null)
  await view.press({ text: '全部停止' })
  assert.deepEqual(actions, ['stopAll'])
  assert.equal(view.find({ text: '全部停止' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('return to reading position is available directly during chat playback and pause only', async () => {
  const actions: string[] = []
  const current = { ...initial, canLocate: true, playing: true, message: '正在朗读',
    playback: { index: 0, count: 2, elapsed: 5, duration: 18, paused: false, preview: '示例', engine: defaults.provider } }
  const host = mockHost({ requests: {
    'speech.get': () => current,
    'speech.control': input => { actions.push(input.action); return current }
  } })
  const view = await mount(panel, { host, locale: 'zh-CN' })
  const button = { text: '回到朗读位置' }
  await view.press(button)
  current.playback.paused = true
  await view.post('speech.changed', { ...current })
  await view.press(button)
  assert.ok(view.find({ text: '继续' }))
  assert.deepEqual(actions, ['reveal', 'reveal'])
  for (const [location, text] of [['manual', '手动浏览'], ['locating', '定位中…'], ['located', '已回到原文'], ['missing', '找不到原文']] as const) {
    await view.post('speech.changed', { ...current, location })
    assert.ok(view.find({ text }))
    assert.ok(view.find(button))
  }
  await view.post('speech.changed', { ...current, canLocate: false })
  assert.equal(view.find(button), null)
  await view.post('speech.changed', { ...current, config: { ...defaults, tracking: false } })
  assert.equal(view.find(button), null)
  await view.post('speech.changed', initial)
  assert.equal(view.find(button), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('only fallback playback offers an in-place retry of the selected Edge voice', async () => {
  const actions: string[] = []
  const fallback = { ...initial, playing: true, message: '在线异常，已切换本地语音',
    playback: { index: 1, count: 4, elapsed: 25, duration: 80, paused: true, preview: '样例', engine: 'local' as const } }
  const host = mockHost({ requests: {
    'speech.get': () => fallback,
    'speech.control': input => {
      actions.push(input.action)
      return { ...fallback, revision: 1, message: 'Edge 在线语音', playback: { ...fallback.playback, engine: 'edge' as const } }
    }
  } })
  const view = await mount(panel, { locale: 'zh-CN', host })
  const retry = { text: '重试在线语音' }
  await view.press(retry)
  assert.deepEqual(actions, ['retryOnline'])
  assert.equal(view.find(retry), null)
  assert.ok(view.find({ text: '继续' }))
  await view.post('speech.changed', { ...fallback, revision: 2, config: { ...defaults, offlineOnly: true } })
  assert.equal(view.find(retry), null)
  await view.post('speech.changed', { ...fallback, revision: 3, config: { ...defaults, provider: 'local' } })
  assert.equal(view.find(retry), null)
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
  assert.equal(view.find({ role: 'status' })?.props.tone, 'warning')
  await view.press({ text: '继续' })
  assert.deepEqual(actions, ['resume'])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})

test('status distinguishes retries, completion and failures and keeps unrelated errors visible', async () => {
  const host = mockHost({ requests: {
    'speech.get': () => initial,
    'speech.start': () => { throw new Error('unavailable') }
  } })
  const view = await mount(panel, { host, locale: 'zh-CN' })
  const status = { role: 'status' }
  await view.post('speech.changed', { ...initial, revision: 1, playing: true, message: '朗读暂时中断，正在重试' })
  assert.equal(view.find(status)?.props.tone, 'warning')
  await view.post('speech.changed', { ...initial, revision: 2, message: '朗读完成' })
  assert.equal(view.find(status)?.props.tone, 'success')
  await view.post('speech.changed', { ...initial, revision: 3, message: '朗读失败',
    config: { ...defaults, offlineOnly: true }, offlineError: true })
  assert.equal(view.find(status)?.props.tone, 'danger')
  await view.press({ text: '朗读上一条回复' })
  assert.ok(view.find({ text: '朗读服务暂时不可用' }))
  assert.ok(view.find({ text: '重试保存' }))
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
  await view.toggle({ label: 'Voice settings' })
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
  await view.toggle({ label: '语音设置' })
  assert.equal(view.valueOf({ label: '朗读语言' }), 'ja-JP')
  assert.equal(view.valueOf({ label: 'Edge 语音' }), 'ja-JP-KeitaNeural')
  await view.select({ label: '朗读语言' }, 'auto')
  assert.equal(view.valueOf({ label: 'Edge 语音' }), 'en-GB-HollieNeural')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('search picks a repeated hit and validates number, empty and missing queries before jumping', async () => {
  const current = { ...initial, playing: true, jobId: 7, playback: {
    index: 0, count: 3, elapsed: 1, duration: 9, paused: true, preview: '测试', engine: defaults.provider } }
  const jumps: unknown[] = []
  const host = mockHost({ requests: {
    'speech.get': () => current,
    'speech.find': ({ query, hit }) => query === '目标'
      ? { hit, total: 2, segment: 2, offset: hit * 3, preview: hit ? '后【目标】' : '前【目标】' } : null,
    'speech.jump': input => { jumps.push(input); return current }
  } })
  const view = await mount(panel, { host, locale: 'zh-CN' })
  const word = { label: '关键词' }, number = { label: '段号' }
  assert.equal(view.find(word), null)
  await view.press({ label: '更多播放控制' })
  await view.press({ text: '查找' })
  assert.ok(view.find({ text: '请输入关键词' }))
  await view.type(word, '没有', { submit: true })
  assert.ok(view.find({ text: '未找到匹配' }))
  for (const value of ['', '0', '4', '2.1', '-1', '1e0']) {
    await view.type(number, value, { replace: true, submit: true })
    assert.ok(view.find({ text: /请输入段号.*1–3/ }))
  }
  assert.deepEqual(jumps, [])
  await view.type(word, '目标', { replace: true, submit: true })
  assert.equal(view.find({ text: '上一处' })?.disabled, true)
  await view.press({ text: '下一处' })
  assert.ok(view.find({ text: '后【目标】' }))
  await view.press({ text: '跳到这里' })
  await view.press({ text: '上一处' })
  assert.ok(view.find({ text: '前【目标】' }))
  await view.type(number, '3', { replace: true })
  await view.press({ text: '跳转' })
  assert.deepEqual(jumps, [{ jobId: 7, segment: 2, offset: 3 }, { jobId: 7, segment: 3, offset: 0 }])
  assert.ok(view.find({ text: '继续' }))
  await view.post('speech.changed', { ...current, jobId: 8, revision: 9 })
  assert.equal(view.find(word)?.props.value, '')
  assert.equal(view.find({ text: '跳到这里' }), null)
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
