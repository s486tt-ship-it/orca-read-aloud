// Optional UI Automation integration test. No Orca window, screenshots or real chat data.
import { execFileSync } from 'node:child_process'
import { copyFile, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('./', import.meta.url))
const sdk = process.env.READALOUD_WEBVIEW2 || join(process.env.ProgramFiles, 'PowerToys')
const framework = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319')
const { ReplyButtons: target } = JSON.parse(await readFile(join(source, 'targets.json'), 'utf8'))
const root = await mkdtemp(join(tmpdir(), 'read-aloud-chat-'))
try {
  const core = 'Microsoft.Web.WebView2.Core.dll'
  for (const file of [core, 'WebView2Loader.dll']) await copyFile(join(sdk, file), join(root, file))
  const options = { cwd: root, stdio: 'inherit', windowsHide: true, timeout: 30000 }
  execFileSync(join(framework, 'csc.exe'), [
    '/nologo', '/codepage:65001', '/platform:anycpu', '/main:ChatFixture', '/out:CheckChat.exe',
    '/reference:' + core, ...target.references.map(file => '/reference:' + join(framework, file)),
    ...target.sources.map(file => join(source, file)), join(source, 'CheckChat.cs')
  ], options)
  execFileSync(join(root, 'CheckChat.exe'), [], options)
  execFileSync(join(root, 'CheckChat.exe'), ['--long'], options)
  execFileSync(join(root, 'CheckChat.exe'), ['--follow'], options)
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 })
}
