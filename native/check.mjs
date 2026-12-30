// Standalone Windows acceptance. Only fixed test sentences are used. No desktop access.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nativeTools } from './tools.mjs'
import { setTimeout as wait } from 'node:timers/promises'
import { createAudio, drainAudio, EMPTY_LOCAL_AUDIO } from '../src/audio.mjs'
import { speakReply } from '../src/speech.mjs'
import { versionOf } from '../src/history.mjs'

const { helper, player } = nativeTools()
const scans = execFileSync(helper, ['--check-protocol'], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
assert.equal(scans.match(/^SCAN sample idle new /gm)?.length, 3)
assert.equal(scans.match(/ locale=en$/gm)?.length, 4)
console.log('PASS  ReplyButtons localized toolbar and three stable scans')
const history = execFileSync(helper, ['--check-history'], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
const [catalog, response] = history.trim().split(/\r?\n/)
const [first, second] = catalog.split(' book=0:')[1].split(':')[1].split(',')
assert.equal(first.split('.')[0], 'one')
assert.equal(second.split('.')[0], 'two')
assert.notEqual(first.split('.')[1], second.split('.')[1])
assert.equal(first.split('.')[2], versionOf('固定\n示例。'))
assert.notEqual(first.split('.')[2], versionOf('固定 示例。'))
assert.equal(response, 'PICKED 1 ' + Buffer.from('固定\r\n\uFFFC示例。').toString('base64'))
console.log('PASS  同秒同文分行、卸载首行后取回次行、非尾行回读、过期会话与版本拒绝')

const result = execFileSync(player, ['--check-protocol'], { encoding: 'utf8', windowsHide: true, timeout: 5000 })
assert.match(result, /^GAIN 300$/m)
assert.ok(result.split(/\r?\n/).includes('EMPTY_LOCAL ' + EMPTY_LOCAL_AUDIO))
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

async function checkDrawingAndRating() {
  const chinese = localLanguage === 'zh-CN'
  const settings = { provider: 'local', offlineOnly: true, language: localLanguage, rate: 30, volume: 0 }
  const first = chinese ? '先读开头。' : 'Begin.'
  const last = chinese ? '后句确认播放结束。' : 'End of the example.'
  const columns = chinese ? '左列       右列' : 'Left       Right'
  const text = [first, '│', columns, '└────┬────┘↓', chinese ? '⭐️⭐︎' : '↓', last].join('\n')
  const expected = [first, columns.replace(/ +/, ' '), ...(chinese ? ['两颗星'] : []), last]
  const audio = createAudio(() => {})
  try {
    // 不同音色可能读出同一符号。没有采样也必须能在原进程继续。
    const result = await audio.play('│', null, settings, 0, false)
    assert.ok(result === 0 || result === EMPTY_LOCAL_AUDIO)
    assert.equal(await audio.play(first, null, settings, 0, false), 0)
    console.log('PASS  local connector result', result, 'and same-player reuse')
  } finally { await audio.close() }

  let state, done
  const positions = new Set()
  const session = speakReply(text, settings, () => {}, code => { done = code }, value => { state = value }, report =>
    createAudio((time, length, cues) => {
      if (length > 0 && state.preview === expected[state.index]) positions.add(state.index)
      report(time, length, cues)
    }))
  try {
    await until(() => done != null || state?.interruption, 20000, 'drawing and rating')
    assert.equal(done, 0)
    assert.equal(state.count, expected.length)
    assert.equal(positions.size, expected.length)
    assert.deepEqual(state.range, { start: text.indexOf(last), end: text.length })
    console.log('PASS  local drawing, columns, final position and completion, rating tested:', chinese)
  } finally { session() }
}

async function checkSentenceProgress(provider, language) {
  const [first, second, voice] = language === 'zh-CN'
    ? ['这是第一句。', '接下来朗读第二句。', 'zh-CN-XiaoxiaoNeural']
    : ['Here is the first sentence. ', 'This is the next one.', 'en-US-JennyNeural']
  const config = { provider, language, voice, rate: 0, volume: 0, mode: 'smart' }
  const seen = new Set()
  let complete
  const session = speakReply(first + second, config, () => {}, code => { complete = code }, value => {
    if (value.elapsed > 0 && value.engine === provider && value.range) {
      seen.add(value.range.start + '-' + value.range.end)
    }
  })
  try {
    await until(() => complete != null, 30000, 'sentence progress')
    assert.equal(complete, 0)
    assert.ok(seen.has('0-' + first.trimEnd().length), 'Missing first sentence boundary')
    assert.ok(seen.has(first.length + '-' + (first.length + second.length)), 'Missing second sentence boundary')
    console.log('PASS ', provider, language, 'two sentence ranges in one audio segment')
  } finally {
    session()
  }
}

async function exercise(provider, language = 'zh-CN') {
  const generated = []
  function track(report) {
    const audio = createAudio(report)
    const prepare = audio.prepare
    audio.prepare = async (...args) => {
      const file = await prepare(...args)
      if (file) generated.push(file)
      return file
    }
    return audio
  }
  let current, completion
  const changes = []
  const english = language === 'en-US'
  // Match the object replacement returned by the WebView2 image fixture.
  const text = (english ? englishSample : sample).replace('\n', '\n\uFFFC\n')
  const voice = english ? 'en-US-JennyNeural' : 'zh-CN-XiaoxiaoNeural'
  const config = { provider, language, rate: 0, volume: 0, voice, mode: 'smart' }
  const session = speakReply(text, config, message => changes.push(message), code => { completion = code },
    value => { current = value }, track)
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
    assert.deepEqual(current.range, { start: text.lastIndexOf('\n') + 1, end: text.length })
    assert.ok(!changes.includes('在线异常，已切换本地语音'))
    assert.equal(completion, 0)
    console.log('PASS ', provider, language, 'two segments around image, pause, resume, complete, duration', current.duration.toFixed(2), 's')
  } finally {
    session()
  }
  let updates = 0
  const stop = speakReply(text, config, () => {}, () => { updates++ }, value => { if (value.elapsed > 0) updates++ }, track)
  try {
    await until(() => updates > 0, 30000, 'cancel during playback')
  } finally {
    stop()
  }
  const count = updates
  await wait(500)
  assert.equal(updates, count, 'late event after cancel')
  await drainAudio()
  if (provider === 'edge') assert.ok(generated.length >= 3)
  for (const file of generated) {
    assert.ok(!existsSync(file) && !existsSync(file.replace(/\.mp3$/, '.owner')), 'owned audio left behind')
  }
  await until(async () => (await readdir(root)).length === 0, 5000, 'audio cleanup')
  console.log('PASS ', provider, 'stop and cleanup')
}

async function checkOnlineRetry() {
  const chinese = localLanguage === 'zh-CN'
  const config = { provider: 'edge', language: localLanguage, rate: 0, volume: 0,
    voice: chinese ? 'zh-CN-XiaoxiaoNeural' : 'en-US-JennyNeural' }
  const text = (chinese ? sample : englishSample).split('\n')[0]
  let current, completion, firstOnlineOffset, failed = false
  const session = speakReply(text, config, () => {}, code => { completion = code }, value => { current = value },
    onPosition => {
      const audio = createAudio((position, duration, cues) => {
        if (current.engine === 'edge') firstOnlineOffset ??= position / duration
        onPosition(position, duration, cues)
      })
      // Fail only the initial preparation. Both players and the retry use real audio.
      if (!failed) audio.prepare = async () => { failed = true; return null }
      return audio
    })
  try {
    await until(() => current?.elapsed > 0.35, 10000, 'local fallback')
    assert.equal(current.engine, 'local')
    session.control({ action: 'pause' })
    await wait(200)
    const offset = current.elapsed / current.duration
    session.control({ action: 'retryOnline' })
    await until(() => firstOnlineOffset != null, 30000, 'first paused Edge position')
    assert.equal(current.engine, 'edge')
    assert.equal(current.paused, true)
    assert.ok(Math.abs(firstOnlineOffset - offset) < 0.01, 'online voice restarted the segment')
    session.control({ action: 'resume' })
    await until(() => completion != null, 30000, 'online retry')
    assert.equal(completion, 0)
    assert.equal(current.engine, 'edge')
    console.log('PASS  local fallback and online retry from paused position')
  } finally {
    session()
  }
}

// Use real muted PCM for both sides of an injected online outage. No network.
async function checkMissingVoiceRetry() {
  const config = { provider: 'edge', language: localLanguage, rate: 0, volume: 0, mode: 'smart' }
  const parts = (localLanguage === 'zh-CN' ? sample : englishSample).split('\n')
  let current, completion, failed = false, restored = false, saved, resumed, missingCode
  const played = []
  const session = speakReply([parts[1], parts[0], parts[1]].join('\n'), config, () => {},
    code => { completion = code }, state => { current = state }, position => {
      const audio = createAudio((time, length, cues) => {
        position(time, length, cues)
        if (restored && !resumed) resumed = { time, length }
        if (!failed && current.index === 1 && time >= 0.7) {
          saved = { time, length }
          failed = true
          audio.close()
        }
      })
      const play = audio.play
      audio.prepare = async () => !failed || restored ? 'fixture' : null
      audio.release = () => {}
      audio.play = async (text, file, settings, offset, paused) => {
        if (file) played.push(current.index)
        const code = await play(text, null, file ? settings : { ...settings, language: 'zz-ZZ' }, offset, paused)
        if (!file) missingCode = code
        return code
      }
      return audio
    })
  try {
    await until(() => current?.interruption || completion != null, 15000, 'missing voice after interruption')
    assert.equal(missingCode, 12)
    assert.equal(completion, undefined)
    assert.equal(current.interruption, 'voice')
    assert.equal(current.paused, true)
    assert.equal(current.index, 1)
    const elapsed = current.elapsed
    session.control({ action: 'resume' })
    await until(() => current.interruption, 5000, 'repeated missing voice')
    assert.equal(current.elapsed, elapsed)
    restored = true
    session.control({ action: 'resume' })
    await until(() => completion != null, 15000, 'resume after missing voice')
    assert.equal(completion, 0)
    assert.deepEqual(played, [0, 1, 1, 2])
    const error = Math.abs(resumed.time - saved.time / saved.length * resumed.length)
    assert.ok(error < 0.005)
    console.log('PASS  simulated online outage, native 12, segment 2 last POS', saved.time,
      's, resumed POS', resumed.time, 's, duration', resumed.length, 's, error', (error * 1000).toFixed(2), 'ms')
  } finally { session() }
}

async function checkLongNavigation() {
  const phrase = localLanguage === 'zh-CN' ? '定位样例。' : 'Test target. '
  const text = [phrase, phrase + phrase, phrase].join('\n')
  let current, done, positions = 0
  const session = speakReply(text, { provider: 'local', language: localLanguage, rate: 0, volume: 0 },
    () => {}, code => { done = code }, state => { current = state }, report =>
      createAudio((...args) => { positions++; report(...args) }))
  try {
    await until(() => positions > 0, 5000, 'navigation startup')
    session.control({ action: 'pause' })
    const hit = session.find(phrase.trim(), 2)
    assert.equal(hit.total, 4)
    assert.equal(hit.segment, 2)
    const initial = positions
    session.jumpTo(hit.segment, hit.offset)
    await until(() => positions > initial, 5000, 'paused keyword position')
    const first = current.elapsed
    await wait(450)
    assert.equal(current.range.start, text.indexOf('\n') + 1 + phrase.length)
    assert.equal(current.paused, true)
    assert.equal(current.elapsed, first)
    const previous = positions
    session.jumpTo(3)
    await until(() => positions > previous, 5000, 'paused paragraph position')
    assert.equal(current.index, 2)
    assert.equal(current.paused, true)
    session.control({ action: 'resume' })
    await until(() => done != null, 7000, 'last segment completion')
    assert.equal(done, 0)
    console.log('PASS  match 3/4, segment 2, paused position', first.toFixed(3), 's, jump to 3 and resume')
  } finally { session() }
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
  await checkDrawingAndRating()
  await checkSentenceProgress('local', localLanguage)
  await exercise('local', localLanguage)
  await checkWorkspaceResume()
  await checkMissingVoiceRetry()
  await checkLongNavigation()
  if (process.argv.includes('--edge')) {
    await checkSentenceProgress('edge', 'zh-CN')
    await exercise('edge')
    await exercise('edge', 'en-US')
    await checkOnlineRetry()
  }
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 6 })
}
