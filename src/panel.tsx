import {
  atom, Badge, Button, Card, Collapsible, Grid, Heading, IconButton, plugin, read, Row, Select,
  set, Slider, Stack, Switch, Text, Textarea, type PanelContext
} from 'orca'
import { initial, type Control, type State } from './protocol'
import { ARRIVALS, EDGE_VOICES, MODES, RATES, rateLabel, VOLUME_MAX, VOLUME_MIN, VOLUME_STEP } from './settings'

const state = atom<State>(initial)
const draft = atom('')
const notice = atom('')
const preview = '你好，我是朗读插件。这段语音用来试听当前的音色、语速和音量。'
let previousVolume = 100
let editRevision = 0

function accept(value: State) {
  if (value.revision >= read(state).revision) set(state, value)
}
async function send(request: Promise<State>, error = '朗读服务暂时不可用') {
  try {
    accept(await request)
  } catch {
    set(notice, error)
  }
}
function configure(patch: Partial<State['config']>) {
  return send(plugin.request('speech.configure', patch), '无法保存设置，请重试')
}
function control(action: Control['action'], value?: number) {
  return send(plugin.request('speech.control', value === undefined ? { action } : { action, value }))
}
function speak(text: string) {
  set(notice, '')
  return send(plugin.request('speech.start', { source: 'text', text }))
}
function edit(value: string) {
  editRevision++
  set(draft, value)
  set(notice, '')
}
async function paste() {
  const ticket = ++editRevision
  try {
    const { text } = await plugin.request('speech.clipboard')
    if (ticket !== editRevision) return
    edit(text)
    if (!text.trim()) set(notice, '剪贴板为空，已清空输入框')
  } catch {
    if (ticket === editRevision) set(notice, '无法读取剪贴板，请手动粘贴')
  }
}
function clock(seconds: number) {
  const whole = Math.max(0, Math.round(seconds))
  return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0')
}

export function setup(ctx: PanelContext): void {
  set(state, initial)
  ctx.subscriptions.push(plugin.on('speech.changed', accept))
  void send(plugin.request('speech.get'))
}

