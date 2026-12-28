// Windows-only, offline. Run directly with node, never on an existing cache.
// The child modes are launched by this fixture using its own empty AppData.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  closeSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmdirSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const self = fileURLToPath(import.meta.url)
const base = resolve(dirname(self), '../.orca')
const mode = process.argv[2]
const DAY = 86400000
if (!existsSync(base)) mkdirSync(base)
assert.equal(realpathSync.native(base), base)
const root = mode ? process.env.LOCALAPPDATA : mkdtempSync(join(base, 'gc-'))
assert.equal(dirname(root), base)
assert.match(basename(root), /^gc-[A-Za-z0-9]{6}$/)
assert.equal(realpathSync.native(root), root)
const privateRoot = join(root, 'OrcaReadAloud')
const sounds = join(privateRoot, 'audio-v1')
const python = process.env.READALOUD_PYTHON
if (python) process.env.PATH = dirname(python) + ';' + process.env.PATH
Object.assign(process.env, { TEMP: root, TMP: root, LOCALAPPDATA: root, PYTHONPATH: root, PYTHONDONTWRITEBYTECODE: '1' })
const { nativeTools, reserveAudio, startMaintenance, stopMaintenance, sweep } = await import('./tools.mjs')
const { createAudio, drainAudio } = await import('../src/audio.mjs')
const { speakReply } = await import('../src/speech.mjs')
const settings = { volume: 0, rate: 0, language: 'en-US' }
const say = (a, voice) => a.prepare('offline-sample', { voice, rate: 0 })

function age(path, days) {
  const stamp = new Date(Date.now() - days * DAY)
  utimesSync(path, stamp, stamp)
}

