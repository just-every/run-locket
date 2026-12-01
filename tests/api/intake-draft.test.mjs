import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { installation } from './harness.mjs'
import { docx, file } from './files.mjs'
import { counterparty, entity, law, pdfLaw, preamble, supplierDocx, supplierPdf, term, wrappedLaw, wrappedParty, wrappedTerm } from './intake-draft-fixture.mjs'

const endpoint = '/api/locket/intake/draft-preview'
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

test('INTAKE-007 previews and confirms only cited, source-bound details in a scoped request', async () => {
  const h = await installation()
  try {
    const requester = await h.invite('buyer@example.test', 'requester')
    const outsider = await h.invite('outside@example.test', 'viewer')
    const wrongEntity = await h.owner.command('entity.save', { ...entity, legalName: 'Alder Holdings Inc.', currency: 'USD', timezone: 'America/New_York' })
    const { id: entityId } = await h.owner.command('entity.save', entity)
    const bytes = supplierDocx()
    const input = file('supplier.docx', bytes)
    const preview = (client, input, headers) => client.request(endpoint, { method: 'POST', body: { file: input }, headers })
    assert.equal((await preview(h, input)).status, 401)
    assert.equal((await preview(outsider, input)).status, 403)
    assert.equal((await preview(requester, input, { origin: 'https://elsewhere.example' })).status, 403)

    const response = await preview(requester, input)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const draft = await response.json()
    assert.equal(draft.incomplete, false)
    assert.equal(draft.sourceSha256, digest(bytes))
    assert.equal(draft.entityId, entityId)
    assert.deepEqual(draft.suggestions, {
      counterparty: { value: counterparty, quote: preamble, line: 2 },
      entity: { value: entity.legalName, quote: preamble, line: 2 },
      term: { value: '24 months', quote: term, line: 3 },
      governingLaw: { value: 'Delaware', quote: law, line: 4 },
    })

    const pdf = await supplierPdf()
    const pdfResponse = await preview(requester, file('supplier.pdf', pdf))
    assert.equal(pdfResponse.status, 200)
    const pdfDraft = await pdfResponse.json()
    assert.equal(pdfDraft.sourceSha256, digest(pdf))
    assert.equal(pdfDraft.incomplete, false)
    assert.equal(pdfDraft.suggestions.counterparty.value, counterparty)
    assert.equal(pdfDraft.suggestions.counterparty.page, 1)
    assert.equal(pdfDraft.suggestions.entity.value, entity.legalName)
    assert.deepEqual(pdfDraft.suggestions.term, { value: '24 months', quote: term, page: 2 })
    assert.deepEqual(pdfDraft.suggestions.governingLaw, { value: 'Delaware', quote: pdfLaw, page: 2 })
    const wrapped = await (await preview(requester, file('wrapped.pdf', await supplierPdf({ wrapped: true })))).json()
    assert.deepEqual(wrapped.suggestions, {
      counterparty: { value: counterparty, quote: wrappedParty, page: 1 },
      entity: { value: entity.legalName, quote: wrappedParty, page: 1 },
      term: { value: '2.5 years', quote: wrappedTerm, page: 2 },
      governingLaw: { value: 'the State of New York', quote: wrappedLaw, page: 2 },
    })
    const labelled = await (await preview(requester, file('labelled.pdf', await supplierPdf({ labelled: true })))).json()
    assert.deepEqual(labelled.suggestions, {
      counterparty: { value: counterparty, quote: 'Supplier:\nBeacon Services LLC', page: 1 },
      entity: { value: entity.legalName, quote: 'Signing entity: Alder\nLabs Limited.', page: 1 },
      term: { value: '2.5 years', quote: 'Term: 2.5\nyears', page: 2 },
      governingLaw: { value: 'the State of New York', quote: 'Governing law: the State of\nNew York.', page: 2 },
    })
    const decimal = await (await preview(requester, file('decimal.docx', docx(['The initial term is 2.5 years. This starts on signature.'])))).json()
    assert.equal(decimal.suggestions.term.value, '2.5 years')
    const imageOnly = await (await preview(requester, file('scan.pdf', await supplierPdf({ imageOnly: true })))).json()
    assert.equal(imageOnly.incomplete, true)
    assert.deepEqual(imageOnly.suggestions, {})
    const conflicting = await (await preview(requester, file('conflicting.docx', docx([preamble, law, 'Governing law: Ohio.'])))).json()
    assert.equal(conflicting.suggestions.governingLaw, undefined)
    assert.equal(conflicting.suggestions.counterparty.value, counterparty)

    const reviewed = { fingerprint: draft.fingerprint, confirmed: true, term: '18 months', governingLaw: 'New York' }
    const payload = { title: 'Supplier MSA', type: 'supplier', entityId: wrongEntity.id, party: { name: 'Beacon Services USA LLC', kind: 'supplier' }, restricted: true, file: input, draftReview: reviewed }
    await h.owner.command('request.create', payload, { error: 'DRAFT_REVIEW' })
    await requester.command('request.create', { ...payload, draftReview: { ...reviewed, confirmed: false } }, { error: 'DRAFT_REVIEW' })
    await requester.command('request.create', { ...payload, draftReview: { ...reviewed, fingerprint: '0'.repeat(64) } }, { error: 'DRAFT_REVIEW' })
    await requester.command('request.create', { ...payload, file: file('supplier.docx', docx([preamble, term, 'Governing law: Colorado.'])) }, { error: 'DRAFT_REVIEW' })
    const before = await requester.state()
    for (const key of ['agreements', 'parties', 'versions', 'artifacts', 'terms']) assert.deepEqual(before[key], [])

    const commandId = randomUUID()
    const created = await requester.command('request.create', payload, { commandId })
    assert.deepEqual(await requester.command('request.create', payload, { commandId }), created)
    const state = await requester.state()
    const agreement = state.agreements.find(a => a.id === created.id)
    assert.equal(agreement.entity_id, wrongEntity.id)
    assert.equal(state.parties.find(p => p.id === agreement.party_id).name, payload.party.name)
    const version = state.versions.find(v => v.id === created.versionId)
    const history = state.audit.filter(a => a.agreement_id === agreement.id && a.action === 'request.draft.confirm')
    assert.equal(history.length, 1)
    assert.equal(history[0].actor_id, requester.id)
    const details = JSON.parse(version.fields).intakeReview
    assert.deepEqual(details, {
      source: 'local_text', sourceSha256: draft.sourceSha256, suggestions: draft.suggestions,
      confirmed: { counterparty: payload.party.name, entity: 'Alder Holdings Inc.', term: '18 months', governingLaw: 'New York' },
      confirmedBy: requester.id, confirmedAt: history[0].at,
    })
    assert.deepEqual(state.terms, [])
    assert.deepEqual(state.renewals, [])
    const original = state.artifacts.find(a => a.version_id === version.id && a.role === 'original')
    assert.equal(original.sha256, digest(bytes))
    const download = '/api/locket/files/' + original.id
    assert.deepEqual(Buffer.from(await (await requester.request(download)).arrayBuffer()), bytes)
    assert.equal((await outsider.request(download)).status, 404)
    const outside = await outsider.state()
    assert.ok(!outside.versions.some(v => v.id === version.id))
    assert.ok(!outside.audit.some(a => a.agreement_id === agreement.id))
    await h.owner.command('repository.access', {
      version: 0, enabled: false, grants: [], hiddenFields: [{ role: 'requester', fields: ['value'] }],
    })
    const denied = await preview(requester, input)
    assert.equal(denied.status, 403)
    assert.equal((await denied.json()).error.code, 'FIELD_ACCESS')
    const redacted = await requester.state()
    assert.equal(redacted.versions.find(v => v.id === version.id).fields, null)
    assert.ok(!redacted.audit.some(a => a.agreement_id === agreement.id))
  } finally {
    await h.close()
  }
})
