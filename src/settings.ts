export type Provider = 'edge' | 'local'
export type Config = {
  autoRead: boolean
  provider: Provider
  voice: string
  rate: number
  volume: number
  mode: 'smart' | 'body' | 'code' | 'full'
  arrival: 'skip' | 'queue' | 'replace'
  selection: boolean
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

export const EDGE_VOICES = [
  { value: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 女声（推荐）' },
  { value: 'zh-CN-XiaoyiNeural', label: '晓伊 · 女声' },
  { value: 'zh-CN-YunxiNeural', label: '云希 · 男声' },
  { value: 'zh-CN-YunjianNeural', label: '云健 · 男声' },
  { value: 'zh-CN-YunyangNeural', label: '云扬 · 男声' },
  { value: 'zh-CN-liaoning-XiaobeiNeural', label: '晓北 · 东北女声' },
  { value: 'zh-CN-shaanxi-XiaoniNeural', label: '晓妮 · 陕西女声' }
]

export const RATES = [-20, -10, 0, 10, 20, 30]
export const rateLabel = (rate: number) => (rate === 0 ? '正常' : rate > 0 ? `快 ${rate}%` : `慢 ${-rate}%`)
export const VOLUME_MIN = 0
export const VOLUME_MAX = 200
export const VOLUME_STEP = 10
// The volume is a percentage; 200 is the amplification ceiling.
export const clampVolume = (value: unknown): number | undefined => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  return Math.max(VOLUME_MIN, Math.min(VOLUME_MAX, Math.round(value)))
}

export const defaults: Config = {
  autoRead: true,
  provider: 'edge',
  voice: EDGE_VOICES[0].value,
  rate: 0,
  volume: 100,
  mode: 'smart',
  arrival: 'skip',
  selection: true,
  offlineOnly: false
}

export const safeConfig: Config = { ...defaults, provider: 'local', autoRead: false, offlineOnly: true, selection: false }

export function normalize(stored: Record<string, unknown>, base = defaults): Config {
  return {
    autoRead: typeof stored.autoRead === 'boolean' ? stored.autoRead : base.autoRead,
    provider: stored.provider === 'local' || stored.provider === 'edge' ? stored.provider : base.provider,
    voice: EDGE_VOICES.find(v => v.value === stored.voice)?.value ?? base.voice,
    rate: typeof stored.rate === 'number' && RATES.includes(stored.rate) ? stored.rate : base.rate,
    volume: clampVolume(stored.volume) ?? base.volume,
    mode: MODES.find(m => m.value === stored.mode)?.value ?? base.mode,
    arrival: ARRIVALS.find(a => a.value === stored.arrival)?.value ?? base.arrival,
    selection: typeof stored.selection === 'boolean' ? stored.selection : base.selection,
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
