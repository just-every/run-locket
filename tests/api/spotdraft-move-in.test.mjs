import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { file } from './files.mjs'
import { installation } from './harness.mjs'

const filename = 'repository-report.csv'
const link = 'https://app.spotdraft.com/contracts/v2/640101'
const bytes = await readFile(new URL(`../fixtures/spotdraft-report/${filename}`, import.meta.url))
const payload = { kit: 'spotdraft-report', label: 'SpotDraft repository', dateFormat: 'mdy', manifest: file(filename, bytes) }
const dryRun = (client, overrides = {}) => client.command('import.preview', { ...payload, ...overrides })
const findBatch = async (client, id) => (await client.state()).imports.find(batch => batch.id === id)
const apply = (client, batch, options) => client.command('import.apply', { batchId: batch.id, version: batch.version, fingerprint: batch.fingerprint }, options)

test('SpotDraft report imports restricted agreements and retains the exact CSV through undo', async t => {
  const h = await installation()
  t.after(() => h.close())
  const viewer = await h.invite('reader@example.test', 'viewer')
  await viewer.command('import.preview', payload, { error: 'FORBIDDEN' })

  const dry = await dryRun(h.owner)
  const batch = await findBatch(h.owner, dry.batchId)
  const preview = JSON.parse(batch.preview)
  assert.deepEqual(dry.counts, { rows: 17, import: 12, duplicate: 1, missing: 4 })
  assert.deepEqual(preview.retainedColumns, ['Department'])
  assert.equal(preview.rows[0].yourSignatory, 'Alice Chen')
  assert.equal(preview.rows[0].counterpartySignatory, 'Léa Müller')
  assert.equal(preview.rows[12].sourceId, link)
  assert.match(preview.rows[13].notes.join(' '), /Effective Date.*calendar date/)
  assert.match(preview.rows[14].notes.join(' '), /Counterparty Name/)
  assert.match(preview.rows[15].notes.join(' '), /Contract Link/)
  assert.match(preview.rows[16].notes.join(' '), /currency/)
  assert.equal((await h.owner.state()).agreements.length, 0)

  const stale = await dryRun(h.owner, { label: 'Another preview of the same report' })
  await apply(viewer, batch, { error: 'FORBIDDEN' })
  await apply(h.owner, { ...batch, fingerprint: 'unreviewed' }, { error: 'FINGERPRINT' })
  assert.equal((await apply(h.owner, batch)).status, 'applied')
  const state = await h.owner.state()
  assert.equal(state.agreements.length, 12)
  assert.ok(state.agreements.every(a => a.status === 'imported' && a.restricted === 1 && a.value_cents === null && a.start_date === null))
  const hosting = state.agreements.find(a => a.title === 'Managed hosting, "EU Primary"')
  assert.equal(hosting.type, 'supplier')
  assert.equal(state.parties.find(p => p.id === hosting.party_id).name, 'Élan Infrastructure GmbH')
  assert.equal(state.agreements.find(a => a.title === 'Order form 4, renewals').party_id, hosting.party_id)
  assert.equal(state.agreements.find(a => a.title === 'Partner NDA — São Paulo').type, 'nda')
  assert.equal(state.agreements.find(a => a.title === 'Design partnership').type, 'other')
  assert.ok(state.agreements.some(a => a.title === 'Research collaboration\nPhase II'))
  const metadata = JSON.parse(state.versions.find(v => v.id === hosting.current_version_id).fields).spotdraft
  assert.equal(metadata.sourceId, link)
  assert.equal(metadata.sourceStatus, 'Executed')
  assert.deepEqual(state.terms.filter(term => term.agreement_id === hosting.id).map(term => {
    const citation = JSON.parse(term.citation)
    assert.equal(citation.sourceId, link)
    assert.equal(citation.row, 2)
    return [term.key, term.value, term.status]
  }).sort(), [
    ['effective_date', '2025-03-14', 'proposed'], ['end_date', '2027-03-13', 'proposed'],
    ['import:currency', 'EUR', 'proposed'], ['import:value', '48200.50', 'proposed'],
  ])
  assert.equal(state.renewals.length, 0)
  assert.equal(state.executions.length, 0)
  assert.equal(state.artifacts.length, 0)
  const endDate = state.terms.find(term => term.agreement_id === hosting.id && term.key === 'end_date')
  await h.owner.command('term.decide', { agreementId: hosting.id, termId: endDate.id, decision: 'confirm' }, { error: 'IMPORT_EVIDENCE' })
  const value = state.terms.find(term => term.key === 'import:value' && term.value === '125000')
  await h.owner.command('import.value.confirm', { agreementId: value.agreement_id, termId: value.id, citation: { quote: '125000 USD', page: 1 } }, { error: 'IMPORT_EVIDENCE' })
  const search = async client => (await (await client.request('/api/locket/search?q=640101')).json()).results
  assert.equal((await search(h.owner)).length, 1)
  assert.equal((await search(viewer)).length, 0)
  assert.equal((await viewer.state()).imports.length, 0)
  assert.equal((await viewer.state()).agreements.length, 0)

  await apply(h.owner, await findBatch(h.owner, stale.batchId), { error: 'STALE' })
  const repeat = await dryRun(h.owner)
  assert.deepEqual(repeat.counts, { rows: 17, import: 0, duplicate: 13, missing: 4 })
  await apply(h.owner, await findBatch(h.owner, repeat.batchId))
  assert.equal((await h.owner.state()).agreements.length, 12)

  const applied = await findBatch(h.owner, batch.id)
  const undo = await h.owner.command('import.undo', { batchId: batch.id, version: applied.version, reason: 'Correct the selected report range' })
  assert.equal(undo.status, 'undone')
  assert.equal((await h.owner.state()).agreements.length, 0)
  const archive = await (await h.owner.request('/api/locket/export')).json()
  const original = archive.importJournal.find(job => job.batchId === batch.id).originals.find(item => item.kind === 'artifact')
  assert.equal(original.sha256, createHash('sha256').update(bytes).digest('hex'))
  assert.deepEqual(Buffer.from(original.original.base64, 'base64'), bytes)
  assert.equal((await dryRun(h.owner)).counts.import, 12)
})

