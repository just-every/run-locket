import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { PDFDocument } from 'pdf-lib'
import { installation } from './harness.mjs'
import { docx, file, pdf, zip } from './files.mjs'
import { erasureConfirmation, erasureRequest } from './erasure-fixture.mjs'
import { exerciseScenarios } from './scenarios.mjs'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const clock = Date.parse('2026-10-17T12:00:00Z')
const batch = (state, result) => state.imports.find(row => row.id === result.batchId)
const applyPayload = row => ({ batchId: row.id, version: row.version, fingerprint: row.fingerprint })

test('REPO-003 reviews and imports a local PDF and Word ZIP with exact originals and pending renewal terms', async t => {
  const h = await installation({ bindings: { TEST_NOW: String(clock) } })
  t.after(() => h.close())
  const { owner } = h
  const counsel = await h.invite('repository-counsel@example.test', 'counsel')
  const viewer = await h.invite('repository-viewer@example.test', 'viewer')
  const quote = 'The term starts 2022-03-01 and ends 2023-02-28. It renews annually without limit unless notice is given 60 days before the end.'
  const sourceFiles = {
    'vendors/Supply.pdf': pdf(quote),
    ' NDA.docx': docx(['Synthetic Word archive NDA']),
  }
  const members = [
    ...Object.entries(sourceFiles),
    ['copies/Supply copy.pdf', sourceFiles['vendors/Supply.pdf']],
    ['broken.pdf', Buffer.from('%PDF-1.4\nNo PDF objects or pages')],
    ['broken.docx', zip([['word/document.xml', '<broken>']])],
    ['readme.txt', Buffer.from('Unsupported member')],
    ['empty.pdf', Buffer.alloc(0)],
  ]
  const archive = zip(members)
  const manifest = Buffer.from([
    'path,title,type,counterparty,effective_date,end_date,renewal_type,renewal_term_months,renewals_allowed,notice_days,department',
    'vendors/Supply.pdf,"Supply, Inc. master agreement",supplier,Supply Inc.,2022-03-01,2023-02-28,auto_renew,12,unlimited,60,Procurement',
    '" NDA.docx",,nda,Synthetic NDA party,,,,,,invalid,Legal',
    'copies/Supply copy.pdf,Ignored metadata,,,,,,,,,',
    'missing.pdf,Missing agreement,,,,,,,,,',
  ].join('\r\n'))
  const payload = { kit: 'repository-zip', label: 'Legacy files', restricted: true, archive: file('legacy.zip', archive), manifest: file('metadata.csv', manifest) }

  await viewer.command('import.preview', payload, { error: 'FORBIDDEN' })
  await owner.command('import.preview', { ...payload, archive: file('bad.zip', zip([['../escape.pdf', sourceFiles['vendors/Supply.pdf']]])) }, { error: 'IMPORT_ZIP' })
  const beforeParty = await owner.command('import.preview', payload)
  const alias = await owner.command('party.save', { name: 'Synthetic NDA party', kind: 'other' })
  await owner.command('import.apply', applyPayload(batch(await owner.state(), beforeParty)), { error: 'STALE' })
  const kept = await owner.command('party.save', { name: 'Retained NDA counterparty', kind: 'other' })
  const beforeMerge = await owner.command('import.preview', payload)
  await owner.command('party.merge', { keepId: kept.id, keepVersion: 1, duplicateId: alias.id, duplicateVersion: 1, reason: 'Confirmed company identity' })
  await owner.command('import.apply', applyPayload(batch(await owner.state(), beforeMerge)), { error: 'STALE' })
  const longText = await owner.command('import.preview', { kit: payload.kit, label: 'Long Word document',
    archive: file('long.zip', zip([['Long.docx', docx(['a'.repeat(400001)])]])) })
  const [word] = JSON.parse(batch(await owner.state(), longText).preview).rows
  assert.equal(word.outcome, 'import')
  assert.match(word.notes.join(' '), /first 400,000 characters/)
  const dry = await owner.command('import.preview', payload)
  assert.deepEqual(dry.counts, { files: 7, import: 2, duplicate: 1, unreadable: 4, needsReview: 2 })
  let state = await owner.state()
  assert.equal(state.agreements.length, 0)
  assert.equal(state.artifacts.length, 0)
  const reviewed = batch(state, dry)
  const report = JSON.parse(reviewed.preview)
  assert.deepEqual(report.rows.map(row => [row.path, row.outcome]), [
    ['vendors/Supply.pdf', 'import'], [' NDA.docx', 'import'], ['copies/Supply copy.pdf', 'duplicate'],
    ['broken.pdf', 'unreadable'], ['broken.docx', 'unreadable'], ['readme.txt', 'unreadable'], ['empty.pdf', 'unreadable'],
  ])
  assert.deepEqual(report.unmatchedPaths, ['missing.pdf'])
  assert.deepEqual(report.unmappedColumns, ['department'])
  assert.match(report.rows.find(row => row.path === ' NDA.docx').notes.join(' '), /invalid CSV value for notice days/)
  assert.match(report.rows.find(row => row.outcome === 'duplicate').notes.join(' '), /No agreement metadata will be applied/)
  assert.deepEqual((await viewer.state()).imports, [])

  const competing = await owner.command('import.preview', { ...payload, label: 'Second dry run' })
  await counsel.command('import.apply', applyPayload(reviewed), { error: 'FORBIDDEN' })
  await owner.command('import.apply', { ...applyPayload(reviewed), fingerprint: 'wrong' }, { error: 'FINGERPRINT' })
  assert.equal((await owner.command('import.apply', applyPayload(reviewed))).status, 'applied')
  await owner.command('import.apply', applyPayload(batch(await owner.state(), competing)), { error: 'IMPORT_STALE' })
  const repeated = await owner.command('import.preview', { ...payload, label: 'Already held' })
  assert.deepEqual(repeated.counts, { files: 7, import: 0, duplicate: 3, unreadable: 4, needsReview: 0 })

  state = await owner.state()
  assert.equal(state.agreements.length, 2)
  assert.ok(state.agreements.every(row => row.status === 'imported' && row.restricted === 1))
  assert.equal(state.executions.length, 0)
  const supply = state.agreements.find(row => row.title === 'Supply, Inc. master agreement')
  assert.equal(supply.type, 'supplier')
  assert.equal(state.agreements.find(row => row.type === 'nda').party_id, kept.id)
  assert.equal(state.parties.find(row => row.id === supply.party_id).name, 'Supply Inc.')
  assert.equal(state.versions.find(row => row.text?.includes('Synthetic Word archive NDA')).text_source, 'docx')
  assert.equal(state.artifacts.length, 2)
  for (const original of state.artifacts) {
    const expected = sourceFiles[JSON.parse(original.provenance).path]
    assert.equal(original.role, 'original')
    assert.equal(original.sha256, sha(expected))
    const response = await owner.request('/api/locket/files/' + original.id)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('x-locket-sha256'), sha(expected))
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected)
    assert.equal((await viewer.request('/api/locket/files/' + original.id)).status, 404)
  }

  const pending = state.terms.filter(row => row.agreement_id === supply.id)
  assert.deepEqual(Object.fromEntries(pending.map(row => [row.key, row.value])), {
    effective_date: '2022-03-01', end_date: '2023-02-28', renewal_type: 'auto_renew',
    renewal_term_months: '12', renewals_allowed: '', notice_days: '60',
  })
  assert.ok(pending.every(row => row.status === 'proposed'))
  assert.equal(state.renewals.length, 0)
  await counsel.command('term.propose', {
    agreementId: supply.id, key: 'end_date', value: '2028-01-01',
    citation: { quote: 'Words missing from the original PDF', page: 1 },
  }, { error: 'CITATION' })
  const notice = pending.find(row => row.key === 'notice_days')
  const effective = pending.find(row => row.key === 'effective_date')
  const decide = { agreementId: supply.id, termId: effective.id, decision: 'confirm' }
  await counsel.command('term.decide', { ...decide, citation: { quote, page: 2 } }, { error: 'CITATION' })
  await counsel.command('term.decide', { ...decide, citation: { quote: 'Words missing from the PDF', page: 1 } }, { error: 'CITATION' })
  await counsel.command('term.decide', { ...decide, citation: { quote: 'The term starts 2022-03-01', page: 1 } })
  const citation = JSON.parse((await owner.state()).terms.find(row => row.id === effective.id).citation)
  assert.equal(citation.sourceSha256, sha(sourceFiles['vendors/Supply.pdf']))
  assert.equal(citation.checkedText, true)
  await h.scheduled(clock)
  assert.ok((await owner.state()).pdfRenditions.some(row => row.agreement_id === supply.id && row.status === 'ready'))
  await counsel.command('term.decide', { agreementId: supply.id, termId: notice.id, decision: 'confirm' }, { error: 'INVALID' })
  for (const term of pending.filter(row => row.id !== effective.id && row.id !== notice.id)) {
    await counsel.command('term.decide', { agreementId: supply.id, termId: term.id, decision: 'confirm', citation: { quote, page: 1 } })
  }
  assert.ok((await owner.state()).renewals.every(row => !row.deadline_date))
  await counsel.command('term.decide', { agreementId: supply.id, termId: notice.id, decision: 'confirm', citation: { quote, page: 1 } })
  state = await owner.state()
  assert.deepEqual(state.renewals.map(row => [row.agreement_id, row.deadline_date]), [[supply.id, '2026-12-30']])
  assert.equal(JSON.parse(state.terms.find(row => row.id === notice.id).citation).importedSource.path, 'vendors/Supply.pdf')
  await owner.command('import.undo', { batchId: reviewed.id, version: batch(state, dry).version, reason: 'This agreement is now in use' }, { error: 'IMPORT_DEPENDENCY' })

  const unusedPdf = pdf('Separate unused archive')
  const unusedZip = zip([['Trial.pdf', unusedPdf]])
  const unused = await owner.command('import.preview', { kit: payload.kit, label: 'Unused trial', archive: file('trial.zip', unusedZip) })
  assert.deepEqual(unused.counts, { files: 1, import: 1, duplicate: 0, unreadable: 0, needsReview: 1 })
  assert.equal((await owner.command('import.apply', applyPayload(batch(await owner.state(), unused)))).status, 'applied')
  state = await owner.state()
  const trialOriginal = state.artifacts.find(row => row.filename === 'Trial.pdf')
  const trial = state.agreements.find(row => row.id === trialOriginal.agreement_id)
  assert.equal(trial.title, 'Trial')
  const other = await owner.command('import.preview', {
    kit: payload.kit, label: 'Other archive without metadata',
    archive: file('other.zip', zip([['Other.pdf', pdf('Another independently imported agreement')]])),
  })
  assert.equal((await owner.command('import.apply', applyPayload(batch(await owner.state(), other)))).status, 'applied')
  state = await owner.state()
  assert.notEqual(state.agreements.find(row => row.title === 'Other').party_id, trial.party_id)
  assert.equal((await owner.command('import.undo', { batchId: unused.batchId, version: batch(state, unused).version, reason: 'Unused trial' })).status, 'undone')
  state = await owner.state()
  assert.equal(batch(state, unused).status, 'undone')
  assert.equal(batch(state, other).status, 'applied')
  assert.equal(state.agreements.length, 3)
  assert.equal(state.artifacts.length, 3)
  assert.equal((await owner.request('/api/locket/files/' + trialOriginal.id)).status, 404)
  const exported = await (await owner.request('/api/locket/export')).json()
  const generation = exported.records.lk_renewal_generations.find(row => row.agreement_id === supply.id && row.superseded_at === null)
  const source = JSON.parse(generation.sources).find(row => row.id === notice.id)
  assert.equal(JSON.parse(source.citation).sourceSha256, sha(sourceFiles['vendors/Supply.pdf']))
  for (const [result, filename, bytes] of [[dry, 'legacy.zip', archive], [dry, 'metadata.csv', manifest], ...members.map(([name, bytes]) => [dry, name, bytes]), [unused, 'trial.zip', unusedZip], [unused, 'Trial.pdf', unusedPdf]]) {
    const journal = exported.importJournal.find(row => row.batchId === result.batchId)
    const retained = journal.originals.find(row => row.kind === 'artifact' && row.name === filename)
    assert.equal(retained.sha256, sha(bytes))
    assert.deepEqual(Buffer.from(retained.original.base64, 'base64'), bytes)
  }
  const retry = await owner.command('import.preview', { kit: payload.kit, label: 'Re-import after undo', archive: file('trial.zip', unusedZip) })
  assert.equal(retry.counts.import, 1)
})

