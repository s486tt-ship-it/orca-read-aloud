import { createHash } from 'node:crypto'

// 每个工作区按对话起点分组。消息位置来自提问和回答工具栏，正文只用来核对版本。
// 不持久化工作区路径、时间、UIA 编号、正文或音频。
export const storageKey = 'replyHistory.v1'
const digest = text => createHash('sha256').update(text).digest('hex').slice(0, 24)
const valid = value => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value)
const limit = 48
// 与原生端一致。保留行内空白和换行，代码缩进或段落变化也要重新核对。
export const versionOf = text => digest(text.replace(/\uFFFC/g, '').replace(/\r\n?/g, '\n').trim())
export const same = (a, b) => !!a && !!b && a.page === b.page && a.id === b.id && a.version === b.version

export async function openHistory(storage, warn) {
  try {
    return history(storage, await storage.get(storageKey), warn)
  } catch {
    warn()
    return history() // 读取失败不覆盖旧记录
  }
}

export function history(storage = undefined, saved = [], warn = () => {}) {
  const pages = new Map()
  for (const value of Array.isArray(saved) ? saved.slice(-16) : []) {
    if (!valid(value?.page) || !valid(value.space) || !valid(value.root) || !Array.isArray(value.rows) ||
        !valid(value.tail)) continue
    const rows = new Map()
    for (const row of value.rows.slice(-limit)) {
      if (Array.isArray(row) && valid(row[0]) && valid(row[1]) && ['base', 'pending', 'done', 'held'].includes(row[2]))
        rows.set(row[0], { version: row[1], state: row[2] })
    }
    // 空的生成中帧只能给本次扫描作起点，重启后不能据此认定整页历史都是新消息。
    if (rows.has(value.tail)) pages.set(value.page, { space: value.space, root: value.root, tail: value.tail, rows })
  }
  // 合并同一轮扫描的变化，只允许一次写入在途。停用时等待最后一次写入。
  let writing, dirty = false
  function save() {
    if (!storage) return
    dirty = true
    if (writing) return
    writing = Promise.resolve().then(async () => {
      while (dirty) {
        dirty = false
        const data = Array.from(pages, ([page, { space, root, tail, rows }]) => ({
          page, space, root, tail, rows: Array.from(rows, ([id, row]) => [id, row.version, row.state])
        }))
        try { await storage.set(storageKey, data) } catch { warn() }
      }
      writing = undefined
    })
  }
  function entry(ref) {
    if (!ref) return
    const row = pages.get(ref.page)?.rows.get(ref.id)
    return row?.version === ref.version ? row : undefined
  }
  function pageFor(space, root, items) {
    // 分叉聊天可共享首条提问。优先匹配列表中最靠后的已知末行，否则给新分支另建基线。
    const branches = [...pages].filter(([, prior]) => prior.root === root)
    if (branches.length) {
      for (let i = items.length - 1; i >= 0; i--) {
        const match = branches.find(([, prior]) => prior.tail === items[i].id)
        if (match) return match[0]
      }
      const empty = branches.find(([, prior]) => !prior.tail)
      if (empty) return empty[0]
      let branch = digest(root + (items.at(-1)?.id ?? ''))
      // 多个分支可能依次从同一前缀建立，分支的末行随后会前移。
      while (pages.has(branch)) branch = digest(branch)
      return branch
    }
    // 虚拟列表移除开头时，只接受同工作区内唯一的连续两条上下文吻合。
    if (items.length > 1) {
      const matches = [...pages].filter(([, prior]) => {
        if (prior.space !== space || !items.some(item => item.id === prior.tail)) return false
        const old = [...prior.rows.keys()]
        return items.some((item, i) => {
          if (!i) return false
          const j = old.indexOf(item.id)
          const before = items[i - 1]
          return j > 1 && old[j - 1] === before.id && prior.rows.get(item.id).version === item.version &&
            prior.rows.get(before.id).version === before.version
        })
      })
      if (matches.length === 1) return matches[0][0]
    }
    return root
  }
  function observe(workspace, origin, items, enabled, busy) {
    const space = digest(workspace)
    const root = digest(space + origin)
    const page = pageFor(space, root, items)
    const previous = pages.get(page)
    // 空的静止帧也可能只是虚拟列表尚未挂载，不能用它把全页历史变成新增。
    if (!items.length && !busy) return { page: previous ? page : root, rows: [] }
    if (items[0]?.version === '-') return
    const record = previous ?? { space, root, tail: '', rows: new Map() }
    pages.delete(page)
    pages.set(page, record)
    if (pages.size > 16) pages.delete(pages.keys().next().value)
    let changed = !previous
    const pivot = record.tail ? items.findIndex(row => row.id === record.tail) : -1
    const anchored = !!previous && (!record.tail || pivot >= 0)
    const refs = []
    for (const [index, item] of items.entries()) {
      const row = record.rows.get(item.id)
      if (item.version === '-') break // 前条尚未取到文字，不能先越过它
      const ref = { ...item, page }
      refs.push(ref)
      if (row?.version === item.version) {
        if (!enabled && row.state === 'pending') {
          row.state = 'held'
          changed = true
        }
        continue
      }
      if (!row && record.tail && (!anchored || index <= pivot)) continue
      const fresh = enabled && (row ? row.state !== 'base' : anchored && index > pivot)
      record.rows.set(item.id, { version: item.version, state: fresh ? 'pending' : 'base' })
      changed = true
    }
    if ((!previous || anchored) && refs.length && record.tail !== refs.at(-1).id && refs.length > pivot) {
      record.tail = refs.at(-1).id
      changed = true
    }
    while (record.rows.size > limit) record.rows.delete(record.rows.keys().next().value)
    if (changed) save()
    return { page, rows: refs }
  }
  return {
    observe,
    pending: ref => entry(ref)?.state === 'pending',
    finish(ref, complete) {
      const row = entry(ref)
      if (!row || row.state === 'done') return
      row.state = complete ? 'done' : 'held'
      save()
    },
    flush: () => writing
  }
}

