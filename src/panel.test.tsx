import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import { initial } from './protocol'
import { defaults } from './settings'

test('reads the latest reply and saves voice settings', async () => {
  const sources: unknown[] = []
  const patches: unknown[] = []
  const host = mockHost({ requests: {
    'speech.get': () => initial,
    'speech.start': input => { sources.push(input); return { ...initial, playing: true, message: '正在朗读' } },
    'speech.stop': () => ({ ...initial, message: '已停止' }),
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
  await view.select({ label: '语音合成提供方' }, 'local')
  await view.press({ text: '朗读上一条回复' })
  await view.press({ text: '停止' })
  assert.deepEqual(patches, [{ autoRead: false }, { voice: 'zh-CN-YunxiNeural' }, { rate: 20 }, { provider: 'local' }])
  assert.deepEqual(sources, [{ source: 'latest' }])
  assert.equal(view.find({ role: 'status' })?.text, '已停止')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
