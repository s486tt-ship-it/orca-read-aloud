import { assert, mountWorker, test } from 'orca/testing'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { setImmediate as flush } from 'node:timers/promises'
import { register } from './worker.ts'
import { defaults } from './settings.ts'
import { watch } from './watch.mjs'
import { speakReply } from './speech.mjs'
import { openHistory, storageKey, versionOf } from './history.mjs'

// Independent wire fixtures for the compacted UTF-16 samples.
const sampleSpan = ' 0 4 PHHZD9mC5hnQBHJ4zVE/H8M1m2sT5jwJaeze184l4h8='
const twoSentences = ' F4EBbyeklgK7sWvv7XSDoqrGpt9z7N0aaHC91QlYmDU='

// Exercise the production scan parser, workspace events, worker and playback loop together.
async function fixture(config = {}, save, storage) {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} })
  const commands = [], players = []
  let preparations = 0
  child.stdin.on('data', chunk => commands.push(chunk.toString().trim()))
  function create(position) {
    const player = {
      closed: false, paused: false, position,
      prepared: [],
      prepare(text) { preparations++; player.prepared.push(text); return Promise.resolve('sample.mp3') },
      play(text, file, settings, offset, paused) {
        player.spoken = text
        player.settings = settings
        player.offset = offset
        player.local = !file
        player.paused = paused
        player.volume(settings.volume)
        position(offset * 20, 20)
        return new Promise(resolve => { player.finish = resolve })
      },
      volume(value) { player.level = value },
      pause(value) { player.paused = value },
      seek(fraction) { position(fraction * 20, 20) },
      release() {},
      close() { player.closed = true; player.finish?.(2) }
    }
    players.push(player)
    return player
  }
  let cleanup
  const worker = await mountWorker({
    async default(orca) {
      const api = save ? { ...orca, settings: { ...orca.settings, set: save } } : orca
      cleanup = register(api,
        (text, settings, status, done, progress) => speakReply(text, settings, status, done, progress, create),
        (reply, change, stop, enabled, fail, _, switched) => watch(reply, change, stop, enabled, fail, () => child, switched),
        { ...defaults, provider: 'local', ...config }, undefined,
        storage ? { book: await openHistory(storage, () => {}) } : {})
    },
    deactivate() { return cleanup() }
  })
  const emit = line => child.stdout.write(line + '\n')
  const sample = Buffer.from('固定样例').toString('base64')
  async function switchTo(id) {
    const context = id ? { workspaceId: id, branch: 'main', displayName: '同名项目', terminals: [] } : null
    await worker.emit('workspace.changed', { context })
    await flush()
  }
  function complete(page, id, send = true) {
    emit('SCAN ' + page + ' busy old')
    for (let n = 0; n < 3; n++) emit('SCAN ' + page + ' idle ' + id)
    if (send) emit('AUTO ' + id + ' ' + sample)
  }
  return { worker, switchTo, players, commands, emit, complete, sample,
    preparations: () => preparations, get: () => worker.request('speech.get') }
}

test('images skip synthesis, keep source offsets, and an image-only reply advances the queue', async () => {
  const t = await fixture({ provider: 'edge', arrival: 'queue' })
  const text = '样例。\r\n\uFFFC\r\n\uFFFC\r\n样例。'
  t.emit('MANUAL row ' + Buffer.from(text).toString('base64'))
  await flush()
  const audio = t.players[0]
  assert.equal((await t.get()).playback.count, 2)
  assert.equal(t.preparations(), 2)
  t.complete('a', 'image', false)
  t.emit('AUTO image ' + Buffer.from('\uFFFC').toString('base64'))
  t.complete('a', 'next')
  assert.equal((await t.get()).queued, 2)
  audio.finish(0)
  await flush()
  assert.equal((await t.get()).playback.engine, 'edge')
  assert.equal(t.commands.filter(line => line.startsWith('MARK ')).at(-1),
    'MARK row ' + text.lastIndexOf('样例。') + ' ' + text.length + ' #348BFF 3 6 Pu8ZKE8eHV8h6LFdDuNu9RDnuhpgFYy33zWX0loMO1o=')
  audio.finish(0)
  await flush()
  assert.equal(t.players.length, 2)
  assert.equal(t.preparations(), 3)
  assert.equal((await t.get()).queued, 0)
  assert.equal((await t.get()).playback.preview, '固定样例')
  await t.worker.deactivate()
})

test('retrying Edge preserves paused progress, respects offline locks and ignores late local events', async () => {
  const t = await fixture({ provider: 'edge' }, async () => {})
  const control = action => t.worker.request('speech.control', { action })
  const configure = patch => t.worker.request('speech.configure', patch)
  t.emit('MANUAL row ' + t.sample)
  await flush()
  for (let i = 0; i < 3; i++) {
    t.players.at(-1).finish(2)
    await flush()
  }
  const local = t.players.at(-1)
  assert.equal(local.local, true)
  local.position(8, 20)
  await control('pause')
  await configure({ volume: 70 })
  assert.equal(t.players.at(-1), local)
  await control('retryOnline')
  await flush()
  assert.equal(local.closed, true)
  local.position(18, 20)
  assert.equal((await t.get()).playback.elapsed, 8)
  assert.equal(t.players.at(-1).local, false)
  assert.equal(t.players.at(-1).offset, 0.4)
  assert.equal(t.players.at(-1).paused, true)
  assert.equal(t.players.at(-1).level, 70)
  for (const lock of [{ offlineOnly: true }, { provider: 'local' }]) {
    await configure(lock)
    const count = t.preparations()
    await control('retryOnline')
    await flush()
    assert.equal(t.preparations(), count)
    assert.equal(t.players.at(-1).local, true)
    await configure({ provider: 'edge', offlineOnly: false })
    await flush()
    assert.equal(t.players.at(-1).local, false)
    assert.equal(t.players.at(-1).offset, 0.4)
    assert.equal(t.players.at(-1).paused, true)
  }
  await t.worker.deactivate()
})

test('live chat tracking changes color and follows the current range without restarting audio', async () => {
  const t = await fixture({}, async () => {})
  const marks = () => t.commands.filter(line => line.startsWith('MARK '))
  t.emit('MANUAL row ' + Buffer.from('第一句。第二句。').toString('base64'))
  await flush()
  const audio = t.players[0]
  const cues = [{ time: 0, index: 0 }, { time: 10, index: 4 }]
  audio.position(2, 20, cues)
  assert.equal(marks().at(-1), 'MARK row 0 4 #348BFF 0 4' + twoSentences)
  await t.worker.request('speech.configure', { trackingColor: '#20B779' })
  assert.equal(marks().at(-1), 'MARK row 0 4 #20B779 0 4' + twoSentences)
  await t.worker.request('speech.configure', { tracking: false })
  assert.equal(marks().at(-1), 'MARK -')
  const count = marks().length
  audio.position(12, 20, cues)
  await t.worker.request('speech.control', { action: 'pause' })
  await t.worker.request('speech.configure', { trackingColor: '#F04D5A' })
  assert.equal(marks().length, count)
  await t.worker.request('speech.configure', { tracking: true })
  assert.equal(marks().at(-1), 'MARK row 4 8 #F04D5A 4 8' + twoSentences)
  assert.equal((await t.get()).playback.paused, true)
  assert.equal(t.players.length, 1)
  assert.equal(audio.closed, false)
  await t.worker.request('speech.stop')
  assert.equal(marks().at(-1), 'MARK -')
  await t.worker.deactivate()
})