test('SpotDraft source identities and journals are isolated by installation', async t => {
  const first = await installation()
  t.after(() => first.close())
  const second = await installation({ bindings: { OWNER_EMAIL: 'another-company@example.test' } })
  t.after(() => second.close())
  const original = await dryRun(first.owner)
  const foreignBatch = await findBatch(first.owner, original.batchId)
  await apply(first.owner, foreignBatch)
  await apply(second.owner, foreignBatch, { error: 'NOT_FOUND' })
  assert.equal((await second.owner.state()).imports.length, 0)
  assert.equal((await second.owner.state()).agreements.length, 0)
  const ownBytes = Buffer.from(bytes.toString('utf8').replace('Managed hosting, ""EU Primary""', 'Second company hosting'))
  const local = await dryRun(second.owner, { manifest: file(filename, ownBytes) })
  assert.equal(local.counts.import, 12)
  await apply(second.owner, await findBatch(second.owner, local.batchId))
  assert.ok((await second.owner.state()).agreements.some(a => a.title === 'Second company hosting'))
  assert.ok(!(await first.owner.state()).agreements.some(a => a.title === 'Second company hosting'))
})

test('SpotDraft rejects incompatible CSV headers and uses the chosen slash-date order', async t => {
  const h = await installation()
  t.after(() => h.close())
  const header = 'Contract Link,Contract Name,Counterparty Name,Expiration Date'
  const dated = `${link},NDA,Élan Infrastructure GmbH,4/5/2027`
  const report = data => ({ ...payload, manifest: file(filename, Buffer.from(data)), dateFormat: 'dmy' })
  await h.owner.command('import.preview', report('Contract Name,Counterparty Name\nNDA,Example'), { error: 'MANIFEST_COLUMNS' })
  await h.owner.command('import.preview', report(`${header},contract name\n${dated},Duplicate header`), { error: 'CSV' })
  const dry = await h.owner.command('import.preview', report(`\uFEFF${header}\r\n${dated}\r\n`))
  const batch = await findBatch(h.owner, dry.batchId)
  assert.deepEqual(JSON.parse(batch.preview).rows[0].terms, [{ key: 'end_date', value: '2027-05-04', column: 'Expiration Date' }])
})
