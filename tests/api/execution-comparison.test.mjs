import assert from 'node:assert/strict'
import test from 'node:test'
import { installation } from './harness.mjs'
import { file, pdf } from './files.mjs'
import { executionFieldsPdf } from './execution-fields-fixture.mjs'
import { approvePacket, configurePacket, digest, preparePacket, recipient } from './signature-packet-fixture.mjs'

const agreement = async (client, id) => (await client.state()).agreements.find(a => a.id === id)
const textCheck = result => result.checks.find(c => c.check === 'text')

async function sentOrderPacket(h, label) {
  const msaText = `Master services agreement for ${label}.`
  const orderText = `Order form for ${label}. Annual fee USD 12000.`
  const msa = pdf(msaText), order = pdf(orderText)
  const { id } = await h.owner.command('request.create', { title: label, type: 'nda', restricted: true, party: { name: label, kind: 'customer' }, file: file('MSA.pdf', msa), text: msaText })
  const add = async (name, bytes) => {
    const a = await agreement(h.owner, id)
    return (await h.owner.command('package.document.add', { agreementId: id, version: a.version, file: file(name, bytes) })).artifactId
  }
  const orderId = await add('Order form.pdf', order)
  const referenceId = await add('Reference.pdf', pdf('Instructions for the signers'))
  await configurePacket(h.owner, id, { documents: [{ artifactId: orderId, purpose: 'sign' }, { artifactId: referenceId, purpose: 'reference' }] })
  await approvePacket(h.owner, id)
  const pkg = await preparePacket(h.owner, id)
  const envelopeId = `ENV-${id}`
  await h.owner.command('package.sent', { agreementId: id, version: (await agreement(h.owner, id)).version, packageId: pkg.packageId, envelopeId })
  const a = await agreement(h.owner, id)
  const payload = {
    agreementId: id, version: a.version, envelopeId, executedOn: '2026-10-20', documentConfirmed: true,
    signers: [{ name: recipient.name, email: recipient.email }], signed: file('returned-msa.pdf', msa),
    certificate: file('certificate.pdf', pdf(`Provider certificate for ${label}`)),
  }
  return { id, orderId, referenceId, order, orderText, payload }
}

