import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import test from 'node:test'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { erasureConfirmation, erasureRequest } from './erasure-fixture.mjs'
import { docx, file, pdf } from './files.mjs'
import { installation } from './harness.mjs'
import { exerciseScenarios } from './scenarios.mjs'

const inbound = '/api/locket/email-intake/inbound'
const intakeAddress = 'requests@company.example.test'

function relay(h, secret) {
  return (body, bearer = secret) => h.request(inbound, {
    method: 'POST', body, headers: { authorization: `Bearer ${bearer}` },
  })
}

async function assertFile(client, artifact, original) {
  assert.ok(artifact)
  const digest = createHash('sha256').update(original).digest('hex')
  assert.equal(artifact.sha256, digest)
  const response = await client.request('/api/locket/files/' + artifact.id)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('x-locket-sha256'), digest)
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), original)
}

async function verifiesRelayAdmissionKeeps(t) {
  const secret = randomBytes(32).toString('hex')
  const h = await installation({ bindings: { LOCKET_EMAIL_INTAKE_ADDRESS: intakeAddress, LOCKET_EMAIL_INTAKE_SECRET: secret } })
  t.after(() => h.close())
  const sender = await h.invite('sender@example.test', 'requester')
  const colleague = await h.invite('colleague@example.test', 'requester')
  const counsel = await h.invite('counsel@example.test', 'counsel')
  const deliver = relay(h, secret)
  const msa = docx(['Brightline Master Services Agreement'])
  const schedule = pdf('The proposed schedule')
  const root = {
    recipient: intakeAddress, from: 'Sender@example.test', senderVerified: true, messageId: '<msa-1@company.example.test>',
    subject: 'Fwd: Brightline MSA', text: 'Forwarded from the counterparty. Proposed value is USD 75,000.',
    attachments: [file('Brightline MSA.docx', msa), file('Schedule.pdf', schedule)],
  }
  assert.equal((await deliver(root, 'incorrect')).status, 401)
  assert.equal((await deliver({ ...root, recipient: 'requests@elsewhere.example.test' })).status, 403)
  assert.equal((await sender.state()).agreements.length, 0)
  await sender.command('email-intake.receive', root, { error: 'UNKNOWN_COMMAND' })

  const spoofed = await deliver({ ...root, senderVerified: false, subject: 'Spoofed operator' })
  assert.equal(spoofed.status, 200, await spoofed.text())
  const results = await Promise.all([deliver(root), deliver(root)])
  for (const result of results) assert.equal(result.status, 200, await result.text())
  const state = await sender.state()
  assert.equal(state.emailIntake.address, intakeAddress)
  assert.equal(state.agreements.length, 1)
  const draft = state.agreements[0]
  assert.equal(draft.status, 'draft')
  assert.equal(draft.restricted, 1)
  assert.equal(draft.requester_id, sender.id)
  assert.equal(draft.value_cents, null)
  assert.equal(draft.title, 'Email request')
  const proposed = state.emailIntake.messages[0]
  assert.equal(proposed.subject, root.subject)
  assert.equal(proposed.body, root.text)
  assert.equal(proposed.needs_details, 1)
  assert.equal(state.versions.filter(version => version.agreement_id === draft.id).length, 1)
  const original = state.artifacts.find(artifact => artifact.role === 'original' && artifact.version_id === draft.current_version_id)
  await assertFile(sender, original, msa)
  await assertFile(sender, state.artifacts.find(artifact => artifact.role === 'attachment' && artifact.agreement_id === draft.id), schedule)
  await sender.command('agreement.submit', { agreementId: draft.id, version: draft.version }, { error: 'EMAIL_DETAILS' })
  assert.equal((await deliver({ ...root, subject: 'Conflicting reuse' })).status, 409)

  const replyBytes = pdf('Updated appendix')
  const reply = { ...root, messageId: '<reply-1@company.example.test>', inReplyTo: root.messageId, subject: 'Re: Brightline MSA',
    text: 'Attaching the appendix.', attachments: [file('Appendix.pdf', replyBytes)] }
  for (const result of await Promise.all([deliver(reply), deliver(reply)])) assert.equal(result.status, 200, await result.text())
  const threaded = await sender.state()
  assert.equal(threaded.agreements.length, 1)
  assert.equal(threaded.versions.length, 1)
  assert.equal(threaded.emailIntake.messages.length, 2)
  assert.equal(threaded.emailIntake.messages.filter(message => message.body === reply.text && message.agreement_id === draft.id).length, 1)
  assert.equal(threaded.artifacts.filter(artifact => artifact.filename === 'Appendix.pdf' && artifact.agreement_id === draft.id).length, 1)
  await assertFile(sender, threaded.artifacts.find(artifact => artifact.filename === 'Appendix.pdf'), replyBytes)
  assert.equal((await colleague.request('/api/locket/files/' + original.id)).status, 404)
  assert.equal((await colleague.state()).emailIntake.messages.length, 0)

  const foreignReply = await deliver({ ...reply, from: 'colleague@example.test', subject: 'Wrong operator on this thread' })
  assert.equal(foreignReply.status, 200, await foreignReply.text())
  const unknown = await deliver({ ...root, from: 'unknown@outside.example.test', subject: 'Unknown sender', attachments: [file('held.pdf', schedule)] })
  assert.equal(unknown.status, 200, await unknown.text())
  const owner = await h.owner.state()
  assert.equal(owner.agreements.length, 1)
  assert.equal(owner.emailIntake.held.length, 3)
  const held = owner.emailIntake.held.find(message => message.subject === 'Unknown sender')
  assert.equal(held.sender_email, 'unknown@outside.example.test')
  assert.equal(held.agreement_id, null)
  const heldFile = owner.artifacts.find(artifact => artifact.source_id === held.id)
  await assertFile(h.owner, heldFile, schedule)
  assert.equal((await counsel.request('/api/locket/files/' + heldFile.id)).status, 404)
  assert.deepEqual((await counsel.state()).emailIntake.held, [])
  await counsel.command('email-intake.dismiss', { id: held.id }, { error: 'FORBIDDEN' })
  const archive = await (await h.owner.request('/api/locket/export')).json()
  assert.ok(archive.records.lk_email_intake_messages.some(message => message.id === held.id))
  assert.ok(archive.files.some(artifact => artifact.id === heldFile.id && artifact.sha256 === heldFile.sha256))

  const current = threaded.agreements[0]
  await sender.command('request.email.confirm', { agreementId: draft.id, version: current.version, title: 'Brightline MSA', party: { name: 'Brightline', kind: 'supplier' } })
  const confirmed = await sender.state()
  assert.equal(confirmed.agreements[0].title, 'Brightline MSA')
  assert.ok(confirmed.parties.some(party => party.id === confirmed.agreements[0].party_id && party.name === 'Brightline'))
  assert.equal(confirmed.emailIntake.messages.some(message => message.needs_details), false)
  await h.owner.command('email-intake.dismiss', { id: held.id })
  assert.equal((await h.owner.request('/api/locket/files/' + heldFile.id)).status, 404)
  const replay = await deliver({ ...root, from: held.sender_email, subject: held.subject, attachments: [file('held.pdf', schedule)] })
  assert.equal(replay.status, 200, await replay.text())
  assert.equal((await h.owner.state()).emailIntake.held.some(message => message.id === held.id), false)

  await h.owner.command('draft.delete', { agreementId: draft.id, version: confirmed.agreements[0].version, reason: 'Duplicate request' })
  for (const message of [root, reply]) {
    const retried = await deliver(message)
    assert.equal(retried.status, 200, await retried.text())
  }
  const deleted = await h.owner.state()
  assert.equal(deleted.agreements.length, 0)
  assert.equal(deleted.emailIntake.messages.length, 0)
  assert.equal(deleted.emailIntake.held.length, 2)
  assert.equal((await h.owner.request('/api/locket/files/' + original.id)).status, 404)
}

