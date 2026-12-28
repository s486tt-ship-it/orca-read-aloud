import { assert, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import { setImmediate as flush } from 'node:timers/promises'
import { EDGE_VOICES, interfaceLanguages, languageLabel, languages } from './languages.ts'
import { translator } from './messages.ts'
import { VOLUME_MAX } from './volume.mjs'
import { clean, segments, volumeOf, speakReply } from './speech.mjs'

test('Orca settings expose the same language, voice and gain ranges as the panel', () => {
  const manifest = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'))
  const ui = interfaceLanguages.find(item => translator('auto', item.value)('朗读') === manifest.name)
  assert.ok(ui)
  const settings = Object.fromEntries(manifest.contributes.settings.map(item => [item.key, item]))
  for (const [key, options] of [['language', languages], ['uiLanguage', interfaceLanguages]]) {
    assert.equal(settings[key].default, 'auto')
    assert.deepEqual(settings[key].enum, ['auto', ...options.map(item => item.value)])
    assert.equal(settings[key].enumLabels[0], translator('auto', ui.value)('跟随 Orca'))
    assert.deepEqual(settings[key].enumLabels.slice(1), options.map(item => languageLabel(item, ui.value)))
  }
  assert.deepEqual(settings.voice.enum, EDGE_VOICES.map(item => item.value))
  assert.equal(settings.volume.maximum, VOLUME_MAX)
  assert.equal(settings.volume.default, 100)
})

test('clean removes code fences and markdown before speaking', () => {
  const text = clean('# 标题\n\n这是 **重点**，见 [文档](https://example.com)。\n\n```js\nconst x = 1\n```\n- 第一项\n- 第二项')
  assert.equal(text, '标题\n\n这是 重点，见 文档。\n\n \n第一项\n第二项')
})

test('segments split a long reply into speakable chunks of at most 220 characters', () => {
  const parts = segments('第一句话。'.repeat(60) + '最后一句！')
  assert.ok(parts.length > 1)
  assert.ok(parts.every(part => part.length <= 220))
  assert.equal(parts.join('').replace(/\s/g, ''), ('第一句话。'.repeat(60) + '最后一句！'))
  assert.deepEqual(segments('   \n  '), [])
})

test('image objects and invisible remnants never form a segment, even at a length boundary', () => {
  for (const mode of ['smart', 'body', 'full', 'code']) {
    assert.deepEqual(segments('前文\r\n\uFFFC\r\n\uFFFC\uFFFC\r\n后文', 220, mode), ['前文', '后文'])
    assert.deepEqual(segments('\uFFFC\u200b\uFE0F\n\uFFFC', 220, mode), [])
    assert.deepEqual(segments('one\uFFFCtwo', 220, mode), ['one two'])
    assert.deepEqual(segments('甲'.repeat(220) + '\uFFFC', 220, mode), ['甲'.repeat(220)])
  }
  for (const mode of ['smart', 'body']) {
    assert.deepEqual(segments('甲\n🖼️\n（\uFFFC）。\n![图](picture(1).png)\n<img src="img.png">\n乙', 220, mode), ['甲', '乙'])
  }
  assert.deepEqual(segments('++', 220, 'code'), ['++'])
})

test('volume is a 0..300 percentage with 100 as the default', () => {
  assert.equal(volumeOf({ volume: 150 }), 150)
  assert.equal(volumeOf({ volume: 200 }), 200)
  assert.equal(volumeOf({ volume: 250 }), 250)
  assert.equal(volumeOf({ volume: 300 }), 300)
  assert.equal(volumeOf({ volume: 350 }), 300)
  assert.equal(volumeOf({ volume: -5 }), 0)
  assert.equal(volumeOf({}), 100)
  assert.equal(volumeOf({ volume: Number.NaN }), 100)
})

test('technical text, mode differences, paragraph pauses and long text survive', () => {
  assert.equal(clean('a < b 且 c > d。List<string>'), 'a < b 且 c > d。List<string>')
  assert.equal(clean('|甲|乙|'), '甲，乙。')
  assert.equal(clean('|One|Two|', 'smart', 'en-US'), 'One, Two.')
  assert.equal(clean('See https://example.com here', 'smart', 'en-US'), 'See here')
  assert.equal(clean('|甲|乙|', 'body'), '')
  assert.equal(clean('**原文**', 'full'), '**原文**')
  assert.equal(clean('API', 'code'), 'API')
  assert.deepEqual(segments('第一句。\n第二句。'), ['第一句。', '第二句。'])
  const long = '甲'.repeat(6199) + '𠮷'
  const pieces = segments(long)
  assert.equal(pieces.join(''), long)
  assert.ok(pieces.every(piece => piece.length <= 220 && !/[\uD800-\uDBFF]$/.test(piece)))
  assert.ok(segments('a'.repeat(110) + '\n' + 'b'.repeat(110)).every(piece => piece.length <= 220))
})

test('source lines share a segment without losing operators, indentation or sentence spacing', () => {
  const code = 'def __init__(self, **kwargs):\n    x = 2 ** 8'
  const block = '```python\n' + code + '\n```'
  assert.equal(clean(block, 'code'), code)
  assert.deepEqual(segments(block, 220, 'code'), [code])
  const lines = Array.from({ length: 1500 }, (_, index) => 'x' + index + ' = i+1').join('\n')
  const parts = segments(lines, 220, 'code')
  assert.ok(parts.length < 100)
  assert.ok(parts.every(part => part.length <= 220))
  assert.equal(parts.join('\n'), lines)
  const sample = 'Hello! Another sentence? Test.'
  for (const mode of ['full', 'smart', 'code']) assert.deepEqual(segments(sample, 220, mode), [sample])
})

test('playback ranges follow the spoken sentence back to the original reply', async () => {
  const updates = []
  const create = onPosition => ({
    play(_text, _file, _cfg, _offset) {
      onPosition(6, 20, [{ time: 0, index: 0 }, { time: 5, index: 6 }])
      return Promise.resolve(0)
    },
    release() {}, close() {}
  })
  const text = '# 标题\n\n这是 **重点**。下一句。'
  const result = await new Promise(done => speakReply(text, { ...edge, provider: 'local' }, () => {}, done, value => updates.push(value), create))
  assert.equal(result, 0)
  const current = updates.find(value => value.phrase === '下一句。')
  assert.ok(current)
  assert.equal(text.slice(current.range.start, current.range.end), '下一句。')
  assert.deepEqual(current.range, { start: 16, end: 20 })
})

const edge = { volume: 100, provider: 'edge', voice: 'test', rate: 0 }
test('after a failed fallback, Resume and Next try Edge at the saved position or the new paragraph', async () => {
  for (const action of ['resume', 'next']) {
    let connected = false, snapshot
    const attempts = []
    const create = position => ({
      prepare() { return connected ? 'ok.mp3' : null },
      async play(text, file, _cfg, offset, paused) {
        attempts.push([text, !!file, offset, paused])
        if (file) return new Promise(() => {})
        position(4, 10)
        return 2
      },
      pause() {}, release() {}, close() {}
    })
    const session = speakReply('甲\n乙', edge, () => {}, () => {}, value => { snapshot = value }, create)
    await flush()
    assert.equal(snapshot.paused, true)
    assert.equal(attempts.length, 3)
    connected = true
    session.control({ action })
    await flush()
    assert.deepEqual(attempts.at(-1), action === 'resume' ? ['甲', true, 0.4, false] : ['乙', true, 0, true])
    if (action === 'next') session.control({ action: 'resume' })
    assert.equal(snapshot.engine, 'edge')
    assert.equal(snapshot.paused, false)
    session()
  }
})

test('changing language discards late synthesis and keeps the current level on fallback', async () => {
  const played = []
  let completeOld
  const create = () => ({
    prepare(_text, cfg) {
      if (cfg.language === 'en-US') return new Promise(resolve => { completeOld = resolve })
      return null
    },
    async play(_text, file, cfg) { played.push([file, cfg.language, cfg.volume]); return 0 },
    release() {}, close() {}
  })
  const session = speakReply('Sample', { ...edge, language: 'en-US' }, () => {}, () => {}, undefined, create)
  await flush()
  session.configure({ ...edge, language: 'ja-JP', voice: 'ja-JP-NanamiNeural', volume: 300 })
  completeOld('old.mp3')
  await flush()
  assert.deepEqual(played, [[undefined, 'ja-JP', 300]])
  session()
})

test('a rejected prefetch falls back only for unread segments and releases both engines', async () => {
  const spoken = []
  let closed = 0
  const create = () => ({
    async prepare(text) {
      if (text === '乙') throw Error('offline')
      return 'sample.mp3'
    },
    async play(text, file) {
      spoken.push([text, Boolean(file)])
      await new Promise(resolve => setTimeout(resolve, 10))
      return 0
    },
    release() {}, close() { closed++ }
  })
  const result = await new Promise(done => speakReply('甲\n乙\n丙', edge, () => {}, done, undefined, create))
  assert.equal(result, 0)
  assert.deepEqual(spoken, [['甲', true], ['乙', false], ['丙', false]])
  assert.equal(closed, 2)
})

test('stop before startup, offline lock, live gain and paused navigation', async () => {
  const actions = []
  let snapshot
  const create = onPosition => ({
    prepare() { actions.push('online') },
    play(text, file, cfg, offset, paused) {
      actions.push([text, paused])
      onPosition(offset * 20, 20)
      return new Promise(() => {})
    },
    pause(value) { actions.push(value) }, volume(value) { actions.push(value) }, close() { actions.push('closed') }
  })
  speakReply('测试', edge, () => {}, () => {}, undefined, create)()
  const cfg = { ...edge, offlineOnly: true }
  const cancel = speakReply('甲\n乙', cfg, () => {}, () => {}, value => { snapshot = value }, create)
  await Promise.resolve()
  cancel.configure({ ...cfg, volume: 180 })
  cancel.control({ action: 'pause' })
  cancel.control({ action: 'next' })
  assert.equal(snapshot.index, 1)
  assert.equal(snapshot.paused, true)
  cancel.control({ action: 'seek', value: 25 })
  assert.equal(snapshot.elapsed, 10)
  await new Promise(resolve => setTimeout(resolve, 150))
  cancel.control({ action: 'resume' })
  cancel()
  assert.deepEqual(actions, [['甲', false], 180, true, 'closed', ['乙', true], 'closed', ['甲', true], false, 'closed'])
})

test('navigation creates a fresh player and preserves seek before playback starts', async () => {
  const spoken = []
  const sessions = []
  const create = () => {
    let closed = false
    let pending = null
    const audio = {
      play(text, file, cfg, offset) {
        spoken.push([text, offset, pending])
        pending = null
        return sessions.length === 2 ? Promise.resolve(0) : new Promise(() => {})
      },
      seek(fraction) { pending = fraction },
      close() { closed = true },
      get closed() { return closed },
      release() {}
    }
    sessions.push(audio)
    return audio
  }
  let result
  const session = speakReply('甲\n乙', { ...edge, provider: 'local' }, () => {}, code => { result = code }, undefined, create)
  await new Promise(resolve => setTimeout(resolve, 10))
  session.control({ action: 'next' })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(sessions.length, 2)
  assert.equal(sessions[0].closed, true)
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(result, 0)
  assert.deepEqual(spoken, [['甲', 0, null], ['乙', 0, null]])
  session()

  let pendingOffset
  let resolvePrepare
  const delayed = () => ({
    prepare() { return new Promise(resolve => { resolvePrepare = () => resolve('sample.mp3') }) },
    play(text, file, cfg, offset) { pendingOffset = offset; return new Promise(() => {}) },
    seek() {},
    release() {}, close() {}
  })
  const delayedSession = speakReply('丙丁', edge, () => {}, () => {}, undefined, delayed)
  await new Promise(resolve => setTimeout(resolve, 10))
  delayedSession.control({ action: 'seek', value: 50 })
  resolvePrepare()
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.ok(pendingOffset > 0)
  delayedSession()
})

test('a player interruption retries the current segment from the last known position', async () => {
  const attempts = []
  let created = 0
  const create = onPosition => {
    const attempt = created++
    return {
      play(text, file, cfg, offset) {
        attempts.push({ attempt, text, offset })
        if (attempt === 0) {
          onPosition(5, 10)
          return Promise.resolve(2)
        }
        return Promise.resolve(0)
      },
      release() {},
      close() {}
    }
  }
  let result
  speakReply('这一段在播放器短暂中断后应从原位置继续。', { ...edge, provider: 'local' }, () => {}, code => { result = code }, undefined, create)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(result, 0)
  assert.equal(attempts.length, 2)
  assert.equal(attempts[0].offset, 0)
  assert.ok(attempts[1].offset >= 0.49 && attempts[1].offset <= 0.51)
})

test('a persistent player outage keeps the position available for Resume', async () => {
  const attempts = []
  let created = 0
  let snapshot
  const create = onPosition => {
    const attempt = created++
    return {
      play(text, file, cfg, offset) {
        attempts.push({ attempt, text, offset })
        if (attempt < 3) {
          if (attempt === 0) onPosition(4, 10)
          return Promise.resolve(2)
        }
        return Promise.resolve(0)
      },
      release() {},
      close() {}
    }
  }
  let result
  const session = speakReply('服务恢复后从断点继续。', { ...edge, provider: 'local' }, () => {}, code => { result = code }, value => { snapshot = value }, create)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(result, undefined)
  assert.equal(snapshot.paused, true)
  assert.equal(snapshot.elapsed, snapshot.duration * 0.4)
  session.control({ action: 'resume' })
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(result, 0)
  assert.equal(attempts.length, 4)
  assert.ok(attempts[3].offset >= 0.39 && attempts[3].offset <= 0.41)
  session()
})

test('tree connectors and dividers never consume a segment, including the first and last lines', () => {
  const shapes = ['│', '┌──────┴──────┐', '│      │', '└───────────┬───────────┘↓', '╰━━┳━━╯',
    '↑ ↔ ↓', '➡️', '⬇︎', '⇩', '+-----+----+', '|   |', '|---|:---:|', '|-->', '/  \\', '=====', '———', '···',
    '‼️', '！！…', '　', '\u200d\u200b\u2060\uFE0F', '\u0301', '\u2800', '---', '***', '+++++', '>>>>', '####']
  for (const mode of ['smart', 'body', 'code', 'full']) {
    const lines = shapes.join('\r\n')
    assert.equal(segments(lines, 220, mode).length, 0, mode)
    assert.deepEqual(segments(lines + '\n前句。\n' + lines + '\n后句。\n' + lines, 220, mode), ['前句。', '后句。'])
  }
  assert.deepEqual(segments('│甲│乙│\n├── 子项一\n└── 子项二\n+-- child\n|-- item'), ['甲 乙', '子项一', '子项二', 'child', 'item'])
  assert.deepEqual(segments('👨‍👩‍👧‍👦\n👩🏽‍💻\n🏳️‍🌈\n🇨🇳\n💬\n输入→输出\nC++ / C#'), ['输入→输出', 'C++ / C#'])
  assert.deepEqual(segments('─'.repeat(1000) + '\n↓'.repeat(661) + '\n后句。'), ['后句。'])
  assert.deepEqual(segments('│\n  子项↓\n┃\n  next ⬇️\n价格↓\nA→B'), ['子项', 'next', '价格↓', 'A→B'])
})

test('Chinese ratings count adjacent filled stars, independent groups, variants and unfilled slots', () => {
  const sample = '⭐，⭐️⭐︎，⭐⭐⭐，★★★★☆，⭐️★⭐⭐⭐，☆☆'
  for (const mode of ['smart', 'body', 'code', 'full']) {
    assert.equal(clean(sample, mode), '一颗星，两颗星，三颗星，四颗星，五颗星，两颗空星')
    assert.equal(clean('⭐⭐ ☆☆', mode, 'zh-TW'), '兩顆星 兩顆空星')
    for (const lang of ['en-US', 'ja-JP', 'fr-FR']) assert.equal(clean(sample, mode, lang), sample)
  }
  assert.equal(clean('**满分** ⭐⭐☆　☆⭐️☆'), '满分 两颗星　一颗星')
  assert.equal(clean('⭐'.repeat(10)), '十颗星')
  assert.equal(clean('⭐'.repeat(12)), '十二颗星')
  assert.equal(clean('⭐️'.repeat(321)), '321颗星')
  assert.deepEqual(segments('甲'.repeat(219) + '⭐️⭐️' + '乙'.repeat(217)), ['甲'.repeat(219), '两颗星' + '乙'.repeat(217)])
  assert.deepEqual(segments('⭐'.repeat(4000) + '\n正文'), ['4000颗星', '正文'])
  assert.equal(clean('|评价|⭐⭐☆|\n|---|---|\n|第二项|⭐|'), '评价，两颗星。\n \n第二项，一颗星。')
  assert.deepEqual(segments('|评价|⭐⭐☆|\n|---|---|\n尾句。', 220, 'body'), ['尾句。'])
})

test('math, markup and multilingual symbols retain their roles', () => {
  const ops = '2 * 3 = 6, x ** 2, x**2+y**2, a × b, x ✖ y, f ★ g, A → B, a ≤ b, 5%, $6, 7±1, C++, #8'
  for (const mode of ['smart', 'body', 'code', 'full']) {
    assert.equal(clean(ops, mode), ops)
    assert.equal(clean('Get 5% → ¥20 ± $1', mode, 'en-US'), 'Get 5% → ¥20 ± $1')
  }
  for (const mode of ['code', 'full']) {
    for (const op of ['++', '!=', '==', '=>', '&&', '**', '*', '∑']) assert.deepEqual(segments(op, 220, mode), [op])
  }
  assert.equal(clean('* **重点** 和 2 * 3'), '重点 和 2 * 3')
  assert.deepEqual(segments('说明\n' + '```js\nx = a * b\n```' + '\n结果。'), ['说明', '结果。'])
})

test('only explicit empty local synthesis without words can advance, even after an online failure', async () => {
  for (const [text, code, skip] of [['∑', 13, true], ['𠮷', 13, false], ['7', 13, false], ['∑', 2, false]]) {
    let state, done, silentStart, restored = false
    const attempts = []
    const create = () => ({
      prepare() { return null },
      async play(value, file) {
        attempts.push(value)
        if (value === text) silentStart = state.elapsed
        return value === text && !restored ? code : 0
      },
      release() {}, close() {}
    })
    const session = speakReply('甲\n' + text + '\n乙', edge, () => {}, c => { done = c }, p => { state = p }, create)
    await flush()
    if (skip) {
      assert.deepEqual(attempts, ['甲', text, '乙'])
      assert.equal(state.elapsed, silentStart)
    } else {
      assert.equal(done, undefined)
      assert.equal(state.interruption, 'player')
      assert.equal(state.paused, true)
      assert.equal(state.index, 1)
      assert.equal(attempts.length, 4)
      restored = true
      session.control({ action: 'resume' })
      await flush()
      assert.deepEqual(attempts.slice(-2), [text, '乙'])
    }
    assert.equal(done, 0)
    session()
  }
})

test('a paused language switch re-renders ratings at the same source location, including a search suffix', async () => {
  const text = '开场。\n│\n评级：⭐️⭐️。尾声。\n收尾。'
  const config = { ...edge, provider: 'local', language: 'zh-CN' }
  let latest
  const create = () => ({
    play() { return new Promise(() => {}) }, pause() {}, close() {}
  })
  const session = speakReply(text, config, () => {}, () => {}, p => { latest = p }, create)
  await flush()
  session.control({ action: 'pause' })
  const hit = session.find('两颗星')
  session.jumpTo(hit.segment, hit.offset)
  assert.equal(latest.range.start, text.indexOf('⭐'))
  for (const [language, rating] of [['en-US', '⭐️⭐️'], ['zh-TW', '兩顆星'], ['zh-CN', '两颗星']]) {
    session.configure({ ...config, language })
    assert.equal(latest.paused, true)
    assert.equal(latest.index, 1)
    assert.equal(latest.preview, rating + '。尾声。')
    assert.equal(latest.range.start, text.indexOf('⭐'))
    assert.equal(latest.range.end, text.indexOf('\n收尾'))
  }
  session()
})

test('table cell and following text use original UTF-16 locations after star expansion and cleanup', async () => {
  const text = '┌───┐\n| 评级 | ⭐⭐ | 𠮷末项 |\n|---|---|---|\n后句。'
  let state
  const create = () => ({ play: () => new Promise(() => {}), close() {} })
  const session = speakReply(text, { ...edge, provider: 'local' }, () => {}, () => {}, p => { state = p }, create)
  await flush()
  for (const [query, source] of [['两颗星', '⭐⭐'], ['𠮷', '𠮷'], ['后句', '后句']]) {
    const hit = session.find(query)
    session.jumpTo(hit.segment, hit.offset)
    assert.equal(state.range.start, text.indexOf(source))
  }
  session()
})

test('an all-silent job finishes as empty and a late empty result cannot advance after Stop', async () => {
  let complete, result
  const create = () => ({
    play() { return new Promise(resolve => { complete = resolve }) }, release() {}, close() {}
  })
  for (const stop of [true, false]) {
    const session = speakReply('∑', { ...edge, provider: 'local' }, () => {}, code => { result = code }, undefined, create)
    await flush()
    if (stop) session()
    complete(13)
    await flush()
    assert.equal(result, stop ? undefined : 10)
  }
})
