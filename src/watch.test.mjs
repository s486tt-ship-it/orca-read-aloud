import { assert, test } from 'orca/testing'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { nativeTools } from '../native/tools.mjs'
import { watch } from './watch.mjs'

function fixture() {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} })
  const sent = [], replies = [], stops = []
  child.stdin.on('data', chunk => sent.push(chunk.toString().trim()))
  const monitor = watch((...args) => replies.push(args), () => {}, id => stops.push(id), true, undefined, () => child)
  return { monitor, sent, replies, stops, emit: line => child.stdout.write(line + '\n') }
}

test('the locally built helper emits every stable scan and the monitor requests one new reply', () => {
  const exe = nativeTools().helper
  const scans = execFileSync(exe, ['--check-protocol'], { windowsHide: true, encoding: 'utf8', timeout: 8000 }).trim().split(/\r?\n/)
  const { monitor, sent, replies, stops, emit } = fixture()
  emit('SCAN sample idle old')
  assert.equal(scans.length, 4)
  assert.ok(scans.every(scan => scan.endsWith(' locale=en')))
  for (const scan of scans) emit(scan)
  emit(scans[3])
  assert.deepEqual(sent.filter(line => line.startsWith('READ')), ['READ new'])
  emit('AUTO new ' + Buffer.from('示例').toString('base64'))
  monitor.setAuto(false)
  for (const scan of scans) emit(scan)
  emit('SCAN other idle old')
  assert.deepEqual(replies, [['new', '示例', true]])
  assert.deepEqual(stops, [])
  assert.equal(sent.filter(line => line.startsWith('READ')).length, 1)
  monitor.close()
})

test('latest requests coalesce, ignore late replies and settle on close', async () => {
  const { monitor, sent, emit } = fixture()
  const first = monitor.latest()
  const second = monitor.latest()
  assert.deepEqual(sent.filter(line => line.startsWith('LATEST')), ['LATEST 1'])
  monitor.cancelLatest()
  assert.deepEqual(await Promise.all([first, second]), [null, null])
  const current = monitor.latest()
  emit('LATEST 1 ' + Buffer.from('过期').toString('base64'))
  emit('LATEST 2 ' + Buffer.from('当前').toString('base64') + ' current-id')
  assert.equal(await current, '当前')
  assert.equal(monitor.latestKey(), 'current-id')
  const pending = monitor.latest()
  monitor.close()
  assert.equal(await pending, null)
})

test('manual choices, chat switches and disabling auto invalidate stale automatic replies', () => {
  const { monitor, emit, sent, replies } = fixture()
  const sample = Buffer.from('示例').toString('base64')
  function finishPage(id) {
    emit('SCAN ' + id + ' busy old')
    for (let i = 0; i < 3; i++) emit('SCAN ' + id + ' idle new')
  }
  finishPage('a')
  emit('SCAN b idle history')
  emit('AUTO new ' + sample)
  finishPage('b')
  monitor.setAuto(false)
  monitor.setAuto(true)
  emit('AUTO new ' + sample)
  finishPage('c')
  emit('MANUAL new ' + sample)
  emit('AUTO new ' + sample)
  monitor.setSelection(true)
  monitor.setSelection(false)
  monitor.setSelection(false)
  assert.deepEqual(sent.filter(line => line.startsWith('SELECT ')), ['SELECT 1', 'SELECT 0'])
  emit('SELECT - ' + sample)
  assert.equal(sent.filter(line => line === 'READ new').length, 3)
  assert.deepEqual(replies, [['new', '示例', false]])
  monitor.close()
})

test('reports project changes without sending a stop command', () => {
  const changes = []
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} })
  const monitor = watch(() => {}, () => {}, () => { throw Error('unexpected stop') }, true, undefined, () => child,
    (previous, current) => changes.push([previous, current]))
  child.stdout.write('SCAN project-a idle reply-a\n')
  child.stdout.write('SCAN project-b idle reply-b\n')
  child.stdout.write('SCAN project-a idle reply-c\n')
  assert.deepEqual(changes, [['project-a', 'project-b'], ['project-b', 'project-a']])
  monitor.close()
})

test('sends the current text range to the native highlighter and clears it', () => {
  const { monitor, sent } = fixture()
  monitor.highlight('reply-1', { start: 4, end: 9 })
  monitor.highlight('reply-1', { start: 4, end: 9 })
  assert.deepEqual(sent.filter(line => line.startsWith('FILL ')), ['FILL 0'])
  assert.ok(sent.indexOf('FILL 0') < sent.indexOf('MARK reply-1 4 9'))
  monitor.highlight()
  monitor.highlight()
  assert.deepEqual(sent.filter(line => line.startsWith('MARK ')), [
    'MARK reply-1 4 9', 'MARK -'
  ])
  monitor.close()
})

test('layout metadata matches the Windows helper and only an active mark can be revisited', () => {
  const { monitor, sent } = fixture()
  const start = sent.length
  monitor.reveal()
  monitor.highlight('key', { start: 4, end: 6 }, '#348BFF', '示例\uFFFC\n🟢')
  monitor.reveal()
  monitor.highlight('key', { start: 4, end: 6 }, '#348BFF', '示例\uFFFC\n🟢')
  monitor.reveal()
  monitor.highlight()
  monitor.reveal()
  assert.deepEqual(sent.slice(start), [
    'MARK key 4 6 #348BFF 2 4 rMjWE2yPuMLuM3nXrYdc1rro8a1cH5XO49uLLMivxwU=', 'REVEAL', 'REVEAL', 'MARK -'
  ])
  monitor.close()
})

test('keeps the native selection anchor separate from the reply id', () => {
  const { monitor, replies, emit } = fixture()
  const sample = Buffer.from('选中的句子').toString('base64')
  emit('SELECT reply-7 ' + sample + ' @selection-1')
  assert.deepEqual(replies, [['reply-7', '选中的句子', false, '@selection-1']])
  monitor.close()
})

test('a reconnect restores manual browsing before replaying the current highlight', async () => {
  const children = [], sent = []
  let connected, timer
  const ready = new Promise((resolve, reject) => {
    connected = resolve
    timer = setTimeout(() => reject(new Error('Missing replayed highlight')), 5000)
  })
  const start = () => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill() {} })
    children.push(child)
    child.stdin.on('data', chunk => {
      const command = chunk.toString().trim()
      sent.push(command)
      if (children.length === 2 && command.startsWith('MARK ')) connected()
    })
    return child
  }
  const monitor = watch(() => {}, () => {}, () => {}, true, undefined, start)
  try {
    monitor.highlight('row', { start: 1, end: 4 }, '', '', {})
    children[0].stdout.write('DETACHED 1\n')
    children[0].emit('close')
    await ready
    assert.deepEqual(sent.slice(-2), ['SESSION 1 1', 'MARK row 1 4'])
  } finally {
    clearTimeout(timer)
    monitor.close()
  }
})
