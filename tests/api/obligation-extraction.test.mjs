import assert from 'node:assert/strict'
import test from 'node:test'
import { PDFDocument } from 'pdf-lib'
import { installation } from './harness.mjs'
import { docx, file, find, library, outForSignature, pdf, team } from './setup.mjs'
import { entity } from '../fixtures/ironclad/archive.mjs'
import { exerciseScenarios } from './scenarios.mjs'

async function pagedPdf(pages) {
  const document = await PDFDocument.create()
  for (const lines of pages) {
    const page = document.addPage()
    lines.forEach((line, index) => page.drawText(line, { x: 36, y: 780 - index * 20, size: 9 }))
  }
  return document.save()
}

async function extractsSignedPassagesLocally(t) {
  const h = await installation()
  t.after(() => h.close())
  await h.setTime(Date.parse('2026-01-29T15:00:00Z'))
  const people = await team(h)
  const stranger = await h.invite('outside@example.test', 'requester')
  const { owner, requester, counsel, approver } = people
  const limited = await h.invite('limited@example.test', 'viewer')
  const { id } = await outForSignature(h, people, await library(h, people), { restricted: true, timezone: 'America/New_York' })
  const extractionInput = async () => ({ agreementId: id, version: (await find(owner, id)).version })
  await owner.command('access.set', { ...await extractionInput(), operatorId: limited.id, grant: 'grant' })
  await owner.command('repository.access', { version: 0, enabled: false, grants: [], hiddenFields: [{ role: 'viewer', fields: ['value'] }] })
  await owner.command('obligation.extract', await extractionInput(), { error: 'NOT_EXECUTED' })

  const delivery = 'Supplier shall deliver the onboarding package no later than Jan. 31, 2026.'
  const insurance = 'Supplier must provide a certificate of insurance by 2026-01-31.'
  const report = 'Supplier shall submit a performance report every 3 months, first due January 31, 2026.'
  const rejected = 'Supplier shall deliver the data inventory by 2026-01-31.'
  const pending = 'Security training must be completed by January 31, 2026.'
  const signed = await pagedPdf([
    [delivery, insurance, 'Supplier may submit a catalog by January 31, 2026.'],
    [],
    [report, rejected, pending, delivery, 'Supplier must not submit a report by January 31, 2026.',
      'Supplier shall submit a monthly compliance report.', 'Supplier shall deliver a kit by 2026-02-30.',
      'Supplier shall deliver the report based on January 31, 2026.',
      'Supplier shall submit a report every six months, first due January 31, 2026.',
      'Supplier shall submit a monthly report by January 31, 2026 and thereafter on the 15th of each month.'],
  ])
  const execution = await requester.command('execution.record', {
    ...await extractionInput(), envelopeId: `ENV-${id.slice(0, 8)}`, executedOn: '2026-01-29', documentConfirmed: true,
    signers: [{ name: 'Hana Park', email: 'hana@harbour.example' }, { name: 'Olive Owner', email: 'owner@example.test' }],
    signed: file('signed.pdf', signed),
    certificate: file('certificate.pdf', pdf('Supplier must deliver the certificate summary by 2026-01-31.')),
  })
  await counsel.command('execution.resolve', {
    ...await extractionInput(), executionId: execution.executionId, reason: 'Reviewed the returned supplier agreement and accepted the recorded differences.',
  })

  const sourceInput = await extractionInput()
  await stranger.command('obligation.extract', sourceInput, { error: 'NOT_FOUND' })
  const commandId = crypto.randomUUID()
  const extracted = await requester.command('obligation.extract', sourceInput, { commandId })
  assert.equal(extracted.ids.length, 5)
  assert.deepEqual(await requester.command('obligation.extract', sourceInput, { commandId }), extracted)
  await requester.command('obligation.extract', sourceInput, { error: 'STALE' })
  await owner.command('access.set', { ...await extractionInput(), operatorId: stranger.id, grant: 'grant' })
  const sharedInput = await extractionInput()
  const sharedCommandId = crypto.randomUUID()
  assert.deepEqual(await stranger.command('obligation.extract', sharedInput, { commandId: sharedCommandId }), { ids: [], alreadyProposed: 5 })
  await owner.command('access.set', { ...await extractionInput(), operatorId: stranger.id, grant: 'revoke' })
  await stranger.command('obligation.extract', sharedInput, { commandId: sharedCommandId, error: 'NOT_FOUND' })

  const state = await owner.state()
  const rows = state.obligations.filter(o => o.agreement_id === id)
  const byQuote = new Map(rows.map(row => [JSON.parse(row.citation).quote, row]))
  assert.equal(rows.length, 5)
  for (const [quote, page, kind, recurrence, evidence] of [
    [delivery, 1, 'deliverable', 'none', 'none'],
    [insurance, 1, 'insurance_certificate', 'none', 'file'],
    [report, 3, 'recurring_report', 'quarterly', 'none'],
    [rejected, 3, 'deliverable', 'none', 'none'],
    [pending, 3, 'deliverable', 'none', 'none'],
  ]) {
    const row = byQuote.get(quote)
    const citation = JSON.parse(row.citation)
    assert.deepEqual([row.status, row.owner_id, row.due_date, row.recurrence, row.evidence], ['proposed', '', '2026-01-31', recurrence, evidence])
    assert.deepEqual([citation.source, citation.executionId, citation.page, citation.extractionKind], ['signed-pdf-text', execution.executionId, page, kind])
    assert.equal(citation.artifactId, state.executions.find(e => e.id === execution.executionId).signed_artifact_id)
    assert.equal(citation.sourceSha256, state.artifacts.find(f => f.id === citation.artifactId).sha256)
  }
  const assignments = state => state.notifications.items.filter(item => item.event_key.startsWith('obligation-assignment:'))
    .map(item => item.event_key.slice('obligation-assignment:'.length)).sort()
  for (const person of [owner, requester, counsel, approver]) {
    const proposed = await person.state()
    assert.deepEqual(proposed.ownerObligations, [])
    assert.deepEqual(assignments(proposed), [])
  }

  const change = async (person, quote, action, ownerId, error) => person.command('obligation.update', {
    ...await extractionInput(), obligationId: byQuote.get(quote).id, action, ownerId,
  }, { error })
  await change(requester, delivery, 'confirm', requester.id, 'FORBIDDEN')
  await change(counsel, delivery, 'confirm', undefined, 'INVALID')
  await change(counsel, delivery, 'confirm', stranger.id, 'INVALID')
  const restrictedFields = await limited.state()
  assert.equal(restrictedFields.agreements.some(a => a.id === id), true)
  assert.equal(restrictedFields.fieldAccess.documentsWithheld, true)
  await change(counsel, delivery, 'confirm', limited.id, 'INVALID')
  await change(counsel, rejected, 'reject')
  await change(counsel, delivery, 'confirm', requester.id)
  await change(counsel, insurance, 'confirm', approver.id)
  await change(counsel, report, 'confirm', requester.id)
  assert.deepEqual(await requester.command('obligation.extract', await extractionInput()), { ids: [], alreadyProposed: 5 })
  await change(approver, insurance, 'done', undefined, 'EVIDENCE')

  const own = async person => (await person.state()).ownerObligations.map(o => [o.id, o.next_due_date, o.recurrence]).sort()
  assert.deepEqual(await own(requester), [[byQuote.get(delivery).id, '2026-01-31', 'none'], [byQuote.get(report).id, '2026-01-31', 'quarterly']].sort())
  assert.deepEqual(await own(approver), [[byQuote.get(insurance).id, '2026-01-31', 'none']])
  assert.deepEqual(await own(counsel), [])
  assert.deepEqual(await own(stranger), [])
  assert.deepEqual(assignments(await requester.state()), [byQuote.get(delivery).id, byQuote.get(report).id].sort())
  assert.deepEqual(assignments(await approver.state()), [byQuote.get(insurance).id])

  await h.scheduled(Date.parse('2026-02-01T14:00:00Z'))
  const reminderIds = (await owner.state()).deadlineReminders.sent.filter(r => r.agreement_id === id).map(r => r.subject_id)
  assert.deepEqual(reminderIds.sort(), [delivery, insurance, report].map(quote => byQuote.get(quote).id).sort())
  const { nextId } = await change(requester, report, 'done')
  const next = (await own(requester)).find(([rowId]) => rowId === nextId)
  assert.deepEqual(next, [nextId, '2026-04-30', 'quarterly'])
}

