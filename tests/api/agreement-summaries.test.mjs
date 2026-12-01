import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { installation } from './harness.mjs'
import { agreement, executed, file, find, library, pdf } from './setup.mjs'
import { summaryExpected, summaryText } from './agreement-summary-fixture.mjs'
import { fieldSpec, metadataAgreement, metadataFields, metadataText } from './custom-metadata-fixture.mjs'

test('REVIEW-007 saves cited agreement snapshots with models disabled, flags corrections and enforces current access', async t => {
 const h = await installation({
  bindings: { AI_ENABLED: 'false', LOCKET_MODEL_SIMULATION: 'false' },
  outboundResponse: () => assert.fail('A local summary must not contact an external provider'),
 })
 t.after(() => h.close())
 const owner = h.owner
 const viewer = await h.invite('summary-viewer@example.test', 'viewer')
 const endQuote = 'The agreement ends December 31, 2027.'
 const agreementText = summaryText + '\n' + endQuote
 const account = await (await owner.request('/auth/session')).json()
 const created = await owner.command('legacy.import', {
  title: 'Recorded terms MSA', type: 'supplier', party: { name: 'Synthetic Supplier', kind: 'supplier' },
  restricted: true, sourceSystem: 'Shared drive', sourceId: 'recorded-summary',
  signed: true, text: agreementText, file: file('recorded.pdf', pdf(agreementText)),
 })
 const propose = (key, value, quote) => owner.command('term.propose', { agreementId: created.id, key, value, citation: { quote } })
 const confirm = termId => owner.command('term.decide', { agreementId: created.id, termId, decision: 'confirm' })
 const notice = summaryExpected[8][2], renewal = summaryExpected[7][2], duty = summaryExpected[3][2]
 const noticeTerm = await propose('notice_days', '60', notice)
 await confirm(noticeTerm.id)
 const renewalTerm = await propose('renewal_term_months', '12', renewal)
 const obligation = await owner.command('obligation.add', {
  agreementId: created.id, description: 'Provide support', ownerId: account.operator.id,
  recurrence: 'monthly', dueDate: '2027-01-01', citation: { quote: duty },
 })
 await owner.command('obligation.update', {
  agreementId: created.id, version: (await find(owner, created.id)).version, obligationId: obligation.id, action: 'confirm',
 })
 const read = async (id, client = owner) => {
  const r = await client.request('/api/locket/summaries/' + id)
  assert.equal(r.status, 200)
  return r.json()
 }
 const save = async (id, commandId = randomUUID()) => owner.command('summary.save', {
  agreementId: id, version: (await find(owner, id)).version,
 }, { commandId })
 await owner.command('model.run', { agreementId: created.id, task: 'summaries', consent: true }, { error: 'AI_DISABLED' })
 const before = await owner.state(), commandId = randomUUID()
 const snapshot = await save(created.id, commandId)
 assert.deepEqual(await save(created.id, commandId), snapshot)
 const original = await read(snapshot.id)
 assert.equal(original.source, 'recorded')
 assert.equal(original.version_id, created.versionId)
 assert.equal(original.stale, false)
 const { lines } = JSON.parse(original.content)
 const line = id => lines.find(l => l.id === id)
 const checkPassage = (summaryLine, quote) => {
  assert.equal(summaryLine.citations[0].quote, quote)
  const start = summaryText.indexOf(quote)
  assert.equal(summaryLine.citations[0].href, `#agreement/${created.id}/versions/1/${start}/${start + quote.length}`)
 }
 assert.equal(line(noticeTerm.id).status, 'confirmed')
 assert.equal(line(noticeTerm.id).value, '60 days')
 checkPassage(line(noticeTerm.id), notice)
 assert.equal(line(renewalTerm.id).status, 'proposed')
 checkPassage(line(renewalTerm.id), renewal)
 assert.equal(line(obligation.id).status, 'confirmed')
 assert.match(line(obligation.id).value, /Provide support.*Repeats monthly/)
 checkPassage(line(obligation.id), duty)
 assert.deepEqual(line('notice_deadline'), { id: 'notice_deadline', label: 'Notice deadline', status: 'missing', value: 'No value recorded.', citations: [] })
 assert.equal(line('liability').status, 'missing')
 const after = await owner.state()
 assert.deepEqual(after.terms, before.terms)
 assert.deepEqual(after.obligations, before.obligations)
 assert.deepEqual(after.renewals, before.renewals)
 assert.deepEqual(after.models.outputs, [])
 assert.deepEqual(after.summaries, [original])

 assert.equal((await viewer.request('/api/locket/summaries/' + snapshot.id)).status, 404)
 assert.deepEqual((await viewer.state()).summaries, [])
 await owner.command('access.set', { agreementId: created.id, operatorId: viewer.id, grant: 'grant' })
 assert.deepEqual(await read(snapshot.id, viewer), original)
 await viewer.command('summary.save', { agreementId: created.id, version: (await find(viewer, created.id)).version }, { error: 'FORBIDDEN' })
 await owner.command('repository.access', { version: 0, enabled: false, grants: [], hiddenFields: [{ role: 'viewer', fields: ['value'] }] })
 assert.equal((await viewer.request('/api/locket/summaries/' + snapshot.id)).status, 403)
 assert.deepEqual((await viewer.state()).summaries, [])
 await owner.command('repository.access', { version: 1, enabled: false, grants: [], hiddenFields: [] })
 await owner.command('access.set', { agreementId: created.id, operatorId: viewer.id, grant: 'revoke' })
 assert.equal((await viewer.request('/api/locket/summaries/' + snapshot.id)).status, 404)

 const corrected = await propose('notice_days', '30', notice)
 await confirm(corrected.id)
 assert.deepEqual(await read(snapshot.id), { ...original, stale: true })
 const updated = await read((await save(created.id)).id)
 assert.equal(updated.stale, false)
 assert.equal(JSON.parse(updated.content).lines.find(l => l.id === corrected.id).value, '30 days')
 assert.ok(!JSON.parse(updated.content).lines.some(l => l.id === noticeTerm.id))
 const endTerm = await propose('end_date', '2027-12-31', endQuote)
 await confirm(endTerm.id)
 const dated = await read((await save(created.id)).id)
 const deadline = JSON.parse(dated.content).lines.find(l => l.id === 'notice_deadline')
 assert.equal(deadline.status, 'recorded')
 assert.equal(deadline.value, 'Wed Dec 1, 2027')
 assert.deepEqual(new Set(deadline.citations.map(c => c.quote)), new Set([notice, endQuote]))
 await owner.command('version.upload', {
  agreementId: created.id, version: (await find(owner, created.id)).version, kind: 'upload',
  text: agreementText, file: file('recorded-v2.pdf', pdf(agreementText)),
 })
 assert.deepEqual(await read(dated.id), { ...dated, stale: true })

 const team = { counsel: owner, requester: owner, approver: owner }
 const lib = await library(h, team)
 const negotiation = await agreement(h, team, lib, { clause: 'net45' })
 const v = (await owner.state()).versions.find(v => v.agreement_id === negotiation)
 const quote = 'Payment terms: invoices are payable within 45 days.', start = v.text.indexOf(quote)
 const finding = await owner.command('deviation.add', {
  agreementId: negotiation, versionId: v.id, clauseKey: 'payment', result: 'breached', quote,
  start, end: start + quote.length, explanation: 'Supplier requested Net 45.', questions: [],
 })
 const version = async () => (await find(owner, negotiation)).version
 await owner.command('agreement.submit', { agreementId: negotiation, version: await version() })
 const pending = await read((await save(negotiation)).id)
 assert.equal(JSON.parse(pending.content).lines.find(l => l.id === 'exceptions').status, 'missing')
 await owner.command('approval.decide', {
  agreementId: negotiation, version: await version(), versionId: v.id,
  kind: 'exception', deviationId: finding.id, decision: 'approved', reason: 'Accepted Net 45 for this supplier.',
 })
 assert.deepEqual(await read(pending.id), { ...pending, stale: true })
 const accepted = await read((await save(negotiation)).id)
 const exception = JSON.parse(accepted.content).lines.find(l => l.status === 'accepted')
 assert.equal(exception.value, 'Supplier requested Net 45.')
 assert.deepEqual(exception.citations.map(c => c.href), [
  `#agreement/${negotiation}/versions/1/${start}/${start + quote.length}`, `#agreement/${negotiation}/approvals`,
 ])
 assert.equal(exception.citations[0].quote, quote)
 const signed = await executed(h, team, lib, { title: 'Signed summary fixture' })
 const signedQuote = 'Payment terms: invoices are payable within 30 days.'
 const signedTerm = await owner.command('term.propose', {
  agreementId: signed.id, key: 'payment_terms', value: 'Net 30', citation: { quote: signedQuote },
 })
 const signedState = await owner.state()
 const signedFile = signedState.executions.find(e => e.agreement_id === signed.id).signed_artifact_id
 const signedSummary = await read((await save(signed.id)).id)
 const signedLine = JSON.parse(signedSummary.content).lines.find(l => l.id === signedTerm.id)
 assert.deepEqual(signedLine.citations, [{
  href: '/api/locket/files/' + signedFile, label: 'Download cited PDF (page 1)', quote: signedQuote,
 }])
 assert.equal((await owner.request(signedLine.citations[0].href)).status, 200)
 const archive = await (await owner.request('/api/locket/export')).json()
 assert.equal(archive.records.lk_agreement_summaries.find(r => r.id === snapshot.id).content, original.content)
})