test('manual browsing belongs to the reading job across cues, pause, tracking and workspaces', async () => {
  const t = await fixture({}, async () => {})
  const sessions = () => t.commands.filter(line => line.startsWith('SESSION '))
  const start = () => t.emit('MANUAL row ' + Buffer.from('第一句。第二句。\n第三句。').toString('base64'))
  await t.switchTo('A')
  start()
  await flush()
  t.emit('DETACHED 1')
  const audio = t.players[0]
  const cues = [{ time: 0, index: 0 }, { time: 10, index: 4 }]
  audio.position(3, 20, cues)
  await t.worker.request('speech.control', { action: 'pause' })
  await t.worker.request('speech.control', { action: 'resume' })
  audio.position(12, 20, cues)
  assert.equal((await t.get()).playback.range.start, 4)
  await t.worker.request('speech.configure', { tracking: false })
  await t.worker.request('speech.configure', { tracking: true })
  audio.finish(0)
  await flush()
  assert.equal((await t.get()).playback.index, 1)
  assert.deepEqual(sessions(), ['SESSION 1 0'])
  await t.switchTo('B')
  await t.switchTo('A')
  assert.equal(sessions().at(-1), 'SESSION 1 1')
  assert.ok(!t.commands.some(line => line.startsWith('REVEAL')))
  await t.worker.request('speech.control', { action: 'reveal' })
  assert.equal(t.commands.at(-1), 'REVEAL 1 1')
  t.emit('LOCATED 1 1')
  await t.switchTo('B')
  await t.switchTo('A')
  assert.equal(sessions().at(-1), 'SESSION 1 0')
  t.emit('DETACHED 1')
  await t.worker.request('speech.stop')
  start()
  await flush()
  t.emit('DETACHED 1')
  await t.switchTo('B')
  await t.switchTo('A')
  assert.deepEqual(sessions().slice(-2), ['SESSION 2 0', 'SESSION 2 0'])
  await t.worker.deactivate()
})

test('only a parked job can rebind after a workspace return, before the current cue and without a reveal', async () => {
  const t = await fixture()
  const restores = () => t.commands.filter(line => line.startsWith('RESTORE '))
  await t.switchTo('A')
  t.emit('SCAN chat-a idle row')
  t.emit('MANUAL row ' + Buffer.from('第一句。\n第二句。').toString('base64'))
  await flush()
  const player = t.players[0]
  player.finish(0)
  await flush()
  player.position(7, 20)
  const before = await t.get()
  assert.equal(before.playback.index, 1)
  t.emit('SCAN other idle copy')
  assert.deepEqual(restores(), [])
  for (const detached of [0, 1]) {
    if (detached) t.emit('DETACHED 1')
    await t.switchTo('B')
    t.emit('SCAN chat-b idle unrelated')
    assert.equal((await t.get()).canLocate, false)
    assert.equal(t.commands.at(-1), 'MARK -')
    assert.equal(restores().length, detached)
    await t.switchTo('A')
    t.emit('SCAN - idle -')
    t.emit('SCAN rebuilt idle replacement')
    const start = t.commands.lastIndexOf('SESSION 1 ' + detached)
    assert.ok(start >= 0)
    assert.equal(t.commands[start + 1], 'RESTORE 1')
    assert.ok(t.commands.slice(start + 2).some(line => line.startsWith('MARK row 5 9 ')))
    assert.equal((await t.get()).playback.elapsed, before.playback.elapsed)
    assert.equal((await t.get()).canLocate, true)
    assert.ok(!t.commands.some(line => line.startsWith('REVEAL')))
  }
  await t.worker.request('speech.control', { action: 'reveal' })
  assert.equal(t.commands.at(-1), 'REVEAL 1 1')
  await t.worker.request('speech.stop')
  t.emit('MANUAL replacement ' + t.sample)
  await flush()
  assert.deepEqual(restores(), ['RESTORE 1', 'RESTORE 1'])
  await t.worker.deactivate()
})

test('reveal follows the latest cue, repeats during pause and never restarts or seeks the player', async () => {
  const t = await fixture({}, async () => {})
  const reveal = () => t.worker.request('speech.control', { action: 'reveal' })
  await t.switchTo('A')
  t.emit('MANUAL row ' + Buffer.from('第一句。第二句。').toString('base64'))
  await flush()
  const player = t.players[0]
  const cues = [{ time: 0, index: 0 }, { time: 10, index: 4 }]
  player.position(2, 20, cues)
  assert.equal((await t.get()).canLocate, true)
  await reveal()
  player.position(12, 20, cues)
  await t.worker.request('speech.control', { action: 'pause' })
  const before = await t.get()
  await reveal()
  await reveal()
  assert.deepEqual(await t.get(), { ...before, revision: before.revision + 2, location: 'locating' })
  assert.deepEqual(t.commands.slice(-5), ['REVEAL 1 1', 'MARK row 4 8 #348BFF 4 8' + twoSentences, 'REVEAL 1 2', 'REVEAL 1 3', 'REVEAL 1 4'])
  t.emit('LOCATED 1 1')
  assert.equal((await t.get()).location, 'locating')
  assert.equal(t.players.length, 1)
  assert.ok(player.paused && !player.closed)
  await t.switchTo('B')
  assert.equal((await reveal()).canLocate, false)
  await t.switchTo('A')
  assert.equal((await reveal()).canLocate, true)
  await t.worker.request('speech.configure', { tracking: false })
  assert.equal((await reveal()).canLocate, false)
  await t.worker.request('speech.stop')
  await t.worker.request('speech.configure', { tracking: true })
  assert.equal((await reveal()).canLocate, false)
  t.emit('SELECT - ' + t.sample + ' @anchor')
  await flush()
  assert.equal((await reveal()).canLocate, true)
  assert.deepEqual(t.commands.slice(-2), ['MARK @anchor 0 4 #348BFF' + sampleSpan, 'REVEAL 2 6'])
  await t.worker.request('speech.stop')
  await t.worker.request('speech.start', { source: 'text', text: '自定义文本' })
  await flush()
  assert.equal((await reveal()).canLocate, false)
  assert.equal(t.commands.filter(line => line.startsWith('REVEAL')).length, 6)
  await t.worker.deactivate()
})

test('toggling fill during playback and pause changes only the overlay, keeping the current selection', async () => {
  const t = await fixture({ trackingFill: true }, async () => {})
  t.emit('SELECT row ' + t.sample + ' @anchor')
  await flush()
  assert.equal(t.commands.filter(line => line.startsWith('FILL ')).at(-1), 'FILL 1')
  const audio = t.players[0]
  audio.position(6, 20)
  const start = t.commands.length
  await t.worker.request('speech.configure', { trackingFill: false })
  await t.worker.request('speech.control', { action: 'pause' })
  await t.worker.request('speech.configure', { trackingFill: true })
  await t.worker.request('speech.configure', { trackingFill: true })
  await t.worker.request('speech.configure', { trackingFill: 'false' })
  assert.equal((await t.get()).config.trackingFill, true)
  assert.deepEqual(t.commands.slice(start), ['FILL 0', 'FILL 1'])
  assert.deepEqual(t.commands.filter(line => line.startsWith('MARK ')), ['MARK @anchor 0 4 #348BFF' + sampleSpan])
  const { playback } = await t.get()
  assert.equal(playback.paused, true)
  assert.equal(playback.elapsed, 6)
  assert.equal(t.players.length, 1)
  assert.equal(audio.closed, false)
  await t.worker.deactivate()
})

