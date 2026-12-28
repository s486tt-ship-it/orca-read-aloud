import {
  atom, Badge, Box, Button, Collapsible, env, Grid, Heading, IconButton, Input, plugin, RadioGroup, read, Row, Select,
  Separator, set, Slider, Spinner, Stack, Switch, Text, Textarea, type PanelContext
} from 'orca'
import { initial, type Control, type Match, type State } from './protocol'
import { ARRIVALS, MODES, RATES, TRACKING_COLORS } from './settings'
import { interfaceLanguages, languageLabel, languages, resolveLanguage, speechOptions, voiceLabel } from './languages'
import { interfaceLocale, translator } from './messages'
import { VOLUME_MAX, VOLUME_MIN, VOLUME_STEP } from './volume.mjs'

const state = atom<State>(initial)
const draft = atom('draft', '')
const previousDraft = atom('')
const largeEditor = atom(false)
const pasteStatus = atom<'粘贴中…' | '剪贴板为空' | '无法读取剪贴板，请手动粘贴' | ''>('')
const notice = atom('')
const expanded = atom(false)
const navigation = atom(false)
type Section = 'voice' | 'advanced'
const openSection = atom<Section | null>(null)
let previousVolume = 0
let editRevision = 0

function accept(value: State) {
  if (value.revision < read(state).revision) return
  if (value.config.volume) previousVolume = value.config.volume
  if (value.jobId !== read(state).jobId) {
    resetSearch()
    set(paragraph, '')
  }
  if (!value.playback && read(state).playback) {
    set(expanded, false)
    set(navigation, false)
  }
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
function edit(value: string, undoable = false) {
  editRevision++
  set(previousDraft, undoable ? read(draft) : '')
  set(draft, value)
  set(pasteStatus, '')
}
async function paste() {
  if (read(pasteStatus) === '粘贴中…') return
  const ticket = ++editRevision
  set(pasteStatus, '粘贴中…')
  try {
    const { text } = await plugin.request('speech.clipboard')
    if (ticket !== editRevision) return
    if (!text.trim()) set(pasteStatus, '剪贴板为空')
    else if (text === read(draft)) set(pasteStatus, '')
    else edit(text, true)
  } catch {
    if (ticket === editRevision) set(pasteStatus, '无法读取剪贴板，请手动粘贴')
  }
}
function clock(seconds: number) {
  const whole = Math.max(0, Math.round(seconds))
  return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0')
}

function statusTone(status: string, busy: boolean, paused: boolean) {
  if (paused || status === '朗读暂时中断，正在重试' || status === '在线异常，已切换本地语音') return 'warning'
  if (['朗读失败', '播放已中断', '缺少对应的 Windows 语音', '朗读助手启动失败'].includes(status)) return 'danger'
  if (status === '朗读完成') return 'success'
  return busy ? 'accent' : 'neutral'
}

export function setup(ctx: PanelContext): void {
  previousVolume = 0
  set(state, initial)
  ctx.subscriptions.push(plugin.on('speech.changed', accept))
  void send(plugin.request('speech.get', { locale: env.locale }))
}

const keyword = atom('')
const paragraph = atom('')
const match = atom<Match | null>(null)
const searchHint = atom('')
let searchRevision = 0
function resetSearch(value = '') {
  searchRevision++
  set(keyword, value)
  set(match, null)
  set(searchHint, '')
}
function JumpControls({ jobId, count, t }: { jobId: number; count: number; t: ReturnType<typeof translator> }) {
  const result = read(match)
  const hint = read(searchHint)
  const limits = '1–' + count
  async function find(value: string, hit = 0) {
    const token = ++searchRevision
    const query = value.trim()
    if (!query) {
      set(match, null)
      return set(searchHint, '请输入关键词')
    }
    try {
      const found = await plugin.request('speech.find', { jobId, query, hit })
      if (token !== searchRevision || read(state).jobId !== jobId) return
      set(match, found)
      set(searchHint, found ? '' : '未找到匹配')
    } catch {
      if (token === searchRevision) set(searchHint, '朗读服务暂时不可用')
    }
  }
  function jump(segment: number, offset = 0) {
    searchRevision++
    set(searchHint, '')
    return send(plugin.request('speech.jump', { jobId, segment, offset }))
  }
  function goTo(value: string) {
    const number = Number(value.trim())
    if (!/^\d+$/.test(value.trim()) || number < 1 || number > count) {
      searchRevision++
      return set(searchHint, '请输入段号')
    }
    void jump(number)
  }
  return (
    <Stack gap="xs">
      <Grid columns={2} gap="xs">
        <Input type="search" label={t('关键词')} labelHidden placeholder={t('关键词')} value={read(keyword)}
          maxLength={220} onChange={resetSearch} onSubmit={value => void find(value)} />
        <Button size="sm" variant="outline" icon="search" onPress={() => void find(read(keyword))}>{t('查找')}</Button>
      </Grid>
      {result && <Stack gap="xs">
        <Text size="xs">{result.preview}</Text>
        <Row gap="xs" justify="between" wrap>
          <Text size="xs">{result.hit + 1} / {result.total} · {t('段号')} {result.segment}</Text>
          <Button size="xs" variant="ghost" disabled={!result.hit}
            onPress={() => void find(read(keyword), result.hit - 1)}>{t('上一处')}</Button>
          <Button size="xs" variant="ghost" disabled={result.hit + 1 >= result.total}
            onPress={() => void find(read(keyword), result.hit + 1)}>{t('下一处')}</Button>
          <Button size="sm" variant="outline" onPress={() => void jump(result.segment, result.offset)}>{t('跳到这里')}</Button>
        </Row>
      </Stack>}
      <Grid columns={2} gap="xs">
        <Input label={t('段号')} labelHidden placeholder={t('段号') + ' ' + limits} value={read(paragraph)}
          onChange={value => { set(paragraph, value); set(searchHint, '') }} onSubmit={goTo} />
        <Button size="sm" variant="outline" onPress={() => goTo(read(paragraph))}>{t('跳转')}</Button>
      </Grid>
      {hint && <Text tone="warning" size="xs">{t(hint)}{hint === '请输入段号' ? ' ' + limits : ''}</Text>}
    </Stack>
  )
}

function Transport({ jobId, playback, fetching, playing, canLocate, location, config, orcaLocale }: State) {
  const locale = orcaLocale || env.locale || 'zh-CN'
  const t = translator(config.uiLanguage, locale)
  if (!playing && !fetching) return (
    <Row gap="xs" justify="between" align="center" wrap>
      <Button variant="solid" tone="accent" icon="play" tooltip="Ctrl+Alt+R" onPress={() => void send(plugin.request('speech.start', { source: 'latest' }))}>{t('朗读上一条回复')}</Button>
      <Text size="xs" muted>Ctrl+Alt+R</Text>
    </Row>
  )
  const stop = <Button variant="outline" icon="stop" tooltip={t('停止当前朗读并清空队列') + ' · Ctrl+Alt+R'}
    onPress={() => void send(plugin.request('speech.stop'))}>{t('停止')}</Button>
  if (!playback) return <Row justify="between" wrap><Spinner label={t(fetching ? '正在获取回复' : '正在准备语音')} />{stop}</Row>
  const ui = interfaceLocale(config.uiLanguage, locale)
  const { voice, language } = speechOptions(config, locale)
  const showMore = read(expanded)
  const showNavigation = read(navigation)
  const { elapsed, duration, index, count, paused, engine } = playback
  const position = duration ? Math.min(100, Math.round(elapsed / duration * 1000) / 10) : 0
  return (
    <Stack gap="xs">
      <Row justify="between" wrap>
        <Text weight="semibold">{engine === 'edge' ? voiceLabel(voice, ui).split(' · ')[0] + ' · Edge' : 'Windows · ' + languageLabel(language, ui)}</Text>
        <Text size="xs" muted>{index + 1} / {count}</Text>
      </Row>
      {playback.interruption === 'voice' && <Text tone="warning" size="xs">{t('缺少对应的 Windows 语音')} · {t('进度已保留')}</Text>}
      {engine === 'local' && !playback.interruption && config.provider === 'edge' && !config.offlineOnly &&
        <Button size="sm" variant="outline" icon="refresh" onPress={() => void control('retryOnline')}>{t('重试在线语音')}</Button>}
      <Row justify="between" gap="xs">
        <Text size="sm" truncate={!showMore}>{playback.preview}</Text>
        <IconButton label={t(showMore ? '收起当前段' : '展开当前段')} icon={showMore ? 'collapse' : 'expand'}
          variant="ghost" size="xs" onPress={() => set(expanded, !showMore)} />
      </Row>
      <Box paddingY="xs">
        <Slider label={t('播放进度')} labelHidden showValue={false} value={position} min={0} max={100} step={0.1}
          onChange={value => { if (value !== position) void control('seek', value) }} />
      </Box>
      <Row justify="between">
        <Text muted size="xs">{clock(elapsed)} · {Math.floor(position)}%</Text>
        <Text muted size="xs">{t('约剩')} {clock(duration - elapsed)}</Text>
      </Row>
      <Row gap="sm" justify="center" align="center" wrap>
        <Button variant="solid" tone="accent" tooltip="Ctrl+Alt+P" icon={paused ? 'play' : 'pause'} onPress={() => void control(paused ? 'resume' : 'pause')}>{t(paused ? '继续' : '暂停')}</Button>
        {stop}
        <IconButton label={t('更多播放控制')} tooltip={t('更多播放控制')} icon={showNavigation ? 'collapse' : 'more'}
          variant="ghost" onPress={() => set(navigation, !showNavigation)} />
      </Row>
      {canLocate && config.tracking && <Button size="sm" variant="outline" tone="accent" icon="search"
        onPress={() => void control('reveal')}>{t('回到朗读位置')}</Button>}
      {canLocate && location && <Text size="xs" tone={location === 'missing' ? 'warning' : undefined}>
        {t({ manual: '手动浏览', locating: '定位中…', located: '已回到原文', missing: '找不到原文' }[location])}
      </Text>}
      {showNavigation && <Stack gap="xs">
        <Grid columns={2} gap="xs">
          <Button variant="ghost" size="sm" disabled={!index} onPress={() => void control('previous')}>{t('上一段')}</Button>
          <Button variant="ghost" size="sm" disabled={index + 1 >= count} onPress={() => void control('next')}>{t('下一段')}</Button>
        </Grid>
        <Row gap="xs" justify="between" wrap>
          <Button variant="ghost" size="sm" onPress={() => void control('skip', -10)}>−10 {t('秒')}</Button>
          <IconButton label={t('从头播放')} size="sm" icon="refresh" variant="ghost" onPress={() => void control('restart')} />
          <Button variant="ghost" size="sm" onPress={() => void control('skip', 10)}>+10 {t('秒')}</Button>
        </Row>
        {jobId !== undefined && <JumpControls jobId={jobId} count={count} t={t} />}
      </Stack>}
    </Stack>
  )
}

function CustomText({ t, busy }: { t: ReturnType<typeof translator>; busy: boolean }) {
  const text = read(draft)
  const previous = read(previousDraft)
  const large = read(largeEditor)
  const status = read(pasteStatus)
  const pasting = status === '粘贴中…'
  return (
    <Box border radius="lg" background="card" padding="md" gap="sm">
      <Row gap="xs" justify="between" wrap>
        <Row gap="sm" wrap>
          <Heading level={2}>{t('自定义文字')}</Heading>
          {text && <Text size="xs" muted>{text.length} {t('字')}</Text>}
        </Row>
        <Row gap="xs">
          <Button variant="ghost" size="xs" disabled={!text} onPress={() => edit('', true)}>{t('清空')}</Button>
          <IconButton label={t(large ? '还原输入框' : '放大输入框')} icon={large ? 'collapse' : 'expand'}
            variant="ghost" size="xs" onPress={() => set(largeEditor, !large)} />
        </Row>
      </Row>
      <Textarea label={t('朗读文字')} labelHidden value={text} rows={large ? 8 : 3}
        placeholder={t('输入或粘贴文字，长文自动分段')} onChange={value => edit(value)} />
      <Row gap="sm" wrap>
        <Box grow align="stretch">
          <Button variant="solid" tone="accent" icon="play" disabled={busy || pasting || !text.trim()}
            onPress={() => void speak(text)}>{t('朗读文字')}</Button>
        </Box>
        <Box grow align="stretch">
          <Button variant="outline" disabled={pasting} tooltip={text ? t('粘贴将覆盖当前文字') : undefined}
            onPress={() => void paste()}>{t(pasting ? '粘贴中…' : '一键粘贴')}</Button>
        </Box>
      </Row>
      {status && !pasting && <Text size="xs" tone="warning">{t(status)}</Text>}
      {previous && <Row justify="between" gap="xs" wrap>
        <Text size="xs" muted>{t(text ? '已替换文字' : '已清空文字')}</Text>
        <Button size="xs" variant="outline" onPress={() => edit(previous)}>{t('撤销')}</Button>
      </Row>}
    </Box>
  )
}

export default function Panel() {
  const current = read(state)
  const locale = current.orcaLocale || env.locale || 'zh-CN'
  const t = translator(current.config.uiLanguage, locale)
  const ui = interfaceLocale(current.config.uiLanguage, locale)
  const { language, voice, voices } = speechOptions(current.config, locale)
  const section = read(openSection)
  function disclosure(id: Section) {
    return { open: section === id, onChange: (open: boolean) => set(openSection, open ? id : null) }
  }
  function languagePicker(field: 'language' | 'uiLanguage') {
    const label = t(field === 'language' ? '朗读语言' : '界面语言')
    const choices = field === 'language' ? languages : interfaceLanguages
    const options = [{ value: 'auto', label: t('跟随 Orca') },
      ...choices.map(item => ({ value: item.value, label: languageLabel(item, ui) }))]
    return (
      <Stack gap="xs">
        <Row justify="between" wrap gap="xs">
          <Text weight="medium">{label}</Text>
          {config[field] === 'auto' && <Text muted size="xs">{languageLabel(resolveLanguage(locale, choices), ui)}</Text>}
        </Row>
        <Select label={label} labelHidden value={config[field]} options={options}
          onChange={value => void configure({ [field]: value })} />
      </Stack>
    )
  }
  function modePicker() {
    const modes = MODES.map(({ value, label }) => {
      const [name, description] = t(label).split(' · ')
      return { value, name, description }
    })
    return (
      <Stack gap="xs">
        <Select label={t('朗读模式')} value={config.mode} options={modes.map(({ value, name }) => ({ value, label: name }))}
          onChange={mode => void configure({ mode: mode as State['config']['mode'] })} />
        <Text size="xs" muted>{modes.find(item => item.value === config.mode)?.description}</Text>
      </Stack>
    )
  }
  const rateLabel = (rate: number) => rate ? (rate > 0 ? '+' : '') + rate + '%' : t('正常')
  const { playing, fetching, message, connection, config, playback, queued, settingsError, suspended, offlinePending, offlineError } = current
  const hint = read(notice)
  const busy = playing || fetching
  const local = config.offlineOnly || config.provider === 'local'
  const voiceSummary = busy || section === 'voice' ? undefined
    : [languageLabel(language, ui), local ? 'Windows' : voiceLabel(voice, ui).split(' · ')[0], rateLabel(config.rate)].join(' · ')
  const selectedMode = MODES.find(item => item.value === config.mode)
  const advancedSummary = [config.tracking ? t('朗读追踪') : undefined,
    selectedMode ? t(selectedMode.label).split(' · ')[0] : undefined].filter(Boolean).join(' · ')
  const connectionWarning = ['正在重新连接聊天窗口', '聊天窗口暂时不可用'].includes(connection)
  const paused = playback?.paused
  let status = message
  if (playback?.interruption) status = '播放中断，请点继续'
  else if (paused && message !== '播放中断，请点继续') status = '已暂停'
  else if (message === '切换项目，朗读已暂停') status = '进度已保留'
  else if (playback && (message === 'Edge 在线语音' || message === 'Windows 本地语音')) status = '正在朗读'
  const muted = config.volume === 0
  const restore = previousVolume || current.resumeVolume
  return (
    <Stack gap="sm">
      <Row justify="between" wrap>
        <Heading>{t('朗读')}</Heading>
        <Badge tone={statusTone(status, busy, !!paused)}>{t(status)}</Badge>
      </Row>
      {connection !== '已连接当前聊天' && <Text size="xs" {...(connectionWarning ? { tone: 'warning' as const } : { muted: true })}>{t(connection)}</Text>}
      {suspended > 0 && <Row justify="between" wrap gap="xs">
        <Text size="xs" tone="warning">{suspended} {t('个工作区已暂停 · 切回可续播')}</Text>
        <Button size="xs" variant="ghost" tooltip={t('停止当前与后台全部朗读')} onPress={() => void control('stopAll')}>{t('全部停止')}</Button>
      </Row>}
      {paused && message === '已返回项目，朗读保持暂停' && <Text size="xs" muted>{t('已保留手动暂停的位置，点继续播放。')}</Text>}
      {hint && !(offlineError && hint === '无法保存设置，请重试') && <Text tone="warning" size="sm">{t(hint)}</Text>}
      <Box border radius="lg" background="card" padding="md" gap="sm">
        <Transport {...current} />
        {queued > 0 && <Row justify="between" gap="xs" wrap>
          <Badge tone="accent">{t('待播')} {queued}</Badge>
          <Row gap="xs" wrap>
            <Button size="xs" variant="outline" icon="next" onPress={() => void control('nextReply')}>{t('下一条回复')}</Button>
            <Button size="xs" variant="ghost" onPress={() => void control('clearQueue')}>{t('清空队列')}</Button>
          </Row>
        </Row>}
        <Separator />
        <Stack gap="sm">
          <Row justify="between" wrap>
            <Text size="sm" weight="medium" tone={muted ? 'warning' : 'neutral'}>{t('音量')} {config.volume}%</Text>
            <Row gap="xs">
              <Button size="xs" variant="ghost" tooltip={muted ? t('恢复声音') + ' ' + restore + '%' : t('静音')}
                onPress={() => void configure({ volume: muted ? restore : 0 })}>{t(muted ? '恢复声音' : '静音')}</Button>
              {config.volume !== 100 && <IconButton size="xs" label={t('重置音量为 100%')} icon="refresh" variant="ghost"
                onPress={() => void configure({ volume: 100 })} />}
            </Row>
          </Row>
          <Slider label={t('音量（%）')} labelHidden showValue={false} min={VOLUME_MIN} max={VOLUME_MAX} step={VOLUME_STEP} value={config.volume}
            onChange={volume => { if (volume !== config.volume) void configure({ volume }) }} />
          {config.volume > 100 && <Text muted size="xs">{t('放大音量可能产生失真。')}</Text>}
        </Stack>
      </Box>
      <CustomText t={t} busy={busy} />
      <Stack gap="sm">
        <Switch label={t('朗读回复')} checked={config.autoRead} disabled={settingsError} onChange={autoRead => void configure({ autoRead })} />
        <Switch label={t('朗读追踪')} checked={config.tracking} disabled={settingsError}
          onChange={tracking => void configure({ tracking })} />
        <Switch label={t('仅允许离线朗读')} checked={config.offlineOnly} disabled={offlinePending || (settingsError && config.offlineOnly)}
          onChange={offlineOnly => void configure({ offlineOnly })} />
        {offlineError ? <Row justify="between" wrap>
          <Text size="xs" tone="warning">{t('保存失败，本次仍仅在本机朗读。')}</Text>
          <Button size="xs" variant="outline" disabled={offlinePending} onPress={() => void configure({ offlineOnly: true })}>{t('重试保存')}</Button>
        </Row> : <Text size="xs" tone={local ? 'success' : 'neutral'}>{t(local ? '仅在本机合成语音' : '在线朗读会将文字发送到微软语音服务')}</Text>}
        {settingsError && <Text tone="warning" size="sm">{t('设置读取失败，正在重试。')} {t(local ? 'Windows 本地' : 'Edge 在线')}</Text>}
        {message === '缺少对应的 Windows 语音' && <Text size="xs" tone="warning">{t('需要安装对应的 Windows 语音')} · {languageLabel(language, ui)}</Text>}
        {!local && current.voiceStorageError && <Text size="xs" tone="warning">{t('音色仅在本次运行中记忆。')}</Text>}
        {current.syncError && <Text size="xs" tone="warning">{t('同步失败，请检查清单后重新开启。')}</Text>}
      </Stack>
      <Separator />
      <Collapsible title={t('语音设置')} description={voiceSummary} {...disclosure('voice')}>
        {section === 'voice' && <Stack gap="sm">
          {languagePicker('language')}
          <Select label={t('语音合成提供方')} value={local ? 'local' : 'edge'} disabled={config.offlineOnly || settingsError}
            options={[{ value: 'edge', label: t('Edge 在线') }, { value: 'local', label: t('Windows 本地') }]}
            onChange={value => void configure({ provider: value === 'local' ? 'local' : 'edge' })} />
          {local && message !== '缺少对应的 Windows 语音' && <Text size="xs" muted>{t('需要安装对应的 Windows 语音')} · {languageLabel(language, ui)}</Text>}
          {!local && <Select label={t('Edge 语音')} value={voice.value}
            options={voices.map(item => ({ value: item.value, label: voiceLabel(item, ui) }))}
            onChange={voice => void configure({ voice })} />}
          <Select label={t('语速')} value={String(config.rate)} options={RATES.map(rate => ({ value: String(rate), label: rateLabel(rate) }))}
            onChange={value => void configure({ rate: Number(value) })} />
          <Button variant="outline" size="sm" icon="play" disabled={busy} onPress={() => void speak(language.preview)}>{t('试听音色')}</Button>
        </Stack>}
      </Collapsible>
      <Collapsible title={t('高级设置')} description={advancedSummary} {...disclosure('advanced')}>
        {section === 'advanced' && <Stack gap="sm">
          {config.tracking && <Stack gap="xs">
            <Select label={t('框选颜色')} value={config.trackingColor} disabled={settingsError}
              options={TRACKING_COLORS.map(({ value, label, swatch }) => ({ value, label: swatch + ' ' + t(label) }))}
              onChange={trackingColor => void configure({ trackingColor })} />
            <Switch label={t('选框填充')} checked={config.trackingFill} disabled={settingsError}
              onChange={trackingFill => void configure({ trackingFill })} />
            <Text muted size="xs">{t('在对话中框出当前句，必要时自动滚动。')}</Text>
            <Separator />
          </Stack>}
          {modePicker()}
          <RadioGroup label={t('播放时收到新回复')} value={config.arrival}
            options={ARRIVALS.map(({ value, label }) => ({ value, label: t(label) }))}
            onChange={arrival => void configure({ arrival: arrival as State['config']['arrival'] })} />
          <Stack gap="xs">
            <Switch label={t('Ctrl 选中朗读')} checked={config.selection} onChange={selection => void configure({ selection })} />
            <Text muted size="xs">{t('按住 Ctrl 在聊天区拖选，松开鼠标即可朗读。')}</Text>
          </Stack>
          <Separator />
          {languagePicker('uiLanguage')}
          {current.syncSettings !== undefined && <Stack gap="xs">
            <Switch label={t('插件设置页跟随 Orca 语言')} checked={current.syncSettings}
              onChange={enabled => void send(plugin.request('speech.syncSettings', { enabled }), '无法保存设置，请重试')} />
            {!current.syncError && <Text size="xs" muted>{t('开发版会在朗读空闲时更新 orca-plugin.json 并重载插件。')}</Text>}
          </Stack>}
        </Stack>}
      </Collapsible>
    </Stack>
  )
}
