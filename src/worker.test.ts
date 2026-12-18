import { assert, mountWorker, test } from 'orca/testing'
import { register } from './worker'
import { defaults } from './settings'

type Spoken = { text: string; auto?: boolean }
const config = { ...defaults }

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
  assert.deepEqual(configs, [{ autoRead: true, provider: 'local', voice: 'zh-CN-YunxiNeural', rate: 20, volume: 160 }])
  assert.deepEqual(worker.host.data().settings, { provider: 'local', voice: 'zh-CN-YunxiNeural', rate: 20, volume: 160 })
  await worker.request('speech.configure', { rate: 15 })
  assert.equal((await worker.request('speech.get')).config.rate, 20)
  await worker.request('speech.configure', { volume: 250 })
  assert.equal((await worker.request('speech.get')).config.volume, 200)
  assert.equal(worker.host.data().settings.volume, 200)
  await worker.request('speech.configure', { volume: Number.NaN })
  assert.equal((await worker.request('speech.get')).config.volume, 200)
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
