import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { docx, file, pdf } from './files.mjs'
import { erasureConfirmation, erasureRequest } from './erasure-fixture.mjs'
import { installation } from './harness.mjs'
import { exerciseScenarios } from './scenarios.mjs'

const filename = 'repository-report.csv'
const link = 'https://app.spotdraft.com/contracts/v2/640101'
const bytes = await readFile(new URL(`../fixtures/spotdraft-report/${filename}`, import.meta.url))
const payload = { kit: 'spotdraft-report', label: 'SpotDraft repository', dateFormat: 'mdy', manifest: file(filename, bytes) }
const dryRun = (client, overrides = {}) => client.command('import.preview', { ...payload, ...overrides })
const findBatch = async (client, id) => (await client.state()).imports.find(batch => batch.id === id)
const apply = (client, batch, options) => client.command('import.apply', { batchId: batch.id, version: batch.version, fingerprint: batch.fingerprint }, options)

async function spotDraftReportImportsRestricted(t) {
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
}

async function spotDraftSourceIdentitiesAnd(t) {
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
}

async function spotDraftRejectsIncompatibleCSV(t) {
  const h = await installation()
  t.after(() => h.close())
  const header = 'Contract Link,Contract Name,Counterparty Name,Expiration Date'
  const dated = `${link},NDA,Élan Infrastructure GmbH,4/5/2027`
  const report = data => ({ ...payload, manifest: file(filename, Buffer.from(data)), dateFormat: 'dmy' })
  await h.owner.command('import.preview', report('Contract Name,Counterparty Name\nNDA,Example'), { error: 'MANIFEST_COLUMNS' })
  await h.owner.command('import.preview', report(`${header},contract name\n${dated},Duplicate header`), { error: 'CSV' })
  const dry = await h.owner.command('import.preview', report(`\uFEFF${header},Currency\r\n${dated},EUR\r\n`))
  const batch = await findBatch(h.owner, dry.batchId)
  assert.equal(dry.counts.import, 1)
  assert.match(JSON.parse(batch.preview).rows[0].notes.join(' '), /Currency has no matching amount/)
  assert.deepEqual(JSON.parse(batch.preview).rows[0].terms, [{ key: 'end_date', value: '2027-05-04', column: 'Expiration Date' }])
}

test("MOVE-004 reviews SpotDraft CSV input, restricts imports and preserves exact source custody", t => exerciseScenarios(t, [
  ['SpotDraft report imports restricted agreements and retains the exact CSV through undo', spotDraftReportImportsRestricted],
  ['SpotDraft source identities and journals are isolated by installation', spotDraftSourceIdentitiesAnd],
  ['SpotDraft rejects incompatible CSV headers and uses the chosen slash-date order', spotDraftRejectsIncompatibleCSV],
]))

