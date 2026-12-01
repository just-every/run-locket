import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { file } from './files.mjs'
import { xlsx } from './enterprise-move-fixture.mjs'
import { installation } from './harness.mjs'
import { exerciseScenarios } from './scenarios.mjs'

const fixture = await readFile(new URL('../fixtures/icertis-search-results/Agreements.csv', import.meta.url))
const payload = {
  kit: 'icertis',
  source: 'search-export',
  label: 'Icertis agreements',
  dateFormat: 'mdy',
  manifest: file('Agreements.csv', fixture),
  files: [],
  restricted: false,
}
const getBatch = async (owner, id) => (await owner.state()).imports.find(b => b.id === id)
const search = async (actor, query) => (await (await actor.request('/api/locket/search?q=' + encodeURIComponent(query))).json()).results
const move = async (owner, type, id, args, done) => {
  for (let i = 0; i < 30; i++) {
    const batch = await getBatch(owner, id)
    const result = await owner.command(type, { batchId: id, version: batch.version, ...args })
    if (result.status === done) return
  }
  assert.fail(type + ' did not finish')
}

async function icertisSearchResultsCSV() {
  const company = await installation()
  const otherCompany = await installation({ bindings: { OWNER_EMAIL: 'other-owner@example.test' } })
  try {
    const { owner } = company
    const viewer = await company.invite('viewer@example.test', 'viewer')
    await viewer.command('import.preview', payload, { error: 'FORBIDDEN' })
    const oldDefaults = await owner.command('import.preview', { ...payload, mapping: { 'Business Unit': 'skip' } })
    await owner.command('installation.settings', { version: 0, timezone: 'America/Chicago', rollNoticeDeadlines: false })
    await owner.command('import.apply', { batchId: oldDefaults.batchId, version: 1, fingerprint: oldDefaults.fingerprint }, { error: 'IMPORT_STALE' })
    const elan = await owner.command('party.save', { name: 'Élan Design Studio', kind: 'supplier' })
    const draft = await owner.command('import.preview', payload)
    assert.deepEqual(draft.counts, { rows: 16, import: 12, skip: 0, duplicate: 1, missing: 3, orphanFiles: 0, withoutCertificate: 0 })
    const batch = await getBatch(owner, draft.batchId)
    const review = JSON.parse(batch.preview)
    assert.deepEqual(review.unmapped, ['Business Unit'])
    assert.ok(review.rows[12].notes.some(note => /Repeated source identity/.test(note)))
    assert.ok(review.rows[13].notes.some(note => /Identity, title and counterparty/.test(note)))
    assert.ok(review.rows[14].notes.some(note => /Identity, title and counterparty/.test(note)))
    assert.ok(review.rows[15].notes.some(note => /Invalid effective_date/.test(note)))
    assert.equal((await owner.state()).agreements.length, 0)
    await owner.command('import.apply', { batchId: batch.id, version: batch.version, fingerprint: batch.fingerprint }, { error: 'IMPORT_MAPPING' })
    const mapping = { ...review.mapping, 'Business Unit': 'skip' }
    const reviewed = await owner.command('import.remap', { batchId: batch.id, version: batch.version, mapping })
    const competing = await owner.command('import.preview', { ...payload, mapping })
    await move(owner, 'import.apply', reviewed.batchId, { fingerprint: reviewed.fingerprint }, 'applied')
    await owner.command('import.apply', { batchId: competing.batchId, version: 1, fingerprint: competing.fingerprint }, { error: 'IMPORT_STALE' })

    const state = await owner.state()
    assert.equal(state.agreements.length, 12)
    assert.ok(state.agreements.every(a => a.status === 'imported' && a.restricted === 1 && a.value_cents === null))
    assert.ok(state.agreements.every(a => a.timezone === 'America/Chicago'))
    assert.equal(state.agreements.find(a => a.title === 'Website accessibility audit').party_id, elan.id)
    assert.equal(state.executions.length, 0)
    assert.equal(state.artifacts.length, 0)
    assert.equal(state.renewals.length, 0)
    const hosting = state.agreements.find(a => a.title === 'Cloud hosting, "North America"')
    const amendment = state.agreements.find(a => a.title === 'Cloud hosting amendment')
    assert.equal(state.parties.find(p => p.id === hosting.party_id).name, 'Café Nuage, Inc.')
    assert.equal(amendment.parent_id, hosting.id)
    assert.equal(amendment.relation, 'amends')
    assert.equal(state.agreements.find(a => a.title === 'Retail fixtures order').type, 'order_form')
    const draftAgreement = state.agreements.find(a => a.title === '予備部品 supply agreement')
    assert.equal(JSON.parse(state.versions.find(v => v.agreement_id === draftAgreement.id).fields).enterpriseImport.status, 'Draft')
    const terms = state.terms.filter(t => t.agreement_id === hosting.id)
    assert.ok(terms.every(t => t.status === 'proposed'))
    assert.deepEqual(Object.fromEntries(terms.map(t => [t.key, t.value])), {
      effective_date: '2024-02-29',
      end_date: '2027-02-28',
      'import:value': '125500.50',
      'import:currency': 'USD',
    })
    const citation = { quote: 'This is not evidence from a document.', page: 1 }
    await owner.command('term.decide', { agreementId: hosting.id, termId: terms.find(t => t.key === 'end_date').id, decision: 'confirm', citation }, { error: 'CITATION' })
    await owner.command('import.value.confirm', { agreementId: hosting.id, termId: terms.find(t => t.key === 'import:value').id, citation }, { error: 'CITATION' })

    for (const id of ['ICIMSA000120', '84cced84-3fa8-4b47-b21e-91d535d6a120']) {
      assert.deepEqual((await search(owner, id)).map(a => a.id), [hosting.id])
      assert.deepEqual(await search(viewer, id), [])
      assert.deepEqual(await search(otherCompany.owner, id), [])
    }
    assert.equal((await viewer.state()).imports.length, 0)
    assert.equal((await otherCompany.owner.state()).imports.length, 0)
    await otherCompany.owner.command('import.apply', { batchId: reviewed.batchId, version: 1, fingerprint: reviewed.fingerprint }, { error: 'NOT_FOUND' })
    const otherBatch = await otherCompany.owner.command('import.preview', { ...payload, mapping })
    assert.equal(otherBatch.counts.import, 12)
    await move(otherCompany.owner, 'import.apply', otherBatch.batchId, { fingerprint: otherBatch.fingerprint }, 'applied')
    const [otherHosting] = await search(otherCompany.owner, 'ICIMSA000120')
    assert.ok(otherHosting)
    assert.notEqual(otherHosting.id, hosting.id)

    const repeated = await owner.command('import.preview', { ...payload, mapping })
    assert.equal(repeated.counts.import, 0)
    assert.equal(repeated.counts.duplicate, 13)
    await move(owner, 'import.apply', repeated.batchId, { fingerprint: repeated.fingerprint }, 'applied')
    assert.equal((await owner.state()).agreements.length, 12)

    const original = async () => {
      const archive = await (await owner.request('/api/locket/export')).json()
      return archive.importJournal.find(j => j.batchId === reviewed.batchId).originals.find(o => o.name === 'Agreements.csv')
    }
    assert.deepEqual(Buffer.from((await original()).original.base64, 'base64'), fixture)
    await move(owner, 'import.undo', reviewed.batchId, { reason: 'Unused trial batch' }, 'undone')
    assert.equal((await owner.state()).agreements.length, 0)
    assert.deepEqual((await search(otherCompany.owner, 'ICIMSA000120')).map(a => a.id), [otherHosting.id])
    assert.deepEqual(Buffer.from((await original()).original.base64, 'base64'), fixture)
    assert.equal((await owner.command('import.preview', { ...payload, mapping })).counts.import, 12)
  } finally {
    await Promise.all([company.close(), otherCompany.close()])
  }
}

