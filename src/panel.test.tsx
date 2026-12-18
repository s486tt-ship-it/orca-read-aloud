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