test('tracking is scoped to the reply or Ctrl selection and stays off for custom text', async () => {
  const t = await fixture({ tracking: false }, async () => {})
  const marks = () => t.commands.filter(line => line.startsWith('MARK '))
  t.emit('SELECT row ' + t.sample + ' @anchor')
  await flush()
  assert.equal(marks().length, 0)
  assert.equal(t.players.length, 1)
  await t.worker.request('speech.configure', { tracking: true })
  assert.deepEqual(marks(), ['MARK @anchor 0 4 #348BFF' + sampleSpan])
  t.players[0].finish(0)
  await flush()
  assert.equal(marks().at(-1), 'MARK -')
  const latest = t.worker.request('speech.start', { source: 'latest' })
  await flush()
  t.emit('LATEST 1 ' + t.sample + ' latest-row')
  await latest
  await flush()
  assert.equal(marks().at(-1), 'MARK latest-row 0 4 #348BFF' + sampleSpan)
  await t.worker.request('speech.stop')
  const count = marks().length
  await t.worker.request('speech.start', { source: 'text', text: '自定义文字' })
  await flush()
  assert.equal(marks().length, count)
  assert.equal(marks().at(-1), 'MARK -')
  await t.worker.deactivate()
})

test('chat locale drives auto-read without opening a panel and live language changes retain paused position', async () => {
  const t = await fixture({ provider: 'edge' })
  t.emit('SCAN a idle old n=1 locale=ja')
  t.complete('a', 'one')
  await flush()
  const original = t.players[0]
  assert.equal(original.settings.voice, 'ja-JP-NanamiNeural')
  original.position(7, 20)
  await t.worker.request('speech.control', { action: 'pause' })
  await t.worker.request('speech.configure', { language: 'en-GB', volume: 300 })
  await flush()
  const replacement = t.players.at(-1)
  assert.equal(original.closed, true)
  assert.equal(replacement.settings.voice, 'en-GB-HollieNeural')
  assert.equal(replacement.level, 300)
  assert.equal(replacement.paused, true)
  assert.equal(replacement.offset, 0.35)
  t.emit('SCAN a idle one n=1 locale=zh-Hant')
  assert.equal(t.players.length, 2)
  await t.worker.request('speech.configure', { language: 'auto', offlineOnly: true })
  await flush()
  assert.equal(t.players.at(-1).settings.language, 'zh-TW')
  assert.equal(t.players.at(-1).local, true)
  assert.equal(t.preparations(), 2)
  await t.worker.deactivate()
})

test('workspace switch preserves exact position and queue despite missing scans and recreated chat controls', async () => {
  const t = await fixture({ arrival: 'queue' })
  await t.switchTo('A')
  t.complete('chat-1', 'one')
  await flush()
  t.players[0].position(8, 20)
  t.complete('chat-1', 'two')
  t.emit('SCAN - idle -')
  assert.equal(t.players[0].paused, false)
  t.emit('SCAN chat-2 idle history')
  await t.switchTo('B')
  assert.equal(t.players[0].paused, true)
  assert.equal(t.commands.filter(line => line.startsWith('MARK ')).at(-1), 'MARK -')
  assert.equal((await t.get()).playback, null)
  assert.equal((await t.get()).queued, 0)
  assert.equal((await t.get()).suspended, 1)
  t.emit('SCAN chat-2 idle history')
  await t.switchTo(null)
  await t.switchTo('A')
  t.emit('SCAN - idle -')
  t.emit('SCAN rebuilt idle history')
  await t.switchTo('A')
  assert.equal(t.players.length, 1)
  assert.equal(t.players[0].paused, false)
  assert.equal((await t.get()).playback.elapsed, 8)
  assert.equal(t.commands.filter(line => line.startsWith('MARK ')).at(-1), 'MARK one 0 4 #348BFF' + sampleSpan)
  assert.equal((await t.get()).queued, 1)
  t.players[0].finish(0)
  await flush()
  assert.ok(t.commands.includes('PLAY two'))
  assert.ok(t.commands.some(line => line.startsWith('MARK two ')))
  assert.deepEqual(t.worker.refusals, [])
  await t.worker.deactivate()
  assert.ok(t.players.every(player => player.closed))
})

test('chat switches clear pending items and removing a workspace releases its sleeping player', async () => {
  const t = await fixture({ arrival: 'queue' })
  await t.switchTo('A')
  t.complete('chat-a', 'a1')
  t.complete('chat-a', 'a2')
  await flush()
  assert.equal((await t.get()).queued, 1)
  t.emit('SCAN different-chat idle history')
  assert.equal((await t.get()).queued, 0)
  t.players[0].finish(0)
  await flush()
  assert.equal((await t.get()).playing, false)
  t.emit('MANUAL m ' + t.sample)
  await flush()
  await t.switchTo('B')
  await t.worker.emit('workspace.removed', { workspaceId: 'A', kind: 'folder', path: 'sample' })
  assert.equal((await t.get()).suspended, 0)
  assert.ok(t.players.every(player => player.closed))
  await t.worker.deactivate()
})

test('another workspace can play and replace its own reply without losing a paused segment or its offset', async () => {
  const t = await fixture({ arrival: 'replace' })
  await t.switchTo('A')
  t.complete('chat-1', 'one')
  await flush()
  t.players[0].position(7, 20)
  await t.worker.request('speech.control', { action: 'pause' })
  await t.switchTo('B')
  t.complete('chat-2', 'b1')
  await flush()
  t.complete('chat-2', 'b2')
  await flush()
  assert.ok(t.players[0].closed && t.players[1].closed)
  assert.equal(t.players[2].paused, false)
  t.players[2].position(12, 20)
  await t.switchTo('A')
  assert.equal(t.players[2].paused, true)
  assert.equal((await t.get()).playback.paused, true)
  assert.equal((await t.get()).playback.elapsed, 7)
  await t.worker.request('speech.control', { action: 'resume' })
  await flush()
  assert.equal(t.players.at(-1).offset, 0.35)
  await t.switchTo('B')
  assert.equal((await t.get()).playback.elapsed, 12)
  assert.equal((await t.get()).playback.paused, false)
  await t.worker.request('speech.control', { action: 'stopAll' })
  await t.switchTo('A')
  assert.equal((await t.get()).playing, false)
  assert.ok(t.players.every(player => player.closed))
  await t.worker.deactivate()
})

test('stop rejects a late AUTO, workspace changes cancel LATEST, historical rows stay silent', async () => {
  const t = await fixture()
  await t.switchTo('A')
  t.emit('SCAN a idle history')
  t.complete('a', 'one')
  await flush()
  t.complete('a', 'two', false)
  assert.equal(t.commands.at(-1), 'READ two')
  await t.worker.request('speech.stop')
  t.emit('SCAN a idle two')
  t.emit('AUTO two ' + t.sample)
  t.complete('a', 'history')
  t.complete('a', 'one')
  assert.deepEqual(t.commands.filter(line => line.startsWith('READ ')), ['READ one', 'READ two'])
  const pending = t.worker.command('toggle')
  await flush()
  await t.switchTo('B')
  t.emit('LATEST 1 ' + t.sample + ' late')
  await pending
  assert.equal((await t.get()).fetching, false)
  assert.equal(t.players.length, 1)
  await t.worker.deactivate()
})