async function icertisCSVRequiresAn(t) {
  const { owner, close } = await installation()
  t.after(close)
  const { id } = await owner.command('field.save', {
    name: 'Review day', kind: 'date', agreementTypes: ['supplier'], editRoles: ['owner'], requiredStages: [], options: [],
  })
  const sourceRow = { 'Record Id': '123', 'Record Type': 'NDA' }
  for (const [extra, code] of [
    ['<c r="C2" t="inlineStr"><is><t>No heading</t></is></c>', 'MANIFEST_COLUMNS'],
    ['<c r="A2" t="inlineStr"><is><t>Repeated</t></is></c>', 'XLSX'],
    ['<c r="C2" t="s"><v>99</v></c>', 'XLSX'],
  ]) {
    const manifest = file('records.xlsx', xlsx([sourceRow], extra))
    await owner.command('import.preview', { kit: 'icertis', label: 'Incomplete worksheet', manifest, dateFormat: 'iso' }, { error: code })
    await owner.command('import.inspect', { kit: 'ironclad-records', label: 'Incomplete worksheet', manifest }, { error: 'IMPORT_XLSX' })
  }
  await owner.command('import.inspect', {
    kit: 'ironclad-records', label: 'Repeated headings', manifest: file('records.csv', Buffer.from('Record Id,Record Type,record type\n123,NDA,Order')),
  }, { error: 'IRONCLAD_RECORDS' })
  await owner.command('import.inspect', {
    kit: 'ironclad-records', label: 'Overlapping files', manifest: file('records.csv', Buffer.from('Record Id,Record Type\n123,NDA')),
    files: [{ path: 'records.csv', base64: Buffer.from('Other source bytes').toString('base64') }],
  }, { error: 'IMPORT_PATH' })
  const csv = Buffer.from([
    'Agreement Code,Agreement Name,Contract Type,Second Party,Counterparty,Review day,__proto__,Documents',
    'ICI001,Hosting,Supplier,Other entity,Actual vendor,25/11/2026,Source category,Hosting.pdf',
  ].join('\r\n'))
  const initial = await owner.command('import.preview', {
    ...payload, dateFormat: 'dmy', manifest: file('Search.csv', csv),
    mapping: { Counterparty: 'counterparty', 'Review day': `custom:${id}` },
  })
  const batch = await getBatch(owner, initial.batchId)
  const review = JSON.parse(batch.preview)
  assert.deepEqual(review.unmapped, ['Second Party', '__proto__'])
  assert.equal(review.rows[0].counterparty, 'Actual vendor')
  assert.deepEqual(review.rows[0].proposed, [{ key: `custom:${id}`, value: '"2026-11-25"', column: 'Review day' }])
  assert.ok(review.rows[0].notes.some(note => note.includes('Document references are retained')))
  await owner.command('import.apply', { batchId: batch.id, version: batch.version, fingerprint: batch.fingerprint }, { error: 'IMPORT_MAPPING' })

  const ready = await owner.command('import.remap', {
    batchId: batch.id, version: batch.version,
    mapping: { ...review.mapping, 'Second Party': 'skip', ['__proto__']: 'skip' },
  })
  await move(owner, 'import.apply', ready.batchId, { fingerprint: ready.fingerprint }, 'applied')
  const state = await owner.state()
  assert.equal(state.agreements.length, 1)
  assert.equal(state.terms[0].status, 'proposed')
  assert.equal(JSON.parse(state.terms[0].value), '2026-11-25')
}