async function blocksAPreviouslyErased(t) {
  const h = await installation()
  t.after(() => h.close())
  const { owner } = h
  const address = 'erased@example.test'
  const document = await PDFDocument.create()
  document.addPage().drawText(`Legacy contact: ${address}`)
  document.addPage()
  const payload = {
    kit: 'repository-zip', label: 'Mixed PDF',
    archive: file('mixed.zip', zip([['mixed.pdf', await document.save()]])),
  }
  const dry = await owner.command('import.preview', payload)
  await owner.command('party.save', { name: 'Former supplier', kind: 'supplier', email: address })
  const request = await owner.command('person.erase.preview', erasureRequest(address))
  await owner.command('person.erase', erasureConfirmation(request, address, []))
  await owner.command('import.apply', applyPayload(batch(await owner.state(), dry)), { error: 'ERASED_CONTACT' })
  await owner.command('import.preview', payload, { error: 'ERASED_CONTACT' })
  const state = await owner.state()
  assert.equal(state.imports.length, 1)
  assert.deepEqual(state.agreements, [])
}

async function resumesAReviewedZIP(t) {
  const h = await installation()
  t.after(() => h.close())
  const { owner } = h
  const members = Array.from({ length: 9 }, (_, i) => [`Agreement ${i + 1}.docx`, docx([`Agreement fixture ${i + 1}`])])
  const archive = file('agreements.zip', zip(members))
  const preview = (label, source = archive) => owner.command('import.preview', { kit: 'repository-zip', label, archive: source })
  const apply = async dry => owner.command('import.apply', applyPayload(batch(await owner.state(), dry)))
  const undo = async dry => owner.command('import.undo', { batchId: dry.batchId, version: batch(await owner.state(), dry).version, reason: 'Test batch unused' })

  const original = await preview('Reviewed first')
  const progress = await apply(original)
  assert.deepEqual(progress.job, { state: 'applying', checkpoint: 8, total: 9 })
  assert.equal((await owner.state()).artifacts.length, 8)

  const other = await preview('Concurrent move-in', file('last.zip', zip([members.at(-1)])))
  assert.equal((await apply(other)).status, 'applied')
  await owner.command('import.apply', applyPayload(batch(await owner.state(), original)), { error: 'IMPORT_STALE' })
  assert.equal((await undo(original)).status, 'undone')
  const remaining = await owner.state()
  assert.deepEqual(remaining.artifacts.map(row => row.filename), ['Agreement 9.docx'])
  assert.equal(remaining.agreements.length, 1)
  const exported = await (await owner.request('/api/locket/export')).json()
  const originals = exported.importJournal.find(row => row.batchId === original.batchId).originals
  assert.deepEqual(originals.filter(row => row.kind === 'artifact').map(row => row.name).sort(),
    ['agreements.zip', ...members.map(([name]) => name)].sort())
  assert.equal((await undo(other)).status, 'undone')

  const retry = await preview('Reviewed again')
  assert.equal(retry.counts.import, members.length)
  assert.equal((await apply(retry)).status, 'applying')
  assert.equal((await apply(retry)).status, 'applied')
  assert.equal((await owner.state()).artifacts.length, members.length)
}

test("REPO-003 fences erased data and safely resumes or discards reviewed repository ZIP batches", t => exerciseScenarios(t, [
  ['REPO-003 blocks a previously erased address on the readable page of a mixed PDF', blocksAPreviouslyErased],
  ['REPO-003 resumes a reviewed ZIP or discards its unused checkpoint after a conflict', resumesAReviewedZIP],
]))
