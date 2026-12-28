import { existsSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { interfaceLocale, translator } from './messages.ts'
import { interfaceLanguages, languageLabel, languages, voiceLabel, voicesFor } from './languages.ts'
import { ARRIVALS, MODES, TRACKING_COLORS } from './settings.ts'

const titles = {
  language: '朗读语言', uiLanguage: '界面语言', autoRead: '朗读回复', offlineOnly: '仅允许离线朗读',
  selection: 'Ctrl 选中朗读', mode: '朗读模式', arrival: '播放时收到新回复', provider: '语音合成提供方',
  tracking: '朗读追踪', trackingColor: '框选颜色', trackingFill: '选框填充',
  voice: 'Edge 语音', rate: '语速', volume: '音量'
}

// Orca reads literal strings from the manifest. Project the same panel dictionary
// onto those fields by stable id, keeping all setting values and permissions intact.
export function localizeManifest(source, locale) {
  const ui = interfaceLocale('auto', locale)
  const t = translator('auto', ui)
  const manifest = structuredClone(source)
  const { panels, statusBarItems, commands, settings } = manifest.contributes
  const name = t('朗读')
  manifest.name = name
  manifest.description = t('在 Windows 上自动朗读 Orca 的 AI 回复或选中文字。支持 Edge 在线语音、Windows 离线文字转语音和跨工作区续播。')
  panels.find(item => item.id === 'read-aloud').title = name
  const commandTitle = t('朗读上一条回复') + ' / ' + t('停止')
  commands.find(item => item.id === 'toggle').title = commandTitle
  const pause = commands.find(item => item.id === 'pauseResume')
  if (pause) pause.title = t('暂停 / 继续朗读')
  if (manifest.cover) manifest.cover.alt = 'Orca ' + name + ' · Ctrl+Alt+R ' + commandTitle
  const bar = statusBarItems.find(item => item.id === 'reader')
  bar.text = name
  bar.tooltip = t('朗读上一条回复') + ' (Ctrl+Alt+R)'

  const languageNames = { auto: t('跟随 Orca') }
  const voiceNames = {}
  for (const language of languages) {
    const label = languageLabel(language, ui)
    languageNames[language.value] = label
    for (const voice of voicesFor(language)) {
      voiceNames[voice.value] = label + ' · ' + voiceLabel(voice, ui)
    }
  }
  const labels = {
    language: languageNames,
    uiLanguage: languageNames,
    voice: voiceNames,
    trackingColor: Object.fromEntries(TRACKING_COLORS.map(item => [item.value, t(item.label)])),
    provider: { edge: t('Edge 在线语音'), local: t('Windows 本地语音') },
    mode: Object.fromEntries(MODES.map(item => [item.value, t(item.label).split(' · ')[0]])),
    arrival: Object.fromEntries(ARRIVALS.map(item => [item.value, t(item.label)]))
  }
  for (const setting of settings) {
    const key = setting.key
    if (titles[key]) setting.title = t(titles[key])
    if (key === 'tracking') setting.description = t('在对话中框出当前句，必要时自动滚动。')
    if (key === 'trackingFill') setting.description = t('关闭后只显示边框，框内透明。')
    if (key === 'provider') setting.description = t('在线朗读会将文字发送到微软语音服务')
    if (key === 'voice') setting.description = t('音色按语言分别记忆。')
    if (key === 'rate') setting.enumLabels[setting.enum.indexOf(0)] = t('正常')
    if (labels[key]) {
      setting.enumLabels = setting.enum.map(value => {
        const label = labels[key][value]
        if (!label) throw new Error('Missing label for ' + key + ' ' + value)
        return label
      })
    }
  }
  return manifest
}

// Only string values change. Copy the translated JSON strings in document order
// to preserve the checkout's indentation, compact arrays and line endings.
function replaceLabels(original, translated) {
  const strings = /"(?:[^"\\]|\\.)*"/g
  const expected = JSON.stringify(translated)
  const values = expected.match(strings)
  let index = 0
  const content = original.replace(strings, token => {
    const value = values[index++]
    return JSON.stringify(JSON.parse(token)) === value ? token : value
  })
  if (index !== values.length || JSON.stringify(JSON.parse(content)) !== expected) {
    throw new Error('Unexpected manifest structure')
  }
  return content
}

// Only a local development checkout has both markers. Orca watches this folder
// and reloads on a manifest change. Never rewrite an installed package.
export function developmentSync(root = new URL('../', import.meta.url)) {
  if (!existsSync(new URL('.git', root)) || !existsSync(new URL('.orca/types/tsconfig.json', root))) return
  const path = new URL('orca-plugin.json', root)
  return locale => {
    if (!lstatSync(path).isFile()) throw new Error('Invalid manifest path')
    const original = readFileSync(path, 'utf8')
    const source = JSON.parse(original)
    const current = interfaceLanguages.find(item => translator('auto', item.value)('朗读') === source.name)
    if (source.id !== 'read-aloud' || !current ||
        JSON.stringify(source) !== JSON.stringify(localizeManifest(source, current.value))) {
      throw new Error('Custom manifest labels')
    }
    if (current.value === interfaceLocale('auto', locale)) return
    const content = replaceLabels(original, localizeManifest(source, locale))
    const temp = new URL('orca-plugin.json.' + process.pid + '.tmp', root)
    writeFileSync(temp, content, { flag: 'wx' })
    try {
      if (readFileSync(path, 'utf8') !== original) throw new Error('Manifest changed')
      renameSync(temp, path)
    } finally {
      rmSync(temp, { force: true })
    }
  }
}