async function icertisApplyCanResume(t) {
  const { owner, close } = await installation()
  t.after(close)
  const header = 'Agreement Code,Agreement Name,Contract Type,Second Party'
  const rows = Array.from({ length: 100 }, (_, i) => `ICI-LARGE-${i},Supplier agreement ${i},Supplier,Shared vendor`)
  const preview = records => owner.command('import.preview', {
    ...payload, manifest: file('Search.csv', Buffer.from([header, ...records].join('\r\n'))),
  })
  const first = await preview(rows)
  assert.equal(first.counts.import, 100)
  const apply = (review, version, options) => owner.command('import.apply', {
    batchId: review.batchId, version, fingerprint: review.fingerprint,
  }, options)
  const progress = await apply(first, 1)
  assert.equal(progress.status, 'applying')

  const overlap = await preview(rows.slice(-1))
  assert.equal(overlap.counts.import, 1)
  await apply(overlap, 1, { error: 'IMPORT_PROGRESS' })
  await move(owner, 'import.apply', first.batchId, { fingerprint: first.fingerprint }, 'applied')
  assert.equal((await search(owner, 'ICI-LARGE-99')).length, 1)
  await apply(overlap, 1, { error: 'IMPORT_STALE' })
}

test("MOVE-003 reviews, applies, resumes and undoes restricted Icertis CSV imports", t => exerciseScenarios(t, [
  ['Icertis Search Results CSV imports restricted metadata through review, guarded apply and undo', icertisSearchResultsCSV],
  ['Icertis CSV requires an explicit disposition for every column and applies the selected date format to custom fields', icertisCSVRequiresAn],
  ['Icertis apply can resume even when another review includes its remaining rows', icertisApplyCanResume],
]))
