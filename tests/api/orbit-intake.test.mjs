import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { installation } from './harness.mjs'
import { approvedWordFixture } from './word-template-fixture.mjs'
import { unzipStored } from './repository-bulk-fixture.mjs'
import { erasureConfirmation, erasureRequest, erasureSubject } from './erasure-fixture.mjs'
import { exerciseScenarios } from './scenarios.mjs'

const origin = 'https://orbit.example.test'
const endpoint = '/api/locket/orbit/deals'

test('INTAKE-004 scoped Orbit intake and source custody', t => exerciseScenarios(t, [
  ['INTAKE-004 reviews a scoped Orbit deal, generates its priced order form and refuses a changed deal', reviewAndGenerate],
  ['INTAKE-004 keeps Orbit source products in the native erasure and re-entry flow', eraseAndRefuseReentry],
]))

async function reviewAndGenerate(t) {
  let deal = {
    id: 'opp_northwind', title: 'Northwind expansion', value_cents: 142600,
    expected_close_at: '2026-12-18T00:00:00.000Z', products: ['Support', 'Training', 'Migration'],
  }
  let credential = randomUUID()
  const calls = []
  const h = await installation({
    bindings: { ORBIT_ORIGIN: origin, ORBIT_TOKEN: credential },
    outboundResponse(request) {
      const url = new URL(request.url)
      calls.push(url.pathname)
      assert.equal(url.origin, origin)
      assert.equal(request.method, 'GET')
      assert.ok(request.headers.get('authorization') === `Bearer ${credential}`)
      assert.equal(request.headers.get('cookie'), null)
      if (url.pathname === '/api/rest/v1/deals') {
        assert.equal(url.searchParams.get('fields'), 'title')
        return Response.json({ deals: [{ id: deal.id, title: deal.title }] })
      }
      assert.equal(url.pathname, `/api/rest/v1/deals/${deal.id}`)
      assert.equal(url.searchParams.get('fields'), 'title,value_cents,expected_close_at,products')
      return Response.json({ deal })
    },
  })
  t.after(() => h.close())
  const seller = await h.invite('seller@example.test', 'requester')
  const viewer = await h.invite('viewer@example.test', 'viewer')
  assert.equal((await h.request(endpoint)).status, 401)
  assert.equal((await viewer.request(endpoint)).status, 403)
  assert.deepEqual(calls, [])
  const listing = await seller.request(endpoint)
  assert.equal(listing.status, 200, JSON.stringify({ response: await listing.clone().text(), calls }))
  assert.deepEqual(await listing.json(), { deals: [{ id: deal.id, title: deal.title }] })
  const reviewed = await seller.request(`${endpoint}?id=${deal.id}`)
  assert.equal(reviewed.status, 200, await reviewed.clone().text())
  const { deal: preview, proof } = await reviewed.json()
  assert.deepEqual(preview, { id: deal.id, title: deal.title, value: '1426.00', closeDate: '2026-12-18', products: deal.products })

  const parent = await h.owner.command('request.create', { title: 'Northwind master agreement', type: 'customer', party: { name: 'Northwind', kind: 'customer' } })
  const template = await approvedWordFixture(h, { type: 'order_form', pricing: true })
  const order = {
    title: 'Unreviewed title', value: '1', currency: 'GBP', neededBy: '2026-12-01',
    type: 'order_form', parentId: parent.id, party: { name: 'Northwind', kind: 'customer' }, restricted: true,
    orbitDeal: { id: preview.id, proof }, templateVersionId: template.versionId, fields: template.fields,
    lineItems: template.lineItems.map((line, i) => ({ ...line, description: preview.products[i] })),
  }
  await h.owner.command('request.create', order, { error: 'ORBIT_STALE' })
  const otherSession = await h.signIn('seller@example.test')
  await otherSession.command('request.create', order, { error: 'ORBIT_STALE' })
  const created = await seller.command('request.create', order)
  const state = await seller.state()
  assert.equal(state.orbitIntakeAvailable, true)
  const agreement = state.agreements.find(a => a.id === created.id)
  assert.equal(agreement.status, 'draft')
  assert.equal(agreement.title, preview.title)
  assert.equal(agreement.value_cents, 142600)
  assert.equal(agreement.needed_by, preview.closeDate)
  assert.deepEqual(state.orbitDealSources, [{ agreement_id: created.id, origin, deal_id: preview.id, products: JSON.stringify(preview.products) }])
  assert.deepEqual((await viewer.state()).orbitDealSources, [])
  const version = state.versions.find(v => v.id === created.versionId)
  assert.equal(JSON.parse(version.fields).pricing.totalCents, 142600)
  assert.match(version.text, /Support \(1 x \$125.50\)\n125.50\nTraining \(2 x \$200.25\)\n400.50\nMigration \(3 x \$300.00\)\n900.00\nTotal\n1426.00/)
  const artifact = state.artifacts.find(a => a.version_id === version.id && a.role === 'original')
  const download = await seller.request(`/api/locket/files/${artifact.id}`)
  assert.equal(download.status, 200)
  const document = unzipStored(await download.arrayBuffer()).get('word/document.xml').toString()
  for (const phrase of ['Support', '125.50', 'Training', '400.50', 'Migration', '900.00', '1426.00']) assert.ok(document.includes(phrase), phrase)

  deal = { ...deal, products: ['Support', 'Migration'] }
  await seller.command('request.create', { ...order, party: { name: 'Must not create', kind: 'customer' } }, { error: 'ORBIT_STALE' })
  deal = { ...deal, products: preview.products }
  const previousCredential = credential
  credential = randomUUID()
  await h.setBindings({ ORBIT_TOKEN: credential })
  await seller.command('request.create', order, { error: 'ORBIT_STALE' })
  const after = await h.owner.state()
  assert.equal(after.agreements.length, 2)
  assert.equal(after.orbitDealSources.length, 1)
  assert.equal(after.versions.length, 1)
  assert.ok(!after.parties.some(p => p.name === 'Must not create'))

  const archive = await (await h.owner.request('/api/locket/export')).json()
  assert.deepEqual(archive.records.lk_orbit_deal_sources, state.orbitDealSources)
  const archived = JSON.stringify(archive)
  assert.ok(![proof, credential, previousCredential].some(value => archived.includes(value)))
}

