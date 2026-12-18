import { assert, test } from 'orca/testing'
import { decodeClipboard } from './clipboard.mjs'

test('decodeClipboard restores UTF-8 text and handles an empty clipboard', () => {
  const encoded = Buffer.from('第一行\r\n第二行 😀', 'utf8').toString('base64')
  assert.equal(decodeClipboard(encoded + '\r\n'), '第一行\r\n第二行 😀')
  assert.equal(decodeClipboard(''), '')
  assert.equal(decodeClipboard('  \r\n'), '')
})
