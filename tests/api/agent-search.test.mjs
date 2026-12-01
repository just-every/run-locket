import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, webcrypto } from 'node:crypto'
import { installation } from './harness.mjs'
import { fieldSpec, customKey } from './custom-metadata-fixture.mjs'
import { file, pdf } from './files.mjs'
import { accessToken, autonomousPolicy, policyEnvelope, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { APPROVAL, DECISION, ERROR, VERSION } from '../../src/modules/agent-door/conformance/protocol.mjs'

const name = 'locket.repo.search_and_structured_filters'
const clock = Date.parse('2026-10-17T12:00:00Z')
const person = { sub: 'register-sponsor', email: 'register-sponsor@example.test' }

async function businessInstallation(t, policyDocument = autonomousPolicy()) {
  const { privateKey, publicKey } = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const signer = { privateKey, kid: 'test', issuer: 'https://business.example.test', installationId: 'locket-test' }
  const keys = { [signer.kid]: await webcrypto.subtle.exportKey('jwk', publicKey) }
  const trust = origin => ({ v: 1, issuer: signer.issuer, audience: origin, subject: signer.installationId, keys })
  const h = await installation({ bindings: origin => ({
    TEST_NOW: String(clock), RER_BUSINESS_TRUST: JSON.stringify(trust(origin)), RER_OWNER_CLAIM_ISSUER: signer.issuer,
    RER_OWNER_CLAIM_INSTALLATION_ID: signer.installationId, RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify(keys),
  }) })
  t.after(() => h.close())
  const business = 'locket-search-test', iat = seconds(clock)
  const settings = await signJws(privateKey, signer.kid, 'rer-business-settings+jwt', {
    v: 1, iss: signer.issuer, aud: h.origin, sub: signer.installationId, business, email: 'owner@example.test',
    jti: randomUUID(), iat, exp: iat + 300, rev: 1, values: { display_name: 'Register Search' }, logo: null,
    owner_id: 'register-owner', team: [{ id: person.sub, email: person.email, name: 'Register Sponsor', role: 'member', invite: 1 }],
  })
  const applied = await h.request('/api/rer/business-settings', { method: 'POST', body: { settings } })
  assert.equal(applied.status, 200)
  assert.ok(h.mails.length)
  const link = new URL(h.mails.at(-1).text.match(/https?:\/\/[^\s]+/)[0])
  const confirmed = await h.request('/auth/confirm', { method: 'POST', body: { token: link.searchParams.get('token') } })
  assert.equal(confirmed.status, 303)
  const cookie = confirmed.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  const register = (definition, as = cookie) => h.request('/api/locket/repository?' + new URLSearchParams({ definition: JSON.stringify(definition) }), { as })
  const { operator } = await (await h.request('/auth/session', { as: cookie })).json()
  await h.owner.command('role.set', { operatorId: operator.id, role: 'agent' })

  const context = { signer, origin: h.origin, business, now: clock, revision: 0, seq: 0, person, agentId: 'register-search', consent: randomUUID(),
    surface: { specialist: 'contract operations clerk', tools: [{ scope: 'locket:read' }] } }
  const { policy } = await policyEnvelope(context, policyDocument)
  assert.equal((await h.request('/api/rer/agent-policy', { method: 'POST', body: { policy } })).status, 200)
  const token = await accessToken(context)
  const call = async (args, requestState) => {
    const response = await h.request('/mcp', {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': VERSION, 'Mcp-Method': 'tools/call', 'Mcp-Name': name },
      body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args, requestState, _meta: { 'io.modelcontextprotocol/protocolVersion': VERSION } } },
    })
    assert.equal(response.status, 200)
    return (await response.json()).result
  }
  const approve = async result => {
    const path = '/agents/api/approvals/' + result._meta[APPROVAL].id
    const response = await h.request(path, { as: cookie })
    assert.equal(response.status, 200)
    const { approval } = await response.json()
    const decision = await h.request(path + '/approve', { as: cookie, method: 'POST',
      body: { revision: approval.revision, summary_sha256: approval.summary_sha256 } })
    assert.equal(decision.status, 200)
    return (await decision.json()).approval
  }
  return { owner: h.owner, register, call, approve }
}