test('EXEC-001 reconciles the MSA and order form together and holds a missing or changed order form', async t => {
  const h = await installation(); t.after(() => h.close())
  const counsel = await h.invite('packet-counsel@example.test', 'counsel')
  const viewer = await h.invite('packet-viewer@example.test', 'viewer')
  for (const scenario of ['matching', 'missing', 'changed']) {
    const f = await sentOrderPacket(h, `${scenario} packet`)
    const returned = scenario === 'changed' ? pdf(f.orderText.replace('12000', '18000')) : f.order
    const entry = { documentId: f.orderId, file: file('signed-order.pdf', returned) }
    if (scenario === 'matching') {
      await h.owner.command('execution.record', { ...f.payload, returnedDocuments: [{ ...entry, documentId: f.referenceId }] }, { error: 'PACKET_DOCUMENT' })
      await h.owner.command('execution.record', { ...f.payload, returnedDocuments: [entry, entry] }, { error: 'PACKET_DOCUMENT' })
      await h.owner.command('execution.record', { ...f.payload, returnedDocuments: [{ ...entry, file: f.payload.signed }] }, { error: 'DUPLICATE_EXECUTION' })
    }
    const payload = { ...f.payload, returnedDocuments: scenario === 'missing' ? [] : [entry] }
    const commandId = crypto.randomUUID()
    const result = await h.owner.command('execution.record', payload, { commandId })
    assert.deepEqual(await h.owner.command('execution.record', payload, { commandId }), result)
    const packet = result.checks.find(c => c.check === 'packet_documents')
    assert.deepEqual(packet.documents.map(d => [d.documentId, d.filename]), [['main', 'MSA.pdf'], [f.orderId, 'Order form.pdf']])
    assert.equal(packet.documents[0].comparison.text.comparison.status, 'matched')
    const order = packet.documents[1]
    assert.equal(order.comparison?.text.comparison.status ?? 'missing', scenario === 'matching' ? 'matched' : scenario)
    assert.equal(packet.ok, scenario === 'matching')
    assert.equal(result.status, scenario === 'matching' ? 'reconciled' : 'needs_review')
    const state = await h.owner.state()
    const a = state.agreements.find(a => a.id === f.id)
    assert.equal(a.status, scenario === 'matching' ? 'executed' : 'out_for_signature')
    const execution = state.executions.find(e => e.id === result.executionId)
    assert.deepEqual(JSON.parse(execution.checks), result.checks)
    assert.equal(packet.documents[0].returnedArtifactId, execution.signed_artifact_id)
    assert.ok(!(await viewer.state()).executions.some(e => e.id === execution.id))
    if (scenario === 'missing') assert.equal(order.returnedArtifactId, null)
    else {
      const response = await h.owner.request('/api/locket/files/' + order.returnedArtifactId)
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('x-locket-sha256'), digest(returned))
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), returned)
      assert.equal((await viewer.request('/api/locket/files/' + order.returnedArtifactId)).status, 404)
      const archive = await (await h.owner.request('/api/locket/export')).json()
      assert.deepEqual(Buffer.from(archive.files.find(f => f.id === order.returnedArtifactId).base64, 'base64'), returned)
    }
    if (scenario !== 'matching') {
      await h.owner.command('execution.record', { ...payload, version: a.version }, { error: 'DUPLICATE_EXECUTION' })
      const resolution = { agreementId: a.id, version: a.version, executionId: result.executionId, reason: 'Counsel reviewed the separate order form evidence.' }
      await viewer.command('execution.resolve', resolution, { error: 'FORBIDDEN' })
      await counsel.command('execution.resolve', resolution)
      assert.equal((await agreement(h.owner, f.id)).status, 'executed')
    }
  }
})

async function sent(h, label, { pages = 1, restricted = false, makePdf = pdf } = {}) {
  const text = `Agreement ${label}. Liability cap is USD 100000.`
  const approved = await makePdf(text, pages)
  const request = await h.owner.command('request.create', { title: label, type: 'nda', restricted, party: { name: `${label} counterparty`, kind: 'customer' }, file: file('approved.pdf', approved), text })
  let a = await agreement(h.owner, request.id)
  await h.owner.command('agreement.submit', { agreementId: a.id, version: a.version })
  a = await agreement(h.owner, a.id)
  await h.owner.command('approval.decide', { agreementId: a.id, version: a.version, versionId: a.current_version_id, kind: 'commercial', decision: 'approved' })
  a = await agreement(h.owner, a.id)
  const pkg = await h.owner.command('package.prepare', { agreementId: a.id, version: a.version, provider: 'docusign', recipients: [{ name: 'Alex', email: 'alex@example.test', action: 'sign' }] })
  a = await agreement(h.owner, a.id)
  const envelopeId = `ENV-${a.id}`
  await h.owner.command('package.sent', { agreementId: a.id, version: a.version, packageId: pkg.packageId, envelopeId })
  a = await agreement(h.owner, a.id)
  const payload = signed => ({ agreementId: a.id, version: a.version, envelopeId, executedOn: '2026-10-20', documentConfirmed: true, signers: [{ name: 'Alex', email: 'alex@example.test' }], signed: file('returned.pdf', signed), certificate: file('certificate.pdf', pdf(`Provider certificate ${label}`)) })
  return { a, approved, text, pkg, payload }
}

// A valid PDF page containing only graphics: preserve the object lengths and
// xref offsets while replacing the text drawing stream with a filled rectangle.
function graphicsPdf() {
  return Buffer.from(pdf('Scanned page without a text layer').toString('latin1').replace(/stream\n([^]*?)\nendstream/g, (_, stream) => `stream\n${'q 0 g 20 20 100 100 re f Q'.padEnd(stream.length, ' ')}\nendstream`), 'latin1')
}

