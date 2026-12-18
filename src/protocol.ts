import type { Config } from './settings'

export type State = { playing: boolean; message: string; connection: string; config: Config }
export type Source = { source: 'latest' } | { source: 'text'; text: string }
export const initial: State = {
  playing: false,
  message: '准备就绪',
  connection: '正在连接聊天窗口',
  config: { autoRead: true, provider: 'edge', voice: 'zh-CN-XiaoxiaoNeural', rate: 0, volume: 100 }
}

declare module 'orca' {
  interface PluginRequests {
    'speech.get': { output: State }
    'speech.configure': { input: Partial<Config>; output: State }
    'speech.start': { input: Source; output: State }
    'speech.stop': { output: State }
    'speech.clipboard': { output: { text: string } }
  }
  interface PluginPanelEvents {
    'speech.changed': State
  }
}