export default function Panel() {
  const { playing, fetching, message, connection, config, playback, queued, settingsError } = read(state)
  const text = read(draft)
  const hint = read(notice)
  const busy = playing || fetching
  const local = config.offlineOnly || config.provider === 'local'
  const voice = EDGE_VOICES.find(item => item.value === config.voice)?.label.split(' · ')[0]
  const position = playback && playback.duration ? Math.floor(playback.elapsed / playback.duration * 100) : 0
  const paused = playback?.paused
  return (
    <Stack gap="md">
      <Row justify="between" wrap>
        <Heading>朗读</Heading>
        <Badge tone={paused ? 'warning' : busy ? 'accent' : 'neutral'}>{paused ? '已暂停' : message}</Badge>
      </Row>
      {settingsError && <Text tone="warning" size="sm">设置读取失败，正在重试。当前使用{local ? '本地语音' : '上次的在线设置'}。</Text>}
      <Card>
        <Stack gap="sm">
          {playback ? <Stack gap="xs">
            <Row justify="between">
              <Text weight="semibold">{playback.engine === 'edge' ? voice : 'Windows 中文语音'}</Text>
              <Text size="xs" muted>第 {playback.index + 1} / {playback.count} 段</Text>
            </Row>
            <Text size="sm" truncate>{playback.preview}</Text>
            <Slider label="播放进度" labelHidden value={position} min={0} max={100} step={1}
              onChange={value => { if (value !== position) void control('seek', value) }} />
            <Row justify="between">
              <Text muted size="xs">{clock(playback.elapsed)} · {position}%</Text>
              <Text muted size="xs">约剩 {clock(playback.duration - playback.elapsed)}</Text>
            </Row>
            <Row justify="center" gap="xs" wrap>
              <Button variant="ghost" size="sm" disabled={!playback.index} onPress={() => void control('previous')}>上一段</Button>
              <Button icon={paused ? 'play' : 'pause'} onPress={() => void control(paused ? 'resume' : 'pause')}>{paused ? '继续' : '暂停'}</Button>
              <Button variant="ghost" size="sm" disabled={playback.index + 1 >= playback.count} onPress={() => void control('next')}>下一段</Button>
            </Row>
          </Stack> : null}
          <Row gap="xs" justify="center" wrap>
            {busy ? <>
              {playback && <>
                <IconButton label="从头播放" icon="refresh" variant="ghost" onPress={() => void control('restart')} />
                <Button variant="ghost" size="sm" onPress={() => void control('skip', -10)}>−10 秒</Button>
                <Button variant="ghost" size="sm" onPress={() => void control('skip', 10)}>+10 秒</Button>
              </>}
              <Button variant="outline" icon="stop" size="sm" onPress={() => void send(plugin.request('speech.stop'))}>停止</Button>
            </> : <>
              <Button icon="play" onPress={() => void send(plugin.request('speech.start', { source: 'latest' }))}>朗读上一条回复</Button>
              <Button variant="outline" size="sm" onPress={() => void speak(preview)}>试听音色</Button>
            </>}
          </Row>
          {queued > 0 && <Row justify="between">
            <Text size="sm">待播 {queued} 条</Text>
            <Button size="xs" variant="ghost" onPress={() => void control('clearQueue')}>清空队列</Button>
          </Row>}
          <Row justify="between">
            <Text size="sm" weight="medium">音量 {config.volume}%</Text>
            <Row gap="xs">
              <Button size="xs" variant="ghost" onPress={() => {
                if (config.volume) previousVolume = config.volume
                void configure({ volume: config.volume ? 0 : previousVolume })
              }}>{config.volume ? '静音' : '恢复声音'}</Button>
              <IconButton size="xs" label="重置音量为 100%" icon="refresh" variant="ghost" onPress={() => void configure({ volume: 100 })} />
            </Row>
          </Row>
          <Slider label="音量（%）" labelHidden min={VOLUME_MIN} max={VOLUME_MAX} step={VOLUME_STEP} value={config.volume}
            onChange={volume => { if (volume !== config.volume) void configure({ volume }) }} />
          {config.volume > 100 && <Text muted size="xs">放大音量可能产生失真。</Text>}
        </Stack>
      </Card>
      <Grid columns={2} gap="sm">
        <Select label="语音合成提供方" value={local ? 'local' : 'edge'} disabled={config.offlineOnly || settingsError}
          options={[{ value: 'edge', label: 'Edge 在线' }, { value: 'local', label: 'Windows 本地' }]}
          onChange={value => void configure({ provider: value === 'local' ? 'local' : 'edge' })} />
        <Select label="语速" value={String(config.rate)} options={RATES.map(rate => ({ value: String(rate), label: rateLabel(rate) }))}
          onChange={value => void configure({ rate: Number(value) })} />
      </Grid>
      {!local && <Select label="Edge 语音" value={config.voice} options={EDGE_VOICES} onChange={voice => void configure({ voice })} />}
      <Select label="朗读模式" value={config.mode} options={MODES} onChange={mode => void configure({ mode: mode as State['config']['mode'] })} />
      <Stack gap="xs">
        <Switch label="朗读回复" checked={config.autoRead} disabled={settingsError} onChange={autoRead => void configure({ autoRead })} />
        <Text muted size="xs">{connection} · Ctrl+Alt+R 播放或停止</Text>
        <Text size="xs" tone={local ? 'success' : 'neutral'}>{local ? '仅在本机合成语音' : '在线朗读会将文字发送到微软语音服务'}</Text>
      </Stack>
      <Card>
        <Stack gap="sm">
          <Textarea label="朗读文字" value={text} rows={3} placeholder="输入或粘贴文字，长文自动分段" onChange={edit} />
          <Row gap="xs" wrap>
            <Button icon="play" size="sm" disabled={busy || !text.trim()} onPress={() => void speak(text)}>朗读文字</Button>
            <Button icon="copy" variant="outline" size="sm" onPress={() => void paste()}>一键粘贴</Button>
            <Button variant="ghost" size="sm" disabled={!text} onPress={() => edit('')}>清空</Button>
          </Row>
          {text && <Text size="xs" muted>{text.length} 字 · 粘贴将覆盖当前文字</Text>}
        </Stack>
      </Card>
      {hint && <Text tone="warning" size="sm">{hint}</Text>}
      <Collapsible title="高级设置">
        <Stack gap="sm">
          <Switch label="仅允许离线朗读" checked={config.offlineOnly} disabled={settingsError} onChange={offlineOnly => void configure({ offlineOnly })} />
          <Switch label="Ctrl 选中朗读" checked={config.selection} onChange={selection => void configure({ selection })} />
          <Text muted size="xs">按住 Ctrl 在聊天区拖选，松开鼠标即可朗读。</Text>
          <Select label="播放时收到新回复" value={config.arrival} options={ARRIVALS}
            onChange={arrival => void configure({ arrival: arrival as State['config']['arrival'] })} />
        </Stack>
      </Collapsible>
    </Stack>
  )
}