test('a queued offline lock takes effect before earlier writes and stays local after failure until retry', async () => {
  let release, fail = true
  const t = await fixture({ provider: 'edge' }, async key => {
    if (key === 'volume') await new Promise(resolve => { release = resolve })
    if (key === 'offlineOnly' && fail) throw Error('save failed')
  })
  await t.switchTo('A')
  t.complete('a', 'one')
  await flush()
  assert.equal(t.preparations(), 1)
  await t.switchTo('B')
  const earlier = t.worker.request('speech.configure', { volume: 80 })
  await flush()
  const lock = t.worker.request('speech.configure', { offlineOnly: true }).then(() => false, () => true)
  await flush()
  assert.equal((await t.get()).offlinePending, true)
  assert.equal(t.players[0].closed, true)
  t.emit('MANUAL m ' + t.sample)
  await flush()
  assert.equal(t.players.at(-1).local, true)
  release()
  await earlier
  assert.equal(await lock, true)
  await flush()
  assert.equal((await t.get()).offlineError, true)
  await t.switchTo('A')
  assert.equal((await t.get()).playback.engine, 'local')
  assert.equal(t.preparations(), 1)
  fail = false
  await t.worker.request('speech.configure', { offlineOnly: true })
  assert.equal((await t.get()).offlineError, false)
  assert.equal((await t.get()).config.offlineOnly, true)
  await t.worker.deactivate()
})

test('missing Windows voice holds segment two, deduplicates the queue and retries only on demand', async () => {
  const t = await fixture({ provider: 'edge', arrival: 'queue' }, async () => {})
  const control = action => t.worker.request('speech.control', { action })
  async function end(code) {
    t.players.at(-1).finish(code)
    await flush()
  }
  try {
    await t.switchTo('A')
    t.emit('MANUAL row ' + Buffer.from('甲。\n乙。\n丙。').toString('base64'))
    await flush()
    for (const id of ['b', 'c']) {
      t.complete('a', id, false)
      t.emit('AUTO ' + id + ' ' + Buffer.from(id).toString('base64'))
    }
    await end(0)
    t.players[0].position(8, 20)
    for (let i = 0; i < 3; i++) await end(2)
    assert.equal(t.players.at(-1).local, true)
    await end(12)
    const check = async () => {
      const state = await t.get()
      assert.equal(state.queued, 2)
      assert.equal(state.playback.index, 1)
      assert.equal(state.playback.elapsed, 28)
      assert.equal(state.playback.paused, true)
      assert.equal(state.playback.interruption, 'voice')
    }
    await check()
    await t.switchTo('B')
    await t.switchTo('A')
    t.players[0].position(0, 20)
    await check()
    assert.equal(t.players.length, 4)
    for (let i = 0; i < 2; i++) {
      await control('resume')
      await flush()
      assert.equal(t.players.at(-1).offset, 0.4)
      for (let n = 0; n < 3; n++) await end(2)
      await end(12)
      await check()
    }
    const count = t.players.length
    await t.worker.request('speech.configure', { voice: 'zh-CN-YunxiNeural' })
    await control('resume')
    await control('resume')
    await flush()
    assert.equal(t.players.length, count + 1)
    assert.equal(t.players.at(-1).settings.voice, 'zh-CN-YunxiNeural')
    assert.equal(t.players.at(-1).offset, 0.4)
    for (const part of ['乙。', '丙。', 'b', 'c']) {
      assert.equal((await t.get()).playback.preview, part)
      await end(0)
    }
    assert.equal((await t.get()).playing, false)
    assert.equal((await t.get()).queued, 0)
  } finally { await t.worker.deactivate() }
})

test('missing voice with offline lock never prepares online audio, Stop releases the queue', async () => {
  const t = await fixture({ provider: 'edge', offlineOnly: true, arrival: 'queue' })
  try {
    t.emit('MANUAL row ' + t.sample)
    t.complete('a', 'later')
    await flush()
    for (let i = 1; i <= 3; i++) {
      t.players.at(-1).finish(12)
      await flush()
      assert.equal((await t.get()).queued, 1)
      await t.worker.request('speech.control', { action: 'retryOnline' })
      assert.equal(t.players.length, i)
      if (i < 3) await t.worker.request('speech.control', { action: 'resume' })
    }
    assert.equal(t.preparations(), 0)
    await t.worker.request('speech.stop')
    await t.worker.request('speech.control', { action: 'resume' })
    assert.equal((await t.get()).queued, 0)
    assert.equal((await t.get()).playback, null)
    assert.ok(t.players.every(p => p.closed))
  } finally { await t.worker.deactivate() }
})

test('location feedback follows the active request only, through repeated clicks, scrolling and pauses', async () => {
  const t = await fixture()
  const reveal = () => t.worker.request('speech.control', { action: 'reveal' })
  try {
    t.emit('MANUAL row ' + t.sample)
    await flush()
    t.emit('DETACHED 1')
    assert.equal((await t.get()).location, 'manual')
    await t.worker.request('speech.control', { action: 'pause' })
    assert.equal((await reveal()).location, 'locating')
    await reveal()
    t.emit('LOCATED 1 1')
    t.emit('LOCATED 2 2')
    assert.equal((await t.get()).location, 'locating')
    t.emit('MISSING 1 2')
    t.emit('LOCATED 1 2')
    assert.equal((await t.get()).location, 'missing')
    await reveal()
    t.emit('DETACHED 1')
    t.emit('LOCATED 1 3')
    assert.equal((await t.get()).location, 'manual')
    await reveal()
    t.emit('LOCATED 1 4')
    assert.equal((await t.get()).location, 'located')
    assert.equal((await t.get()).playback.paused, true)
    await reveal()
    await t.worker.request('speech.stop')
    t.emit('LOCATED 1 5')
    assert.equal((await t.get()).location, undefined)
  } finally { await t.worker.deactivate() }
})

test('Ctrl anchors belong to their own workspace job, including identical reply ids, until released', async () => {
  const t = await fixture()
  const command = prefix => t.commands.filter(line => line.startsWith(prefix))
  try {
    for (const name of ['A', 'B']) {
      await t.switchTo(name)
      t.emit('SELECT same ' + t.sample + ' @' + name)
      await flush()
    }
    assert.deepEqual(command('BIND '), ['BIND 1 @A', 'BIND 2 @B'])
    for (const name of ['A', 'B', 'A']) {
      await t.switchTo(name)
      const id = name === 'A' ? '1' : '2'
      assert.equal(command('RESTORE ').at(-1), 'RESTORE ' + id)
      assert.equal(command('MARK ').at(-1), 'MARK @' + name + ' 0 4 #348BFF' + sampleSpan)
      assert.equal((await t.get()).suspended, 1)
      assert.deepEqual(command('RELEASE '), [])
    }
    await t.worker.request('speech.stop')
    assert.deepEqual(command('RELEASE '), ['RELEASE 1'])
    await t.switchTo('B')
    assert.equal(command('MARK ').at(-1), 'MARK @B 0 4 #348BFF' + sampleSpan)
    t.players.at(-1).finish(0)
    await flush()
    assert.deepEqual(command('RELEASE '), ['RELEASE 1', 'RELEASE 2'])
  } finally { await t.worker.deactivate() }
})

