import {
  atom, Badge, Button, Card, Collapsible, env, Grid, Heading, IconButton, plugin, read, Row, Select,
  set, Slider, Spinner, Stack, Switch, Text, Textarea, type PanelContext
} from 'orca'
import { initial, type Control, type State } from './protocol'
import { ARRIVALS, MODES, RATES, TRACKING_COLORS } from './settings'
import { interfaceLanguages, languageLabel, languages, resolveLanguage, speechOptions, voiceLabel } from './languages'
import { interfaceLocale, translator } from './messages'
import { VOLUME_MAX, VOLUME_MIN, VOLUME_STEP } from './volume.mjs'

const state = atom<State>(initial)
const draft = atom('draft', '')
const notice = atom('')
const expanded = atom(false)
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
  void send(plugin.request('speech.get', { locale: env.locale }))
}

function Transport({ playback, fetching, playing, config, orcaLocale }: State) {
  const locale = orcaLocale || env.locale || 'zh-CN'
  const t = translator(config.uiLanguage, locale)
  const ui = interfaceLocale(config.uiLanguage, locale)
  const { voice, language } = speechOptions(config, locale)
  const showMore = read(expanded)
  if (!playing && !fetching) return (
    <Row gap="sm" justify="center" wrap>
      <Button icon="play" tooltip="Ctrl+Alt+R" onPress={() => void send(plugin.request('speech.start', { source: 'latest' }))}>{t('朗读上一条回复')}</Button>
      <Button variant="outline" size="sm" onPress={() => void speak(language.preview)}>{t('试听音色')}</Button>
    </Row>
  )
  const stop = <Button variant="outline" icon="stop" size="sm" tooltip={t('停止当前朗读并清空队列') + ' · Ctrl+Alt+R'}
    onPress={() => void send(plugin.request('speech.stop'))}>{t('停止')}</Button>
  if (!playback) return <Row justify="between"><Spinner label={t(fetching ? '正在获取回复' : '正在准备语音')} />{stop}</Row>
  const { elapsed, duration, index, count, paused, engine } = playback
  const position = duration ? Math.min(100, Math.round(elapsed / duration * 1000) / 10) : 0
  return (
    <Stack gap="xs">
      <Row justify="between" wrap>
        <Text weight="semibold">{engine === 'edge' ? voiceLabel(voice, ui).split(' · ')[0] + ' · Edge' : 'Windows · ' + languageLabel(language, ui)}</Text>
        <Text size="xs" muted>{index + 1} / {count}</Text>
      </Row>
      <Row justify="between" gap="xs">
        <Text size="sm" truncate={!showMore}>{playback.preview}</Text>
        <IconButton label={t(showMore ? '收起当前段' : '展开当前段')} icon={showMore ? 'collapse' : 'expand'}
          variant="ghost" size="xs" onPress={() => set(expanded, !showMore)} />
      </Row>
      <Slider label={t('播放进度')} labelHidden showValue={false} value={position} min={0} max={100} step={0.1}
        onChange={value => { if (value !== position) void control('seek', value) }} />
      <Row justify="between">
        <Text muted size="xs">{clock(elapsed)} · {Math.floor(position)}%</Text>
        <Text muted size="xs">{t('约剩')} {clock(duration - elapsed)}</Text>
      </Row>
      <Grid columns={3} gap="xs">
        <Button variant="ghost" size="sm" disabled={!index} onPress={() => void control('previous')}>{t('上一段')}</Button>
        <Button icon={paused ? 'play' : 'pause'} onPress={() => void control(paused ? 'resume' : 'pause')}>{t(paused ? '继续' : '暂停')}</Button>
        <Button variant="ghost" size="sm" disabled={index + 1 >= count} onPress={() => void control('next')}>{t('下一段')}</Button>
      </Grid>
      <Row gap="xs" justify="between" wrap>
        <IconButton label={t('从头播放')} size="sm" icon="refresh" variant="ghost" onPress={() => void control('restart')} />
        <Button variant="ghost" size="sm" onPress={() => void control('skip', -10)}>−10 {t('秒')}</Button>
        <Button variant="ghost" size="sm" onPress={() => void control('skip', 10)}>+10 {t('秒')}</Button>
        {stop}
      </Row>
    </Stack>
  )
}

