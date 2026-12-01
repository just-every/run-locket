import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { installation } from './harness.mjs'
import { file, find, pdf } from './setup.mjs'

const example = new URL('../../examples/kettle-and-crumb/', import.meta.url)
const exampleJson = async name => JSON.parse(await readFile(new URL(name, example), 'utf8'))

test('the bakery example configures intake, searches by route and exports a matching repository view', async t => {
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