async function readsExplicitlySignedImports(t) {
  const h = await installation()
  t.after(() => h.close())
  async function importFile(sourceId, bytes, signed, filename = 'agreement.pdf') {
    const { id } = await h.owner.command('legacy.import', {
      title: sourceId, sourceSystem: 'Paper archive', sourceId, type: 'supplier', party: { name: 'Fixture Supplier', kind: 'supplier' },
      signed, file: file(filename, bytes),
      text: 'Supplier shall deliver a different package by 2027-03-31.',
    })
    return { agreementId: id, version: (await find(h.owner, id)).version }
  }
  const signed = await importFile('Signed archive', pdf('Supplier shall submit an annual security report by March 31, 2027.'), true)
  const { ids } = await h.owner.command('obligation.extract', signed)
  assert.equal(ids.length, 1)
  const row = (await h.owner.state()).obligations.find(o => o.id === ids[0])
  assert.equal(row.recurrence, 'annually')
  assert.equal(JSON.parse(row.citation).imported, true)
  assert.match(row.description, /annual security report/)

  const unsigned = await importFile('Unsigned archive', pdf('Supplier shall deliver equipment by 2027-02-28.'), false)
  await h.owner.command('obligation.extract', unsigned, { error: 'SIGNED_PDF' })
  const nonPdf = await importFile('Signed Word archive', docx(['Supplier shall deliver equipment by 2027-02-28.']), true, 'agreement.docx')
  await h.owner.command('obligation.extract', nonPdf, { error: 'SIGNED_PDF' })
  const unreadable = await importFile('Scanned archive', await pagedPdf([[]]), true)
  await h.owner.command('obligation.extract', unreadable, { error: 'UNREADABLE_PDF' })
  assert.deepEqual((await h.owner.state()).obligations.map(o => o.id), ids)
}

