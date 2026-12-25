import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import { initial } from './protocol'
import { defaults } from './settings'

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
  const view = await mount(panel, { host })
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
  const view = await mount(panel, { host })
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
  const view = await mount(panel, { host, theme: 'dark' })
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
  const view = await mount(panel, { host, theme: 'dark' })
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
  const view = await mount(panel, { host })
  await view.press({ text: '重试保存' })
  assert.equal(view.find({ text: '重试保存' }), null)
  await view.press({ text: '恢复声音' })
  assert.deepEqual(writes, [{ offlineOnly: true }, { volume: 130 }])
  assert.deepEqual(view.errors, [])
  await view.unmount()
})
