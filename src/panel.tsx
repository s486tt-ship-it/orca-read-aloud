import {
  atom, Badge, Button, Card, Collapsible, Grid, Heading, IconButton, plugin, read, Row, Select,
  set, Slider, Spinner, Stack, Switch, Text, Textarea, type PanelContext
} from 'orca'
import { initial, type Control, type State } from './protocol'
import { ARRIVALS, EDGE_VOICES, MODES, RATES, rateLabel, VOLUME_MAX, VOLUME_MIN, VOLUME_STEP } from './settings'

const state = atom<State>(initial)
const draft = atom('')
const notice = atom('')
const expanded = atom(false)
const preview = '你好，我是朗读插件。这段语音用来试听当前的音色、语速和音量。'
let previousVolume = 0
let editRevision = 0

function accept(value: State) {
  if (value.revision < read(state).revision) return
  if (value.config.volume) previousVolume = value.config.volume
  set(state, value)
}
async function send(request: Promise<State>, error = '朗读服务暂时不可用') {
  set(notice, '')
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
  previousVolume = 0
  set(state, initial)
  ctx.subscriptions.push(plugin.on('speech.changed', accept))
  void send(plugin.request('speech.get'))
}

function Transport({ playback, fetching, playing, config }: State) {
  const showMore = read(expanded)
  const voice = EDGE_VOICES.find(item => item.value === config.voice)?.label.split(' · ')[0]
  if (!playing && !fetching) return (
    <Row gap="sm" justify="center" wrap>
      <Button icon="play" tooltip="Ctrl+Alt+R" onPress={() => void send(plugin.request('speech.start', { source: 'latest' }))}>朗读上一条回复</Button>
      <Button variant="outline" size="sm" onPress={() => void speak(preview)}>试听音色</Button>
    </Row>
  )
  const stop = <Button variant="outline" icon="stop" size="sm" tooltip="停止当前朗读并清空队列 · Ctrl+Alt+R"
    onPress={() => void send(plugin.request('speech.stop'))}>停止</Button>
  if (!playback) return <Row justify="between"><Spinner label={fetching ? '正在获取回复' : '正在准备语音'} />{stop}</Row>
  const { elapsed, duration, index, count, paused, engine } = playback
  const position = duration ? Math.min(100, Math.round(elapsed / duration * 1000) / 10) : 0
  return (
    <Stack gap="xs">
      <Row justify="between" wrap>
        <Text weight="semibold">{engine === 'edge' ? voice + ' · Edge' : 'Windows 中文语音'}</Text>
        <Text size="xs" muted>第 {index + 1} / {count} 段</Text>
      </Row>
      <Row justify="between" gap="xs">
        <Text size="sm" truncate={!showMore}>{playback.preview}</Text>
        <IconButton label={showMore ? '收起当前段' : '展开当前段'} icon={showMore ? 'collapse' : 'expand'}
          variant="ghost" size="xs" onPress={() => set(expanded, !showMore)} />
      </Row>
      <Slider label="播放进度" labelHidden showValue={false} value={position} min={0} max={100} step={0.1}
        onChange={value => { if (value !== position) void control('seek', value) }} />
      <Row justify="between">
        <Text muted size="xs">{clock(elapsed)} · {Math.floor(position)}%</Text>
        <Text muted size="xs">约剩 {clock(duration - elapsed)}</Text>
      </Row>
      <Grid columns={3} gap="xs">
        <Button variant="ghost" size="sm" disabled={!index} onPress={() => void control('previous')}>上一段</Button>
        <Button icon={paused ? 'play' : 'pause'} onPress={() => void control(paused ? 'resume' : 'pause')}>{paused ? '继续' : '暂停'}</Button>
        <Button variant="ghost" size="sm" disabled={index + 1 >= count} onPress={() => void control('next')}>下一段</Button>
      </Grid>
      <Row gap="xs" justify="between" wrap>
        <IconButton label="从头播放" size="sm" icon="refresh" variant="ghost" onPress={() => void control('restart')} />
        <Button variant="ghost" size="sm" onPress={() => void control('skip', -10)}>−10 秒</Button>
        <Button variant="ghost" size="sm" onPress={() => void control('skip', 10)}>+10 秒</Button>
        {stop}
      </Row>
    </Stack>
  )
}

