import { atom, Badge, Button, Heading, plugin, read, Row, Select, set, Slider, Stack, Switch, Text, type PanelContext } from 'orca'
import { initial, type State } from './protocol'
import { EDGE_VOICES, RATES, rateLabel } from './settings'

const state = atom<State>(initial)

async function configure(patch: Partial<State['config']>): Promise<void> {
  try {
    set(state, await plugin.request('speech.configure', patch))
  } catch {
    set(state, { ...read(state), message: '无法保存设置，请重新打开面板' })
  }
}
async function run(source: 'latest' | 'stop'): Promise<void> {
  try {
    set(state, source === 'stop' ? await plugin.request('speech.stop') : await plugin.request('speech.start', { source: 'latest' }))
  } catch {
    set(state, { ...read(state), message: '朗读服务暂时不可用' })
  }
}
const PREVIEW = '你好，我是朗读插件。这段语音用来试听当前的音色和语速。'
async function preview(): Promise<void> {
  try {
    set(state, await plugin.request('speech.start', { source: 'text', text: PREVIEW }))
  } catch {
    set(state, { ...read(state), message: '朗读服务暂时不可用' })
  }
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('speech.changed', value => set(state, value)))
  void plugin.request('speech.get').then(value => set(state, value))
}

export default function Panel() {
  const current = read(state)
  const { playing, message, connection, config } = current
  return (
    <Stack gap="md">
      <Row justify="between" wrap>
        <Heading>朗读</Heading>
        <Badge tone={playing ? 'accent' : 'neutral'}>{message}</Badge>
      </Row>
      <Switch label="朗读回复" checked={config.autoRead} onChange={autoRead => void configure({ autoRead })} />
      <Text muted size="xs">自动朗读此聊天的新回复。{connection}。</Text>
      <Select label="语音合成提供方" value={config.provider}
        options={[{ value: 'edge', label: 'Edge 在线语音' }, { value: 'local', label: 'Windows 本地语音' }]}
        onChange={value => void configure({ provider: value === 'local' ? 'local' : 'edge' })} />
      <Select label="Edge 语音" value={config.voice} disabled={config.provider !== 'edge'}
        options={EDGE_VOICES.map(voice => ({ value: voice.value, label: voice.label }))}
        onChange={voice => void configure({ voice })} />
      <Select label="语速" value={String(config.rate)}
        options={RATES.map(rate => ({ value: String(rate), label: rateLabel(rate) }))}
        onChange={value => void configure({ rate: Number(value) })} />
      <Row gap="xs" wrap>
        <Button icon="play" disabled={playing} onPress={() => void run('latest')}>朗读上一条回复</Button>
        <Button variant="outline" disabled={playing} onPress={() => void preview()}>试听音色</Button>
        <Button icon="stop" variant="outline" disabled={!playing} onPress={() => void run('stop')}>停止</Button>
      </Row>
      <Text muted size="xs">快捷键 Ctrl+Alt+R。在线语音更自然，朗读时会把文字发送到微软语音服务；网络不可用时自动改用 Windows 本地语音，不上传文字。</Text>
    </Stack>
  )
}