test('AGENT-006 changed liability text holds execution until counsel accepts; evidence and archive retain comparison', async t => {
  const h = await installation(); t.after(() => h.close())
  const counsel = await h.invite('counsel@example.test', 'counsel')
  const f = await sent(h, 'Changed liability', { restricted: true })
  const returned = pdf(f.text.replace('100000', '1000000'))
  const result = await h.owner.command('execution.record', f.payload(returned))
  assert.equal(result.status, 'needs_review')
  const check = textCheck(result)
  assert.equal(check.ok, false)
  assert.equal(check.comparison.status, 'changed')
  assert.equal(check.comparison.approvedPages, 1)
  assert.equal(check.comparison.signedPages, 1)
  assert.deepEqual(check.comparison.differences, [{ page: 1, approved: `${f.text} - page 1`, signed: `${f.text.replace('100000', '1000000')} - page 1` }])
  assert.equal((await agreement(h.owner, f.a.id)).status, 'out_for_signature')
  await h.owner.command('term.propose', { agreementId: f.a.id, key: 'end_date', value: '2027-12-31', citation: { page: 1, quote: 'Liability cap' } }, { error: 'NOT_EXECUTED' })
  await h.owner.command('obligation.add', { agreementId: f.a.id, ownerId: counsel.id, description: 'Pay the revised amount', recurrence: 'none', citation: { page: 1, quote: 'Liability cap' } }, { error: 'NOT_EXECUTED' })
  let state = await h.owner.state()
  assert.equal(state.terms.filter(x => x.agreement_id === f.a.id).length, 0)
  assert.equal(state.obligations.filter(x => x.agreement_id === f.a.id).length, 0)
  const execution = state.executions.find(e => e.id === result.executionId)
  assert.deepEqual(JSON.parse(execution.checks), result.checks)
  for (const [id, bytes] of [[f.pkg.pdfArtifactId, f.approved], [execution.signed_artifact_id, returned]]) {
    const response = await h.owner.request(`/api/locket/files/${id}`)
    assert.equal(response.status, 200)
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes)
  }
  const current = await agreement(counsel, f.a.id)
  await counsel.command('execution.resolve', { agreementId: f.a.id, version: current.version, executionId: result.executionId, reason: '' }, { error: 'INVALID' })
  const reason = 'Counsel reviewed the changed liability cap and accepts the negotiated increase.'
  await counsel.command('execution.resolve', { agreementId: f.a.id, version: current.version, executionId: result.executionId, reason })
  state = await h.owner.state()
  assert.equal(state.agreements.find(a => a.id === f.a.id).status, 'executed')
  const accepted = state.executions.find(e => e.id === result.executionId)
  assert.equal(accepted.status, 'accepted')
  assert.equal(accepted.resolved_by, counsel.id)
  assert.equal(accepted.resolution, reason)
  assert.deepEqual(JSON.parse(accepted.checks), result.checks)
  assert.ok(state.audit.some(e => e.agreement_id === f.a.id && e.action === 'execution.accept' && e.actor_id === counsel.id && e.summary.includes(reason)))
  const archive = await (await h.owner.request('/api/locket/export')).json()
  assert.deepEqual(JSON.parse(archive.records.lk_executions.find(e => e.id === result.executionId).checks), result.checks)
  assert.equal(archive.records.lk_executions.find(e => e.id === result.executionId).resolution, reason)
  assert.deepEqual(Buffer.from(archive.files.find(f => f.id === execution.signed_artifact_id).base64, 'base64'), returned)
})

