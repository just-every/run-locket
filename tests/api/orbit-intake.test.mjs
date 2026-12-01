import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { installation } from './harness.mjs'
import { approvedWordFixture } from './word-template-fixture.mjs'
import { unzipStored } from './repository-bulk-fixture.mjs'

const origin = 'https://orbit.example.test'
const endpoint = '/api/locket/orbit/deals'

test('INTAKE-004 reviews a scoped Orbit deal, generates its priced order form and refuses a changed deal', async t => {
  let deal = {
    id: 'opp_northwind', title: 'Northwind expansion', value_cents: 142600,
    expected_close_at: '2026-12-18T00:00:00.000Z', products: ['Support', 'Training', 'Migration'],
  }
  const credential = randomUUID()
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
    type: 'order_form', parentId: parent.id, party: { name: 'Northwind', kind: 'customer' }, restricted: true,
    orbitDeal: { id: preview.id, proof }, templateVersionId: template.versionId, fields: template.fields,
    lineItems: template.lineItems.map((line, i) => ({ ...line, description: preview.products[i] })),
  }
  await h.owner.command('request.create', order, { error: 'ORBIT_STALE' })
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

  deal = { ...deal, products: ['Support', 'Migration'], value_cents: 102550 }
  await seller.command('request.create', { ...order, party: { name: 'Must not create', kind: 'customer' } }, { error: 'ORBIT_STALE' })
  const after = await h.owner.state()
  assert.equal(after.agreements.length, 2)
  assert.equal(after.orbitDealSources.length, 1)
  assert.equal(after.versions.length, 1)
  assert.ok(!after.parties.some(p => p.name === 'Must not create'))

  const archive = await (await h.owner.request('/api/locket/export')).json()
  assert.deepEqual(archive.records.lk_orbit_deal_sources, state.orbitDealSources)
  const archived = JSON.stringify(archive)
  assert.ok(!archived.includes(proof) && !archived.includes(credential))
})
