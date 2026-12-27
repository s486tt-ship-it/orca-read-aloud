import { assert, mountWorker, test } from 'orca/testing'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { setImmediate as flush } from 'node:timers/promises'
import { register } from './worker.ts'
import { defaults } from './settings.ts'
import { watch } from './watch.mjs'
import { speakReply } from './speech.mjs'

// Independent wire fixtures for the compacted UTF-16 samples.
const sampleSpan = ' 0 4 PHHZD9mC5hnQBHJ4zVE/H8M1m2sT5jwJaeze184l4h8='
const twoSentences = ' F4EBbyeklgK7sWvv7XSDoqrGpt9z7N0aaHC91QlYmDU='

// Exercise the production scan parser, workspace events, worker and playback loop together.
async function fixture(config = {}, save) {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} })
  const commands = [], players = []
  let preparations = 0
  child.stdin.on('data', chunk => commands.push(chunk.toString().trim()))
  function create(position) {
    const player = {
      closed: false, paused: false, position,
      prepare() { preparations++; return Promise.resolve('sample.mp3') },
      play(text, file, settings, offset, paused) {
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
    default(orca) {
      const api = save ? { ...orca, settings: { ...orca.settings, set: save } } : orca
      cleanup = register(api,
        (text, settings, status, done, progress) => speakReply(text, settings, status, done, progress, create),
        (reply, change, stop, enabled, fail, _, switched) => watch(reply, change, stop, enabled, fail, () => child, switched),
        { ...defaults, provider: 'local', ...config })
    },
    deactivate() { cleanup() }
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
  assert.ok(!t.commands.includes('REVEAL'))
  await t.worker.request('speech.control', { action: 'reveal' })
  assert.equal(t.commands.at(-1), 'REVEAL')
  t.emit('FOLLOWING 1')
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
    assert.ok(!t.commands.includes('REVEAL'))
  }
  await t.worker.request('speech.control', { action: 'reveal' })
  assert.equal(t.commands.at(-1), 'REVEAL')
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
  assert.deepEqual(await t.get(), before)
  assert.deepEqual(t.commands.slice(-4), ['REVEAL', 'MARK row 4 8 #348BFF 4 8' + twoSentences, 'REVEAL', 'REVEAL'])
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
  assert.deepEqual(t.commands.slice(-2), ['MARK @anchor 0 4 #348BFF' + sampleSpan, 'REVEAL'])
  await t.worker.request('speech.stop')
  await t.worker.request('speech.start', { source: 'text', text: '自定义文本' })
  await flush()
  assert.equal((await reveal()).canLocate, false)
  assert.equal(t.commands.filter(line => line === 'REVEAL').length, 5)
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
