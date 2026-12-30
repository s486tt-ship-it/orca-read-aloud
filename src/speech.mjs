import { createAudio, EMPTY_LOCAL_AUDIO } from './audio.mjs'
import { clampVolume } from './volume.mjs'

export function volumeOf(config) {
  return clampVolume(Number(config?.volume)) ?? 100
}

const words = /[\p{L}\p{N}]/u
// 各组依次包括箭头、框线与几何图形、装饰和数学箭头、长短横线。
const drawing = /^[\u2190-\u21FF\u2500-\u25FF\u2794-\u27BE\u27F0-\u27FF\u2900-\u297F\u2B00-\u2B11\u2B30-\u2B4F\u2B60-\u2B8F\p{Pd}]+$/u

// 只认整段的构图字符。正文里的方向、大小比较以及代码里的短运算符另行保留。
function readable(value, literal) {
  if (words.test(value)) return true
  if (literal && /^(?:-|--|\/|\/\/|\|\||===)$/.test(value.trim())) return true
  const marks = value.replace(/[\s\p{C}\p{M}\u2800\uFFFD]/gu, '')
  if (!marks || drawing.test(marks)) return false
  if (/^[|｜¦/\\]+$/u.test(marks)) return false
  if (/^([+#<>^])\1{3,}$/.test(marks)) return false
  if (/^[-_+|:./\\<>=~*\u2500-\u259F]+$/.test(marks) &&
      /[-_=~*]{3}|[+|][-_=]{2}|-{2}>|<--|[\u2500-\u259F]/.test(marks)) return false
  if (/^[。，、…！？!?.,:;；：·•‼⁇⁈⁉]+$/u.test(marks)) return false
  return literal || /[^\p{P}]/u.test(marks)
}

function rating(group, traditional) {
  const stars = group.replace(/[\uFE0E\uFE0F]/g, '')
  const filled = stars.replace(/☆/g, '').length
  const n = filled || stars.length
  const digits = '零一二三四五六七八九'
  let count = String(n)
  if (n === 2) count = traditional ? '兩' : '两'
  else if (n < 10) count = digits[n]
  else if (n < 100) count = (n < 20 ? '' : digits[Math.floor(n / 10)]) + '十' + (n % 10 ? digits[n % 10] : '')
  return count + (traditional ? '顆' : '颗') + (filled ? '星' : '空星')
}

// Keep source coordinates through each cleanup pass so repeated sentences and
// transformed text (such as API → A P I) still point to their original ranges.
function cleanText(text, mode, language) {
  let content = String(text || '')
  let starts, ends
  function replace(pattern, replacement) {
    let cursor = 0
    const output = [], nextStarts = [], nextEnds = []
    function copy(from, to) {
      output.push(content.slice(from, to))
      for (let i = from; i < to; i++) {
        nextStarts.push(starts ? starts[i] : i)
        nextEnds.push(ends ? ends[i] : i + 1)
      }
    }
    for (const match of content.matchAll(pattern)) {
      copy(cursor, match.index)
      cursor = match.index + match[0].length
      function insert(value, from = match.index, to = cursor) {
        output.push(value)
        for (let i = 0; i < value.length; i++) {
          nextStarts.push(starts ? starts[from] : from)
          nextEnds.push(ends ? ends[to - 1] : to)
        }
      }
      if (replacement === '$1') copy(...match.indices[1])
      else if (typeof replacement === 'function') replacement(match, insert, copy)
      else insert(replacement)
    }
    if (!output.length) return
    copy(cursor, content.length)
    content = output.join('')
    starts = nextStarts
    ends = nextEnds
  }
  function result() {
    if (chinese) {
      const traditional = /^zh-(?:TW|HK|MO|Hant)\b/i.test(language)
      replace(/(?:[⭐★☆][\uFE0E\uFE0F]?)+/gu, (match, insert, copy) => {
        const group = match[0]
        // 数式中的单个二元星号保留原样，例如 f ★ g。
        if (/^[★☆]$/.test(group)) {
          let left = match.index - 1, right = match.index + 1
          while (left >= 0 && /[ \t]/.test(content[left])) left--
          while (right < content.length && /[ \t]/.test(content[right])) right++
          if (/[\w)\]]/.test(content[left] ?? '') && /[\w(\[]/.test(content[right] ?? '')) {
            return copy(match.index, match.index + 1)
          }
        }
        insert(rating(group, traditional))
      })
    }
    const offset = content.length - content.trimStart().length
    return { content: content.trim(), span: (start, end) => ({
      start: starts ? starts[offset + start] : offset + start,
      end: ends ? ends[offset + end - 1] : offset + end
    }) }
  }
  replace(/\r/g, '')
  // Chromium UI Automation exposes embedded images as object replacements.
  // Keep a word boundary and the original UTF-16 coordinates in every mode.
  replace(/\uFFFC+/g, ' ')
  const chinese = language.startsWith('zh')
  if (mode === 'full') return result()
  if (mode === 'code') {
    // Keep operators, indentation, identifiers and URLs verbatim.
    replace(/```(?:[\w.+#-]*[ \t]*\n)?([\s\S]*?)```/dg, '$1')
    replace(/`([^`\n]+)`/dg, '$1')
    return result()
  }
  replace(/^\s+|\s+$/g, '')
  replace(/```[\s\S]*?```/g, ' ')
  replace(/`([^`]+)`/dg, '$1')
  replace(/!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g, ' ')
  replace(/\[([^\]]+)\]\([^)]*\)/dg, '$1')
  replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
  replace(/(?<![\w*)])\*\*(\S(?:[^\n]*?\S)?)\*\*(?![\w*])/dg, '$1')
  replace(/__|~~/g, '')
  replace(/^[ \t]*[-*+][ \t]+/gm, '')
  replace(/^[ \t]*\|(.+)\|[ \t]*$/dgm, (match, insert, copy) => {
    const cells = match[1]
    if (mode === 'body' || /^[-:|\s]+$/.test(cells)) return insert(' ')
    // 保留每个单元格的原文坐标，标点只映射到对应的竖线。
    let from = match.indices[1][0]
    for (const cell of cells.split('|')) {
      const to = from + cell.length
      if (cell.trim()) copy(to - cell.trimStart().length, from + cell.trimEnd().length)
      const last = to === match.indices[1][1]
      insert(last ? (chinese ? '。' : '.') : (chinese ? '，' : ', '), to, to + 1)
      from = to + 1
    }
  })
  replace(/<\/?(?:p|br|div|span|em|strong|li|ol|ul|h[1-6]|a|img|code|pre)\b[^<>\n]*>/gi, ' ')
  replace(/https?:\/\/[^\s，。！？；]+/gi, chinese ? '链接' : ' ')
  replace(/\b(?:API|CPU|GPU|IP|URL|SQL|HTTP|HTTPS|npm)\b/gi, ([word], insert) => insert(word.toUpperCase().split('').join(' ')))
  // 连接线下一行的尾箭头属于图示。普通行的升降和词间的箭头仍有意义。
  replace(/^[ \t\u2500-\u257F]*[\u2500-\u257F][ \t]*\n([^\n]*?[\p{L}\p{N}])[ \t]*[↑↓→←⇩⇧⬇⬆][\uFE0E\uFE0F]?[ \t]*$/dgmu, '$1')
  replace(/^[ \t]*[|+\x60\\][-=_]{2,}>?[ \t]*/gm, '')
  replace(/[\u2500-\u259F]+>?/gu, ' ')
  replace(/(?![★☆✕✖➕➖➗])[\u{1F1E6}-\u{1F1FF}\u{1F300}-\u{1FAFF}\u2600-\u2793][\uFE0E\uFE0F]?\u200D?/gu, ' ')
  replace(/[ \t]+/g, ' ')
  replace(/\n{3,}/g, '\n\n')
  return result()
}

export function clean(text, mode = 'smart', language = 'zh-CN') {
  return cleanText(text, mode, language).content
}

function readingParts(text, max, mode, language) {
  const { content, span } = cleanText(text, mode, language)
  if (!content) return []
  const literal = mode === 'code' || mode === 'full'
  const parts = []
  let buffer = ''
  let start = 0, cursor = 0
  function add(value, offset) {
    if (!readable(value, literal)) return
    if (!literal) {
      offset += value.length - value.trimStart().length
      value = value.trim()
    }
    parts.push({ text: value, span: (from, to) => span(offset + from, offset + to) })
  }
  function flush() {
    if (buffer) add(buffer, start)
    buffer = ''
  }
  // Short source lines share a request, retaining newlines. Prose keeps its paragraph breaks.
  const units = mode === 'code' ? content.split(/(?<=\n)/u) : content.split(/(?<=[。！？!?；;؟؛।\n])|(?<=\.)(?=\s)/u)
  for (const unit of units) {
    const offset = cursor
    cursor += unit.length
    const piece = unit.endsWith('\n') ? unit.slice(0, -1) : unit
    if (!piece.trim() || (mode === 'code' && !readable(piece, true))) {
      flush()
      continue
    }
    const separator = mode === 'code' && buffer ? '\n' : ''
    if (buffer && buffer.length + separator.length + piece.length > max) flush()
    if (!buffer) start = offset
    buffer += (buffer ? separator : '') + piece
    while (buffer.length > max) {
      const head = buffer.slice(0, max)
      const soft = Math.max(head.lastIndexOf('，'), head.lastIndexOf(' '), head.lastIndexOf(','))
      let cut = soft > max / 2 ? soft + 1 : max
      // 同一次替换的文字共用原文起点，尽量整组移到下段。
      const anchor = span(start + cut, start + cut + 1).start
      let boundary = cut
      while (boundary && span(start + boundary - 1, start + boundary).start === anchor) boundary--
      if (boundary) cut = boundary
      if (/[\uD800-\uDBFF]/.test(buffer[cut - 1])) cut--
      if (cut <= 0) cut = 2
      const first = buffer.slice(0, cut)
      add(first.trim(), start + first.length - first.trimStart().length)
      const tail = buffer.slice(cut)
      buffer = tail.trimStart()
      start += cut + tail.length - buffer.length
    }
    if (mode !== 'code' && unit.endsWith('\n')) flush()
  }
  flush()
  return parts
}

export function segments(text, max = 220, mode = 'smart', language = 'zh-CN') {
  return readingParts(text, max, mode, language).map(part => part.text)
}

function sentencesOf(text, segmenter) {
  return Array.from(segmenter.segment(text), ({ index, segment }) => {
    const start = index + segment.length - segment.trimStart().length
    const end = index + segment.trimEnd().length
    return { start, end }
  }).filter(({ start, end }) => end > start)
}

function estimate(text, rate) {
  const latin = text.match(/[a-z0-9]+/gi) || []
  const rest = text.replace(/[a-z0-9\s]/gi, '').length
  return Math.max(0.5, (latin.length * 0.37 + rest * 0.23) / (1 + rate / 100))
}

function prefersEdge(settings) {
  return settings.provider === 'edge' && !settings.offlineOnly
}

// A seek or fallback replaces the playback pipeline. Late completions cannot advance it.
/** @param {((value: import('./protocol').Playback) => void)=} progress */
export function speakReply(text, config, status, done, progress, create = createAudio) {
  const mode = config.mode || 'smart'
  const ratings = /[⭐★☆]/u.test(text)
  const segmenterFor = lang => new Intl.Segmenter(lang === 'auto' ? undefined : lang, { granularity: 'sentence' })
  let parts = readingParts(text, 220, mode, config.language || 'zh-CN')
  let segmenter = segmenterFor(config.language)
  let sentences = parts.map(part => sentencesOf(part.text, segmenter))
  let settings = { ...config, volume: volumeOf(config) }
  let online = prefersEdge(settings)
  let player, seekTimer, closed = false, paused = false, parked = false, index = 0, offset = 0
  let failures = 0, interruption, played = false
  let complete = true
  let durations = parts.map(part => estimate(part.text, settings.rate))
  let duration = durations.reduce((sum, value) => sum + value, 0)
  let before = 0
  let cues = [], excerpt
  const prefixSeconds = () => excerpt?.prefix ?? 0
  const elapsed = () => before + prefixSeconds() + offset * (durations[index] - prefixSeconds())
  const spoken = i => excerpt?.index === i ? excerpt.text : parts[i].text

  function report() {
    const part = parts[index]
    const position = offset * (durations[index] - prefixSeconds())
    const starts = excerpt?.sentences ?? sentences[index]
    let phrase
    if (cues.length && starts.length) {
      phrase = starts[0]
      for (const cue of cues) {
        if (cue.time > position) break
        phrase = starts.find(({ end }) => cue.index < end) ?? phrase
      }
    }
    const preview = spoken(index)
    const from = excerpt?.at ?? 0
    const range = phrase ? part.span(from + phrase.start, from + phrase.end) : preview.trim()
      ? part.span(from + preview.length - preview.trimStart().length, from + preview.trimEnd().length) : undefined
    progress?.({ index, count: parts.length, elapsed: elapsed(), duration,
      preview, ...(phrase ? { phrase: preview.slice(phrase.start, phrase.end) } : {}),
      ...(range ? { range } : {}), engine: online ? 'edge' : 'local', paused,
      ...(interruption ? { interruption } : {}) })
  }
  function stop() {
    if (closed) return
    closed = true
    clearTimeout(seekTimer)
    player?.close()
  }
  // Another workspace needs the audio device. Retain the segment and its fractional
  // position, including a seek made while the segment was still being synthesized.
  function park() {
    if (closed || !paused || parked) return
    parked = true
    clearTimeout(seekTimer)
    const previous = player
    player = undefined
    previous?.close()
  }
  function finish(code) {
    if (closed) return
    stop()
    done(code, code === 0 && played && complete)
  }
  function start(target, fraction = 0, dragging = false) {
    if (closed) return
    clearTimeout(seekTimer)
    player?.close()
    if (!parts.length) return finish(10)
    // A new player may use another voice or provider at the same segment.
    // Discard timing points from the old audio before its first position update.
    interruption = undefined
    cues = []
    if (excerpt?.index !== target) excerpt = undefined
    index = target
    offset = fraction
    before = durations.slice(0, index).reduce((sum, value) => sum + value, 0)
    if (parked) return report()
    const audio = create((position, length, timings) => {
      if (closed || player !== audio || length <= 0) return
      duration += prefixSeconds() + length - durations[index]
      durations[index] = prefixSeconds() + length
      offset = position / length
      cues = timings ?? []
      report()
    })
    player = audio
    report()
    const launch = () => {
      void run(audio).catch(() => { if (player === audio) recover() })
    }
    if (dragging) seekTimer = setTimeout(launch, 120)
    else launch()
  }
  // Explicit navigation or recovery can leave fallback. Ordinary progress and
  // volume updates must not keep retrying a failed service.
  function startPreferred(target, fraction = 0, dragging = false) {
    online = prefersEdge(settings)
    failures = 0
    start(target, fraction, dragging)
  }
  function fallback() {
    online = false
    failures = 0
    start(index, offset)
  }
  function waitForRetry(reason = 'player') {
    if (closed) return
    const previous = player
    player = undefined
    previous?.close()
    paused = true
    interruption = reason
    status(reason === 'voice' ? '缺少对应的 Windows 语音' : '播放中断，请点继续')
    report()
  }
  function recover() {
    if (closed || parked) return
    // The native player can disappear during a segment. Recreate only the
    // current segment so completed text is never replayed after a short outage.
    if (failures < 2) {
      failures++
      status('朗读暂时中断，正在重试')
      start(index, offset)
      return
    }
    if (online) return fallback()
    waitForRetry()
  }
  async function run(audio) {
    const current = () => !closed && player === audio
    // Attach the rejection handler when prefetch starts, before playback finishes.
    const prepare = (i, cfg) => Promise.resolve().then(() => {
      if (current()) return audio.prepare(spoken(i), cfg)
    }).catch(() => null)
    let next
    while (current()) {
      let file
      if (online) {
        if (!next) status('正在合成在线语音')
        const requested = settings
        file = await (next?.promise ?? prepare(index, requested))
        if (!current()) return
        if (next && (next.config.rate !== requested.rate || next.config.voice !== requested.voice)) {
          audio.release(file)
          file = await prepare(index, requested)
          if (!current()) return
        }
        if (!file) return fallback()
      }
      if (online) status('Edge 在线语音')
      else status(prefersEdge(settings) ? '在线异常，已切换本地语音' : 'Windows 本地语音')
      const playing = audio.play(spoken(index), file, settings, offset, paused)
      if (online && index + 1 < parts.length) next = { promise: prepare(index + 1, settings), config: settings }
      const code = await playing
      audio.release(file)
      if (!current()) return
      // Missing voice is recoverable. Completing here would discard the owning job and queue.
      if (code === 12 && !online) return waitForRetry('voice')
      // 只在本地明确返回空采样且当前实际送读的片段没有字母、汉字或数字时跳过。
      // 有正文的空采样依照播放器故障处理，保留断点与队列。
      if (code === EMPTY_LOCAL_AUDIO && !online) {
        if (words.test(spoken(index))) return recover()
        complete = false
        duration -= durations[index] - prefixSeconds()
        durations[index] = prefixSeconds()
      } else if (code !== 0) {
        return code === 2 ? recover() : (online ? fallback() : finish(code))
      } else played = true
      if (index + 1 === parts.length) return finish(played ? 0 : 10)
      failures = 0
      before += durations[index++]
      excerpt = undefined
      offset = 0
      cues = []
      report()
    }
  }
  // Match literal text in the same cleaned parts that reach the synthesizer.
  // Only one small preview crosses IPC, even for a very common word.
  function find(query, hit = 0) {
    if (closed || typeof query !== 'string' || !query.trim() || query.length > 220 ||
        !Number.isInteger(hit) || hit < 0) return null
    const pattern = new RegExp(query.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
    let total = 0, result
    for (const [i, part] of parts.entries()) {
      for (const match of part.text.matchAll(pattern)) {
        if (total++ !== hit) continue
        const offset = match.index
        const left = Array.from(part.text.slice(0, offset)).slice(-8).join('')
        const right = Array.from(part.text.slice(offset + match[0].length)).slice(0, 10).join('')
        const word = Array.from(match[0])
        const preview = left + '【' + word.slice(0, 16).join('') + (word.length > 16 ? '…' : '') + '】' + right
        result = { hit, segment: i + 1, offset, preview }
      }
    }
    return result ? { ...result, total } : null
  }
  function suffix(target, at) {
    if (!at) return undefined
    const rest = parts[target].text.slice(at)
    return { index: target, at, text: rest, sentences: sentencesOf(rest, segmenter),
      prefix: durations[target] * at / parts[target].text.length }
  }
  function jumpTo(segment, at = 0) {
    const target = segment - 1
    if (closed || !Number.isInteger(segment) || !parts[target] || !Number.isInteger(at) ||
        at < 0 || at >= parts[target].text.length || /[\uDC00-\uDFFF]/.test(parts[target].text[at])) return
    // Synthesize the exact suffix. Timing before it remains an estimate, and
    // original paragraph numbers and UTF-16 coordinates do not change.
    if (!readable(parts[target].text.slice(at), mode === 'code' || mode === 'full')) return
    if (target === 0 && at === 0) complete = true
    else if (target > index || (target === index && at > 0)) complete = false
    excerpt = suffix(target, at)
    startPreferred(target)
  }
  function jump(target, fraction, dragging = false) {
    if (target === 0 && fraction === 0) complete = true
    else if (target > index || (target === index && fraction * durations[index] > elapsed() - before)) complete = false
    if (excerpt) {
      const seconds = fraction * durations[target]
      if (target !== index || seconds < excerpt.prefix) {
        excerpt = undefined
        return startPreferred(target, fraction, dragging)
      }
      fraction = (seconds - excerpt.prefix) / (durations[target] - excerpt.prefix)
    }
    if (target === index && player) {
      // The current PCM stays in the player. During synthesis, play() picks up the new offset.
      offset = fraction
      player.seek(fraction)
      report()
    } else startPreferred(target, fraction, dragging)
  }
  function seek(seconds, dragging = false) {
    let remaining = Math.max(0, Math.min(duration - 0.01, seconds))
    let target = 0
    while (target + 1 < parts.length && remaining >= durations[target]) remaining -= durations[target++]
    jump(target, remaining / durations[target], dragging)
  }
  function control({ action, value }) {
    if (closed || !parts.length) return
    if (action === 'retryOnline') {
      if (!online && prefersEdge(settings)) startPreferred(index, offset)
      return
    }
    if (action === 'pause' || action === 'resume') {
      paused = action === 'pause'
      if (!paused && !player) {
        parked = false
        return startPreferred(index, offset)
      }
      player?.pause(paused)
      report()
    } else if (action === 'previous') jump(Math.max(0, index - 1), 0)
    else if (action === 'next' && index + 1 < parts.length) {
      complete = false
      startPreferred(index + 1)
    }
    else if (action === 'restart') jump(0, 0)
    else if (action === 'seek' && Number.isFinite(value)) seek(duration * value / 100, true)
    else if (action === 'skip' && Number.isFinite(value)) seek(elapsed() + value)
  }
  // 换语言时星级长度会改变，可能跨过分段边界。按当前段或搜索后缀的原文起点重新定位。
  function remapRatings(language) {
    const at = excerpt?.at ?? 0
    const anchor = parts[index].span(at, at + 1).start
    const updated = readingParts(text, 220, mode, language)
    const target = updated.findIndex(part => part.span(0, part.text.length).end > anchor)
    if (target < 0) return
    const part = updated[target]
    let from = 0
    while (part.span(from, from + 1).end <= anchor) from++
    durations = updated.map((p, i) => parts[i]?.text === p.text ? durations[i] : estimate(p.text, settings.rate))
    duration = durations.reduce((sum, value) => sum + value, 0)
    parts = updated
    segmenter = segmenterFor(language)
    sentences = parts.map(p => sentencesOf(p.text, segmenter))
    index = target
    excerpt = suffix(index, from)
    cues = []
    before = durations.slice(0, index).reduce((sum, value) => sum + value, 0)
  }
  function configure(next) {
    const changeLanguage = settings.language !== next.language
    const changeVoice = prefersEdge(next) && settings.voice !== next.voice
    const changeProvider = prefersEdge(settings) !== prefersEdge(next)
    settings = { ...next, volume: volumeOf(next) }
    if (changeLanguage && ratings && parts.length) {
      remapRatings(settings.language || 'zh-CN')
      if (interruption) report()
    }
    // Discard prefetched files and in-flight synthesis from the previous voice.
    // Stage changes until Resume, including provider changes while suspended.
    if (interruption) return
    if (changeProvider || changeLanguage || changeVoice) startPreferred(index, offset)
    else player?.volume(settings.volume)
  }
  queueMicrotask(() => { if (!player && !parked) start(index, offset) })
  return Object.assign(stop, { control, configure, park, find, jumpTo })
}