export default function Panel() {
  const current = read(state)
  const locale = current.orcaLocale || env.locale || 'zh-CN'
  const t = translator(current.config.uiLanguage, locale)
  const ui = interfaceLocale(current.config.uiLanguage, locale)
  const { language, voice, voices } = speechOptions(current.config, locale)
  function languageOptions(choices: typeof languages) {
    const follow = { value: 'auto', label: t('跟随 Orca') + ' · ' + languageLabel(resolveLanguage(locale, choices), ui) }
    return [follow, ...choices.map(item => ({ value: item.value, label: languageLabel(item, ui) }))]
  }
  const translateOption = ({ value, label }: { value: string; label: string }) => ({ value, label: t(label) })
  const rates = RATES.map(rate => ({
    value: String(rate), label: rate ? (rate > 0 ? '+' : '') + rate + '%' : t('正常')
  }))
  const { playing, fetching, message, connection, config, playback, queued, settingsError, suspended, offlinePending, offlineError } = current
  const text = read(draft)
  const hint = read(notice)
  const busy = playing || fetching
  const local = config.offlineOnly || config.provider === 'local'
  const paused = playback?.paused
  const status = paused && message !== '播放中断，请点继续'
    ? '已暂停'
    : message === '切换项目，朗读已暂停' ? '进度已保留' : message
  const muted = config.volume === 0
  const restore = previousVolume || current.resumeVolume
  return (
    <Stack gap="sm">
      <Row justify="between" wrap>
        <Heading>{t('朗读')}</Heading>
        <Badge tone={paused ? 'warning' : busy ? 'accent' : 'neutral'}>{t(status)}</Badge>
      </Row>
      {suspended > 0 && <Row justify="between" wrap gap="xs">
        <Text size="xs" tone="warning">{suspended} {t('个工作区已暂停 · 切回可续播')}</Text>
        <Button size="xs" variant="ghost" tooltip={t('停止当前与后台全部朗读')} onPress={() => void control('stopAll')}>{t('全部停止')}</Button>
      </Row>}
      {paused && message === '已返回项目，朗读保持暂停' && <Text size="xs" muted>{t('已保留手动暂停的位置，点继续播放。')}</Text>}
      {hint && !offlineError && <Text tone="warning" size="sm">{t(hint)}</Text>}
      <Card>
        <Stack gap="sm">
          <Transport {...current} />
          {queued > 0 && <Row justify="between" gap="xs" wrap>
            <Text size="sm">{t('待播')} {queued}</Text>
            <Button size="xs" variant="outline" icon="next" onPress={() => void control('nextReply')}>{t('下一条回复')}</Button>
            <Button size="xs" variant="ghost" onPress={() => void control('clearQueue')}>{t('清空队列')}</Button>
          </Row>}
          <Stack gap="xs">
            <Row justify="between" wrap>
              <Text size="sm" weight="medium">{t('音量')} {config.volume}%</Text>
              <Row gap="xs">
                <Button size="xs" variant="ghost" tooltip={muted ? t('恢复声音') + ' ' + restore + '%' : t('静音')}
                  onPress={() => void configure({ volume: muted ? restore : 0 })}>{t(muted ? '恢复声音' : '静音')}</Button>
                <IconButton size="xs" label={t('重置音量为 100%')} icon="refresh" variant="ghost" onPress={() => void configure({ volume: 100 })} />
              </Row>
            </Row>
            <Slider label={t('音量（%）')} labelHidden showValue={false} min={VOLUME_MIN} max={VOLUME_MAX} step={VOLUME_STEP} value={config.volume}
              onChange={volume => { if (volume !== config.volume) void configure({ volume }) }} />
            {config.volume > 100 && <Text muted size="xs">{t('放大音量可能产生失真。')}</Text>}
          </Stack>
        </Stack>
      </Card>
      <Stack gap="xs">
        <Switch label={t('朗读回复')} checked={config.autoRead} disabled={settingsError} onChange={autoRead => void configure({ autoRead })} />
        <Text muted size="xs">{t(connection)} · Ctrl+Alt+R</Text>
        <Switch label={t('朗读追踪')} checked={config.tracking} disabled={settingsError}
          onChange={tracking => void configure({ tracking })} />
        {config.tracking && <Stack gap="xs">
          <Text muted size="xs">{t('在对话中框出当前句，必要时自动滚动。')}</Text>
          <Select label={t('框选颜色')} value={config.trackingColor} disabled={settingsError}
            options={TRACKING_COLORS.map(({ value, label, swatch }) => ({ value, label: swatch + ' ' + t(label) }))}
            onChange={trackingColor => void configure({ trackingColor })} />
        </Stack>}
        <Switch label={t('仅允许离线朗读')} checked={config.offlineOnly} disabled={offlinePending || (settingsError && config.offlineOnly)}
          onChange={offlineOnly => void configure({ offlineOnly })} />
        {offlineError ? <Row justify="between" wrap>
          <Text size="xs" tone="warning">{t('保存失败，本次仍仅在本机朗读。')}</Text>
          <Button size="xs" variant="outline" disabled={offlinePending} onPress={() => void configure({ offlineOnly: true })}>{t('重试保存')}</Button>
        </Row> : <Text size="xs" tone={local ? 'success' : 'neutral'}>{t(local ? '仅在本机合成语音' : '在线朗读会将文字发送到微软语音服务')}</Text>}
        {settingsError && <Text tone="warning" size="sm">{t('设置读取失败，正在重试。')} {t(local ? 'Windows 本地' : 'Edge 在线')}</Text>}
      </Stack>
      <Select label={t('朗读语言')} value={config.language} options={languageOptions(languages)}
        onChange={language => void configure({ language })} />
      {(local || message === '缺少对应的 Windows 语音') && <Text size="xs" muted>{t('需要安装对应的 Windows 语音')} · {languageLabel(language, ui)}</Text>}
      <Grid columns={2} gap="sm">
        <Select label={t('语音合成提供方')} value={local ? 'local' : 'edge'} disabled={config.offlineOnly || settingsError}
          options={[{ value: 'edge', label: t('Edge 在线') }, { value: 'local', label: t('Windows 本地') }]}
          onChange={value => void configure({ provider: value === 'local' ? 'local' : 'edge' })} />
        <Select label={t('语速')} value={String(config.rate)} options={rates}
          onChange={value => void configure({ rate: Number(value) })} />
      </Grid>
      {!local && <Select label={t('Edge 语音')} value={voice.value}
        options={voices.map(item => ({ value: item.value, label: voiceLabel(item, ui) }))}
        onChange={voice => void configure({ voice })} />}
      {!local && current.voiceStorageError && <Text size="xs" tone="warning">{t('音色仅在本次运行中记忆。')}</Text>}
      <Select label={t('朗读模式')} value={config.mode} options={MODES.map(translateOption)} onChange={mode => void configure({ mode: mode as State['config']['mode'] })} />
      <Collapsible title={t('自定义文字')} defaultOpen={!busy}>
        <Stack gap="xs">
          <Textarea label={t('朗读文字')} labelHidden value={text} rows={3} placeholder={t('输入或粘贴文字，长文自动分段')} onChange={edit} />
          <Row gap="xs" wrap>
            <Button icon="play" size="sm" disabled={busy || !text.trim()} onPress={() => void speak(text)}>{t('朗读文字')}</Button>
            <Button icon="copy" variant="outline" size="sm" onPress={() => void paste()}>{t('一键粘贴')}</Button>
            <Button variant="ghost" size="sm" disabled={!text} onPress={() => edit('')}>{t('清空')}</Button>
          </Row>
          {text && <Text size="xs" muted>{text.length} {t('字 · 粘贴将覆盖当前文字')}</Text>}
        </Stack>
      </Collapsible>
      <Collapsible title={t('高级设置')}>
        <Stack gap="sm">
          <Select label={t('界面语言')} value={config.uiLanguage} options={languageOptions(interfaceLanguages)}
            onChange={uiLanguage => void configure({ uiLanguage })} />
          {current.syncSettings !== undefined && <Stack gap="xs">
            <Switch label={t('插件设置页跟随 Orca 语言')} checked={current.syncSettings}
              onChange={enabled => void send(plugin.request('speech.syncSettings', { enabled }), '无法保存设置，请重试')} />
            {current.syncError
              ? <Text size="xs" tone="warning">{t('同步失败，请检查清单后重新开启。')}</Text>
              : <Text size="xs" muted>{t('开发版会在朗读空闲时更新 orca-plugin.json 并重载插件。')}</Text>}
          </Stack>}
          <Switch label={t('Ctrl 选中朗读')} checked={config.selection} onChange={selection => void configure({ selection })} />
          <Text muted size="xs">{t('按住 Ctrl 在聊天区拖选，松开鼠标即可朗读。')}</Text>
          <Select label={t('播放时收到新回复')} value={config.arrival} options={ARRIVALS.map(translateOption)}
            onChange={arrival => void configure({ arrival: arrival as State['config']['arrival'] })} />
        </Stack>
      </Collapsible>
    </Stack>
  )
}