async function eraseAndRefuseReentry(t) {
  const deal = {
    id: 'opp_privacy', title: 'Services renewal', value_cents: null,
    expected_close_at: null, products: ['Support', `Training for ${erasureSubject.email}`],
  }
  const h = await installation({
    bindings: { ORBIT_ORIGIN: origin, ORBIT_TOKEN: randomUUID() },
    outboundResponse: () => Response.json({ deal }),
  })
  t.after(() => h.close())
  const party = await h.owner.command('party.save', { name: 'Cardinal Systems', kind: 'customer', contacts: [erasureSubject] })
  const { proof } = await (await h.owner.request(`${endpoint}?id=${deal.id}`)).json()
  const input = { type: 'customer', partyId: party.id, orbitDeal: { id: deal.id, proof } }
  const draft = await h.owner.command('request.create', input)
  const preview = await h.owner.command('person.erase.preview', erasureRequest())
  assert.ok(preview.patches.some(patch => patch.table === 'lk_orbit_deal_sources' && patch.id === draft.id))
  await h.owner.command('person.erase', erasureConfirmation(preview, erasureSubject.email, [
    { agreementId: draft.id, action: 'retain', reason: 'business_retention' },
  ]))
  await h.owner.command('request.create', input, { error: 'ERASED_CONTACT' })
  const state = await h.owner.state()
  assert.equal(state.agreements.length, 1)
  const [source] = state.orbitDealSources
  assert.equal(source.deal_id, deal.id)
  const [support, training] = JSON.parse(source.products)
  assert.equal(support, 'Support')
  assert.match(training, /^Training for erased-[a-f0-9]{32}@invalid\.example$/)
}