test('AGENT-006 extracted terms and obligations reconcile with the signed PDF text, not the approved wording', async t => {
  const h = await installation(); t.after(() => h.close())
  const counsel = await h.invite('terms-counsel@example.test', 'counsel')
  const f = await sent(h, 'Term reconciliation')
  const result = await h.owner.command('execution.record', f.payload(pdf(f.text.replace('100000', '1000000'))))
  let a = await agreement(counsel, f.a.id)
  await counsel.command('execution.resolve', { agreementId: a.id, version: a.version, executionId: result.executionId, reason: 'Counsel accepts the negotiated cap.' })
  a = await agreement(h.owner, f.a.id)
  // The approved version text still says USD 100000; the signed document does not.
  const approvedOnly = { quote: 'Liability cap is USD 100000.' }
  const term = { agreementId: a.id, key: 'payment_terms', value: 'Liability cap USD 1000000' }
  await h.owner.command('term.propose', { ...term, citation: approvedOnly }, { error: 'CITATION' })
  await h.owner.command('obligation.add', { agreementId: a.id, ownerId: counsel.id, description: 'Track the liability cap', recurrence: 'none', citation: approvedOnly }, { error: 'CITATION' })
  await h.owner.command('term.propose', { ...term, citation: { quote: 'Liability cap is USD 1000000.', page: 2 } }, { error: 'CITATION' })
  const proposed = await h.owner.command('term.propose', { ...term, citation: { quote: 'Liability   cap is USD 1000000.' } })
  await h.owner.command('obligation.add', { agreementId: a.id, ownerId: counsel.id, description: 'Track the liability cap', recurrence: 'none', citation: { quote: 'USD 1000000', page: 1 } })
  const state = await h.owner.state()
  const signedCitation = { source: 'signed-pdf-text', executionId: result.executionId, versionId: a.current_version_id, page: 1 }
  assert.deepEqual(JSON.parse(state.terms.find(x => x.id === proposed.id).citation), { ...signedCitation, quote: 'Liability   cap is USD 1000000.' })
  assert.deepEqual(JSON.parse(state.obligations.find(x => x.agreement_id === a.id).citation), { ...signedCitation, quote: 'USD 1000000' })
  // A signed PDF without readable text cannot be checked: the citation says so instead of claiming a match.
  const scanned = await sent(h, 'Scanned return')
  const held = await h.owner.command('execution.record', scanned.payload(graphicsPdf()))
  let s = await agreement(counsel, scanned.a.id)
  await counsel.command('execution.resolve', { agreementId: s.id, version: s.version, executionId: held.executionId, reason: 'Counsel compared the scanned pages by eye.' })
  s = await agreement(h.owner, scanned.a.id)
  const unread = await h.owner.command('term.propose', { agreementId: s.id, key: 'governing_law', value: 'Delaware', citation: { quote: 'Liability cap is USD 100000.' } })
  assert.deepEqual(JSON.parse((await h.owner.state()).terms.find(x => x.id === unread.id).citation), { source: 'version-text', versionId: s.current_version_id, quote: 'Liability cap is USD 100000.', page: null, signedText: 'unreadable', executionId: held.executionId })
})

test('AGENT-006 unchanged PDF text executes automatically, including whitespace-only differences', async t => {
  const h = await installation(); t.after(() => h.close())
  for (const whitespace of [false, true]) {
    const f = await sent(h, whitespace ? 'Whitespace only' : 'Clean signed return')
    const bytes = whitespace ? pdf(f.text.replace('Liability cap', 'Liability   cap')) : f.approved
    const result = await h.owner.command('execution.record', f.payload(bytes))
    assert.equal(result.status, 'reconciled')
    assert.equal(textCheck(result).ok, true)
    assert.equal(textCheck(result).comparison.status, 'matched')
    assert.deepEqual(textCheck(result).comparison.differences, [])
    assert.equal((await agreement(h.owner, f.a.id)).status, 'executed')
    assert.ok((await h.owner.state()).audit.some(e => e.action === 'execution.record' && e.agreement_id === f.a.id))
  }
})

