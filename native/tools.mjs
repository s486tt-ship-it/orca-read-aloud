import { execFile, execFileSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  closeSync, existsSync, fstatSync, futimesSync, lstatSync, mkdirSync, openSync, readFileSync,
  realpathSync, renameSync, writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, parse, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('./', import.meta.url))
let ready, lease, timer
let report = message => console.warn(message)
const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
const id = () => randomBytes(16).toString('hex')
const hash = value => createHash('sha256').update(value).digest('hex')
const files = ['ReplyButtons.exe', 'AudioGain.exe']

// Only committed trial snapshots of this checkout share a rollback pool.
// Other worktrees, installed packages and pre-v2 caches have separate roots.
const plugin = dirname(resolve(source))
const pool = /^trial-[a-f0-9]{7,40}$/.test(basename(plugin)) && basename(dirname(plugin)) === '.orca'
  ? dirname(plugin) : plugin
const owner = hash(realpathSync.native(pool).toLowerCase()).slice(0, 24)

function checked(path, directory) {
  const stat = lstatSync(path)
  if ((directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) ||
      stat.isSymbolicLink() || realpathSync.native(path).toLowerCase() !== path.toLowerCase()) {
    throw new Error('Unsafe Read Aloud storage')
  }
}

function privateDir(...parts) {
  if (!/^[A-Za-z]:[\\/]/.test(local)) throw new Error('Local storage unavailable')
  const root = parse(local).root
  let path = root
  for (const name of [...resolve(local).slice(root.length).split('\\'), 'OrcaReadAloud', ...parts]) {
    path = join(path, name)
    if (!existsSync(path)) {
      try { mkdirSync(path) } catch (error) { if (error.code !== 'EEXIST') throw error }
    }
    checked(path, true)
  }
  return path
}

// Match BY_HANDLE_FILE_INFORMATION.FileIndex and creation FILETIME exactly.
function identity(fd) {
  const info = fstatSync(fd, { bigint: true })
  return info.ino + '-' + (info.birthtimeNs / 100n + 116444736000000000n)
}

export function reserveAudio() {
  const name = id()
  const stem = join(privateDir('audio-v1'), name)
  const path = stem + '.mp3'
  const marker = openSync(stem + '.owner', 'wx+')
  try {
    const fd = openSync(path, 'wx+')
    try {
      const key = identity(fd)
      const proof = identity(marker) + ':' + key
      writeFileSync(marker, ['orca-audio-v1', name, process.pid, key].join(' '))
      return { path, key, release: () => maintenance('--release-audio', name, proof) }
    } finally { closeSync(fd) }
  } finally { closeSync(marker) }
}

function maintenance(action, ...args) {
  return new Promise(resolve => {
    execFile(nativeTools().player, [action, ...args], {
      windowsHide: true, timeout: 15000, env: { ...process.env, LOCALAPPDATA: local }
    }, (error, output) => {
      if (error) {
        const reason = /^WIN32 (\d+)/.exec(output)?.[1] || 'unsafe-or-unavailable'
        report('Read Aloud ' + action + ' deferred (' + reason + ')')
      }
      resolve(output.trim())
    })
  }).catch(() => { report('Read Aloud ' + action + ' unavailable') })
}

export function sweep() { return maintenance('--sweep') }

export function startMaintenance(log) {
  clearInterval(timer)
  report = log
  void sweep()
  timer = setInterval(sweep, 24 * 60 * 60 * 1000)
  timer.unref?.()
}

export function stopMaintenance() {
  clearInterval(timer)
  if (lease != null) {
    const now = new Date()
    try { futimesSync(lease, now, now) } catch { report('Read Aloud cache timestamp unavailable') }
    closeSync(lease)
  }
  lease = ready = undefined
}

function digests(dir) {
  return files.map(name => {
    const path = join(dir, name)
    checked(path, false)
    return hash(readFileSync(path))
  })
}

function adopt(output, key) {
  checked(output, true)
  const path = join(output, 'cache.v1')
  checked(path, false)
  const fd = openSync(path, 'r+')
  try {
    if (fstatSync(fd).size > 512) throw new Error('Unexpected Read Aloud cache marker')
    const stamp = readFileSync(fd, 'ascii')
    const build = stamp.split(' ')[3]
    if (!/^[a-f0-9]{32}$/.test(build) ||
        stamp !== ['orca-native-v1', owner, key, build, ...digests(output)].join(' ')) {
      throw new Error('Unrecognized Read Aloud build')
    }
    const now = new Date()
    futimesSync(fd, now, now)
    lease = fd
    ready = { helper: join(output, files[0]), player: join(output, files[1]) }
  } catch (error) {
    closeSync(fd)
    throw error
  }
}

// Orca distributes source. Keep generated files outside the plugin tree and
// reuse them only for the same C# sources, assembly references and flags.
export function nativeTools() {
  if (ready) return ready
  const framework = join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319')
  const compiler = join(framework, 'csc.exe')
  if (process.platform !== 'win32' || !existsSync(compiler)) {
    throw new Error('Read Aloud requires 64-bit Windows with .NET Framework 4.x (csc.exe).')
  }
  const recipe = readFileSync(join(source, 'targets.json'), 'utf8')
  const targets = JSON.parse(recipe)
  const flags = ['/nologo', '/optimize+', '/codepage:65001', '/target:exe', '/platform:anycpu']
  const digest = createHash('sha256').update(recipe).update(flags.join(' '))
  for (const target of Object.values(targets)) {
    for (const name of target.sources) digest.update(readFileSync(join(source, name)))
  }
  const key = digest.digest('hex').slice(0, 24)
  const root = privateDir('native-v2', owner)
  const output = join(root, key)
  let build
  // A collector may have acquired the exclusive marker just before adoption.
  // Retry briefly, then rebuild only if the entire old directory has gone.
  for (let i = 0; !ready; i++) {
    if (existsSync(output)) {
      try { adopt(output, key) } catch (error) {
        if (!['EBUSY', 'EACCES', 'ENOENT', 'EPERM'].includes(error.code) || i >= 19) throw error
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
      }
      continue
    }
    if (build) throw new Error('Read Aloud build unavailable')
    build = id()
    const staging = join(root, 'build-' + build)
    mkdirSync(staging)
    checked(staging, true)
    for (const [name, target] of Object.entries(targets)) {
      const binary = join(staging, name + '.exe')
      const args = [
        ...flags, '/out:' + binary,
        ...target.references.map(file => '/reference:' + join(framework, file)),
        ...target.sources.map(file => join(source, file))
      ]
      execFileSync(compiler, args, { cwd: staging, windowsHide: true, timeout: 15000 })
    }
    writeFileSync(join(staging, 'cache.v1'),
      ['orca-native-v1', owner, key, build, ...digests(staging)].join(' '), { flag: 'wx' })
    // Publish both binaries atomically. Only the loser can retire its own build.
    try { renameSync(staging, output); build = undefined }
    catch (error) { if (!existsSync(output)) throw error }
  }
  if (build) void maintenance('--discard-build', key, build)
  return ready
}
