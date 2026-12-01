import {queuedEntrypoint} from '@runeditrun/rer/queued-entry';
const queued=await queuedEntrypoint(import.meta.url,'verify:runtime');if(queued!==null)process.exit(queued);
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkReleaseHistory } from '../scripts/release-history.mjs'
import { checkQuestionnaire } from '../scripts/security-questionnaire.mjs'
import { escapeHtml } from '../src/modules/operator-auth/http.mjs'

function verifyReleaseHistory() {
  const day = 86_400_000
  const published = Date.parse('2026-10-01T00:00:00Z')
  const release = { tag_name: 'v0.1.0', published_at: new Date(published).toISOString() }
  const current = { releases: [release], advisories: [], fixes: [], now: published + 31 * day }
  assert.deepEqual(checkReleaseHistory(current), [])
  assert.ok(checkReleaseHistory({ ...current, now: published + 31 * day + 1 }).length)
  assert.ok(checkReleaseHistory({ ...current, releases: [] }).length)
  const advisory = { ghsa_id: 'synthetic-locket-1', state: 'published', vulnerabilities: [{ first_patched_version: { identifier: '0.1.0' } }] }
  const fix = { ghsa: advisory.ghsa_id, fixedRelease: release.tag_name, mergedAt: new Date(published - 7 * day).toISOString() }
  const proof = { ...current, advisories: [advisory], fixes: [fix] }
  assert.deepEqual(checkReleaseHistory(proof), [])
  assert.ok(checkReleaseHistory({ ...proof, fixes: [] }).length)
  assert.ok(checkReleaseHistory({ ...proof, fixes: [{ ...fix, mergedAt: new Date(published - 7 * day - 1).toISOString() }] }).length)
  const next = { tag_name: 'v0.2.0', published_at: new Date(published + 32 * day).toISOString() }
  assert.ok(checkReleaseHistory({ ...current, releases: [release, next], now: published + 32 * day }).length)
}

const deploy = JSON.parse(await readFile(new URL('../deploy.json', import.meta.url)))
const questionnaire = JSON.parse(await readFile(new URL('../security/questionnaire.json', import.meta.url)))
verifyReleaseHistory()
assert.deepEqual(checkQuestionnaire(deploy, questionnaire), [])
const uncovered = { ...deploy, secrets: [...deploy.secrets, { binding: 'SYNTHETIC_NEW_CONNECTOR' }] }
assert.ok(checkQuestionnaire(uncovered, questionnaire).length)
assert.ok(checkQuestionnaire(deploy, { ...questionnaire, answers: { ...questionnaire.answers, backup: '' } }).length)
console.log('OPS-001 passed: release cadence, timely security fixes and questionnaire coverage')

const socket = createServer()
await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve))
const port = socket.address().port
await new Promise(resolve => socket.close(resolve))
// The installed homepage reads the claim state from D1: run the emitted Worker
// on its own migrated store, never the checkout's local data.
const persist = await mkdtemp(join(tmpdir(), 'locket-runtime-'))
let worker
try {
  execFileSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'd1', 'migrations', 'apply', 'contracts-locket', '--local', '--persist-to', persist, '--config', 'dist/server/wrangler.json'], { stdio: 'inherit', env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } })
  worker = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--inspector-port', '0', '--local', '--persist-to', persist, '--ip', '127.0.0.1', '--config', 'dist/server/wrangler.json', '--port', String(port)], { stdio: ['ignore', 'pipe', 'pipe'] })
  let output = ''
  worker.stdout.on('data', chunk => { output += chunk })
  worker.stderr.on('data', chunk => { output += chunk })
  const origin = `http://127.0.0.1:${port}`
  let ready = false
  for (let attempt = 0; attempt < 120; attempt++) {
    if (worker.exitCode !== null) throw new Error(output)
    try { ready = (await fetch(`${origin}/health`)).ok } catch {}
    if (ready) break
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  assert.ok(ready, output)
  const health = await (await fetch(`${origin}/health`)).json()
  assert.equal(health.status, 'ok')
  assert.equal(health.ok, true)
  assert.deepEqual(Object.keys(health.deployment ?? {}).sort(), ['fingerprint', 'sourceSha', 'versionId'])
  const document = await fetch(origin)
  assert.equal(document.status, 200)
  const branding = JSON.parse(await readFile(new URL('../src/branding.json', import.meta.url)))
  const brandName = escapeHtml(branding.name)
  assert.ok((await document.text()).includes(`data-rer-name>${brandName}</span>`))
  const missing = await fetch(`${origin}/missing`)
  assert.equal(missing.status, 404)
  assert.ok((await missing.text()).replaceAll('&#x27;', '&#39;').includes(`<title>${brandName}</title>`))
  for (const path of ['/health/extra', '/api', '/api/missing']) {
    assert.equal((await fetch(`${origin}${path}`)).status, 404, path)
  }
  console.log('HTTP-001 passed against emitted local Worker: health, the installed homepage, HTTP and document 404s')
} finally {
  if (worker) {
    worker.kill('SIGTERM')
    await new Promise(resolve => worker.exitCode !== null ? resolve() : worker.once('exit', resolve))
  }
  await rm(persist, { recursive: true, force: true })
  // wrangler dev keeps its scratch (.wrangler/tmp) beside the config it runs, which here is the emitted Worker; the artifact producer refuses that folder in dist/server, so leave the build output as rer build wrote it.
  await rm('dist/server/.wrangler', { recursive: true, force: true })
}