function launch(cmd, args) {
  const child = spawn(cmd, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
  child.finished = once(child, 'close').then(([code]) => code)
  child.ready = Promise.race([
    once(child.stdout, 'data').then(([chunk]) => chunk.toString().trim()),
    child.finished.then(code => { throw new Error('Fixture closed before ready: ' + code) })
  ])
  return child
}
const worker = mode => launch(process.execPath, [self, mode])

async function until(condition) {
  for (let n = 0; n < 200; n++) {
    if (condition()) return
    await wait(25)
  }
  assert.fail('Storage did not settle')
}

async function lock(file) {
  // Deny deletion from an independent process, without reading any audio.
  const child = launch('powershell.exe', ['-NoProfile', '-Command',
    "$ErrorActionPreference='Stop'; $f=[IO.File]::Open('" + file.replaceAll("'", "''") +
    "','Open','Write','None'); Write-Output held; [Console]::ReadLine() | Out-Null; $f.Dispose()"])
  assert.equal(await child.ready, 'held')
  return async () => {
    child.stdin.end('\n')
    assert.equal(await child.finished, 0)
  }
}

async function cacheTests() {
  const a = worker('build'), b = worker('build')
  const [first, second] = await Promise.all([a.ready, b.ready])
  assert.equal(first, second)
  assert.deepEqual(await Promise.all([a.finished, b.finished]), [0, 0])
  const { player, helper } = nativeTools()
  assert.equal(player, first)
  const dir = dirname(player), scope = dirname(dir)
  assert.deepEqual(readdirSync(scope), [basename(dir)])
  const stamp = readFileSync(join(dir, 'cache.v1'), 'ascii')
  function cache(n, days) {
    const key = n.toString(16).padStart(24, '0')
    const target = join(scope, key)
    mkdirSync(target)
    for (const path of [player, helper]) copyFileSync(path, join(target, basename(path)))
    writeFileSync(join(target, 'cache.v1'), stamp.replace(basename(dir), key))
    for (const file of readdirSync(target)) age(join(target, file), days)
    return target
  }
  const recent = cache(1, 29), rollback = cache(2, 35), expired = cache(3, 36)
  const busy = cache(4, 42), running = cache(5, 45), unknown = cache(6, 46)
  const changed = cache(7, 47), extra = cache(8, 49), active = cache(9, 55)
  const linked = cache(10, 56), build = join(scope, 'build-' + 'b'.repeat(32))
  mkdirSync(build)
  const legacy = join(privateRoot, 'native', 'f'.repeat(24))
  mkdirSync(legacy, { recursive: true })
  writeFileSync(join(legacy, 'AudioGain.exe'), 'unknown')
  writeFileSync(join(unknown, 'cache.v1'), 'not ours')
  writeFileSync(join(changed, 'AudioGain.exe'), 'changed')
  writeFileSync(join(extra, 'keep.txt'), 'unknown')
  linkSync(join(linked, 'AudioGain.exe'), join(root, 'other.exe'))
  const other = join(dirname(scope), 'a'.repeat(24))
  mkdirSync(other)
  const sibling = join(other, basename(expired))
  mkdirSync(sibling)
  for (const name of readdirSync(expired)) copyFileSync(join(expired, name), join(sibling, name))
  const junction = join(scope, 'e'.repeat(24))
  symlinkSync(sibling, junction, 'junction')
  const markerLease = openSync(join(busy, 'cache.v1'), 'r+')
  const unlockBinary = await lock(join(active, 'AudioGain.exe'))
  const live = spawn(join(running, 'AudioGain.exe'), ['--play'], { windowsHide: true })
  const stopped = once(live, 'close')
  try {
    live.stdin.write('VOL 0\nPAUSE 1\nLOCAL 0 0 ' + Buffer.from('sample').toString('base64') + ' en-US\n')
    const [data] = await once(live.stdout, 'data')
    assert.match(data.toString(), /POS|CUE/)
    assert.match(await sweep(), /^SWEEP 0 1 /)
    assert.equal(existsSync(expired), false)
    assert.match(await sweep(), /^SWEEP 0 0 /)
    for (const path of [dir, recent, rollback, busy, running, unknown, changed, extra, active, linked, sibling]) {
      assert.ok(existsSync(join(path, 'AudioGain.exe')) && existsSync(join(path, 'ReplyButtons.exe')))
    }
    assert.ok(existsSync(build) && existsSync(join(legacy, 'AudioGain.exe')))
    assert.equal(realpathSync.native(junction), sibling)
    assert.equal(live.exitCode, null)
  } finally {
    live.stdin.end()
    await stopped
    closeSync(markerLease)
    await unlockBinary()
    assert.ok(lstatSync(junction).isSymbolicLink() && realpathSync.native(junction) === sibling)
    rmdirSync(junction)
  }
  assert.match(await sweep(), /^SWEEP 0 3 /)
  assert.ok([busy, active, running].every(path => !existsSync(path)))
  assert.ok(existsSync(rollback))
  console.log('PASS  concurrent cold build and reuse, 30d, current + two recent, live EXE, locks, unknown, modified, extra, hardlink, junction, other and legacy scopes')
}

async function audioTests() {
  // A generated silent frame stream exercises the real edge.py file protocol.
  // No network and no dependency on an installed edge_tts package.
  writeFileSync(join(root, 'edge_tts.py'), [
    'import asyncio, pathlib',
    'class Communicate:',
    '    def __init__(self, text, voice, rate): self.voice = voice',
    '    async def stream(self):',
    '        if self.voice == "fail": raise IOError()',
    '        if self.voice == "empty": return',
    '        if self.voice == "invalid":',
    '            yield {"type":"audio","data":b"invalid"}',
    '            return',
    '        yield {"type":"audio","data":(bytes([255,251,144,192])+bytes(413))*38}',
    '        if self.voice == "partial": raise IOError()',
    '        if self.voice == "slow":',
    '            pathlib.Path(__file__).with_suffix(".writing").touch()',
    '            await asyncio.sleep(10)'
  ].join('\n'))
  const empty = () => existsSync(sounds) && readdirSync(sounds).length === 0
  const a = createAudio()
  try {
    for (const voice of ['fail', 'partial', 'empty']) {
      assert.equal(await say(a, voice), null)
      await until(empty)
    }
    const bad = await say(a, 'invalid')
    assert.ok(bad)
    assert.equal(await a.play('', bad, settings, 0, false), 2)
    await a.release(bad)
    assert.ok(empty())
    const ok = await say(a, 'ok')
    assert.equal(statSync(ok).size, 417 * 38)
    const unlock = await lock(ok)
    const removal = a.release(ok)
    try {
      await wait(350)
      assert.ok(existsSync(ok))
      const fresh = await say(a, 'ok')
      assert.ok(fresh && fresh !== ok)
      await a.release(fresh)
      assert.ok(!existsSync(fresh) && existsSync(ok))
    } finally { await unlock() }
    await removal
    assert.ok(empty())
    const pending = say(a, 'slow')
    await until(() => existsSync(join(root, 'edge_tts.writing')))
    assert.equal(readdirSync(sounds).filter(x => x.endsWith('.mp3')).length, 1)
    assert.equal(a.close(), a.close())
    await drainAudio()
    assert.equal(await pending, null)
    assert.ok(empty())
  } finally { await a.close() }
  let started = false
  const next = createAudio(() => { started = true })
  try {
    const prepared = await say(next, 'ok')
    const playing = next.play('sample', null, settings, 0, true)
    await until(() => started)
    await next.close()
    assert.equal(await playing, 2)
    assert.ok(!existsSync(prepared) && empty())
  } finally { await next.close() }
  console.log('PASS  Python failure/partial/empty, decoder error, transient lock + new synthesis, prefetch stop, paused player disposal, drain and double close')

  // Keep the real Python files and session lifecycle. Use muted Windows
  // speech for successful playback, independent of network or MP3 codecs.
  const generated = []
  let done, position
  const session = speakReply('Sample.\nSecond.', { ...settings, provider: 'edge', voice: 'ok' },
    () => {}, code => { done = code }, state => { position = state }, report => {
      const audio = createAudio(report)
      const play = audio.play
      audio.play = (text, file, ...args) => {
        assert.ok(file && existsSync(file))
        generated.push(file)
        return play(text, null, ...args)
      }
      return audio
    })
  try {
    await until(() => position?.elapsed > 0)
    session.control({ action: 'pause' })
    session.jumpTo(1)
    await until(() => generated.length === 2 && !existsSync(generated[0]))
    assert.equal(position.paused, true)
    session.control({ action: 'resume' })
    await until(() => done !== undefined)
    assert.equal(done, 0)
    assert.equal(generated.length, 3)
  } finally { session(); await drainAudio() }
  assert.ok(empty())
  console.log('PASS  two real Python outputs plus paused replacement, Windows muted PCM completion, no remaining files')
}

async function restartTests() {
  const child = worker('crash')
  const [old, zero, recent, occupied, replaced, linked] = JSON.parse(await child.ready)
  const marker = file => file.replace(/\.mp3$/, '.owner')
  const paths = [old, zero, recent, occupied, replaced, linked]
  for (const file of paths) {
    age(file, file === recent ? 0.5 : 2)
    age(marker(file), 2)
  }
  const unknown = join(sounds, 'a'.repeat(32) + '.mp3')
  writeFileSync(unknown, 'unknown')
  writeFileSync(marker(unknown), 'unverified')
  age(unknown, 4)
  age(marker(unknown), 4)
  assert.match(await sweep(), /^SWEEP 0 0 /)
  assert.ok(paths.every(path => existsSync(path)))
  child.kill()
  await child.finished
  const unlock = await lock(occupied)
  renameSync(replaced, join(root, 'original'))
  writeFileSync(replaced, 'replacement')
  age(replaced, 2)
  linkSync(linked, join(root, 'outside'))
  try {
    const janitor = worker('sweep')
    assert.match(await janitor.ready, /^SWEEP 2 0 /)
    assert.equal(await janitor.finished, 0)
    for (const file of [old, zero]) assert.ok(!existsSync(file) && !existsSync(marker(file)))
    for (const file of [recent, occupied, replaced, linked, unknown]) assert.ok(existsSync(file) && existsSync(marker(file)))
  } finally { await unlock() }
  const scans = await Promise.all([sweep(), sweep()])
  assert.equal(scans.reduce((total, line) => total + Number(line.split(' ')[1]), 0), 1)
  assert.ok(!existsSync(occupied))
  assert.match(await sweep(), /^SWEEP 0 0 /)
  const elsewhere = join(root, 'relocated')
  renameSync(sounds, elsewhere)
  symlinkSync(elsewhere, sounds, 'junction')
  try {
    assert.throws(reserveAudio, /Unsafe/)
    const blocked = launch(nativeTools().player, ['--sweep'])
    blocked.ready.catch(() => {})
    assert.equal(await blocked.finished, 3)
    assert.ok(existsSync(join(elsewhere, basename(recent))))
  } finally {
    assert.ok(lstatSync(sounds).isSymbolicLink() && realpathSync.native(sounds) === elsewhere)
    rmdirSync(sounds)
    renameSync(elsewhere, sounds)
  }
  const diagnostics = []
  startMaintenance(value => diagnostics.push(value))
  const a = createAudio()
  try {
    const file = await say(a, 'ok')
    const release = await lock(file)
    try {
      const start = Date.now()
      await a.release(file)
      assert.ok(Date.now() - start >= 3500 && Date.now() - start < 10000)
      assert.ok(existsSync(file))
      assert.equal(diagnostics.length, 1)
      assert.match(diagnostics[0], /^Read Aloud --release-audio deferred \((5|32|33)\)$/)
    } finally { await release() }
    a.release(unknown)
    assert.ok(existsSync(unknown))
  } finally { await a.close() }
  console.log('PASS  live owner, killed worker and restarted cleaner, 24h age, zero/nonzero, replaced identity, hardlink, stale unknown, concurrent sweep, bounded retry and redacted diagnostic')
}

function cleanup(dir) {
  // Test-only fixture names live inside the freshly created random root.
  assert.ok(dir === root || dir.startsWith(root + '\\'))
  assert.equal(realpathSync.native(dir), dir)
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const info = lstatSync(path)
    assert.ok(!info.isSymbolicLink() && realpathSync.native(path) === path)
    if (info.isDirectory()) cleanup(path)
    else unlinkSync(path)
  }
  rmdirSync(dir)
}

if (mode === 'build') console.log(nativeTools().player)
else if (mode === 'crash') {
  const paths = Array.from({ length: 6 }, () => reserveAudio().path)
  writeFileSync(paths[0], 'partial')
  console.log(JSON.stringify(paths))
  process.stdin.resume()
} else if (mode === 'sweep') console.log(await sweep())
else {
  try {
    await cacheTests()
    await audioTests()
    await restartTests()
  } finally {
    stopMaintenance()
    cleanup(root)
  }
}
