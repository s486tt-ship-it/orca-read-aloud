import { assert, mountWorker, test } from 'orca/testing'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { setImmediate as flush } from 'node:timers/promises'
import { register } from './worker.ts'
import { defaults } from './settings.ts'
import { watch } from './watch.mjs'
import { speakReply } from './speech.mjs'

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
  assert.equal((await t.get()).queued, 1)
  t.players[0].finish(0)
  await flush()
  assert.equal(t.commands.at(-1), 'PLAY two')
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