test('a delayed Ctrl drag from a departed workspace cannot start the next job', async () => {
  const t = await fixture()
  try {
    await t.switchTo('A')
    await t.switchTo('B')
    t.emit('SELECT same ' + t.sample + ' @departed 0')
    await flush()
    assert.equal(t.players.length, 0)
    t.emit('SELECT same ' + t.sample + ' @active 1')
    await flush()
    assert.equal(t.players.length, 1)
    assert.ok(t.commands.includes('BIND 1 @active'))
    await t.switchTo('A')
    await t.worker.request('speech.control', { action: 'stopAll' })
    assert.equal(t.commands.filter(s => s === 'RELEASE 1').length, 1)
  } finally { await t.worker.deactivate() }
})

test('pauseResume is idle-safe, preserves queue and respects manual pause on workspace return', async () => {
  const t = await fixture()
  const togglePause = () => t.worker.command('pauseResume')
  try {
    await t.switchTo('A')
    const idle = await t.get()
    await togglePause()
    assert.deepEqual(await t.get(), idle)
    await t.worker.request('speech.configure', { arrival: 'queue' })
    t.emit('MANUAL row ' + t.sample)
    t.complete('a', 'next')
    await flush()
    t.players[0].position(6, 20)
    await togglePause()
    assert.equal((await t.get()).playback.paused, true)
    await t.switchTo('B')
    await togglePause()
    assert.equal((await t.get()).playing, false)
    await t.switchTo('A')
    assert.equal((await t.get()).playback.paused, true)
    await togglePause()
    const state = await t.get()
    assert.equal(state.playback.paused, false)
    assert.equal(state.playback.elapsed, 6)
    assert.equal(state.queued, 1)
    assert.equal(t.players.length, 1)
    await t.worker.command('toggle')
    assert.equal((await t.get()).playing, false)
    assert.equal((await t.get()).queued, 0)
  } finally { await t.worker.deactivate() }
})

test('development snapshots return JSON-safe state before audio, at first position and after release', async () => {
  const t = await fixture()
  try {
    const checkState = async () => {
      const current = await t.get()
      assert.deepEqual(current, JSON.parse(JSON.stringify(current)))
    }
    await checkState()
    t.emit('MANUAL row ' + t.sample)
    await flush()
    await checkState()
    t.emit('DETACHED 1')
    await checkState()
    t.players[0].finish(12)
    await flush()
    await checkState()
    await t.worker.request('speech.stop')
    await checkState()
  } finally { await t.worker.deactivate() }
})

test('in-memory keyword and paragraph jumps address repeated hits exactly, with stale work rejected', async () => {
  const t = await fixture({ provider: 'edge', arrival: 'queue' })
  try {
    const source = '开头。\n甲样例。乙样例。\n尾声 Sample+。'
    t.emit('MANUAL row ' + Buffer.from(source).toString('base64'))
    t.complete('a', 'later')
    await flush()
    await t.worker.request('speech.control', { action: 'pause' })
    const before = await t.get()
    const jobId = before.jobId
    const search = (query, hit = 0) => t.worker.request('speech.find', { jobId, query, hit })
    const jump = (segment, offset = 0) => t.worker.request('speech.jump', { jobId, segment, offset })
    assert.equal(await search('  '), null)
    assert.equal(await search('未出现'), null)
    assert.equal(await search('样例', 2), null)
    assert.equal((await search('sample+')).segment, 3)
    for (const n of [0, -1, 1.5, 4]) await jump(n)
    await jump(2, 1000)
    assert.deepEqual(await t.get(), before)
    const first = await search('样例')
    const second = await search('样例', 1)
    assert.equal(first.total, 2)
    assert.equal(first.offset, 1)
    assert.equal(second.offset, 5)
    assert.equal(second.segment, 2)
    await jump(second.segment, second.offset)
    await flush()
    let state = await t.get()
    assert.equal(state.playback.paused, true)
    assert.equal(state.playback.index, 1)
    assert.equal(state.queued, 1)
    assert.equal(state.playback.range.start, source.lastIndexOf('样例'))
    assert.equal(t.players.at(-1).spoken, '样例。')
    assert.equal(t.players.at(-1).prepared[0], '样例。')
    assert.equal(t.players.at(-1).paused, true)
    await jump(2)
    await flush()
    assert.equal(t.players.at(-1).spoken, '甲样例。乙样例。')
    await jump(3)
    await flush()
    state = await t.get()
    assert.equal(state.playback.paused, true)
    assert.equal(state.playback.index, 2)
    await t.worker.command('pauseResume')
    await jump(1)
    await flush()
    assert.equal((await t.get()).playback.paused, false)
    await t.worker.request('speech.control', { action: 'nextReply' })
    await flush()
    const next = await t.get()
    assert.notEqual(next.jobId, jobId)
    assert.equal(await search('固定'), null)
    await jump(1)
    assert.deepEqual(await t.get(), next)
  } finally { await t.worker.deactivate() }
})

test('tree lines and rating replacements retain source coordinates for replies, Ctrl selections and custom text', async () => {
  const text = '│\r\n👩‍💻前句。\r\n└─────┬────┘↓\r\n⭐️⭐︎。后句。\r\n↓'
  const sample = Buffer.from(text).toString('base64')
  for (const source of ['row', '@anchor', 'text']) {
    const t = await fixture({ provider: 'edge', language: 'zh-CN' })
    if (source === 'text') await t.worker.request('speech.start', { source, text })
    else t.emit(source === 'row' ? 'MANUAL row ' + sample : 'SELECT row ' + sample + ' @anchor')
    await flush()
    const audio = t.players[0]
    assert.equal((await t.get()).playback.count, 2)
    assert.equal(audio.prepared[1], '两颗星。后句。')
    audio.finish(0)
    await flush()
    audio.position(1, 10, [{ time: 0, index: 0 }, { time: 5, index: 4 }])
    const state = await t.get()
    const start = text.indexOf('⭐')
    const end = text.indexOf('后句')
    assert.deepEqual(state.playback.range, { start, end })
    const marks = t.commands.filter(line => line.startsWith('MARK ') && line !== 'MARK -')
    if (source === 'text') assert.equal(marks.length, 0)
    else assert.ok(marks.at(-1).startsWith('MARK ' + source + ' ' + start + ' ' + end + ' '))
    await t.worker.request('speech.control', { action: 'pause' })
    const hit = await t.worker.request('speech.find', { jobId: state.jobId, query: '后句', hit: 0 })
    assert.equal(hit.segment, 2)
    await t.worker.request('speech.jump', { jobId: state.jobId, segment: hit.segment, offset: hit.offset })
    await flush()
    const jumped = (await t.get()).playback
    assert.equal(jumped.paused, true)
    assert.equal(jumped.range.start, end)
    assert.equal(jumped.range.end, end + 3)
    await t.worker.request('speech.control', { action: 'resume' })
    t.players.at(-1).finish(0)
    await flush()
    assert.equal((await t.get()).playing, false)
    await t.worker.deactivate()
  }
})

