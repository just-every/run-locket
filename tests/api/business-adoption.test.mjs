import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { policy, schemaIdentity } from '@runeditrun/rer/modules/portability/catalogue'
import archivePolicy from '../../scripts/installer/archive-policy.mjs'
import { installation } from './harness.mjs'
import { file, find, pdf } from './setup.mjs'

const example = new URL('../../examples/kettle-and-crumb/', import.meta.url)
const exampleJson = async name => JSON.parse(await readFile(new URL(name, example), 'utf8'))

test('company setup opens a branded contact page and the bakery example adapts intake and repository views', async t => {
  await proveCompanySetup(t)
  const app = await installation()
  t.after(() => app.close())
  const { owner } = app
  const empty = await owner.state()
  assert.deepEqual(empty.agreements, [])
  assert.deepEqual(empty.customFields, [])
  assert.deepEqual(empty.intakeForms, [])

  const field = await owner.command('field.save', await exampleJson('delivery-route.json'))
  const definition = await exampleJson('wholesale-form.json')
  definition.defaultRoute.ownerId = empty.actor.id
  definition.defaultRoute.reviewerId = empty.actor.id
  const draft = await owner.command('form.save', { definition })
  const preview = await owner.command('form.preview', { ...draft, answers: {} })
  assert.deepEqual(preview.requirements, ['Statement of work or order form', 'Current wholesale price list'])
  const published = await owner.command('form.publish', draft)

  const title = 'Kauri Street Café agreement'
  const request = {
    title,
    type: 'customer',
    party: { name: 'Kauri Street Café', kind: 'customer' },
    timezone: 'Pacific/Auckland',
    file: file('cafe-agreement.pdf', pdf('Kauri Street Cafe wholesale agreement')),
  }
  await owner.command('request.create', request, { error: 'FORM_REQUIRED' })
  request.formVersionId = published.versionId
  await owner.command('request.create', request, { error: 'FIELDS' })
  const route = 'North Shore'
  const agreement = await owner.command('request.create', { ...request, customValues: { [field.id]: route } })
  await owner.command('request.create', { ...request, title: 'Another café agreement', file: undefined, customValues: { [field.id]: 'West Auckland' } })

  const state = await owner.state()
  const requirements = state.requirements.filter(row => row.agreement_id === agreement.id)
  const attach = (label, filename) => owner.command('requirement.attach', {
    agreementId: agreement.id,
    requirementId: requirements.find(row => row.label === label).id,
    file: file(filename, pdf(label)),
  })
  const submit = async options => owner.command('agreement.submit', {
    agreementId: agreement.id,
    version: (await find(owner, agreement.id)).version,
  }, options)
  await attach('Statement of work or order form', 'order-form.pdf')
  const blocked = await submit({ error: 'MISSING_ATTACHMENTS' })
  assert.deepEqual(blocked.error.details.missing, ['Current wholesale price list'])
  await attach('Current wholesale price list', 'price-list.pdf')
  assert.equal((await submit()).status, 'in_review')

  const search = await owner.request(`/api/locket/search?q=${encodeURIComponent(route)}`)
  assert.equal(search.status, 200)
  assert.deepEqual((await search.json()).results.map(row => [row.id, row.match]), [[agreement.id, null]])

  const column = `custom:${field.id}`
  const view = await owner.command('view.save', {
    name: 'North Shore cafés',
    sharedRoles: [],
    definition: {
      query: '',
      columns: ['title', column],
      filters: [{ field: column, operator: 'eq', value: route }],
      sort: { field: 'title', direction: 'asc' },
    },
  })
  const path = `/api/locket/repository?viewId=${encodeURIComponent(view.id)}`
  const list = await owner.request(path)
  assert.equal(list.status, 200)
  assert.deepEqual((await list.json()).rows.map(row => row.values), [{ title, [column]: route }])
  const csv = await owner.request(path + '&format=csv')
  assert.equal(csv.status, 200)
  assert.equal(await csv.text(), `"Agreement","Delivery route"\r\n"${title}","${route}"\r\n`)
})

async function proveCompanySetup(t) {
  const app = await installation({ entryPoint: 'tests/api/company-first-run.worker.ts' })
  t.after(() => app.close())
  const { db, owner } = app
  const archive = policy(archivePolicy)
  const before = await schemaIdentity(db, archive)
  assert.equal(await db.prepare('SELECT 1 FROM oa_first_run').first(), null)
  for (const response of await Promise.all([app.request('/'), app.request('/')])) {
    assert.equal(response.status, 200)
    const html = await response.text()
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
  assert.deepEqual(state.agreements, [])
  assert.deepEqual(state.templates, [])
  assert.equal(state.customFields.length, 1)
  const [field] = state.customFields
  assert.deepEqual(JSON.parse(field.options), ['Preventive maintenance', 'Emergency callouts'])
  assert.deepEqual(JSON.parse(field.agreement_types), ['customer'])
  assert.deepEqual(JSON.parse(field.required_stages), [])
  assert.equal(await schemaIdentity(db, archive), before)

  const audit = async () => (await (await owner.request('/api/locket/audit?action=installation.first_run')).json()).rows
  const trail = await audit()
  assert.equal(trail.length, 3)
  assert.ok(trail.every(row => row.actor_name === 'Locket installer' && row.actor_role === 'system'))

  await owner.command('installation.settings', { timezone: 'America/Chicago', rollNoticeDeadlines: true, version: 1 })
  await owner.command('field.save', { id: field.id, version: 1, name: 'Our offerings', kind: 'pick_list',
    agreementTypes: ['customer'], requiredStages: [], editRoles: ['requester', 'owner'], options: ['Owner choice'] })
  const response = await owner.request('/api/locket/state', { headers: { 'x-test-company': 'revised' } })
  assert.equal(response.status, 200)
  const updated = await response.json()
  assert.equal(updated.settings.timezone, 'America/Chicago')
  assert.equal(updated.settings.rollNoticeDeadlines, true)
  assert.equal(updated.customFields.length, 1)
  assert.equal(updated.customFields[0].name, 'Our offerings')
  assert.deepEqual(JSON.parse(updated.customFields[0].options), ['Owner choice'])
  assert.equal((await audit()).length, 3)
}
