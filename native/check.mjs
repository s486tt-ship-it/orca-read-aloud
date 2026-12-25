// Standalone Windows acceptance. Only fixed test sentences are used. No desktop access.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { createAudio } from '../src/audio.mjs'
import { speakReply } from '../src/speech.mjs'

const helper = fileURLToPath(new URL('./ReplyButtons.exe', import.meta.url))
const scans = execFileSync(helper, ['--check-protocol'], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
assert.equal(scans.match(/^SCAN sample idle new /gm)?.length, 3)
assert.equal(scans.match(/ locale=en$/gm)?.length, 4)
console.log('PASS  ReplyButtons localized toolbar and three stable scans')

const player = fileURLToPath(new URL('./AudioGain.exe', import.meta.url))
const result = execFileSync(player, ['--check-protocol'], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
assert.match(result, /^GAIN 300$/m)
const installed = Array.from(result.matchAll(/^VOICE ([\w-]+)/gm), match => match[1])
console.log('PASS  300% PCM gain, clipping, mute and voice matching. Installed:', installed.join(', '))

const root = await mkdtemp(join(tmpdir(), 'read-aloud-check-'))
process.env.TEMP = process.env.TMP = root
const sample = '这是第一段，用来检查暂停和恢复。\n第二段播放结束。'
const englishSample = 'This sample checks pause and resume.\nThis is the second paragraph.'
const localLanguage = installed.includes('zh-CN') ? 'zh-CN' : 'en-US'

async function until(condition, ms, label) {
  const expires = Date.now() + ms
  while (!await condition()) {
    if (Date.now() >= expires) throw new Error('Timeout: ' + label)
    await wait(25)
  }
}

async function checkLocalLanguages() {
  const audio = createAudio(() => {})
  const play = (language, text) => audio.play(text, null, { language, rate: 0, volume: 0 }, 0, false)
  try {
    if (installed.includes('en-US')) {
      assert.equal(await play('en-US', 'Voice test.'), 0)
      assert.equal(await play('en-GB', 'Voice test.'), 0)
      console.log('PASS  local English and regional match')
    }
    if (installed.includes('zh-CN')) {
      assert.equal(await play('zh-CN', '语音测试。'), 0)
      console.log('PASS  local Mandarin in the same player')
    }
    assert.equal(await play('zz-ZZ', 'Test.'), 12)
    console.log('PASS  missing voice does not reuse another language')
  } finally {
    audio.close()
  }
}

async function exercise(provider, language = 'zh-CN') {
  let current, completion
  const changes = []
  const english = language === 'en-US'
  const text = english ? englishSample : sample
  const voice = english ? 'en-US-JennyNeural' : 'zh-CN-XiaoxiaoNeural'
  const config = { provider, language, rate: 0, volume: 0, voice, mode: 'smart' }
  const session = speakReply(text, config, message => changes.push(message), code => { completion = code },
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
    console.log('PASS ', provider, language, 'two segments, pause, resume, complete, duration', current.duration.toFixed(2), 's')
  } finally {
    session()
  }
  let updates = 0
  const stop = speakReply(text, config, () => {}, () => { updates++ }, value => { if (value.elapsed > 0) updates++ })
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

async function checkWorkspaceResume() {
  let progress, completion
  const config = { provider: 'local', language: localLanguage, rate: 0, volume: 0, mode: 'smart' }
  const text = localLanguage === 'zh-CN' ? sample : englishSample
  const session = speakReply(text, config, () => {}, code => { completion = code }, value => { progress = value })
  try {
    await until(() => progress?.elapsed > 0, 10000, 'start before workspace switch')
    session.control({ action: 'next' })
    const start = progress.elapsed
    await until(() => progress.index === 1 && progress.elapsed > start + 0.25, 8000, 'second segment position')
    session.control({ action: 'pause' })
    session.park()
    const position = progress.elapsed
    await wait(600)
    assert.equal(progress.elapsed, position)
    session.control({ action: 'resume' })
    assert.equal(progress.index, 1)
    assert.equal(progress.elapsed, position)
    let earliest = position
    await until(() => {
      earliest = Math.min(earliest, progress.elapsed)
      return progress.elapsed > position + 0.15 || completion != null
    }, 8000, 'resume preserved position')
    assert.ok(earliest >= position - 0.05, 'workspace return restarted the current segment')
    assert.ok(progress.elapsed > position)
    await until(() => completion != null, 8000, 'complete resumed segment')
    assert.equal(completion, 0)
    console.log('PASS  local workspace resume at second segment offset')
  } finally {
    session()
  }
}

try {
  await checkLocalLanguages()
  await exercise('local', localLanguage)
  await checkWorkspaceResume()
  if (process.argv.includes('--edge')) {
    await exercise('edge')
    await exercise('edge', 'en-US')
  }
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 6 })
}