test('empty drawings and silent symbol jobs advance a reply queue once, lexical failures retain it', async () => {
  const t = await fixture({ arrival: 'queue' })
  t.complete('a', 'first')
  await flush()
  for (const [id, value] of [['tree', '│\n╰━━━┴━━━╯↓'], ['silent', '∑'], ['word', '正文'], ['last', '最后一条']]) {
    t.complete('a', id, false)
    t.emit('AUTO ' + id + ' ' + Buffer.from(value).toString('base64'))
  }
  assert.equal((await t.get()).queued, 4)
  t.players[0].finish(0)
  await flush()
  assert.equal(t.players[1].spoken, '∑')
  t.players[1].finish(13)
  await flush()
  for (let n = 0; n < 3; n++) {
    assert.equal(t.players.at(-1).spoken, '正文')
    t.players.at(-1).finish(13)
    await flush()
  }
  const held = await t.get()
  assert.equal(held.playback.interruption, 'player')
  assert.equal(held.queued, 1)
  await t.worker.request('speech.control', { action: 'resume' })
  await flush()
  t.players.at(-1).finish(0)
  await flush()
  assert.equal(t.players.at(-1).spoken, '最后一条')
  t.players.at(-1).finish(0)
  await flush()
  assert.equal((await t.get()).playing, false)
  assert.equal((await t.get()).queued, 0)
  await t.worker.deactivate()
})

// 以下样例使用实际扫描协议、Worker 和播放循环。只替换 UIA 输入、音频设备与本地 JSON 存储。
function store() {
  return {
    async get(key) { assert.equal(key, storageKey); return this.value },
    async set(key, value) { assert.equal(key, storageKey); this.value = structuredClone(value) }
  }
}
const row = (key, text = '同一条示例。', stamp = key) => ({ key, text, id: versionOf('提问和工具栏' + stamp) })
const wire = text => Buffer.from(text).toString('base64')
async function reader(storage = store(), arrival = 'queue') {
  const t = await fixture({ arrival }, undefined, storage)
  await t.switchTo('项目一')
  const picks = () => t.commands.filter(line => line.startsWith('PICK '))
  const epoch = () => t.commands.filter(cmd => cmd.startsWith('WORKSPACE ')).at(-1)?.split(' ')[1] ?? '0'
  function scan(rows, { chat = 'page', origin = '对话一', busy = false, count = 3, generation = epoch() } = {}) {
    const items = rows.map(item => [item.key, item.id, versionOf(item.text)].join('.')).join(',')
    for (let i = 0; i < count; i++)
      t.emit('SCAN ' + chat + ' ' + (busy ? 'busy' : 'idle') + ' ' + (rows.at(-1)?.key ?? '-') +
        ' n=' + rows.length + ' locale=zh book=' + generation + ':' + versionOf(origin) + ':' + items)
  }
  async function deliver(item, pick = picks().at(-1)) {
    assert.ok(!!pick)
    const [, ticket, , , , key, identity] = pick.split(' ')
    assert.equal(key, item.key)
    assert.equal(identity, item.id + '.' + versionOf(item.text))
    t.emit('PICKED ' + ticket + ' ' + wire(item.text))
    await flush()
  }
  async function finish(code = 0) {
    t.players.at(-1).finish(code)
    await flush()
  }
  return { ...t, scan, picks, deliver, finish, storage, control: action => t.worker.request('speech.control', { action }) }
}

test('首次不倒灌，连续同文按行排队，尾条变化及重复回执不覆盖前条，读完后重启仍跳过', async () => {
  const db = store(), t = await reader(db), old = row('old'), a = row('a'), b = row('b'), c = row('c', '第三条。')
  t.scan([old])
  assert.equal(t.picks().length, 0)
  t.scan([old], { busy: true })
  t.scan([old, a, b])
  const request = t.picks()[0]
  t.scan([old, a, b, c])
  assert.equal(t.picks().length, 1)
  await t.deliver(a, request)
  t.scan([old, a, b, c])
  await t.deliver(a, request)
  await t.deliver(b)
  t.scan([old, a, b, c])
  await t.deliver(c)
  assert.equal((await t.get()).queued, 2)
  t.scan([old, row('new-a', a.text, 'a'), row('new-b', b.text, 'b'), c], { chat: 'rebuilt' })
  assert.equal((await t.get()).queued, 2)
  await t.finish()
  assert.ok(t.commands.includes('PLAY new-b'))
  await t.finish()
  await t.finish()
  assert.deepEqual(t.players.map(x => x.spoken), [a.text, b.text, c.text])
  await t.worker.deactivate()
  assert.equal(db.value[0].rows.filter(x => x[2] === 'done').length, 3)
  assert.ok(!JSON.stringify(db.value).includes('示例'))
  assert.ok(!JSON.stringify(db.value).includes('项目一'))
  const again = await reader(db)
  again.scan([old, a, b, c], { chat: 'reopen' })
  assert.equal(again.picks().length, 0)
  again.emit('MANUAL a ' + wire(a.text))
  await flush()
  assert.equal(again.players.length, 1)
  await again.worker.request('speech.stop')
  await again.worker.deactivate()
  assert.equal(db.value[0].rows.filter(x => x[2] === 'done').length, 3)
})

test('同工作区别的会话及另一工作区以各自的历史为准，虚拟列表换行不会倒灌', async () => {
  const t = await reader(), a = row('a'), b = row('b'), c = row('c'), d = row('d')
  t.scan([a, b])
  t.scan([a, b, c])
  await t.deliver(c)
  await t.finish()
  t.scan([row('r', b.text, 'b'), c], { origin: '窗口中段', chat: 'new' })
  t.scan([b, c, d], { origin: '窗口中段', chat: 'new' })
  await t.deliver(d)
  await t.finish()
  t.scan([a], { chat: 'other', origin: '对话二' })
  t.scan([a, c], { chat: 'other', origin: '对话二' })
  await t.deliver(c)
  await t.finish()
  await t.switchTo('项目二')
  t.scan([a])
  t.scan([a, c])
  await t.deliver(c)
  await t.finish()
  assert.equal(t.players.length, 4)
  await t.worker.deactivate()
})

test('同帧完成两条在默认跳过模式仍按序播放，手动暂停不被新回复打断', async () => {
  const t = await reader(store(), 'skip'), a = row('a'), b = row('b'), c = row('c')
  t.scan([], { busy: true })
  t.scan([a, b])
  await t.deliver(a)
  t.scan([a, b])
  await t.deliver(b)
  await t.control('pause')
  t.scan([a, b, c])
  await t.deliver(c)
  assert.equal((await t.get()).queued, 1)
  assert.ok(t.players[0].paused)
  await t.control('resume')
  await t.finish()
  await t.finish()
  assert.equal(t.players.length, 2)
  await t.worker.deactivate()
})

test('只接受当前请求对应的稳定版本，流式续写和过期回调不污染新版', async () => {
  const t = await reader()
  const a = row('a', '首版。'), b = row('a', '首版和续写。'), c = row('a', '最终版。')
  t.scan([], { busy: true })
  t.scan([a], { busy: true })
  t.scan([a], { count: 2 })
  assert.equal(t.picks().length, 0)
  t.scan([a])
  const old = t.picks()[0]
  t.scan([b])
  await t.deliver(a, old)
  assert.equal(t.players.length, 0)
  const wrong = t.picks().at(-1).split(' ')[1]
  t.emit('PICKED ' + wrong + ' ' + wire(a.text))
  assert.equal(t.players.length, 0)
  t.scan([b])
  await t.deliver(b)
  t.scan([c])
  await t.deliver(c)
  await t.finish()
  assert.equal(t.storage.value[0].rows[0][2], 'pending')
  assert.equal(t.players.at(-1).spoken, c.text)
  await t.finish()
  await t.worker.deactivate()
  assert.equal(t.storage.value[0].rows[0][2], 'done')
})