async function spotDraftConfirmsMetadataOn(t) {
  const h = await installation()
  t.after(() => h.close())
  const viewer = await h.invite('other@example.test', 'viewer')
  const original = pdf('Contract ends 13 March 2027. The contract value is EUR 48200.50.')
  const dry = await dryRun(h.owner)
  await apply(h.owner, await findBatch(h.owner, dry.batchId))
  const state = await h.owner.state()
  const agreement = state.agreements.find(a => a.title === 'Managed hosting, "EU Primary"')
  const agreementId = agreement.id
  const attach = { agreementId, version: agreement.version, executed: true, file: file('hosting.pdf', original) }
  await viewer.command('import.spotdraft.document', attach, { error: 'FORBIDDEN' })
  await h.owner.command('import.spotdraft.document', { ...attach, executed: false }, { error: 'IMPORT_EVIDENCE' })
  await h.owner.command('import.spotdraft.document', { ...attach, file: file('invalid.pdf', Buffer.from('%PDF-invalid')) }, { error: 'FILE_TYPE' })
  const address = 'removed-spotdraft-contact@example.test'
  await h.owner.command('party.save', { name: 'Former SpotDraft contact', kind: 'other', email: address })
  const erasure = await h.owner.command('person.erase.preview', erasureRequest(address))
  await h.owner.command('person.erase', erasureConfirmation(erasure, address, []))
  await h.owner.command('import.spotdraft.document', { ...attach, file: file('removed-contact.docx', docx([`Former contact ${address}`])) }, { error: 'ERASED_CONTACT' })
  const attached = await h.owner.command('import.spotdraft.document', attach)
  const download = await h.owner.request(`/api/locket/files/${attached.artifactId}`)
  assert.equal(download.headers.get('x-locket-sha256'), attached.sha256)
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), original)
  assert.equal((await viewer.request(`/api/locket/files/${attached.artifactId}`)).status, 404)
  assert.equal((await h.owner.state()).agreements.find(a => a.id === agreementId).status, 'imported')
  assert.equal((await h.owner.state()).executions.length, 0)
  await h.owner.command('import.spotdraft.document', attach, { error: 'STATUS' })

  const endDate = state.terms.find(t => t.agreement_id === agreementId && t.key === 'end_date')
  const confirm = { agreementId, termId: endDate.id, decision: 'confirm' }
  const quote = 'Contract ends 13 March 2027.'
  await h.owner.command('term.decide', { ...confirm, citation: { quote: 'Wrong words', page: 1 } }, { error: 'CITATION' })
  await h.owner.command('term.decide', { ...confirm, citation: { quote, page: 2 } }, { error: 'CITATION' })
  await h.owner.command('term.decide', { ...confirm, citation: { quote } })
  const value = state.terms.find(t => t.agreement_id === agreementId && t.key === 'import:value')
  const confirmValue = { agreementId, termId: value.id, citation: { quote: 'The contract value is EUR 48200.50.' } }
  await h.owner.command('import.value.confirm', confirmValue, { error: 'INVALID' })
  await h.owner.command('import.value.confirm', { ...confirmValue, usdRate: '1.09' })
  const confirmed = await h.owner.state()
  const amount = confirmed.agreements.find(a => a.id === agreementId)
  assert.deepEqual([amount.currency, amount.original_cents, amount.value_cents, amount.usd_rate], ['EUR', 4820050, 5253855, '1.09'])
  const end = confirmed.terms.find(t => t.id === endDate.id)
  assert.equal(end.status, 'confirmed')
  assert.deepEqual(JSON.parse(end.citation), {
    source: 'spotdraft-pdf-text', quote, page: 1, versionId: attached.versionId,
    artifactId: attached.artifactId, sourceSha256: attached.sha256, importedSource: JSON.parse(endDate.citation),
  })
  const batch = await findBatch(h.owner, dry.batchId)
  await h.owner.command('import.undo', { batchId: batch.id, version: batch.version, reason: 'Already used' }, { error: 'IMPORT_DEPENDENCY' })

  const retail = state.agreements.find(a => a.title === 'Retail services — North East')
  await h.owner.command('import.spotdraft.document', { ...attach, agreementId: retail.id }, { error: 'DUPLICATE_FILE' })
  const retailOriginal = docx(['Retail services end on September 14, 2028.'])
  await h.owner.command('import.spotdraft.document', { ...attach, agreementId: retail.id, file: file('retail.docx', retailOriginal) })
  const retailEnd = state.terms.find(t => t.agreement_id === retail.id && t.key === 'end_date')
  await h.owner.command('term.decide', { agreementId: retail.id, termId: retailEnd.id, decision: 'confirm', citation: { quote: 'end on September 14, 2028' } })
}

