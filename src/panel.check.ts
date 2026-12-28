import { defineCheck } from 'orca/testing'
import { initial, type State } from './protocol'

const playing: State = {
  ...initial, jobId: 1, playing: true, canLocate: true, message: 'Edge 在线语音', connection: '已连接当前聊天',
  config: { ...initial.config, rate: 10, volume: 300 }, orcaLocale: 'zh-CN',
  playback: { index: 4, count: 16, elapsed: 83, duration: 252, engine: 'edge', paused: false,
    preview: '我们可以从这里开始，先听一听新版本的朗读效果。' }
}
export default defineCheck({
  fresh: { requests: { 'speech.get': () => ({ ...initial, connection: '已连接当前聊天' }) } },
  playing: { requests: { 'speech.get': () => playing } },
  locating: { requests: { 'speech.get': () => ({ ...playing, location: 'locating' }) } },
  missing: { requests: { 'speech.get': () => ({ ...playing, location: 'missing' }) } },
  fallback: { requests: { 'speech.get': () => ({ ...playing, message: '在线异常，已切换本地语音',
    playback: { ...playing.playback!, engine: 'local' } }) } },
  trackingFilled: { requests: { 'speech.get': () => ({ ...playing, config: { ...playing.config, trackingFill: true } }) } },
  trackingOff: { requests: { 'speech.get': () => ({ ...playing, canLocate: false, config: { ...playing.config, tracking: false } }) } },
  customText: { requests: { 'speech.get': () => ({ ...playing, canLocate: false }) } },
  english: { requests: { 'speech.get': () => ({ ...playing, orcaLocale: 'en-GB',
    playback: { ...playing.playback!, preview: 'A short example of reading aloud in English.' } }) } },
  japanese: { requests: { 'speech.get': () => ({ ...initial, orcaLocale: 'ja',
    config: { ...initial.config, language: 'fr-FR' } }) } },
  englishSettings: { requests: { 'speech.get': () => ({ ...initial, orcaLocale: 'en-US', syncSettings: true,
    config: { ...initial.config, language: 'zh-CN', voice: 'zh-CN-YunxiNeural' } }) } },
  syncError: { requests: { 'speech.get': () => ({ ...initial, orcaLocale: 'zh-CN', syncSettings: true,
    syncError: true, voiceStorageError: true }) } },
  paused: { requests: { 'speech.get': () => ({ ...playing, queued: 2, playback: { ...playing.playback!, paused: true } }) } },
  missingVoice: { requests: { 'speech.get': () => ({ ...playing, queued: 2, message: '缺少对应的 Windows 语音',
    playback: { ...playing.playback!, engine: 'local', paused: true, interruption: 'voice' } }) } },
  interrupted: { requests: { 'speech.get': () => ({ ...playing, orcaLocale: 'en-US',
    message: '播放中断，请点继续', playback: { ...playing.playback!, paused: true } }) } },
  retrying: { requests: { 'speech.get': () => ({ ...playing, orcaLocale: 'pt-BR', message: '朗读暂时中断，正在重试' }) } },
  away: { requests: { 'speech.get': () => ({ ...initial, suspended: 1, message: '切换项目，朗读已暂停' }) } },
  returned: { requests: { 'speech.get': () => ({ ...playing, suspended: 1, message: '已返回项目，朗读保持暂停',
    playback: { ...playing.playback!, paused: true } }) } },
  offline: { requests: { 'speech.get': () => ({ ...initial, offlineError: true,
    config: { ...initial.config, offlineOnly: true, volume: 0 } }) } }
})
