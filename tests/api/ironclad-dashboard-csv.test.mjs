import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PDFDocument } from 'pdf-lib'
import { erasureConfirmation, erasureRequest } from './erasure-fixture.mjs'
import { installation } from './harness.mjs'
import { docx, file } from './files.mjs'
import { entity } from '../fixtures/ironclad/archive.mjs'
import { exerciseScenarios } from './scenarios.mjs'

const filename = 'dashboard-records.csv'
const csv = await readFile(new URL(`../fixtures/ironclad/${filename}`, import.meta.url))
const search = async (client, query) => (await (await client.request(`/api/locket/search?q=${encodeURIComponent(query)}`)).json()).results
const batch = async (client, id) => (await client.state()).imports.find(item => item.id === id)

async function finish(client, command, batchId) {
  let result
  do {
    const { version, fingerprint } = await batch(client, batchId)
    result = await client.command(command, { batchId, version, fingerprint, reason: 'Undo unused test import' })
  } while (['applying', 'undoing'].includes(result.status))
  return result.status
}

async function ironcladDashboardCSVImports(t) {
  const a = await installation(), b = await installation()
  t.after(async () => { await Promise.all([a.close(), b.close()]) })
  const entityId = (await a.owner.command('entity.save', entity)).id
  const otherEntityId = (await a.owner.command('entity.save', { ...entity, legalName: 'Linden Holdings LLC' })).id
  const viewer = await a.invite('warehouse@example.test', 'viewer')
  const source = { kit: 'ironclad-records', metadataOnly: true, label: 'Dashboard at cutover', manifest: file(filename, csv) }
  const catalogue = await a.owner.command('import.inspect', source)
  assert.equal(catalogue.records, 18)
  assert.equal(catalogue.mapping.properties['Counterparty Name'], 'counterparty')
  assert.deepEqual(catalogue.unmapped, ['Region'])
  assert.deepEqual(catalogue.journalOnlyColumns, ['Ironclad Id', 'Record Type Id', 'Attachment Filenames', 'Stage Index', 'Stage', 'Assignee Emails'])
  const mapping = {
    types: { ...catalogue.mapping.types, 'Master Services Agreement': 'supplier', 'Supplier Agreement': 'supplier' },
    properties: { ...catalogue.mapping.properties, Region: 'skip' },
  }
  const input = { ...source, entityId, mapping }
  await viewer.command('import.preview', input, { error: 'FORBIDDEN' })
  const bad = Buffer.from(csv.toString().replace('2024-02-29', '2025-02-29'))
  const malformed = await a.owner.command('import.preview', { ...input, manifest: file(filename, bad) }, { error: 'IRONCLAD_VALUE' })
  assert.match(malformed.error.message, /CSV data row 10 \(rec-010\), effective_date/)
  const preview = await a.owner.command('import.preview', input)
  assert.deepEqual(preview.counts, { rows: 18, import: 12, skip: 2, duplicate: 1, missing: 3, orphanFiles: 0, withoutCertificate: 0 })
  const review = JSON.parse((await batch(a.owner, preview.batchId)).preview)
  assert.deepEqual(review.journalOnlyColumns, catalogue.journalOnlyColumns)
  assert.equal(review.mapping.properties.Region, 'skip')
  assert.match(review.rows[5].notes.join(' '), /Counterparty is blank/)
  assert.match(review.rows[6].notes.join(' '), /Record Name is blank/)
  assert.match(review.rows[12].notes[0], /Identical Record Id/)
  assert.ok(review.rows.slice(13, 15).every(row => /Conflicting rows/.test(row.notes[0])))
  assert.match(review.rows[15].notes[0], /no repository record ID/)
  assert.match(review.rows[16].notes[0], /Record Type/)
  assert.equal((await a.owner.state()).agreements.length, 0)
  const competing = await a.owner.command('import.preview', input)
  assert.equal(await finish(a.owner, 'import.apply', preview.batchId), 'applied')
  const { version, fingerprint } = await batch(a.owner, competing.batchId)
  await a.owner.command('import.apply', { batchId: competing.batchId, version, fingerprint }, { error: 'STALE' })

  const state = await a.owner.state()
  assert.equal(state.agreements.length, 12)
  assert.ok(state.agreements.every(row => row.entity_id === entityId && row.restricted === 1 && row.status === 'imported' && row.current_version_id === null))
  assert.equal(state.executions.length, 0)
  assert.equal(state.renewals.length, 0)
  assert.ok(state.artifacts.every(row => row.role === 'import_source'))
  const byRecord = id => state.agreements.find(agreement => state.artifacts.some(artifact => artifact.agreement_id === agreement.id && artifact.source_id === id))
  const msa = byRecord('rec-001'), amendment = byRecord('rec-002'), akari = byRecord('rec-003')
  assert.equal(msa.title, 'Northwind, Inc. "Blue" MSA')
  assert.equal(msa.type, 'supplier')
  assert.equal(amendment.parent_id, msa.id)
  assert.equal(amendment.relation, 'amends')
  assert.equal(state.parties.find(party => party.id === akari.party_id).name, '株式会社あかり')
  assert.equal(byRecord('rec-007').title, 'rec-007')
  assert.equal(byRecord('rec-011').title, 'Cloud services,\nPhase II')
  const leapDay = state.terms.find(term => term.agreement_id === byRecord('rec-010').id && term.key === 'effective_date')
  assert.deepEqual([leapDay.value, leapDay.status], ['2024-02-29', 'proposed'])
  await a.owner.command('term.decide', { agreementId: leapDay.agreement_id, termId: leapDay.id, decision: 'confirm', citation: { quote: 'Effective February 29', page: 1 } }, { error: 'IMPORT_EVIDENCE' })
  assert.equal((await search(a.owner, 'wf-003'))[0].id, akari.id)

  const duplicate = await a.owner.command('import.preview', { ...input, entityId: otherEntityId })
  assert.equal(duplicate.counts.import, 0)
  assert.equal(duplicate.counts.duplicate, 13)
  assert.equal((await a.owner.state()).agreements.length, 12)
  const childCsv = Buffer.from(`Record Id,Record Type,Record Name,Parent Id\nrec-020,Amendment,Cross-entity amendment,rec-001\n`)
  await a.owner.command('import.preview', { ...input, entityId: otherEntityId, manifest: file(filename, childCsv) }, { error: 'IRONCLAD_FAMILY' })
  assert.deepEqual(await search(viewer, 'rec-001'), [])
  const viewerState = await viewer.state()
  assert.deepEqual(viewerState.imports, [])
  assert.ok(!viewerState.audit.some(entry => entry.summary.includes(source.label)))
  assert.ok(!viewerState.parties.some(party => party.name === 'Northwind, Inc.'))
  const sourceArtifact = state.artifacts.find(row => row.source_id === 'rec-001')
  assert.equal((await viewer.request(`/api/locket/files/${sourceArtifact.id}`)).status, 404)
  assert.deepEqual(await search(b.owner, 'rec-001'), [])
  await b.owner.command('import.apply', { batchId: preview.batchId, version: 1, fingerprint: preview.fingerprint }, { error: 'NOT_FOUND' })
  assert.equal((await b.owner.command('import.preview', { ...source, mapping })).counts.import, 12)

  assert.equal(await finish(a.owner, 'import.undo', preview.batchId), 'undone')
  assert.equal((await a.owner.state()).agreements.length, 0)
  const archive = await (await a.owner.request('/api/locket/export')).json()
  const original = archive.importJournal.find(journal => journal.batchId === preview.batchId).originals.find(item => item.name === filename)
  assert.deepEqual(Buffer.from(original.original.base64, 'base64'), csv)
  assert.equal((await a.owner.command('import.preview', input)).counts.import, 12)
}