async function refusesAmbiguousIroncladOriginals(t) {
  const h = await installation()
  t.after(() => h.close())
  const other = await installation()
  t.after(() => other.close())
  const entityId = (await h.owner.command('entity.save', entity)).id
  const records = [
    { id: 'explicit', name: 'Explicit', status: 'signed' },
    { id: 'archived', name: 'Archived', status: 'archived' },
    { id: 'multiple', name: 'Multiple', status: 'executed' },
  ].map(record => ({ ...record, recordType: 'Supplier agreement' }))
  const files = ['explicit/one.pdf', 'archived/one.pdf', 'multiple/one.pdf', 'multiple/two.pdf'].map((path, index) => ({
    path, base64: pdf(`Supplier shall deliver package ${index + 1} by 2027-03-31.`).toString('base64'),
  }))
  const { batchId, fingerprint } = await h.owner.command('import.preview', {
    kit: 'ironclad-records', label: 'Supplier archive', manifest: file('records.json', JSON.stringify(records)), files, entityId,
    mapping: { types: { 'Supplier agreement': 'supplier' }, properties: {} },
  })
  const batch = (await h.owner.state()).imports.find(row => row.id === batchId)
  await h.owner.command('import.apply', { batchId, fingerprint, version: batch.version })
  const input = async title => {
    const agreement = (await h.owner.state()).agreements.find(row => row.title === title)
    return { agreementId: agreement.id, version: agreement.version }
  }
  for (const title of ['Archived', 'Multiple']) await h.owner.command('obligation.extract', await input(title), { error: 'SIGNED_PDF' })
  const explicit = await input('Explicit')
  const { ids } = await h.owner.command('obligation.extract', explicit)
  assert.equal(ids.length, 1)
  const proposal = (await h.owner.state()).obligations.find(row => row.id === ids[0])
  const source = JSON.parse(proposal.citation)
  assert.equal(source.imported, true)
  assert.equal(source.page, 1)
  await other.owner.command('obligation.extract', explicit, { error: 'NOT_FOUND' })
  assert.equal((await other.owner.request('/api/locket/files/' + source.artifactId)).status, 404)
  assert.deepEqual((await other.owner.state()).obligations, [])
}

test("OBL-001 extracts cited obligations from unambiguous signed PDFs and confirms assignees", t => exerciseScenarios(t, [
  ['OBL-001 extracts signed passages locally and schedules only the obligations a person confirms and assigns', extractsSignedPassagesLocally],
  ['OBL-001 reads explicitly signed imports and leaves unreadable and unsigned files without proposals', readsExplicitlySignedImports],
  ['OBL-001 refuses ambiguous Ironclad originals and keeps signed proposals in their own installation', refusesAmbiguousIroncladOriginals],
]))