export default function Panel() {
  const current = read(state)
  const { playing, fetching, message, connection, config, playback, queued, settingsError, suspended, offlinePending, offlineError } = current
  const text = read(draft)
  const hint = read(notice)
  const busy = playing || fetching
  const local = config.offlineOnly || config.provider === 'local'
  const paused = playback?.paused
  const status = paused ? '已暂停' : message === '切换项目，朗读已暂停' ? '进度已保留' : message
  const muted = config.volume === 0
  const restore = previousVolume || current.resumeVolume
  return (
    <Stack gap="sm">
      <Row justify="between" wrap>
        <Heading>朗读</Heading>
        <Badge tone={paused ? 'warning' : busy ? 'accent' : 'neutral'}>{status}</Badge>
      </Row>
      {suspended > 0 && <Row justify="between" wrap gap="xs">
        <Text size="xs" tone="warning">{suspended} 个工作区已暂停 · 切回可续播</Text>
        <Button size="xs" variant="ghost" tooltip="停止当前与后台全部朗读" onPress={() => void control('stopAll')}>全部停止</Button>
      </Row>}
      {paused && message === '已返回项目，朗读保持暂停' && <Text size="xs" muted>已保留手动暂停的位置，点继续播放。</Text>}
      {hint && !offlineError && <Text tone="warning" size="sm">{hint}</Text>}
      <Card>
        <Stack gap="sm">
          <Transport {...current} />
          {queued > 0 && <Row justify="between">
            <Text size="sm">待播 {queued} 条</Text>
            <Button size="xs" variant="ghost" onPress={() => void control('clearQueue')}>清空队列</Button>
          </Row>}
          <Stack gap="xs">
            <Row justify="between">
              <Text size="sm" weight="medium">音量 {config.volume}%</Text>
              <Row gap="xs">
                <Button size="xs" variant="ghost" tooltip={muted ? '恢复至 ' + restore + '%' : '临时静音'}
                  onPress={() => void configure({ volume: muted ? restore : 0 })}>{muted ? '恢复声音' : '静音'}</Button>
                <IconButton size="xs" label="重置音量为 100%" icon="refresh" variant="ghost" onPress={() => void configure({ volume: 100 })} />
              </Row>
            </Row>
            <Slider label="音量（%）" labelHidden showValue={false} min={VOLUME_MIN} max={VOLUME_MAX} step={VOLUME_STEP} value={config.volume}
              onChange={volume => { if (volume !== config.volume) void configure({ volume }) }} />
            {config.volume > 100 && <Text muted size="xs">放大音量可能产生失真。</Text>}
          </Stack>
        </Stack>
      </Card>
      <Stack gap="xs">
        <Switch label="朗读回复" checked={config.autoRead} disabled={settingsError} onChange={autoRead => void configure({ autoRead })} />
        <Text muted size="xs">{connection} · Ctrl+Alt+R 播放或停止</Text>
        <Switch label="仅允许离线朗读" checked={config.offlineOnly} disabled={offlinePending || (settingsError && config.offlineOnly)}
          onChange={offlineOnly => void configure({ offlineOnly })} />
        {offlineError ? <Row justify="between" wrap>
          <Text size="xs" tone="warning">保存失败，本次仍仅在本机朗读。</Text>
          <Button size="xs" variant="outline" disabled={offlinePending} onPress={() => void configure({ offlineOnly: true })}>重试保存</Button>
        </Row> : <Text size="xs" tone={local ? 'success' : 'neutral'}>{local ? '仅在本机合成语音' : '在线朗读会将文字发送到微软语音服务'}</Text>}
        {settingsError && <Text tone="warning" size="sm">设置读取失败，正在重试。当前使用{local ? '本地语音' : '上次的在线设置'}。</Text>}
      </Stack>
      <Grid columns={2} gap="sm">
        <Select label="语音合成提供方" value={local ? 'local' : 'edge'} disabled={config.offlineOnly || settingsError}
          options={[{ value: 'edge', label: 'Edge 在线' }, { value: 'local', label: 'Windows 本地' }]}
          onChange={value => void configure({ provider: value === 'local' ? 'local' : 'edge' })} />
        <Select label="语速" value={String(config.rate)} options={RATES.map(rate => ({ value: String(rate), label: rateLabel(rate) }))}
          onChange={value => void configure({ rate: Number(value) })} />
      </Grid>
      {!local && <Select label="Edge 语音" value={config.voice} options={EDGE_VOICES} onChange={voice => void configure({ voice })} />}
      <Select label="朗读模式" value={config.mode} options={MODES} onChange={mode => void configure({ mode: mode as State['config']['mode'] })} />
      <Collapsible title="自定义文字" defaultOpen={!busy}>
        <Stack gap="xs">
          <Textarea label="朗读文字" labelHidden value={text} rows={3} placeholder="输入或粘贴文字，长文自动分段" onChange={edit} />
          <Row gap="xs" wrap>
            <Button icon="play" size="sm" disabled={busy || !text.trim()} onPress={() => void speak(text)}>朗读文字</Button>
            <Button icon="copy" variant="outline" size="sm" onPress={() => void paste()}>一键粘贴</Button>
            <Button variant="ghost" size="sm" disabled={!text} onPress={() => edit('')}>清空</Button>
          </Row>
          {text && <Text size="xs" muted>{text.length} 字 · 粘贴将覆盖当前文字</Text>}
        </Stack>
      </Collapsible>
      <Collapsible title="高级设置">
        <Stack gap="sm">
          <Switch label="Ctrl 选中朗读" checked={config.selection} onChange={selection => void configure({ selection })} />
          <Text muted size="xs">按住 Ctrl 在聊天区拖选，松开鼠标即可朗读。</Text>
          <Select label="播放时收到新回复" value={config.arrival} options={ARRIVALS}
            onChange={arrival => void configure({ arrival: arrival as State['config']['arrival'] })} />
        </Stack>
      </Collapsible>
    </Stack>
  )
}