test('AGENT-006 missing pages and PDFs without readable text never silently execute', async t => {
  const h = await installation(); t.after(() => h.close())
  const missing = await sent(h, 'Missing second page', { pages: 2 })
  const result = await h.owner.command('execution.record', missing.payload(pdf(missing.text)))
  assert.equal(result.status, 'needs_review')
  const comparison = textCheck(result).comparison
  assert.equal(comparison.status, 'changed')
  assert.equal(comparison.approvedPages, 2)
  assert.equal(comparison.signedPages, 1)
  assert.ok(comparison.differences.some(d => d.page === 2 && d.approved.includes('Liability cap') && d.signed === ''))
  assert.equal((await agreement(h.owner, missing.a.id)).status, 'out_for_signature')
  for (const [label, bytes] of [['Graphics only', graphicsPdf()], ['Unreadable PDF', Buffer.from('%PDF-1.4\nnot a readable document\n%%EOF')]]) {
    const f = await sent(h, label)
    const held = await h.owner.command('execution.record', f.payload(bytes))
    assert.equal(held.status, 'needs_review')
    assert.equal(textCheck(held).ok, false)
    assert.equal(textCheck(held).comparison.status, 'unreadable')
    assert.ok(textCheck(held).comparison.reason)
    assert.equal((await agreement(h.owner, f.a.id)).status, 'out_for_signature')
  }
})

test('AGENT-006 authority, restricted evidence and stale revisions remain enforced', async t => {
  const h = await installation(); t.after(() => h.close())
  const viewer = await h.invite('viewer@example.test', 'viewer')
  const agent = await h.invite('agent@example.test', 'agent')
  const requester = await h.invite('requester@example.test', 'requester')
  const counsel = await h.invite('resolver@example.test', 'counsel')
  const f = await sent(h, 'Authority and stale revision')
  const payload = f.payload(pdf(f.text.replace('100000', '100001')))
  await viewer.command('execution.record', payload, { error: 'FORBIDDEN' })
  await agent.command('execution.record', payload, { error: 'FORBIDDEN' })
  // The revision before the signature handoff is no longer current.
  await h.owner.command('execution.record', { ...payload, version: f.a.version - 1 }, { error: 'STALE' })
  assert.equal((await h.owner.state()).executions.filter(e => e.agreement_id === f.a.id).length, 0)
  const result = await h.owner.command('execution.record', payload)
  let a = await agreement(h.owner, f.a.id)
  const resolve = { agreementId: a.id, version: a.version, executionId: result.executionId, reason: 'Reviewed changed cap.' }
  for (const client of [viewer, agent, requester]) await client.command('execution.resolve', resolve, { error: 'FORBIDDEN' })
  await counsel.command('execution.resolve', { ...resolve, version: a.version - 1 }, { error: 'STALE' })
  assert.equal((await agreement(h.owner, f.a.id)).status, 'out_for_signature')
  await counsel.command('execution.resolve', resolve)
  const hidden = await sent(h, 'Restricted comparison', { restricted: true })
  const held = await h.owner.command('execution.record', hidden.payload(pdf(hidden.text.replace('100000', '900000'))))
  const state = await viewer.state()
  assert.ok(!state.agreements.some(a => a.id === hidden.a.id))
  assert.ok(!state.executions.some(e => e.id === held.executionId))
  const evidence = (await h.owner.state()).executions.find(e => e.id === held.executionId)
  assert.equal((await viewer.request(`/api/locket/files/${evidence.signed_artifact_id}`)).status, 404)
})


