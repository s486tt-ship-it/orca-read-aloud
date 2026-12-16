import { defineCheck } from 'orca/testing'

export default defineCheck({
  fresh: {},
  playing: {
    requests: {
      'speech.get': () => ({
        playing: true,
        message: '正在使用 Edge 在线语音',
        connection: '已连接当前聊天',
        config: { autoRead: true, provider: 'edge', voice: 'zh-CN-XiaoxiaoNeural', rate: 10 }
      })
    }
  }
})
