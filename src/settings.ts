import type { StorageApi } from 'orca'
import { EDGE_VOICES, interfaceLanguages, languages, voicesFor } from './languages.ts'
import { clampVolume } from './volume.mjs'

export type Provider = 'edge' | 'local'
export type Config = {
  autoRead: boolean
  provider: Provider
  language: string
  uiLanguage: string
  voice: string
  rate: number
  volume: number
  mode: 'smart' | 'body' | 'code' | 'full'
  arrival: 'skip' | 'queue' | 'replace'
  selection: boolean
  tracking: boolean
  trackingColor: string
  trackingFill: boolean
  offlineOnly: boolean
}

export const MODES = [
  { value: 'smart', label: '智能 · 略过代码块' },
  { value: 'body', label: '正文 · 略过代码块和表格' },
  { value: 'code', label: '编程 · 保留代码和网址' },
  { value: 'full', label: '完整 · 原文朗读' }
] as const
export const ARRIVALS = [
  { value: 'skip', label: '跳过' },
  { value: 'queue', label: '排队朗读' },
  { value: 'replace', label: '替换自动朗读' }
] as const

export const RATES = [-20, -10, 0, 10, 20, 30]
export const TRACKING_COLORS = [
  { value: '#348BFF', label: '蓝色', swatch: '🟦' },
  { value: '#20B779', label: '绿色', swatch: '🟩' },
  { value: '#F6C327', label: '黄色', swatch: '🟨' },
  { value: '#FF862E', label: '橙色', swatch: '🟧' },
  { value: '#AB75FF', label: '紫色', swatch: '🟪' },
  { value: '#F04D5A', label: '红色', swatch: '🟥' }
] as const

function languageSetting(value: unknown, supported: typeof languages, fallback: string) {
  if (value === 'auto') return value
  return supported.find(item => item.value === value)?.value ?? fallback
}

export const defaults: Config = {
  autoRead: true,
  provider: 'edge',
  language: 'auto',
  uiLanguage: 'auto',
  voice: EDGE_VOICES[0].value,
  rate: 0,
  volume: 100,
  mode: 'smart',
  arrival: 'skip',
  selection: true,
  tracking: true,
  trackingColor: TRACKING_COLORS[0].value,
  trackingFill: false,
  offlineOnly: false
}

export const safeConfig: Config = { ...defaults, provider: 'local', autoRead: false, offlineOnly: true, selection: false, tracking: false }

export const voiceStorageKey = 'voicesByLanguage'
export type VoicePreferences = Record<string, string>

export function rememberVoice(voices: VoicePreferences, voice: string) {
  const language = languages.find(item => voice.startsWith(item.value + '-'))
  if (language) voices[language.value] = voice
}

export async function readVoices(storage: StorageApi): Promise<VoicePreferences | null> {
  try {
    const stored = await storage.get(voiceStorageKey)
    const voices: VoicePreferences = {}
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
      for (const language of languages) {
        const voice = stored[language.value]
        if (typeof voice === 'string' && voicesFor(language).some(item => item.value === voice)) {
          voices[language.value] = voice
        }
      }
    }
    return voices
  } catch {
    return null
  }
}

export function normalize(stored: Record<string, unknown>, base = defaults): Config {
  return {
    autoRead: typeof stored.autoRead === 'boolean' ? stored.autoRead : base.autoRead,
    provider: stored.provider === 'local' || stored.provider === 'edge' ? stored.provider : base.provider,
    language: languageSetting(stored.language, languages, base.language),
    uiLanguage: languageSetting(stored.uiLanguage, interfaceLanguages, base.uiLanguage),
    voice: EDGE_VOICES.find(v => v.value === stored.voice)?.value ?? base.voice,
    rate: typeof stored.rate === 'number' && RATES.includes(stored.rate) ? stored.rate : base.rate,
    volume: clampVolume(stored.volume) ?? base.volume,
    mode: MODES.find(m => m.value === stored.mode)?.value ?? base.mode,
    arrival: ARRIVALS.find(a => a.value === stored.arrival)?.value ?? base.arrival,
    selection: typeof stored.selection === 'boolean' ? stored.selection : base.selection,
    tracking: typeof stored.tracking === 'boolean' ? stored.tracking : base.tracking,
    trackingColor: TRACKING_COLORS.find(item => item.value === stored.trackingColor)?.value ?? base.trackingColor,
    trackingFill: typeof stored.trackingFill === 'boolean' ? stored.trackingFill : base.trackingFill,
    offlineOnly: typeof stored.offlineOnly === 'boolean' ? stored.offlineOnly : base.offlineOnly
  }
}

type Settings = { get(): Promise<Record<string, unknown>> }
export async function readConfig(settings: Settings, fallback = safeConfig): Promise<Config> {
  try {
    return normalize(await settings.get())
  } catch {
    return fallback
  }
}