async function ironcladDashboardReviewResolves(t) {
  const app = await installation()
  t.after(() => app.close())
  const { owner } = app
  const manifest = Buffer.from('Record Id,Record Type,Record Name,Counterparty Name,Agreement Date,Effective Date,Contract Value,Currency\nrec-evidence,NDA,Source-backed NDA,Acme,2024-02-29,2024-03-01,500,EUR\n')
  const source = { kit: 'ironclad-records', metadataOnly: true, label: 'Evidence', manifest: file(filename, manifest) }
  const catalogue = await owner.command('import.inspect', source)
  assert.deepEqual(catalogue.unmapped, ['Agreement Date', 'Currency', 'Effective Date'])
  const mapping = { properties: { ...catalogue.mapping.properties, 'Agreement Date': 'effective_date', 'Effective Date': 'skip', Currency: 'skip' } }
  await owner.command('import.preview', { ...source, mapping }, { error: 'IRONCLAD_VALUE' })
  const preview = await owner.command('import.preview', { ...source, mapping: { properties: { ...mapping.properties, 'Contract Value': 'skip' } } })
  assert.equal(await finish(owner, 'import.apply', preview.batchId), 'applied')
  const { agreements: [agreement], terms: [term] } = await owner.state()
  const original = docx(['This agreement is effective February 29, 2024.'])
  const input = { agreementId: agreement.id, version: agreement.version, file: file('original.docx', original) }
  const counsel = await app.invite('counsel@example.test', 'counsel')
  await counsel.command('import.attachOriginal', input, { error: 'FORBIDDEN' })
  await owner.command('import.attachOriginal', { ...input, file: file('invalid.pdf', Buffer.from('%PDF-invalid')) }, { error: 'FILE_TYPE' })
  const address = 'removed-ironclad-contact@example.test'
  await owner.command('party.save', { name: 'Former Ironclad contact', kind: 'other', email: address })
  const erasure = await owner.command('person.erase.preview', erasureRequest(address))
  await owner.command('person.erase', erasureConfirmation(erasure, address, []))
  const pdfWithAddress = await PDFDocument.create()
  pdfWithAddress.addPage().drawText(`Former contact ${address}`)
  pdfWithAddress.addPage()
  await owner.command('import.attachOriginal', { ...input, file: file('removed-contact.pdf', await pdfWithAddress.save()) }, { error: 'ERASED_CONTACT' })
  const attached = await owner.command('import.attachOriginal', input)
  const afterAttach = await owner.state()
  assert.equal(afterAttach.agreements[0].status, 'imported')
  assert.equal(afterAttach.agreements[0].current_version_id, attached.versionId)
  assert.equal(afterAttach.executions.length, 0)
  const download = await owner.request(`/api/locket/files/${attached.artifactId}`)
  assert.equal(download.headers.get('x-locket-sha256'), attached.sha256)
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), original)
  await owner.command('import.attachOriginal', input, { error: 'IMPORT_EVIDENCE' })
  const decision = { agreementId: agreement.id, termId: term.id, decision: 'confirm' }
  await owner.command('term.decide', { ...decision, citation: { quote: 'Words absent from the document', page: 1 } }, { error: 'CITATION' })
  await owner.command('term.decide', { ...decision, citation: { quote: 'effective February 29, 2024', page: 1 } })
  const confirmed = (await owner.state()).terms[0]
  assert.equal(confirmed.status, 'confirmed')
  assert.equal(JSON.parse(confirmed.citation).importedSource.recordId, 'rec-evidence')
  const applied = await batch(owner, preview.batchId)
  await owner.command('import.undo', { batchId: applied.id, version: applied.version, reason: 'Test' }, { error: 'IMPORT_DEPENDENCY' })
}