test('Recorded summaries distinguish the agreement value from confirmed custom terms', async t => {
 const h = await installation()
 t.after(() => h.close())
 const owner = h.owner
 const { yes, cost } = await metadataFields(owner)
 const budget = await owner.command('field.save', fieldSpec('Budget', 'money'))
 const a = await metadataAgreement(owner, {})
 const version = async () => (await find(owner, a.id)).version
 await owner.command('request.update', { agreementId: a.id, version: await version(), value: '100.00', currency: 'GBP', usdRate: '1.25' })
 const proposal = await owner.command('proposal.prepare', {
  kind: 'custom_fields', evidence: [metadataText],
  payload: { agreementId: a.id, versionId: a.versionId, values: { [yes]: true, [cost]: 'Operations', [budget.id]: '1200.50' },
   citation: { quote: metadataText, start: 0, end: metadataText.length } },
 })
 await owner.command('proposal.decide', { proposalId: proposal.id, decision: 'approve' })
 const { id } = await owner.command('summary.save', { agreementId: a.id, version: await version() })
 const read = async () => (await owner.state()).summaries.find(s => s.id === id)
 const saved = await read()
 const lines = JSON.parse(saved.content).lines
 assert.deepEqual(lines.find(l => l.id === 'agreement-value'), {
  id: 'agreement-value', label: 'Agreement value', value: '£100.00 GBP ($125.00 USD)', status: 'recorded',
  citations: [{ href: `#agreement/${a.id}/details`, label: 'Agreement details' }],
 })
 for (const [label, value] of [['Budget', '$1,200.50 USD'], ['Cost center', 'Operations'], ['Data processing', 'Yes']]) {
  const line = lines.find(l => l.label === label)
  assert.equal(line.value, value)
  assert.equal(line.status, 'confirmed')
  assert.equal(line.citations[0].quote, metadataText)
 }
 assert.equal(saved.stale, false)
 await owner.command('request.update', { agreementId: a.id, version: await version(), value: '0', currency: 'USD' })
 assert.deepEqual(await read(), { ...saved, stale: true })
})