async function holdsNewEmailWhen(t) {
  const secret = randomBytes(32).toString('hex')
  const h = await installation({ bindings: { LOCKET_EMAIL_INTAKE_ADDRESS: intakeAddress, LOCKET_EMAIL_INTAKE_SECRET: secret } })
  t.after(() => h.close())
  const ownerId = (await h.owner.state()).actor.id
  const form = await h.owner.command('form.save', { definition: {
    name: 'Other agreements', type: 'other',
    fields: [{ key: 'scope', label: 'Scope', kind: 'text', required: true }], requirements: [],
    launch: { roles: ['owner'], audienceIds: [] }, defaultRoute: { ownerId, reviewerId: ownerId, approvalRole: 'approver' }, rules: [],
  } })
  await h.owner.command('form.publish', form)
  const result = await relay(h, secret)({
    from: 'owner@example.test', recipient: intakeAddress, senderVerified: true, messageId: '<requires-form@company.example.test>',
    subject: 'Needs the native form', attachments: [file('Request.pdf', pdf('A draft request'))],
  })
  assert.equal(result.status, 200, await result.text())
  const state = await h.owner.state()
  assert.equal(state.agreements.length, 0)
  assert.match(state.emailIntake.held[0].reason, /normal intake form/)
}

async function keepsTheOriginalsIn(t) {
  const secret = randomBytes(32).toString('hex')
  const h = await installation({ bindings: { LOCKET_EMAIL_INTAKE_ADDRESS: intakeAddress, LOCKET_EMAIL_INTAKE_SECRET: secret } })
  t.after(() => h.close())
  const deliver = relay(h, secret)
  const envelope = { from: 'owner@example.test', recipient: intakeAddress, senderVerified: true }
  const brokenWord = docx(['Unreadable contract'])
  const firstPart = 30 + brokenWord.readUInt16LE(26) + brokenWord.readUInt16LE(28)
  brokenWord[firstPart] = 0xff // The ZIP directory is intact, but the compressed part cannot be read.
  const appendix = pdf('Exact supporting document')
  const malformed = await deliver({
    ...envelope, messageId: '<unreadable@company.example.test>', subject: 'Unreadable Word attachment',
    attachments: [file('Unreadable.docx', brokenWord), file('Appendix.pdf', appendix)],
  })
  assert.equal(malformed.status, 200, await malformed.text())
  let state = await h.owner.state()
  assert.equal(state.agreements.length, 0)
  const unreadable = state.emailIntake.held[0]
  assert.match(unreadable.reason, /could not be read as a Word document/)
  const originals = state.artifacts.filter(artifact => artifact.source_id === unreadable.id)
  assert.equal(originals.length, 2)
  await assertFile(h.owner, originals.find(artifact => artifact.filename === 'Unreadable.docx'), brokenWord)
  await assertFile(h.owner, originals.find(artifact => artifact.filename === 'Appendix.pdf'), appendix)

  await h.owner.command('entity.save', {
    legalName: 'Brightline Holdings', entityType: 'Corporation', formation: 'Delaware',
    registeredAddress: '100 Pine Street', noticeAddress: '100 Pine Street', currency: 'USD', timezone: 'America/New_York',
  })
  const needsEntity = {
    ...envelope, messageId: '<entity@company.example.test>', subject: 'Needs a contracting entity',
    attachments: [file('Contract.pdf', appendix)],
  }
  for (const result of await Promise.all([deliver(needsEntity), deliver(needsEntity)])) {
    assert.equal(result.status, 200, await result.text())
  }
  state = await h.owner.state()
  assert.equal(state.agreements.length, 0)
  const held = state.emailIntake.held.filter(message => message.subject === needsEntity.subject)
  assert.equal(held.length, 1)
  assert.match(held[0].reason, /Choose the contracting entity/)
  const heldFiles = state.artifacts.filter(artifact => artifact.source_id === held[0].id)
  assert.equal(heldFiles.length, 1)
  await assertFile(h.owner, heldFiles[0], appendix)
}