test('切走后迟到的响应丢弃，切回重建按序恢复，重启保留未播条目', async () => {
  const db = store(), t = await reader(db)
  const a = row('a'), b = row('b'), newA = row('newA', a.text, 'a')
  t.scan([], { busy: true })
  t.scan([a, b])
  const old = t.picks()[0]
  await t.switchTo('项目二')
  t.scan([a, b], { generation: 0 })
  await t.deliver(a, old)
  assert.equal(t.players.length, 0)
  await t.switchTo('项目一')
  t.scan([newA, b], { chat: 'rebuilt' })
  await t.deliver(newA)
  await t.finish()
  await t.worker.deactivate()
  const again = await reader(db)
  again.scan([a, b])
  await again.deliver(b)
  await again.finish()
  assert.equal(again.players.length, 1)
  await again.worker.deactivate()
})

test('显式停止撤销尚未取回的自动请求，停止、选读、跳段、故障、空片都不记整条完成', async () => {
  const t = await reader(), a = row('a', '首段。\n末段。'), b = row('b'), c = row('c', '\uFFFC')
  t.scan([], { busy: true })
  t.scan([a, b])
  await t.deliver(a)
  t.scan([a, b])
  await t.worker.request('speech.stop')
  await t.deliver(b)
  t.scan([a, b], { chat: 'rebuilt' })
  assert.equal(t.players.length, 1)
  t.emit('SELECT a ' + wire('首段。') + ' @sample')
  await flush()
  await t.finish()
  t.emit('MANUAL a ' + wire(a.text))
  await flush()
  await t.control('next')
  await t.finish()
  t.emit('MANUAL b ' + wire(b.text))
  await flush()
  await t.finish(11)
  t.scan([a, b, c])
  await t.deliver(c)
  assert.equal(t.storage.value[0].rows.filter(x => x[2] === 'done').length, 0)
  t.emit('MANUAL a ' + wire(a.text))
  await flush()
  await t.finish()
  await t.finish()
  await t.worker.deactivate()
  assert.equal(t.storage.value[0].rows.filter(x => x[2] === 'done').length, 1)
})

test('读写失败不覆盖旧数据，慢写串行合并且重启过滤错误记录', async () => {
  let warnings = 0, writes = 0, release
  const storage = {
    get() { throw Error('模拟不可用') },
    set() { writes++ }
  }
  const warn = () => warnings++
  const origin = versionOf('标识'), msg = { key: 'x', id: versionOf('消息'), version: versionOf('版本') }
  const local = await openHistory(storage, warn)
  local.observe('workspace', origin, [msg], true)
  await local.flush()
  assert.equal(writes, 0)
  const db = store()
  db.value = [null, { rows: [false] }]
  db.set = async (_, value) => {
    if (++writes === 1) {
      await new Promise(resolve => { release = resolve })
      throw Error('写入失败')
    }
    db.value = value
  }
  const book = await openHistory(db, warn)
  book.observe('workspace', origin, [], true, true)
  await flush()
  const [receipt] = book.observe('workspace', origin, [msg], true).rows
  book.finish(receipt, true)
  assert.equal(writes, 1)
  release()
  await book.flush()
  assert.equal(writes, 2)
  assert.equal(warnings, 2)
  assert.equal(db.value[0].rows[0][2], 'done')
  const again = await openHistory(db, warn)
  assert.ok(!again.pending(receipt))
  assert.ok(!JSON.stringify(db.value).includes('消息'))
})

test('空视图后出现历史不倒灌，禁用期间不追读，手动快捷键完整播放记入同一版本', async () => {
  const t = await reader(), a = row('a'), b = row('b')
  t.scan([])
  t.scan([a])
  assert.equal(t.picks().length, 0)
  await t.worker.request('speech.configure', { autoRead: false })
  t.scan([a, b])
  await t.worker.request('speech.configure', { autoRead: true })
  t.scan([a, b])
  assert.equal(t.picks().length, 0)
  const pending = t.worker.request('speech.start', { source: 'latest' })
  await flush()
  const ticket = t.commands.filter(cmd => cmd.startsWith('LATEST ')).at(-1).split(' ')[1]
  t.emit('LATEST ' + ticket + ' ' + wire(b.text) + ' b')
  await pending
  await flush()
  await t.finish()
  await t.worker.deactivate()
  assert.equal(t.storage.value[0].rows.find(r => r[0] === b.id)[2], 'done')
})

test('拖动进度和查找后缀不是完整播放，重头读完才确认，故障重试保留断点', async () => {
  const t = await reader(), a = row('a', '开头示例文字。末尾示例文字。')
  t.scan([a])
  const manual = async () => { t.emit('MANUAL a ' + wire(a.text)); await flush() }
  await manual()
  await t.worker.request('speech.control', { action: 'seek', value: 50 })
  await t.finish()
  assert.ok(t.storage.value[0].rows[0][2] !== 'done')
  await manual()
  await t.worker.request('speech.jump', { jobId: (await t.get()).jobId, segment: 1, offset: 6 })
  await flush()
  await t.finish()
  assert.ok(t.storage.value[0].rows[0][2] !== 'done')
  await manual()
  t.players.at(-1).position(7, 20)
  await t.finish(12)
  assert.equal((await t.get()).playback.interruption, 'voice')
  assert.ok(t.storage.value[0].rows[0][2] !== 'done')
  await t.control('resume')
  await flush()
  assert.equal(t.players.at(-1).offset, 0.35)
  await t.finish()
  await t.worker.deactivate()
  assert.equal(t.storage.value[0].rows[0][2], 'done')
})

test('同秒首行播放后卸载，保留的第二行仍可自动取回', async () => {
  const t = await reader(), a = row('a'), b = row('b')
  t.scan([], { busy: true })
  t.scan([a, b])
  await t.deliver(a)
  await t.finish()
  t.scan([b])
  await t.deliver(b)
  await t.finish()
  await t.worker.deactivate()
  assert.equal(t.storage.value[0].rows.filter(r => r[2] === 'done').length, 2)
})

test('共用首条提问及回复的分叉会话分别跟踪末行，重启后各自继续', async () => {
  const db = store(), t = await reader(db)
  const r = row('r'), a = row('a'), b = row('b'), c = row('c'), d = row('d')
  const branch = { chat: 'branch' }
  t.scan([r])
  t.scan([r, a])
  await t.deliver(a)
  await t.finish()
  t.scan([r], branch)
  t.scan([r, b, c], branch)
  await t.deliver(b)
  t.scan([r, b, c], branch)
  await t.deliver(c)
  await t.finish()
  await t.finish()
  t.scan([r, a])
  assert.equal(t.picks().length, 3)
  await t.worker.deactivate()
  const again = await reader(db)
  again.scan([r, b, c], branch)
  again.scan([r, a, d])
  assert.equal(again.picks().length, 1)
  await again.deliver(d)
  await again.finish()
  await again.worker.deactivate()
  assert.equal(db.value.length, 2)
})

