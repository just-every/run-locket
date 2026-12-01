import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { child, freshCopy, freePort, setupBrowser, startDev, stopDev, redact } from './runtime.mjs'

const workspace = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const evidence = resolve(process.env.LOCKET_BROWSER_OUTPUT || join(tmpdir(), 'locket-browser-evidence'))
const screenshots = resolve(process.env.LOCKET_SCREENSHOTS || join(evidence, 'screenshots'))
if ([evidence, screenshots].some(path => path === workspace || path.startsWith(workspace + '/'))) throw new Error('Browser evidence must be outside the product checkout.')
await mkdir(evidence, { recursive: true })
await mkdir(screenshots, { recursive: true })
const parent = await mkdtemp(join(process.env.LOCKET_WORK_DIR || tmpdir(), 'locket-browser-'))
const root = join(parent, 'installation')
let runtime, failure, prepared = false, stopped = true
try {
  await freshCopy(workspace, root)
  prepared = true
  const port = await freePort()
  const clickwrapKey = await setupBrowser(root, port)
  runtime = await startDev(root, port)
  const tests = child(join(workspace, 'node_modules/.bin/playwright'), [
    'test', '--config', join(workspace, 'tests/browser/playwright.config.ts'), '--workers=1', ...process.argv.slice(2),
  ], workspace, {
    LOCKET_BASE_URL: runtime.origin,
    LOCKET_OPEN: runtime.entry,
    LOCKET_NOTICE_LIVE: '1',
    CLICKWRAP_SIGNING_KEY: clickwrapKey,
    LOCKET_SCREENSHOTS: screenshots,
    LOCKET_BROWSER_OUTPUT: evidence,
  })
  const code = await tests.done
  console.log(redact(tests.output()))
  if (code !== 0) throw new Error(`Browser tests exited with status ${code}.`)
  console.log(`Real setup/dev and desktop/mobile UI journeys passed. Screenshots: ${screenshots}`)
} catch (error) { failure = error } finally {
  try { if (prepared) await stopDev(root, runtime) } catch (error) { stopped = false; failure ||= error }
  if (stopped) await rm(parent, { recursive: true, force: true })
  else console.error(`Owned installation retained for stop recovery: ${root}`)
}
if (failure) { console.error(redact(failure.message)); process.exitCode = 1 }
