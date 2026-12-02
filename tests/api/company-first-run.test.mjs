import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import test from 'node:test'
import { policy, schemaIdentity } from '@runeditrun/rer/modules/portability/catalogue'
import archivePolicy from '../../scripts/installer/archive-policy.mjs'
import { installation } from './harness.mjs'

const entryPoint = 'tests/api/company-first-run.worker.ts'
const changed = { headers: { 'x-test-company': 'changed' } }
const none = { headers: { 'x-test-company': 'none' } }

test('company first run opens the claimed workspace, leaves agreements private, and records each write once', async t => {
  const app = await installation({ entryPoint })
  t.after(() => app.close())
  const { db, owner } = app
  assert.equal(await db.prepare('SELECT 1 FROM oa_first_run').first(), null)
  const roots = await Promise.all(Array.from({ length: 4 }, () => app.request('/')))
  for (const root of roots) {
    assert.equal(root.status, 200)
    const html = await root.text()
    assert.match(html, /Harborlight &#60;Facilities&#62; maintains commercial buildings/)
    assert.match(html, /mailto:agreements%2Brequests@harborlight.example\?subject=Agreement%20request/)
    assert.match(html, /href="\/signin\?returnTo=%2Fapp"/)
    assert.doesNotMatch(html, /owner@example.test|Private offer notes|Preventive maintenance/)
  }
  assert.equal((await app.request('/api/locket/state')).status, 401)
  assert.equal((await app.request('/', { method: 'POST', body: {} })).status, 405)
  assert.equal(await (await app.request('/', { method: 'HEAD' })).text(), '')
  assert.equal((await owner.request('/setup')).headers.get('location'), '/app')
  assert.match(await (await owner.request('/')).text(), /href="\/app"/)

  const state = await owner.state()
  assert.equal(state.settings.timezone, 'America/Los_Angeles')
  assert.equal(state.agreements.length, 0)
  assert.equal(state.templates.length, 0)
  assert.equal(state.customFields.length, 1)
  const [field] = state.customFields
  assert.deepEqual(JSON.parse(field.options), ['Preventive maintenance', 'Emergency callouts'])
  assert.deepEqual(JSON.parse(field.agreement_types), ['customer'])
  assert.deepEqual(JSON.parse(field.required_stages), [])

  const trail = (await (await owner.request('/api/locket/audit?action=installation.first_run')).json()).rows
  assert.equal(trail.length, 3)
  assert.ok(trail.every(row => row.actor_name === 'Locket installer' && row.actor_role === 'system'))

  await owner.command('installation.settings', { timezone: 'America/Chicago', rollNoticeDeadlines: true, version: 1 })
  await owner.command('field.save', { id: field.id, version: 1, name: 'Our offerings', kind: 'pick_list',
    agreementTypes: ['customer'], requiredStages: [], editRoles: ['requester', 'owner'], options: ['Owner choice'] })
  const response = await owner.request('/api/locket/state', changed)
  assert.equal(response.status, 200)
  const updated = await response.json()
  assert.equal(updated.settings.timezone, 'America/Chicago')
  assert.equal(updated.settings.rollNoticeDeadlines, true)
  assert.equal(updated.customFields.length, 1)
  assert.equal(updated.customFields[0].name, 'Our offerings')
  assert.deepEqual(JSON.parse(updated.customFields[0].options), ['Owner choice'])
  assert.equal((await (await owner.request('/api/locket/audit?action=installation.first_run')).json()).rows.length, 3)
})

test('company setup preserves pre-existing customer metadata and stays out of a demo', async t => {
  const app = await installation({ entryPoint })
  const demo = await installation({ entryPoint, bindings: { RER_DEMO: '1' } })
  t.after(() => Promise.all([app.close(), demo.close()]))
  const { owner } = app
  const existing = { name: 'Department', kind: 'text', agreementTypes: ['customer'], requiredStages: [], editRoles: ['owner'], options: [] }
  assert.equal((await owner.request('/api/locket/commands', {
    ...none, method: 'POST', body: { type: 'field.save', commandId: crypto.randomUUID(), payload: existing },
  })).status, 200)
  assert.deepEqual((await owner.state()).customFields.map(field => field.name), ['Department'])
  assert.equal((await demo.request('/')).status, 404)
  assert.equal(await demo.db.prepare('SELECT 1 FROM oa_first_run').first(), null)
  assert.equal((await demo.owner.state()).customFields.length, 0)
})

test('company setup leaves the archive schema compatible with a fresh restore target', async t => {
  const app = await installation({ entryPoint })
  t.after(() => app.close())
  const config = policy(archivePolicy)
  const cleanSchema = await schemaIdentity(app.db, config)
  assert.equal((await app.request('/')).status, 200)
  assert.equal((await app.owner.state()).customFields.length, 1)
  assert.equal(await schemaIdentity(app.db, config), cleanSchema)
})

test('company setup uses the current native owner after an ownership change', async t => {
  const app = await installation({ entryPoint })
  t.after(() => app.close())
  const { db } = app
  const next = crypto.randomUUID()
  await db.batch([
    db.prepare("INSERT INTO oa_operators (id,email,display_name,role,status,created_at) VALUES (?,?,'New owner','owner','active',?)")
      .bind(next, 'next-owner@example.test', Date.now()),
    db.prepare("UPDATE oa_operators SET status='inactive' WHERE id=(SELECT claim_id FROM oa_bootstrap WHERE singleton=1)"),
  ])
  assert.equal((await app.request('/')).status, 200)
  assert.deepEqual(await db.prepare('SELECT completed_by FROM oa_first_run').first(), { completed_by: next })
  assert.equal((await db.prepare("SELECT timezone FROM lk_installation_settings WHERE id='installation'").first()).timezone, 'America/Los_Angeles')
})

test('the keyless local hand-off does not disclose whether the workspace has other people', async t => {
  const app = await installation({
    entryPoint, bindings: { AUTH_LOCAL: 'true', RER_DEV_KEY: randomBytes(32).toString('base64url') },
  })
  t.after(() => app.close())
  const before = await app.request('/__dev/key')
  assert.equal(before.status, 200)
  await app.db.prepare("INSERT INTO oa_operators (id,email,display_name,role,status,created_at) VALUES (?,?,'Staff','member','active',?)")
    .bind(crypto.randomUUID(), 'staff@example.test', Date.now()).run()
  const after = await app.request('/__dev/key')
  assert.equal(after.status, 200)
  assert.equal(await after.text() === await before.text(), true, 'Anonymous HTML must not vary with staff membership')
})