async function keepsSupportingPDFsVisible(t) {
  const secret = randomBytes(32).toString('hex')
  const h = await installation({ bindings: { LOCKET_EMAIL_INTAKE_ADDRESS: intakeAddress, LOCKET_EMAIL_INTAKE_SECRET: secret } })
  t.after(() => h.close())
  const subjectEmail = 'contact@portable.example.test'
  await h.owner.command('party.save', {
    name: 'Contact company', kind: 'supplier', contacts: [{ name: 'Privacy subject', email: subjectEmail }],
  })
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  doc.addPage().drawText(subjectEmail, { font })
  const appendix = Buffer.from(await doc.save({ useObjectStreams: true }))
  assert.equal(appendix.includes(Buffer.from(subjectEmail)), false)
  const response = await relay(h, secret)({
    from: 'owner@example.test', recipient: intakeAddress, senderVerified: true, messageId: '<erasure@company.example.test>',
    attachments: [file('Contract.docx', docx(['Agreement'])), file('Appendix.pdf', appendix)],
  })
  assert.equal(response.status, 200, await response.text())
  const state = await h.owner.state()
  const [draft] = state.agreements
  const supporting = state.artifacts.find(artifact => artifact.filename === 'Appendix.pdf')
  assert.equal(supporting.media_type, 'application/pdf')
  // Earlier deliveries recorded supporting files as generic binary attachments.
  await h.db.prepare("UPDATE lk_artifacts SET media_type='application/octet-stream' WHERE id=?").bind(supporting.id).run()
  const preview = await h.owner.command('person.erase.preview', erasureRequest(subjectEmail))
  assert.ok(preview.drafts.find(item => item.id === draft.id)?.files.some(item => item.id === supporting.id))
  await h.owner.command('person.erase', erasureConfirmation(preview, subjectEmail, [
    { agreementId: draft.id, action: 'delete', reason: 'request_scope' },
  ]))
  const reentry = await relay(h, secret)({
    from: 'owner@example.test', recipient: intakeAddress, senderVerified: true, messageId: '<new-erasure@company.example.test>',
    attachments: [file('Contract.docx', docx(['Agreement'])), file('Appendix.pdf', appendix)],
  })
  assert.equal(reentry.status, 409)
  assert.equal((await reentry.json()).error.code, 'ERASED_CONTACT')
  assert.equal((await h.owner.request('/api/locket/files/' + supporting.id)).status, 404)
}

test("INTAKE-003 admits authenticated email, retains originals and isolates held mail and replies", t => exerciseScenarios(t, [
  ['INTAKE-003 verifies relay admission, keeps exact forwarded files, threads one reply and holds unknown senders', verifiesRelayAdmissionKeeps],
  ['INTAKE-003 holds new email when a published form requires native intake', holdsNewEmailWhen],
  ['INTAKE-003 keeps the originals in owner review when Word or entity selection blocks draft creation', keepsTheOriginalsIn],
  ['INTAKE-003 keeps supporting PDFs visible to the draft erasure review', keepsSupportingPDFsVisible],
]))
