import { createAudio } from './audio.mjs'

// Volume is stored as a percentage, 0..200; 100 keeps the original loudness.
export function volumeOf(config) {
  const value = Number(config?.volume)
  return Number.isFinite(value) ? Math.max(0, Math.min(200, Math.round(value))) : 100
}

export function clean(text, mode = 'smart') {
  const raw = String(text || '').replaceAll('\r', '').trim()
  if (mode === 'full') return raw
  const coding = mode === 'code'
  return raw
    .replace(/```[\s\S]*?```/g, block => coding ? block.slice(3, -3) : ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/\*\*|__|~~/g, '')
    .replace(/^[ \t]*[-*+][ \t]+/gm, '')
    .replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, (_, cells) => {
      if (mode === 'body' || /^[-:|\s]+$/.test(cells)) return ' '
      return cells.split('|').map(cell => cell.trim()).join('，') + '。'
    })
    .replace(/<\/?(?:p|br|div|span|em|strong|li|ol|ul|h[1-6]|a|img|code|pre)\b[^<>\n]*>/gi, match => coding ? match : ' ')
    .replace(/https?:\/\/[^\s，。！？；]+/gi, url => coding ? url : '链接')
    .replace(/\b(?:API|CPU|GPU|IP|URL|SQL|HTTP|HTTPS|npm)\b/gi, word => coding ? word : word.toUpperCase().split('').join(' '))
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function segments(text, max = 220, mode = 'smart') {
  const content = clean(text, mode)
  if (!content) return []
  const parts = []
  let buffer = ''
  // Split at punctuation, retaining paragraph pauses. Count separators in the limit.
  for (const sentence of content.split(/(?<=[。！？!?；;\n])|(?<=\.)\s+/u)) {
    const piece = sentence.trim()
    if (!piece) {
      if (buffer && sentence.includes('\n')) {
        parts.push(buffer)
        buffer = ''
      }
      continue
    }
    const separator = buffer && /[a-zA-Z0-9.]$/.test(buffer) ? ' ' : ''
    if (buffer && buffer.length + separator.length + piece.length > max) {
      parts.push(buffer)
      buffer = ''
    }
    buffer += (buffer ? separator : '') + piece
    while (buffer.length > max) {
      const head = buffer.slice(0, max)
      const soft = Math.max(head.lastIndexOf('，'), head.lastIndexOf(' '), head.lastIndexOf(','))
      let cut = soft > max / 2 ? soft + 1 : max
      if (/[\uD800-\uDBFF]/.test(buffer[cut - 1])) cut--
      if (cut <= 0) cut = 2
      parts.push(buffer.slice(0, cut).trim())
      buffer = buffer.slice(cut).trimStart()
    }
    if (buffer && sentence.endsWith('\n')) {
      parts.push(buffer)
      buffer = ''
    }
  }
  if (buffer) parts.push(buffer)
  return parts
}

function estimate(text, rate) {
  const latin = text.match(/[a-z0-9]+/gi) || []
  const rest = text.replace(/[a-z0-9\s]/gi, '').length
  return Math.max(0.5, (latin.length * 0.37 + rest * 0.23) / (1 + rate / 100))
}

// A seek or fallback replaces the playback pipeline. Late completions cannot advance it.
/** @param {((value: import('./protocol').Playback) => void)=} progress */
export function speakReply(text, config, status, done, progress, create = createAudio) {
  const parts = segments(text, 220, config.mode)
  let settings = { ...config, volume: volumeOf(config) }
  let online = settings.provider === 'edge' && !settings.offlineOnly
  let player, seekTimer, closed = false, paused = false, index = 0, offset = 0
  const durations = parts.map(part => estimate(part, settings.rate))
  let duration = durations.reduce((sum, value) => sum + value, 0)
  let before = 0

  function report() {
    progress?.({ index, count: parts.length, elapsed: before + offset * durations[index], duration,
      preview: parts[index].slice(0, 80), engine: online ? 'edge' : 'local', paused })
  }
  function stop() {
    if (closed) return
    closed = true
    clearTimeout(seekTimer)
    player?.close()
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
    index = target
    offset = fraction
    before = durations.slice(0, index).reduce((sum, value) => sum + value, 0)
    const audio = create((position, length) => {
      if (closed || player !== audio || length <= 0) return
      duration += length - durations[index]
      durations[index] = length
      offset = position / length
      report()
    })
    player = audio
    report()
    const launch = () => {
      void run(audio).catch(() => { if (player === audio) finish(2) })
    }
    if (dragging) seekTimer = setTimeout(launch, 120)
    else launch()
  }
  function fallback() {
    online = false
    status('在线异常，已切换本地语音')
    start(index, offset)
  }
  async function run(audio) {
    const current = () => !closed && player === audio
    // Attach the rejection handler when prefetch starts, before playback finishes.
    const prepare = (i, cfg) => Promise.resolve().then(() => {
      if (current()) return audio.prepare(parts[i], cfg)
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
      else if (settings.provider === 'local' || settings.offlineOnly) status('Windows 本地语音')
      const playing = audio.play(parts[index], file, settings, offset, paused)
      if (online && index + 1 < parts.length) next = { promise: prepare(index + 1, settings), config: settings }
      const code = await playing
      audio.release(file)
      if (!current()) return
      if (code !== 0) return online ? fallback() : finish(code)
      if (index + 1 === parts.length) return finish(0)
      before += durations[index++]
      offset = 0
      report()
    }
  }
  function jump(target, fraction, dragging = false) {
    if (target === index && player) {
      // The current PCM stays in the player. During synthesis, play() picks up the new offset.
      offset = fraction
      player.seek(fraction)
      report()
    } else start(target, fraction, dragging)
  }
  function seek(seconds, dragging = false) {
    let remaining = Math.max(0, Math.min(duration - 0.01, seconds))
    let target = 0
    while (target + 1 < parts.length && remaining >= durations[target]) remaining -= durations[target++]
    jump(target, remaining / durations[target], dragging)
  }
  function control({ action, value }) {
    if (closed || !parts.length) return
    if (action === 'pause' || action === 'resume') {
      paused = action === 'pause'
      player?.pause(paused)
      report()
    } else if (action === 'previous') jump(Math.max(0, index - 1), 0)
    else if (action === 'next' && index + 1 < parts.length) start(index + 1)
    else if (action === 'restart') jump(0, 0)
    else if (action === 'seek' && Number.isFinite(value)) seek(duration * value / 100, true)
    else if (action === 'skip' && Number.isFinite(value)) seek(before + offset * durations[index] + value)
  }
  function configure(next) {
    settings = { ...next, volume: volumeOf(next) }
    if (online && (next.provider === 'local' || next.offlineOnly)) {
      online = false
      start(index, offset)
    } else player?.volume(volumeOf(next))
  }
  queueMicrotask(() => { if (!player) start(0) })
  return Object.assign(stop, { control, configure })
}