test('待播中间行更新后按原顺序朗读新版，核对期间前一条结束也不能越过', async () => {
  for (const finishEarly of [false, true]) {
    const t = await reader()
    const a = row('a', '甲。'), b = row('b', '乙。'), c = row('c', '丙。'), newer = row('b', '乙的新版。')
    t.scan([], { busy: true })
    for (const item of [a, b, c]) {
      t.scan([a, b, c])
      await t.deliver(item)
    }
    assert.equal((await t.get()).queued, 2)
    t.scan([a, newer, c], { count: 1 })
    if (finishEarly) {
      await t.finish()
      assert.equal(t.players.length, 1)
    }
    t.scan([a, newer, c])
    await t.deliver(newer)
    const count = t.picks().length
    t.scan([a, newer, c])
    if (t.picks().length > count) await t.deliver(c)
    if (!finishEarly) await t.finish()
    await t.finish()
    await t.finish()
    assert.deepEqual(t.players.map(p => p.spoken), [a.text, newer.text, c.text])
    await t.worker.deactivate()
  }
})

test('手动重读已读行后仍按序读完被打断和待取回的两行', async () => {
  const t = await reader(), a = row('a', '甲。'), b = row('b', '乙。'), c = row('c', '丙。')
  t.scan([], { busy: true })
  t.scan([a])
  await t.deliver(a)
  await t.finish()
  t.scan([a, b])
  await t.deliver(b)
  t.scan([a, b, c])
  const old = t.picks().at(-1)
  t.emit('MANUAL a ' + wire(a.text))
  await flush()
  await t.deliver(c, old)
  assert.equal((await t.get()).queued, 0)
  await t.finish()
  for (const item of [b, c]) {
    t.scan([a, b, c])
    await t.deliver(item)
    await t.finish()
  }
  await t.worker.deactivate()
  assert.deepEqual(t.players.map(p => p.spoken), [a.text, b.text, a.text, b.text, c.text])
  assert.equal(t.storage.value[0].rows.filter(r => r[2] === 'done').length, 3)
})

test('自动播放切回项目先核对对话和版本，保留断点、手动浏览和未读顺序', async () => {
  const t = await reader(), a = row('a', '甲。'), b = row('b', '乙。')
  t.scan([], { busy: true })
  t.scan([a, b])
  await t.deliver(a)
  t.scan([a, b])
  await t.deliver(b)
  const first = t.players[0]
  first.position(6, 20)
  const session = t.commands.filter(x => x.startsWith('SESSION ')).at(-1).split(' ')[1]
  t.emit('DETACHED ' + session)
  await t.switchTo('项目二')
  await t.switchTo('项目一')
  assert.ok(first.paused)
  const rebuilt = [row('new-a', a.text, 'a'), row('new-b', b.text, 'b')]
  t.scan(rebuilt, { chat: 'reopened' })
  assert.ok(!first.paused)
  assert.equal((await t.get()).playback.elapsed, 6)
  assert.equal(t.players.length, 1)
  assert.equal(t.picks().length, 2)
  assert.ok(t.commands.includes('SESSION ' + session + ' 1'))
  assert.ok(t.commands.some(cmd => cmd.startsWith('MARK new-a ')))
  await t.control('reveal')
  assert.ok(t.commands.some(cmd => cmd.startsWith('REVEAL ' + session + ' ')))
  await t.finish()
  assert.ok(t.commands.includes('PLAY new-b'))
  await t.control('pause')
  await t.switchTo('项目二')
  await t.switchTo('项目一')
  t.scan(rebuilt)
  assert.ok(t.players[1].paused)
  assert.equal((await t.get()).queued, 0)
  await t.control('resume')
  await t.finish()
  await t.worker.deactivate()
  assert.equal(t.storage.value[0].rows.filter(r => r[2] === 'done').length, 2)
})

test('同项目切换聊天中止原会话自动任务，回原会话只取未读，旧版本完成不能覆盖新版', async () => {
  const t = await reader(), a = row('a'), b = row('b')
  t.scan([], { busy: true })
  t.scan([a, b])
  await t.deliver(a)
  t.scan([a, b])
  await t.deliver(b)
  await t.finish()
  t.scan([a], { chat: 'other', origin: '对话二' })
  assert.ok(t.players[1].closed)
  assert.equal((await t.get()).playing, false)
  assert.equal((await t.get()).queued, 0)
  t.scan([a, b], { chat: 'other', origin: '对话二' })
  await t.deliver(b)
  await t.finish()
  t.scan([a, b], { chat: 'rebuilt' })
  await t.deliver(b)
  await t.switchTo('项目二')
  await t.switchTo('项目一')
  const changed = row('b', '更新后。')
  t.scan([a, changed])
  assert.ok(t.players[3].closed)
  await t.deliver(changed)
  await t.finish()
  await t.worker.deactivate()
  assert.equal(t.storage.value.flatMap(p => p.rows).filter(r => r[2] === 'done').length, 3)
})

test('同前缀连续建立三个分支，首个会话读完后出现的新版重新核对', async () => {
  const t = await reader(), r = row('r')
  for (const chat of ['a', 'b', 'c']) {
    const answer = row(chat)
    t.scan([r], { chat })
    t.scan([r, answer], { chat })
    await t.deliver(answer)
    await t.finish()
  }
  const updated = row('a', '首个会话的新内容。')
  t.scan([r, updated])
  await t.deliver(updated)
  await t.finish()
  await t.worker.deactivate()
  assert.equal(t.storage.value.length, 3)
  assert.equal(t.players.length, 4)
})

test('空的生成帧重启后不倒灌，记录只含有限条摘要和状态，换行与缩进参与版本核对', async () => {
  const db = store(), t = await reader(db)
  t.scan([], { busy: true })
  await t.worker.deactivate()
  const again = await reader(db)
  again.scan([row('a'), row('b')])
  assert.equal(again.picks().length, 0)
  await again.worker.deactivate()
  assert.equal(versionOf('甲\r\n\uFFFC乙'), versionOf('甲\n乙'))
  assert.notEqual(versionOf('甲\n乙'), versionOf('甲 乙'))
  assert.notEqual(versionOf('甲\n乙'), versionOf('甲\n  乙'))
  const book = await openHistory(db, () => {})
  const rows = Array.from({ length: 50 }, (_, i) => ({ id: versionOf(String(i)), version: versionOf('固定内容') }))
  for (let i = 0; i < 18; i++) {
    const origin = versionOf('会话' + i)
    book.observe('工作区' + i, origin, rows.slice(0, 48), true)
    book.observe('工作区' + i, origin, rows.slice(2), true)
  }
  await book.flush()
  assert.equal(db.value.length, 16)
  for (const page of db.value) {
    assert.equal(page.rows.length, 48)
    assert.equal(page.rows.filter(r => r[2] === 'pending').length, 2)
    for (const [id, version, state] of page.rows) {
      assert.ok(/^[a-f0-9]{24}$/.test(id) && /^[a-f0-9]{24}$/.test(version))
      assert.ok(['base', 'pending'].includes(state))
    }
  }
})

test('空白或缺少标识的聊天不继续原自动任务，只有工作区显示名时不共用持久记录', async () => {
  const t = await reader(), a = row('a')
  t.scan([], { busy: true })
  t.scan([a])
  await t.deliver(a)
  t.emit('SCAN blank idle - n=0 locale=zh')
  assert.equal((await t.get()).playing, false)
  t.scan([a])
  await t.deliver(a)
  await t.finish()
  await t.worker.emit('workspace.changed', { context: { branch: '', displayName: '同名项目', terminals: [] } })
  t.scan([a, row('b')])
  t.scan([a, row('b'), row('c')])
  assert.equal(t.picks().length, 2)
  await t.worker.deactivate()
  assert.equal(t.storage.value.length, 1)
  assert.equal(t.storage.value[0].rows.length, 1)
})