async function ironcladDashboardCSVReviews(t) {
  const app = await installation()
  t.after(() => app.close())
  const { owner } = app
  const rows = Array.from({ length: 250 }, (_, i) => `record-${i},NDA,Agreement ${i},Scale Test Ltd,2026-01-01`)
  const csv = ['Record Id,Record Type,Record Name,Counterparty Name,Agreement Date', ...rows].join('\r\n')
  const source = { kit: 'ironclad-records', metadataOnly: true, label: '250 records at cutover', manifest: file(filename, csv) }
  const preview = await owner.command('import.preview', source)
  assert.equal(preview.counts.import, 250)
  assert.equal(await finish(owner, 'import.apply', preview.batchId), 'applied')
  assert.equal((await owner.state()).agreements.length, 250)
  assert.equal(await finish(owner, 'import.undo', preview.batchId), 'undone')
  assert.equal((await owner.state()).agreements.length, 0)
}

test("MOVE-002 reviews and applies up to 250 Ironclad CSV rows and confirms only cited originals", t => exerciseScenarios(t, [
  ['Ironclad Dashboard CSV imports reviewed metadata with repeatable, company-scoped results', ironcladDashboardCSVImports],
  ['Ironclad Dashboard review resolves ambiguous columns and confirms terms only after the original arrives', ironcladDashboardReviewResolves],
  ['Ironclad Dashboard CSV reviews, applies and undoes the documented 250-row batch', ironcladDashboardCSVReviews],
]))
