import { assert, test } from 'orca/testing'
import { clean, segments, volumeOf } from './speech.mjs'

test('clean removes code fences and markdown before speaking', () => {
  const text = clean('# 标题\n\n这是 **重点**，见 [文档](https://example.com)。\n\n```js\nconst x = 1\n```\n- 第一项\n- 第二项')
  assert.equal(text, '标题\n\n这是 重点，见 文档。\n\n \n第一项\n第二项')
})

test('segments split a long reply into speakable chunks of at most 220 characters', () => {
  const parts = segments('第一句话。'.repeat(60) + '最后一句！')
  assert.ok(parts.length > 1)
  assert.ok(parts.every(part => part.length <= 220))
  assert.equal(parts.join('').replace(/\s/g, ''), ('第一句话。'.repeat(60) + '最后一句！'))
  assert.deepEqual(segments('   \n  '), [])
})

test('volume is a 0..200 percentage with 100 as the default', () => {
  assert.equal(volumeOf({ volume: 150 }), 150)
  assert.equal(volumeOf({ volume: 200 }), 200)
  assert.equal(volumeOf({ volume: 250 }), 200)
  assert.equal(volumeOf({ volume: -5 }), 0)
  assert.equal(volumeOf({}), 100)
  assert.equal(volumeOf({ volume: Number.NaN }), 100)
})