test('BASE-AGENT-002 authenticated MCP search shares Register filters, ordering and field access', async t => {
  const { owner, register, call } = await businessInstallation(t)
  const field = await owner.command('field.save', fieldSpec('Cost center', 'pick_list', { agreementTypes: ['supplier'], options: ['Operations', 'Finance'] }))
  const custom = customKey(field.id)
  const quote = 'Includes a service credit.'
  const importAgreement = async (title, { value = '1000.25', end = '2026-12-31', start = '2026-01-01', center = 'Operations', restricted = false } = {}) => {
    const agreement = await owner.command('legacy.import', {
      title, type: 'supplier', party: { name: `${title} supplier`, kind: 'supplier' }, value, restricted,
      sourceSystem: 'Archive', sourceId: title, file: file('agreement.pdf', pdf(`${quote} ${title}`)),
      text: quote, signed: true, customValues: { [field.id]: center },
    })
    const terms = { effective_date: start, end_date: end, auto_renew: 'no', notice_days: '30', governing_law: 'New York', payment_terms: 'Net 30' }
    const proposal = await owner.command('proposal.prepare', { kind: 'terms', payload: { agreementId: agreement.id,
      terms: Object.entries(terms).map(([key, value]) => ({ key, value, citation: { quote } })) }, evidence: [quote] })
    await owner.command('proposal.decide', { proposalId: proposal.id, decision: 'approve' })
    return agreement.id
  }
  const alpha = await importAgreement('Alpha Agreement')
  const zulu = await importAgreement('Zulu Agreement', { value: '1200.25' })
  const restricted = await importAgreement('Restricted Agreement', { value: '2000.00', restricted: true })
  await importAgreement('Outside lifecycle', { start: '2026-11-01' })
  await importAgreement('Outside deadline', { end: '2027-03-15' })
  await importAgreement('Below value', { value: '1000.24' })
  await importAgreement('Other cost center', { center: 'Finance' })

  const args = { query: 'service credit', filters: [
    { field: 'lifecycle', operator: 'eq', value: 'active' },
    { field: 'notice_deadline', operator: 'lte', value: '2026-12-01' },
    { field: 'value', operator: 'gte', value: '1000.25' },
    { field: custom, operator: 'eq', value: 'operations' },
  ], sort: { field: 'value', direction: 'desc' } }
  const definition = { ...args, columns: ['title', 'reference', 'status'] }
  const ownerView = await register(definition, owner.cookie)
  assert.equal(ownerView.status, 200)
  assert.deepEqual((await ownerView.json()).rows.map(row => row.id), [restricted, zulu, alpha])
  const sponsorView = await register(definition)
  assert.equal(sponsorView.status, 200)
  const { rows } = await sponsorView.json()
  assert.deepEqual(rows.map(row => row.id), [zulu, alpha])
  const agreements = (await owner.state()).agreements
  const expected = rows.map(({ id, values }) => ({ id, ...values, version: agreements.find(row => row.id === id).version }))
  const answer = await call(args)
  assert.equal(answer?.isError, false, JSON.stringify(answer))
  assert.deepEqual(answer.structuredContent, { records: expected })
  assert.deepEqual((await call({ query: 'Alpha Agreement' })).structuredContent, { records: [expected[1]] })
  const defaultOrder = await call({ ...args, sort: undefined })
  assert.deepEqual(defaultOrder.structuredContent, { records: [expected[1], expected[0]] })

  await owner.command('repository.access', { version: 0, enabled: false, grants: [], hiddenFields: [{ role: 'agent', fields: [custom] }] })
  const hidden = await register(definition)
  assert.equal(hidden.status, 403)
  const { error } = await hidden.json()
  assert.equal(error.code, 'FIELD_ACCESS')
  const refused = await call(args)
  assert.equal(refused?.isError, true)
  assert.equal(refused._meta[ERROR].code, error.code)
  assert.equal(refused.structuredContent, undefined)

  const hiddenSort = { sort: { field: custom, direction: 'asc' } }
  const sorted = await register({ query: '', filters: [], ...hiddenSort, columns: ['title'] })
  assert.equal(sorted.status, 403)
  assert.equal((await call(hiddenSort))._meta[ERROR].code, (await sorted.json()).error.code)
})

test('structured MCP search counts each visible sensitive result and rechecks the approved count on retry', async t => {
  const policy = autonomousPolicy()
  policy.rules.push({ id: 'sensitive-search', class: 'sensitive', do: 'approval', approver: ['sponsor'], wait: 'PT1H' })
  const { owner, call, approve } = await businessInstallation(t, policy)
  const create = (title, restricted = false) => owner.command('request.create', {
    title, type: 'supplier', party: { name: 'Fixture Supplier', kind: 'supplier' }, restricted,
  })
  const first = await create('Vendor documents 00-0000000 00-0000000')
  await create('Vendor documents 00-0000001 Restricted', true)
  const args = { query: 'Vendor documents', filters: [{ field: 'status', operator: 'eq', value: 'draft' }] }
  const sensitive = answer => answer._meta[DECISION].classes.find(item => item.class === 'sensitive').facts
  const pending = await call(args)
  assert.equal(pending.resultType, 'input_required')
  assert.equal(pending.structuredContent, undefined)
  assert.deepEqual(sensitive(pending), { kind: 'tax_identifier', measure: 1 })
  assert.equal((await approve(pending)).state, 'executed')
  const approved = await call(args, pending.requestState)
  assert.deepEqual(approved.structuredContent.records.map(row => row.id), [first.id])

  const second = await create('Vendor documents 00-0000002')
  const changed = await call(args, pending.requestState)
  assert.equal(changed._meta[ERROR]?.code, 'resource_changed')
  assert.equal(changed.structuredContent, undefined)
  const fresh = await call(args)
  assert.equal(fresh.resultType, 'input_required')
  assert.deepEqual(sensitive(fresh), { kind: 'tax_identifier', measure: 2 })
  assert.equal((await approve(fresh)).state, 'executed')
  const retried = await call(args, fresh.requestState)
  assert.deepEqual(retried.structuredContent.records.map(row => row.id), [first.id, second.id])
})
