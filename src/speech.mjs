import { createAudio } from './audio.mjs'
import { clampVolume } from './volume.mjs'

export function volumeOf(config) {
  return clampVolume(Number(config?.volume)) ?? 100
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
      if (replacement === '$1') {
        copy(...match.indices[1])
      } else {
        const value = typeof replacement === 'function' ? replacement(...match) : replacement
        output.push(value)
        for (let i = 0; i < value.length; i++) {
          nextStarts.push(starts ? starts[match.index] : match.index)
          nextEnds.push(ends ? ends[cursor - 1] : cursor)
        }
      }
    }
    if (!output.length) return
    copy(cursor, content.length)
    content = output.join('')
    starts = nextStarts
    ends = nextEnds
  }
  function result() {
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
  replace(/\*\*|__|~~/g, '')
  replace(/^[ \t]*[-*+][ \t]+/gm, '')
  replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, (_, cells) => {
    if (mode === 'body' || /^[-:|\s]+$/.test(cells)) return ' '
    return cells.split('|').map(cell => cell.trim()).join(chinese ? '，' : ', ') + (chinese ? '。' : '.')
  })
  replace(/<\/?(?:p|br|div|span|em|strong|li|ol|ul|h[1-6]|a|img|code|pre)\b[^<>\n]*>/gi, ' ')
  replace(/https?:\/\/[^\s，。！？；]+/gi, chinese ? '链接' : ' ')
  replace(/\b(?:API|CPU|GPU|IP|URL|SQL|HTTP|HTTPS|npm)\b/gi, word => word.toUpperCase().split('').join(' '))
  replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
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
  // In prose an image can leave only punctuation, variation selectors or
  // invisible marks. Preserve literal operators in code and verbatim text.
  const speakable = mode === 'code' || mode === 'full'
    ? /[^\s\p{C}\p{M}\uFFFD]/u : /[^\s\p{C}\p{M}\p{P}\uFFFD]/u
  const parts = []
  let buffer = ''
  let start = 0, cursor = 0
  function add(value, offset) {
    if (!speakable.test(value)) return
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
    if (!piece.trim()) {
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
  const parts = readingParts(text, 220, config.mode || 'smart', config.language || 'zh-CN')
  const segmenter = new Intl.Segmenter(config.language === 'auto' ? undefined : config.language, { granularity: 'sentence' })
  const sentences = parts.map(part => sentencesOf(part.text, segmenter))
  let settings = { ...config, volume: volumeOf(config) }
  let online = prefersEdge(settings)
  let player, seekTimer, closed = false, paused = false, parked = false, index = 0, offset = 0
  let failures = 0
  const durations = parts.map(part => estimate(part.text, settings.rate))
  let duration = durations.reduce((sum, value) => sum + value, 0)
  let before = 0
  let cues = []

  function report() {
    const part = parts[index]
    const position = offset * durations[index]
    const starts = sentences[index]
    let phrase
    if (cues.length && starts.length) {
      phrase = starts[0]
      for (const cue of cues) {
        if (cue.time > position) break
        phrase = starts.find(({ end }) => cue.index < end) ?? phrase
      }
    }
    const preview = part.text
    const range = phrase ? part.span(phrase.start, phrase.end) : preview.trim()
      ? part.span(preview.length - preview.trimStart().length, preview.trimEnd().length) : undefined
    progress?.({ index, count: parts.length, elapsed: before + offset * durations[index], duration,
      preview, phrase: phrase ? preview.slice(phrase.start, phrase.end) : undefined,
      range, engine: online ? 'edge' : 'local', paused })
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
    done(code)
  }
  function start(target, fraction = 0, dragging = false) {
    if (closed) return
    clearTimeout(seekTimer)
    player?.close()
    if (!parts.length) return finish(10)
    // A new player may use another voice or provider at the same segment.
    // Discard timing points from the old audio before its first position update.
    cues = []
    index = target
    offset = fraction
    before = durations.slice(0, index).reduce((sum, value) => sum + value, 0)
    if (parked) return report()
    const audio = create((position, length, timings) => {
      if (closed || player !== audio || length <= 0) return
      duration += length - durations[index]
      durations[index] = length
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
  function waitForRetry() {
    if (closed) return
    const previous = player
    player = undefined
    previous?.close()
    paused = true
    status('播放中断，请点继续')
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
      if (current()) return audio.prepare(parts[i].text, cfg)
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
      const playing = audio.play(parts[index].text, file, settings, offset, paused)
      if (online && index + 1 < parts.length) next = { promise: prepare(index + 1, settings), config: settings }
      const code = await playing
      audio.release(file)
      if (!current()) return
      if (code !== 0) return code === 2 ? recover() : (online ? fallback() : finish(code))
      if (index + 1 === parts.length) return finish(0)
      failures = 0
      before += durations[index++]
      offset = 0
      cues = []
      report()
    }
  }
  function jump(target, fraction, dragging = false) {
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
    else if (action === 'next' && index + 1 < parts.length) startPreferred(index + 1)
    else if (action === 'restart') jump(0, 0)
    else if (action === 'seek' && Number.isFinite(value)) seek(duration * value / 100, true)
    else if (action === 'skip' && Number.isFinite(value)) seek(before + offset * durations[index] + value)
  }
  function configure(next) {
    const changeLanguage = settings.language !== next.language
    const changeVoice = prefersEdge(next) && settings.voice !== next.voice
    const changeProvider = prefersEdge(settings) !== prefersEdge(next)
    settings = { ...next, volume: volumeOf(next) }
    // Discard prefetched files and in-flight synthesis from the previous voice.
    if (changeProvider || changeLanguage || changeVoice) startPreferred(index, offset)
    else player?.volume(settings.volume)
  }
  queueMicrotask(() => { if (!player && !parked) start(index, offset) })
  return Object.assign(stop, { control, configure, park })
}
