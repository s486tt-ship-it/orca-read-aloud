export type Provider = 'edge' | 'local'
export type Config = { autoRead: boolean; provider: Provider; voice: string; rate: number; volume: number }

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
  volume: 100
}

type Settings = { get(): Promise<Record<string, unknown>> }
export async function readConfig(settings: Settings): Promise<Config> {
  let stored: Record<string, unknown> = {}
  try {
    stored = await settings.get()
  } catch {
    // Keep defaults if Orca cannot read them yet.
  }
  const provider = stored.provider === 'local' ? 'local' : 'edge'
  const rate = typeof stored.rate === 'number' && RATES.includes(stored.rate) ? stored.rate : defaults.rate
  const voice = typeof stored.voice === 'string' && EDGE_VOICES.some(v => v.value === stored.voice) ? stored.voice : defaults.voice
  const volume = clampVolume(stored.volume) ?? defaults.volume
  return { autoRead: stored.autoRead !== false, provider, voice, rate, volume }
}
