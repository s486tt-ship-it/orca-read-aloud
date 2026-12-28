import { assert, test } from 'orca/testing'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { interfaceLanguages } from './languages.ts'
import { developmentSync, localizeManifest } from './manifest.mjs'
import { translator } from './messages.ts'
import { defaults, TRACKING_COLORS } from './settings.ts'

const manifest = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url), 'utf8'))

test('Orca and the panel share tracking defaults and all six color choices', () => {
  const { settings } = localizeManifest(manifest, 'zh-CN').contributes
  const picker = settings.find(item => item.key === 'trackingColor')
  assert.equal(settings.find(item => item.key === 'tracking').default, true)
  assert.equal(defaults.tracking, true)
  assert.equal(settings.find(item => item.key === 'trackingFill').default, false)
  assert.equal(defaults.trackingFill, false)
  assert.equal(picker.default, defaults.trackingColor)
  assert.deepEqual(picker.enum, TRACKING_COLORS.map(item => item.value))
  assert.deepEqual(picker.enumLabels, TRACKING_COLORS.map(item => item.label))
  assert.equal(new Set(picker.enum).size, 6)
})

test('all 11 settings translations are reversible and preserve commands, permissions and setting values', () => {
  const chinese = localizeManifest(manifest, 'zh')
  for (const { value } of interfaceLanguages) {
    const result = localizeManifest(chinese, value)
    const t = translator('auto', value)
    assert.equal(result.name, t('朗读'))
    assert.deepEqual(result.capabilities, manifest.capabilities)
    assert.deepEqual(result.contributes.keybindings, [
      { command: 'toggle', key: 'Mod+Alt+R' }, { command: 'pauseResume', key: 'Mod+Alt+P' }
    ])
    assert.deepEqual(result.contributes.commands[1], { id: 'pauseResume', title: t('暂停 / 继续朗读') })
    assert.equal(result.contributes.commands[0].title, t('朗读上一条回复') + ' / ' + t('停止'))
    for (const setting of result.contributes.settings) {
      const original = chinese.contributes.settings.find(item => item.key === setting.key)
      assert.equal(setting.title, t(original.title))
      if (original.description) assert.equal(setting.description, t(original.description))
      assert.deepEqual(setting.enum, original.enum)
      assert.equal(setting.default, original.default)
      if (setting.enum) {
        assert.equal(new Set(setting.enumLabels).size, setting.enum.length)
        assert.ok(setting.enumLabels.every(label => label && label.length <= 120))
      }
    }
    if (!value.startsWith('zh') && value !== 'ja-JP') assert.ok(!/\p{Script=Han}/u.test(JSON.stringify(result)))
    assert.deepEqual(localizeManifest(result, 'zh-CN'), chinese)
  }
  const english = localizeManifest(manifest, 'en-GB')
  assert.equal(english.name, 'Read Aloud')
  assert.equal(english.contributes.settings.find(item => item.key === 'language').enumLabels[0], 'Follow Orca')
  assert.equal(localizeManifest(english, 'zh-Hant').name, '朗讀')
})

test('only a development checkout syncs and custom labels are left intact', () => {
  const dir = mkdtempSync(join(tmpdir(), 'read-aloud-labels-'))
  const root = pathToFileURL(dir + '/')
  const path = join(dir, 'orca-plugin.json')
  try {
    const source = localizeManifest(manifest, 'zh')
    source.author = { name: 'A "quoted" name' }
    const original = JSON.stringify(source, null, 4).replaceAll('\n', '\r\n') + '\r\n'
    writeFileSync(path, original)
    assert.equal(developmentSync(root), undefined)
    mkdirSync(join(dir, '.git'))
    assert.equal(developmentSync(root), undefined)
    mkdirSync(join(dir, '.orca', 'types'), { recursive: true })
    writeFileSync(join(dir, '.orca', 'types', 'tsconfig.json'), '{}')
    const sync = developmentSync(root)
    sync('zh-CN')
    assert.equal(readFileSync(path, 'utf8'), original)
    for (const locale of ['en', 'pt', 'ja', 'zh-Hant', 'zh']) {
      sync(locale)
      assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), localizeManifest(source, locale))
    }
    assert.equal(readFileSync(path, 'utf8'), original)
    const edited = original.replace('朗读语言', '用户自定义标题')
    writeFileSync(path, edited)
    assert.throws(() => sync('en'), /Custom manifest labels/)
    assert.equal(readFileSync(path, 'utf8'), edited)
    assert.deepEqual(readdirSync(dir).sort(), ['.git', '.orca', 'orca-plugin.json'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