test('AGENT-006 required signature/initial fields hold incomplete returns and retain unverified structural evidence', async t => {
  const h = await installation(); t.after(() => h.close())
  const counsel = await h.invite('field-counsel@example.test', 'counsel')
  const viewer = await h.invite('field-viewer@example.test', 'viewer')
  const scenarios = [
    ['Both empty', {}, {}, 'incomplete', ['empty', 'empty']],
    ['Missing initials', {}, { signature: 'present' }, 'incomplete', ['present', 'empty']],
    ['Missing signature', {}, { initials: 'AP' }, 'incomplete', ['empty', 'present']],
    ['Removed fields', {}, { signature: null, initials: null }, 'incomplete', ['missing', 'missing']],
    ['Required flags removed', {}, { required: false }, 'incomplete', ['empty', 'empty']],
    ['Zero signature bytes', {}, { signature: 'zero', initials: 'AP' }, 'incomplete', ['empty', 'present']],
    ['Malformed byte ranges', {}, { signature: 'malformed', initials: 'AP' }, 'incomplete', ['unreadable', 'present']],
    ['New required fields', { signature: null, initials: null }, {}, 'incomplete', ['empty', 'empty']],
    ['Unsupported XFA', {}, { xfa: true }, 'unavailable', []],
    ['Duplicate names', {}, { duplicate: true }, 'unavailable', []],
    ['Values present', {}, { signature: 'present', initials: 'AP' }, 'present', ['present', 'present']],
    ['Optional fields only', { required: false }, { required: false }, 'not_detected', []],
  ]
  for (const [label, before, after, status, values] of scenarios) {
    const f = await sent(h, label, { restricted: true, makePdf: text => executionFieldsPdf(text, before) })
    const returned = await executionFieldsPdf(f.text, after)
    const commandId = crypto.randomUUID()
    const result = await h.owner.command('execution.record', f.payload(returned), { commandId })
    assert.deepEqual(await h.owner.command('execution.record', f.payload(returned), { commandId }), result, label + ' replay')
    const check = result.checks.find(c => c.check === 'signature_fields')
    assert.equal(textCheck(result).ok, true, 'Text still matches: ' + label)
    assert.equal(check.inspection.status, status, label)
    assert.deepEqual(check.inspection.fields.map(f => f.state), values, label)
    const clean = ['present', 'not_detected'].includes(status)
    assert.equal(result.status, clean ? 'reconciled' : 'needs_review', label)
    let a = await agreement(h.owner, f.a.id)
    assert.equal(a.status, clean ? 'executed' : 'out_for_signature', label)
    if (check.inspection.fields.length) assert.deepEqual(check.inspection.fields.map(f => [f.name, f.kind, f.page]), [['Customer.signature', 'signature', 1], ['Customer.initials', 'initials', 1]])
    const execution = (await h.owner.state()).executions.find(e => e.id === result.executionId)
    assert.deepEqual(Buffer.from(await (await h.owner.request('/api/locket/files/' + execution.signed_artifact_id)).arrayBuffer()), returned)
    assert.ok(!(await viewer.state()).executions.some(e => e.id === execution.id))
    assert.equal((await viewer.request('/api/locket/files/' + execution.signed_artifact_id)).status, 404)
    if (!clean) {
      await h.owner.command('term.propose', { agreementId: a.id, key: 'payment_terms', value: 'Agreed', citation: { quote: 'Liability cap' } }, { error: 'NOT_EXECUTED' })
      await viewer.command('execution.resolve', { agreementId: a.id, version: a.version, executionId: execution.id, reason: 'Cannot accept' }, { error: 'FORBIDDEN' })
      await counsel.command('execution.resolve', { agreementId: a.id, version: a.version, executionId: execution.id, reason: 'Counsel reviewed the original signature evidence separately.' })
      a = await agreement(h.owner, a.id)
      assert.equal(a.status, 'executed')
    }
    const archive = await (await h.owner.request('/api/locket/export')).json()
    assert.deepEqual(JSON.parse(archive.records.lk_executions.find(e => e.id === execution.id).checks), result.checks)
    assert.deepEqual(Buffer.from(archive.files.find(f => f.id === execution.signed_artifact_id).base64, 'base64'), returned)
  }
})