async function spotDraftDetectsStaleReviews(t) {
  const h = await installation()
  t.after(() => h.close())
  const dry = await dryRun(h.owner)
  const alias = await h.owner.command('party.save', { name: 'Élan Infrastructure GmbH', kind: 'other' })
  const batch = await findBatch(h.owner, dry.batchId)
  await apply(h.owner, batch, { error: 'STALE' })
  assert.equal((await h.owner.state()).agreements.length, 0)
  await h.owner.command('import.undo', { batchId: batch.id, version: batch.version, reason: 'Counterparty changed' })
  const archived = await (await h.owner.request('/api/locket/export')).json()
  const original = archived.importJournal.find(job => job.batchId === batch.id).originals.find(item => item.kind === 'artifact')
  assert.deepEqual(Buffer.from(original.original.base64, 'base64'), bytes)
  const kept = await h.owner.command('party.save', { name: 'Élan Infrastructure Group', kind: 'other' })
  await h.owner.command('party.merge', { keepId: kept.id, keepVersion: 1, duplicateId: alias.id, duplicateVersion: 1, reason: 'Same company' })
  const refreshed = await dryRun(h.owner)
  assert.equal(refreshed.counts.import, 12)
  await apply(h.owner, await findBatch(h.owner, refreshed.batchId))
  assert.equal((await h.owner.state()).agreements.find(a => a.title.startsWith('Managed hosting')).party_id, kept.id)
}

async function spotDraftBatchesResumeOr(t) {
  const h = await installation()
  t.after(() => h.close())
  const report = (start, count) => file(filename, Buffer.from([
    'Contract Link,Contract Name,Counterparty Name,Effective Date,Expiration Date,Contract Value,Currency',
    ...Array.from({ length: count }, (_, i) =>
      `https://app.spotdraft.com/contracts/v2/${start + i},Agreement ${start + i},Example Company,2025-01-01,2027-12-31,100,USD`),
  ].join('\n')))
  const dry = await dryRun(h.owner, { manifest: report(800000, 100) })
  const other = await dryRun(h.owner, { manifest: report(900000, 1) })
  const first = await apply(h.owner, await findBatch(h.owner, dry.batchId))
  assert.equal(first.status, 'applying')
  assert.ok(first.job.checkpoint > 0)
  const [partial] = (await h.owner.state()).agreements
  assert.ok(partial, 'The first checkpoint created at least one agreement')
  await h.owner.command('import.spotdraft.document', {
    agreementId: partial.id, version: partial.version, executed: true, file: file('partial.pdf', pdf('Partial import original')),
  }, { error: 'IMPORT_EVIDENCE' })
  await apply(h.owner, await findBatch(h.owner, other.batchId), { error: 'STALE' })
  const concurrent = await dryRun(h.owner, { manifest: report(900000, 1) })
  await apply(h.owner, await findBatch(h.owner, concurrent.batchId), { error: 'IMPORT_PROGRESS' })
  let result
  for (let attempt = 0; attempt < 20 && result?.status !== 'undone'; attempt++) {
    const batch = await findBatch(h.owner, dry.batchId)
    result = await h.owner.command('import.undo', { batchId: batch.id, version: batch.version, reason: 'Cancel before completing' })
  }
  assert.equal(result?.status, 'undone')
  assert.equal((await h.owner.state()).agreements.length, 0)
  const fresh = await dryRun(h.owner, { manifest: report(800000, 100) })
  assert.equal(fresh.counts.import, 100)
  result = await apply(h.owner, await findBatch(h.owner, fresh.batchId))
  const checkpoint = result.job.checkpoint
  for (let attempt = 0; attempt < 20 && result.status === 'applying'; attempt++) {
    result = await apply(h.owner, await findBatch(h.owner, fresh.batchId))
  }
  assert.equal(result.status, 'applied')
  assert.ok(result.job.checkpoint > checkpoint)
  assert.equal((await h.owner.state()).agreements.length, 100)
}

test("MOVE-004 confirms against the original, fences stale batches and resumes or cancels safely", t => exerciseScenarios(t, [
  ['SpotDraft confirms metadata on the imported record against the exact original', spotDraftConfirmsMetadataOn],
  ['SpotDraft detects stale reviews before writing agreements and keeps cancelled originals', spotDraftDetectsStaleReviews],
  ['SpotDraft batches resume or cancel after partial apply without interleaving', spotDraftBatchesResumeOr],
]))
