import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parse } from './edition-authoring/vendor/yaml/index.mjs'

const maxTests = 200
const readJson = async path => JSON.parse(await readFile(path, 'utf8'))
const nodeJson = (...args) => JSON.parse(execFileSync(process.execPath, args, { encoding: 'utf8' }))
const partitions = nodeJson('.github/scripts/verify.mjs', '--list-api')
const api = await countApiCases(Object.values(partitions).flat())
const browser = countBrowserCases()
const standalone = await countStandaloneJourneys()
const total = api + browser + standalone
console.log(`Test budget: ${total} (${api} API, ${browser} Playwright, ${standalone} standalone)`)

if (!process.argv.includes('--count')) {
  const { cap, count } = await readJson('test-budget.json')
  assert.ok(total <= maxTests, `The suite has ${total} tests and the cap is ${maxTests}`)
  assert.equal(cap, maxTests, 'Record the fleet cap in test-budget.json')
  assert.equal(count, total, 'Record the current total in test-budget.json')
}

async function countApiCases(files) {
  // Evaluate registrations with the CI file selection, without starting a Worker.
  let count = 0
  function test() { count++ }
  function describe(...args) {
    const register = args.at(-1)
    if (typeof register === 'function') register()
  }
  Object.assign(test, { test, it: test, describe, suite: describe, only: test, skip: test, todo: test })
  Object.assign(describe, { only: describe, skip: describe, todo: describe })
  const key = 'locket.test-budget.node-test'
  globalThis[Symbol.for(key)] = test
  const stub = 'data:text/javascript,' + encodeURIComponent(`
    const registration = globalThis[Symbol.for(${JSON.stringify(key)})];
    export const { test, it, describe, suite } = registration;
    export const before = () => {}, after = before, beforeEach = before, afterEach = before;
    export default registration;
  `)
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === 'node:test') return { url: stub, shortCircuit: true }
      return nextResolve(specifier, context)
    },
  })
  try {
    for (const file of files) await import(pathToFileURL(resolve(file)))
    return count
  } finally {
    hook.deregister()
    delete globalThis[Symbol.for(key)]
  }
}

function countBrowserCases() {
  const report = JSON.parse(execFileSync('./node_modules/.bin/playwright', [
    'test', '--config', 'tests/browser/playwright.config.ts', '--list', '--reporter=json',
  ], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }))
  function count(suites) {
    return suites.reduce((total, suite) => total
      + (suite.specs ?? []).reduce((total, spec) => total + spec.tests.length, 0)
      + count(suite.suites ?? []), 0)
  }
  return count(report.suites)
}

async function countStandaloneJourneys() {
  const coreCommands = nodeJson('.github/scripts/verify.mjs', '--list')
  const manifest = await readJson('verification.json')
  const packageJourneys = coreCommands.filter(({ script, phase }) => script.startsWith('test:') && phase !== 'api')
  const packageJson = await readJson('package.json')
  const runs = [
    ...packageJourneys.map(({ script }) => packageJson.scripts[script]),
    ...[...manifest.push, ...manifest.nightly].flatMap(shard => shard.commands),
  ]
  const playwrightLaunchers = new Set([
    'tests/browser/campaign-live.mjs',
    'tests/browser/intake-form-live.mjs',
    'tests/browser/browser-edits-live.mjs',
  ])
  for (const name of ['verify', 'nightly-acceptance']) {
    const workflow = parse(await readFile(`.github/workflows/${name}.yml`, 'utf8'))
    for (const job of Object.values(workflow.jobs)) {
      runs.push(...(job.steps ?? []).map(step => step.run))
      runs.push(...(job.strategy?.matrix?.include ?? []).map(row => row.command))
    }
  }
  const journeys = new Set()
  for (const run of runs.filter(Boolean)) {
    for (const [, path] of run.matchAll(/\bnode\s+(?:\.\/)?(tests\/[\w./-]+\.mjs)(?=[\s"']|$)/g)) {
      if (!playwrightLaunchers.has(path)) journeys.add(path)
    }
  }
  return journeys.size
}
