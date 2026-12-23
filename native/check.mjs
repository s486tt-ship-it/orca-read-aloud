// Standalone Windows acceptance. Only fixed test sentences are used. No desktop access.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { speakReply } from '../src/speech.mjs'

const helper = fileURLToPath(new URL('./ReplyButtons.exe', import.meta.url))
const scans = execFileSync(helper, ['--check-protocol'], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
assert.equal(scans.match(/^SCAN sample idle new /gm)?.length, 3)
console.log('PASS  ReplyButtons busy → three stable scans')

const root = await mkdtemp(join(tmpdir(), 'read-aloud-check-'))
process.env.TEMP = process.env.TMP = root
const sample = '这是第一段，用来检查暂停和恢复。\n第二段播放结束。'

async function until(condition, ms, label) {
  const expires = Date.now() + ms
  while (!await condition()) {
    if (Date.now() >= expires) throw new Error('Timeout: ' + label)
    await wait(25)
  }
}

async function exercise(provider) {
  let current, completion
  const changes = []
  const config = { provider, rate: 0, volume: 0, voice: 'zh-CN-XiaoxiaoNeural', mode: 'smart' }
  const session = speakReply(sample, config, message => changes.push(message), code => { completion = code },
    value => { current = value })
  try {
    await until(() => current?.elapsed > 0 || completion != null, 30000, 'first audio')
    assert.equal(completion, undefined, 'unexpected playback exit ' + completion)
    assert.equal(current.engine, provider, changes.join(' → '))
    assert.equal(current.count, 2)
    session.control({ action: 'pause' })
    assert.equal(current.paused, true)
    await wait(200)
    const position = current.elapsed
    await wait(650)
    assert.equal(current.elapsed, position, 'playback advanced while paused')
    session.control({ action: 'resume' })
    await until(() => current.elapsed > position, 4000, 'resume')
    await until(() => completion != null, 30000, 'complete')
    assert.equal(current.engine, provider, changes.join(' → '))
    assert.equal(current.index, 1)
    assert.equal(completion, 0)
    console.log('PASS ', provider, 'two segments, pause, resume, complete, duration', current.duration.toFixed(2), 's')
  } finally {
    session()
  }
  let updates = 0
  const stop = speakReply(sample, config, () => {}, () => { updates++ }, value => { if (value.elapsed > 0) updates++ })
  try {
    await until(() => updates > 0, 30000, 'cancel during playback')
  } finally {
    stop()
  }
  const count = updates
  await wait(500)
  assert.equal(updates, count, 'late event after cancel')
  await until(async () => (await readdir(root)).length === 0, 5000, 'audio cleanup')
  console.log('PASS ', provider, 'stop and cleanup')
}

try {
  await exercise('local')
  if (process.argv.includes('--edge')) await exercise('edge')
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 6 })
}
