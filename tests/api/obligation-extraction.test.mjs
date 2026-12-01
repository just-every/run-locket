import assert from 'node:assert/strict'
import test from 'node:test'
import { PDFDocument } from 'pdf-lib'
import { installation } from './harness.mjs'
import { file, find, library, outForSignature, pdf, team } from './setup.mjs'

async function pagedPdf(pages) {
  const document = await PDFDocument.create()
  for (const lines of pages) {
    const page = document.addPage()
    lines.forEach((line, index) => page.drawText(line, { x: 36, y: 780 - index * 20, size: 9 }))
  }
  return document.save()
}

test('OBL-001 extracts signed passages locally and schedules only the obligations a person confirms and assigns', async t => {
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
  const pending = 'Supplier must complete security training by January 31, 2026.'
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
})

test('OBL-001 reads explicitly signed imports and leaves unreadable and unsigned files without proposals', async t => {
  const h = await installation()
  t.after(() => h.close())
  async function importFile(sourceId, bytes, signed) {
    const { id } = await h.owner.command('legacy.import', {
      title: sourceId, sourceSystem: 'Paper archive', sourceId, type: 'supplier', party: { name: 'Fixture Supplier', kind: 'supplier' },
      signed, file: file('agreement.pdf', bytes),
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
  const unreadable = await importFile('Scanned archive', await pagedPdf([[]]), true)
  await h.owner.command('obligation.extract', unreadable, { error: 'UNREADABLE_PDF' })
  assert.deepEqual((await h.owner.state()).obligations.map(o => o.id), ids)
})
