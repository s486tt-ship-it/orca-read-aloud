import { createAudio } from './audio.mjs'
import { clampVolume } from './volume.mjs'

export function volumeOf(config) {
  return clampVolume(Number(config?.volume)) ?? 100
}

export function clean(text, mode = 'smart', language = 'zh-CN') {
  const raw = String(text || '').replaceAll('\r', '').trim()
  const chinese = language.startsWith('zh')
  if (mode === 'full') return raw
  if (mode === 'code') {
    // Keep operators, indentation, identifiers and URLs verbatim.
    return raw.replace(/```(?:[\w.+#-]*[ \t]*\n)?([\s\S]*?)```/g, '$1').replace(/`([^`\n]+)`/g, '$1').trim()
  }
  return raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '')
    .replace(/\*\*|__|~~/g, '')
    .replace(/^[ \t]*[-*+][ \t]+/gm, '')
    .replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, (_, cells) => {
      if (mode === 'body' || /^[-:|\s]+$/.test(cells)) return ' '
      return cells.split('|').map(cell => cell.trim()).join(chinese ? '，' : ', ') + (chinese ? '。' : '.')
    })
    .replace(/<\/?(?:p|br|div|span|em|strong|li|ol|ul|h[1-6]|a|img|code|pre)\b[^<>\n]*>/gi, ' ')
    .replace(/https?:\/\/[^\s，。！？；]+/gi, chinese ? '链接' : ' ')
    .replace(/\b(?:API|CPU|GPU|IP|URL|SQL|HTTP|HTTPS|npm)\b/gi, word => word.toUpperCase().split('').join(' '))
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function segments(text, max = 220, mode = 'smart', language = 'zh-CN') {
  const content = clean(text, mode, language)
  if (!content) return []
  const parts = []
  let buffer = ''
  // Short source lines share a request, retaining newlines. Prose keeps its paragraph breaks.
  const units = mode === 'code' ? content.split(/(?<=\n)/u) : content.split(/(?<=[。！？!?；;؟؛।\n])|(?<=\.)(?=\s)/u)
  for (const unit of units) {
    const piece = unit.endsWith('\n') ? unit.slice(0, -1) : unit
    if (!piece.trim()) {
      if (buffer) parts.push(buffer)
      buffer = ''
      continue
    }
    const separator = mode === 'code' && buffer ? '\n' : ''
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
    if (mode !== 'code' && buffer && unit.endsWith('\n')) {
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
  const parts = segments(text, 220, config.mode, config.language)
  let settings = { ...config, volume: volumeOf(config) }
  let online = settings.provider === 'edge' && !settings.offlineOnly
  let player, seekTimer, closed = false, paused = false, parked = false, index = 0, offset = 0
  let failures = 0
  const durations = parts.map(part => estimate(part, settings.rate))
  let duration = durations.reduce((sum, value) => sum + value, 0)
  let before = 0

  function report() {
    progress?.({ index, count: parts.length, elapsed: before + offset * durations[index], duration,
      preview: parts[index], engine: online ? 'edge' : 'local', paused })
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
    index = target
    offset = fraction
    before = durations.slice(0, index).reduce((sum, value) => sum + value, 0)
    if (parked) return report()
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
      void run(audio).catch(() => { if (player === audio) recover() })
    }
    if (dragging) seekTimer = setTimeout(launch, 120)
    else launch()
  }
  function fallback() {
    online = false
    failures = 0
    status('在线异常，已切换本地语音')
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
      if (code !== 0) return code === 2 ? recover() : (online ? fallback() : finish(code))
      if (index + 1 === parts.length) return finish(0)
      failures = 0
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
      if (parked && !paused) {
        parked = false
        return start(index, offset)
      }
      if (!paused && !player) {
        failures = 0
        return start(index, offset)
      }
      player?.pause(paused)
      report()
    } else if (action === 'previous') jump(Math.max(0, index - 1), 0)
    else if (action === 'next' && index + 1 < parts.length) start(index + 1)
    else if (action === 'restart') jump(0, 0)
    else if (action === 'seek' && Number.isFinite(value)) seek(duration * value / 100, true)
    else if (action === 'skip' && Number.isFinite(value)) seek(before + offset * durations[index] + value)
  }
  function configure(next) {
    const changeLanguage = settings.language !== next.language
    const changeVoice = online && settings.voice !== next.voice
    settings = { ...next, volume: volumeOf(next) }
    const lockOffline = online && (next.provider === 'local' || next.offlineOnly)
    if (lockOffline) online = false
    // Discard prefetched files and in-flight synthesis from the previous language.
    if (lockOffline || changeLanguage || changeVoice) start(index, offset)
    else player?.volume(settings.volume)
  }
  queueMicrotask(() => { if (!player && !parked) start(index, offset) })
  return Object.assign(stop, { control, configure, park })
}
