import { defaults, type Config } from './settings'

export type Control = { action: 'pause' | 'resume' | 'previous' | 'next' | 'restart' | 'seek' | 'skip' | 'retryOnline' | 'nextReply' | 'clearQueue' | 'stopAll' | 'reveal'; value?: number }
export type Playback = {
  index: number
  count: number
  elapsed: number
  duration: number
  paused: boolean
  interruption?: 'voice' | 'player'
  preview: string
  phrase?: string
  range?: { start: number; end: number }
  engine: Config['provider']
}
export type Match = { hit: number; total: number; segment: number; offset: number; preview: string }
export type State = {
  jobId?: number
  orcaLocale?: string
  syncSettings?: boolean
  syncError?: boolean
  playing: boolean
  canLocate: boolean
  location?: 'manual' | 'locating' | 'located' | 'missing'
  fetching: boolean
  settingsError: boolean
  voiceStorageError: boolean
  offlinePending: boolean
  offlineError: boolean
  suspended: number
  resumeVolume: number
  queued: number
  playback: Playback | null
  message: string
  connection: string
  config: Config
  revision: number
}
export type Source = { source: 'latest' } | { source: 'text'; text: string }
export const initial: State = {
  playing: false,
  canLocate: false,
  fetching: false,
  settingsError: false,
  voiceStorageError: false,
  offlinePending: false,
  offlineError: false,
  suspended: 0,
  resumeVolume: 100,
  queued: 0,
  playback: null,
  revision: 0,
  message: '准备就绪',
  connection: '正在连接聊天窗口',
  config: defaults
}

declare module 'orca' {
  interface PluginRequests {
    'speech.get': { input: { locale: string } | undefined; output: State }
    'speech.syncSettings': { input: { enabled: boolean }; output: State }
    'speech.configure': { input: Partial<Config>; output: State }
    'speech.start': { input: Source; output: State }
    'speech.control': { input: Control; output: State }
    'speech.find': { input: { jobId: number; query: string; hit: number }; output: Match | null }
    'speech.jump': { input: { jobId: number; segment: number; offset?: number }; output: State }
    'speech.stop': { output: State }
    'speech.clipboard': { output: { text: string } }
  }
  interface PluginPanelEvents {
    'speech.changed': State
  }
}
