import { atom, Badge, Button, Heading, plugin, read, Row, Select, Separator, set, Stack, Switch, Text, Textarea, type PanelContext } from 'orca'
import { initial, type State } from './protocol'
import { EDGE_VOICES, RATES, rateLabel } from './settings'

const state = atom<State>(initial)
const draft = atom('')
const notice = atom('')
const MAX_CHARS = 6000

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
async function speakDraft(text: string): Promise<void> {
  if (!text.trim()) {
    set(notice, '请先输入或粘贴要朗读的文字')
    return
  }
  try {
    set(state, await plugin.request('speech.start', { source: 'text', text }))
    set(notice, '')
  } catch {
    set(state, { ...read(state), message: '朗读服务暂时不可用' })
  }
}
async function paste(): Promise<void> {
  try {
    const { text } = await plugin.request('speech.clipboard')
    set(draft, text)
    set(notice, !text.trim() ? '剪贴板为空，已清空输入框' : text.length > MAX_CHARS ? `已粘贴，超过 ${MAX_CHARS} 字的部分不会朗读` : '')
  } catch {
    set(notice, '无法读取剪贴板，请手动粘贴')
  }
}
function edit(value: string): void {
  set(draft, value)
  if (read(notice)) set(notice, '')
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('speech.changed', value => set(state, value)))
  void plugin.request('speech.get').then(value => set(state, value))
}

export default function Panel() {
  const current = read(state)
  const text = read(draft)
  const hint = read(notice)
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
      <Separator />
      <Textarea label="朗读文字" value={text} rows={3} maxLength={MAX_CHARS}
        placeholder="输入或粘贴要朗读的文字，Ctrl+Enter 开始朗读"
        onChange={edit} onSubmit={value => void speakDraft(value)} />
      <Row gap="xs" wrap>
        <Button icon="play" disabled={playing || !text.trim()} onPress={() => void speakDraft(text)}>朗读文字</Button>
        <Button icon="copy" variant="outline" onPress={() => void paste()}>一键粘贴</Button>
        <Button variant="ghost" disabled={!text} onPress={() => { set(draft, ''); set(notice, '') }}>清空</Button>
      </Row>
      {hint ? <Text size="xs" tone="warning">{hint}</Text> : <Text muted size="xs">粘贴会覆盖输入框里的内容；输入的文字不会保存。</Text>}
      <Text muted size="xs">快捷键 Ctrl+Alt+R。在线语音更自然，朗读时会把文字发送到微软语音服务；网络不可用时自动改用 Windows 本地语音，不上传文字。</Text>
    </Stack>
  )
}
