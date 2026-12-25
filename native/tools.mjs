import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('./', import.meta.url))
let ready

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
  const hash = createHash('sha256').update(recipe).update(flags.join(' '))
  for (const target of Object.values(targets)) {
    for (const name of target.sources) hash.update(readFileSync(join(source, name)))
  }
  const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  const output = join(local, 'OrcaReadAloud', 'native', hash.digest('hex').slice(0, 24))
  mkdirSync(output, { recursive: true })
  for (const [name, target] of Object.entries(targets)) {
    const destination = join(output, name + '.exe')
    if (existsSync(destination)) continue
    const staging = mkdtempSync(join(output, 'build-'))
    try {
      const binary = join(staging, name + '.exe')
      const args = [
        ...flags, '/out:' + binary,
        ...target.references.map(file => '/reference:' + join(framework, file)),
        ...target.sources.map(file => join(source, file))
      ]
      execFileSync(compiler, args, { cwd: staging, windowsHide: true, timeout: 15000 })
      // A concurrent worker may already have published a complete binary.
      try {
        renameSync(binary, destination)
      } catch (error) {
        if (!existsSync(destination)) throw error
      }
    } finally {
      rmSync(staging, { recursive: true, force: true, maxRetries: 3 })
    }
  }
  ready = { helper: join(output, 'ReplyButtons.exe'), player: join(output, 'AudioGain.exe') }
  return ready
}