// 每次只在管道中保留一个按行请求。新尾条不能取消仍属当前会话的上一条。
export function inbox(book, workspace, layout, send, deliver) {
  let rows = [], page = '', ticket = 0, request, frame = 0
  const stable = new Map(), delivered = new Set()
  function reset() {
    rows = []
    page = ''
    request = undefined
    delivered.clear()
    stable.clear()
  }
  function scan(chat, status, catalog, enabled, epoch) {
    const [generation, origin, raw] = catalog.split(':')
    if (generation !== String(epoch) || !valid(origin) || raw === undefined || !workspace()) return reset()
    const items = raw ? raw.split(',').map(part => {
      const [key, id, version] = part.split('.')
      return { key, id, version }
    }) : []
    if (items.length > limit || items.some(r => !/^[\w-]+$/.test(r.key) || !valid(r.id) ||
        (!valid(r.version) && r.version !== '-')) || new Set(items.map(r => r.id)).size !== items.length) return reset()
    const next = book.observe(workspace(), origin, items, enabled, status === 'busy')
    if (!next) return reset()
    const scope = chat + ':' + next.page
    if (scope !== page) reset()
    page = scope
    rows = next.rows
    frame++
    const reserved = layout(rows, next.page)
    if (status !== 'idle' || !enabled) {
      request = undefined
      stable.clear()
      return
    }
    const keys = new Set(rows.map(row => row.id + row.version))
    for (const key of stable.keys()) if (!keys.has(key)) stable.delete(key)
    for (const key of delivered) if (!keys.has(key)) delivered.delete(key)
    const pending = rows.filter(row => book.pending(row) && !delivered.has(row.id + row.version) &&
      !reserved.some(active => same(active, row)))
    if (request && (frame - request.frame > 8 ||
        !same(pending[0], request.row) || pending[0].key !== request.row.key)) request = undefined
    for (const row of pending) {
      const key = row.id + row.version
      const current = stable.get(key)
      stable.set(key, { count: (current?.count ?? 0) + 1, batch: current?.batch ?? frame })
    }
    if (request || !pending.length) return
    const row = pending[0]
    const verified = stable.get(row.id + row.version)
    if (verified.count < 3) return
    request = { row, ticket: String(++ticket), frame, batch: verified.batch }
    send('PICK ' + [ticket, epoch, chat, origin, row.key, row.id + '.' + row.version].join(' '))
  }
  return {
    scan, reset,
    receive(id, payload) {
      if (request?.ticket !== id) return
      const { row, batch } = request
      request = undefined
      if (!payload || payload === '-' || !book.pending(row)) return
      const text = Buffer.from(payload, 'base64').toString('utf8')
      if (!text.trim() || versionOf(text) !== row.version) return
      delivered.add(row.id + row.version)
      deliver(row.key, text, true, undefined, { ...row, batch })
    },
    identify(key, text) {
      const row = rows.find(row => row.key === key)
      if (row && versionOf(text) === row.version) return row
    },
    cancel(hold = false) {
      request = undefined
      delivered.clear()
      if (hold) for (const row of rows) if (book.pending(row)) book.finish(row, false)
    }
  }
}
