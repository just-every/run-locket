import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { accessToken, autonomousPolicy, policyEnvelope, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { file, pdf } from './files.mjs'
import { installation } from './harness.mjs'

test('BASE-AGENT-010 authenticated MCP replays agreement events under current sponsor access', async t => {
  const { publicKey, privateKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const signer = { privateKey, kid: 'events-test', issuer: 'https://business.example.test', installationId: 'events-installation' }
  const keys = { [signer.kid]: await crypto.subtle.exportKey('jwk', publicKey) }
  const owner = { sub: 'business-owner', email: 'owner@example.test' }
  const colleague = { sub: 'business-colleague', email: 'reader@example.test' }
  const h = await installation({ bindings: origin => ({
    RER_OWNER_CLAIM_ISSUER: signer.issuer,
    RER_OWNER_CLAIM_INSTALLATION_ID: signer.installationId,
    RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify(keys),
    RER_BUSINESS_TRUST: JSON.stringify({ v: 1, issuer: signer.issuer, subject: signer.installationId, audience: origin, email: owner.email, keys }),
  }) })
  t.after(() => h.close())
  const context = { origin: h.origin, signer, business: 'events-company', revision: 0, seq: 0,
    surface: { specialist: 'contract operations clerk', tools: [] } }
  const iat = seconds()
  const settings = await signJws(privateKey, signer.kid, 'rer-business-settings+jwt', {
    v: 1, iss: signer.issuer, aud: h.origin, sub: signer.installationId, email: owner.email,
    business: context.business, owner_id: owner.sub, jti: randomUUID(), iat, exp: iat + 300,
    rev: 1, values: {}, logo: null, team: [{ id: colleague.sub, email: colleague.email, name: 'Riley Reader', role: 'member', invite: 1 }],
  })
  const paired = await h.request('/api/rer/business-settings', { method: 'POST', body: { settings } })
  assert.equal(paired.status, 200, await paired.text())
  const confirmation = new URL(h.mails.at(-1).text.match(/https?:\/\/[^\s]+/)[0])
  const confirmed = await h.request('/auth/confirm', { method: 'POST', body: { token: confirmation.searchParams.get('token') } })
  assert.equal(confirmed.status, 303)
  const cookie = confirmed.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  const { operator: sponsor } = await (await h.request('/auth/session', { as: cookie })).json()
  assert.equal(sponsor.email, colleague.email)

  const { policy } = await policyEnvelope(context, autonomousPolicy())
  const adopted = await h.request('/api/rer/agent-policy', { method: 'POST', body: { policy } })
  assert.equal(adopted.status, 200, await adopted.text())

  const ownerAgent = { ...context, person: owner, agentId: 'events-owner-agent', consent: randomUUID() }
  const invitedAgent = { ...context, person: colleague, agentId: 'events-reader-agent', consent: randomUUID() }
  const ownerToken = await accessToken(ownerAgent, { scope: 'events:read locket:read locket:write' })
  const readerToken = await accessToken(invitedAgent, { scope: 'events:read locket:read' })
  const eventsOnly = await accessToken(invitedAgent, { scope: 'events:read' })
  const post = (token, method, params) => h.request('/mcp', {
    method: 'POST',
    headers: {
      'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': method,
      ...(params.name ? { 'Mcp-Name': params.name } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: { jsonrpc: '2.0', id: randomUUID(), method, params: {
      ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' },
    } },
  })
  const call = async (token, name, args) => {
    const response = await post(token, 'tools/call', { name, arguments: args })
    const answer = await response.json()
    assert.equal(response.status, 200, JSON.stringify(answer))
    assert.equal(answer.result?.isError, false, JSON.stringify(answer))
    return answer.result.structuredContent
  }
  const list = (args = {}) => call(readerToken, 'locket.events.list', args)
  const anonymous = await post(null, 'tools/call', { name: 'locket.events.list', arguments: {} })
  assert.equal(anonymous.status, 401)
  const otherCompany = await accessToken(invitedAgent, { business: 'other-company', scope: 'events:read locket:read' })
  assert.equal((await post(otherCompany, 'tools/call', { name: 'locket.events.list', arguments: {} })).status, 401)
  const otherInstallation = await accessToken(invitedAgent, { aud: 'https://other.example.test/mcp', scope: 'events:read locket:read' })
  assert.equal((await post(otherInstallation, 'tools/call', { name: 'locket.events.list', arguments: {} })).status, 401)
  const tools = await (await post(readerToken, 'tools/list', {})).json()
  assert.ok(tools.result?.tools.some(tool => tool.name === 'locket.events.list' && tool.annotations.readOnlyHint), JSON.stringify(tools))
  const withoutEvents = await accessToken(invitedAgent, { scope: 'locket:read' })
  const denied = await post(withoutEvents, 'tools/call', { name: 'locket.events.list', arguments: {} })
  assert.equal(denied.status, 403)

  const draft = { type: 'nda', party: { name: 'Event Fixture', kind: 'supplier' } }
  const baseline = await h.owner.command('request.create', { ...draft, title: 'Public starting agreement' })
  const first = await list({ limit: 1 })
  assert.equal(first.events[0].uri, `locket://agreements/${baseline.id}`)
  assert.equal(first.cursor, first.events[0].id)
  // Hidden events advance the scan without returning a record, event ID or payload.
  const hiddenPage = page => {
    assert.deepEqual(page, { events: [], cursor: page.cursor })
    assert.match(page.cursor, /^checkpoint:[0-9]+$/)
    return page.cursor
  }
  const scopeCursor = hiddenPage(await call(eventsOnly, 'locket.events.list', {}))
  assert.notEqual(scopeCursor, first.events[0].id)
  assert.deepEqual(await call(eventsOnly, 'locket.events.list', { after: scopeCursor }), { events: [], cursor: scopeCursor })
  const after = first.cursor

  const recipientEmail = 'external-contact@example.test'
  const inputs = { ...draft, title: 'Restricted event fixture title', restricted: true, idempotency_key: randomUUID() }
  const create = () => call(ownerToken, 'locket.requests.create', inputs)
  const createdRequest = await create()
  const { id } = createdRequest
  assert.deepEqual(await create(), createdRequest)
  const restrictedCursor = hiddenPage(await list({ after }))
  assert.notEqual(restrictedCursor, scopeCursor)
  assert.deepEqual(await list({ after: restrictedCursor }), { events: [], cursor: restrictedCursor })

  const row = async () => (await h.owner.state()).agreements.find(agreement => agreement.id === id)
  const access = grant => h.owner.command('access.set', { agreementId: id, operatorId: sponsor.id, grant })
  await access('grant')
  const payload = { agreementId: id, version: (await row()).version, kind: 'upload',
    file: file('version.pdf', pdf('private agreement text')), text: 'private agreement text' }
  const commandId = randomUUID()
  const version = await h.owner.command('version.upload', payload, { commandId })
  assert.deepEqual(await h.owner.command('version.upload', payload, { commandId }), version)
  await h.owner.command('version.upload', payload, { error: 'STALE' })
  await h.owner.command('agreement.submit', { agreementId: id, version: (await row()).version })
  const rejected = await h.owner.command('approval.decide', { agreementId: id, version: (await row()).version,
    versionId: version.versionId, kind: 'commercial', decision: 'rejected', reason: 'private approval reason' })
  const edited = await h.owner.command('version.edit', {
    agreementId: id, version: (await row()).version, versionId: version.versionId, text: 'private agreement text, revised',
  })
  const approval = await h.owner.command('approval.decide', { agreementId: id, version: (await row()).version,
    versionId: edited.versionId, kind: 'commercial', decision: 'approved', reason: 'private approval reason' })
  const partyId = (await row()).party_id
  const party = (await h.owner.state()).parties.find(party => party.id === partyId)
  await h.owner.command('party.save', { id: party.id, version: party.version, ...draft.party,
    contacts: [{ name: 'Private counterparty name', email: recipientEmail }] })
  await h.owner.command('version.audience', { agreementId: id, version: (await row()).version,
    versionId: edited.versionId, audience: 'external', confirmExternal: true })
  const exchange = await h.owner.command('exchange.send', { agreementId: id, version: (await row()).version,
    versionId: edited.versionId, channel: 'link', recipientEmail, contactConsent: 'Verified fixture consent',
    expiresAt: Date.now() + 3_600_000, confirmCleanRendition: true })
  const returnFile = { commandId: randomUUID(), payload: { file: file('markup.pdf', pdf('Private counterparty document')) } }
  const upload = (body = returnFile) => h.request('/api/locket/exchange/upload', {
    method: 'POST', headers: { authorization: `Bearer ${exchange.token}` }, body,
  })
  const response = await upload()
  assert.equal(response.status, 200)
  const returned = await response.json()
  assert.deepEqual(await (await upload()).json(), returned)
  assert.equal((await upload({ ...returnFile, commandId: randomUUID() })).status, 409)
  const publicEnd = await h.owner.command('request.create', { ...draft, title: 'Public trailing agreement' })

  const replay = await list({ after })
  assert.deepEqual(await list({ after }), replay)
  assert.deepEqual(replay.events.map(event => [event.type, event.uri]), [
    ['request.created', `locket://agreements/${id}`],
    ['version.changed', `locket://agreements/${id}`],
    ['approval.decided', `locket://approvals/${rejected.id}`],
    ['version.changed', `locket://agreements/${id}`],
    ['approval.decided', `locket://approvals/${approval.id}`],
    ['version.changed', `locket://agreements/${id}`],
    ['request.created', `locket://agreements/${publicEnd.id}`],
  ])
  const [created, uploaded, declined, changed, decided, returnedEvent, last] = replay.events
  assert.notEqual(restrictedCursor, created.id)
  assert.deepEqual(await list({ after: restrictedCursor }), { events: replay.events.slice(1), cursor: last.id })
  assert.equal(new Set(replay.events.map(event => event.id)).size, replay.events.length)
  assert.ok(replay.events.every(event => Number.isFinite(Date.parse(event.at))))
  assert.equal(created.actor.kind, 'agent')
  assert.equal(created.actor.agent.id, ownerAgent.agentId)
  assert.equal(created.actor.for.id, changed.actor.person.id)
  assert.equal(changed.actor.kind, 'person')
  assert.deepEqual(decided.actor, changed.actor)
  assert.equal(uploaded.versionId, version.versionId)
  assert.equal(declined.decision, 'rejected')
  assert.equal(declined.versionId, version.versionId)
  assert.equal(changed.versionId, edited.versionId)
  assert.equal(decided.agreementId, id)
  assert.equal(decided.versionId, edited.versionId)
  assert.equal(decided.decision, 'approved')
  assert.deepEqual(decided.classes, [{ class: 'commitment' }])
  assert.equal(returnedEvent.versionId, returned.result.versionId)
  assert.equal(returnedEvent.actor.kind, 'person')
  assert.equal(returnedEvent.actor.person.name, 'Counterparty contact')
  assert.doesNotMatch(JSON.stringify(replay), /Restricted event fixture title|private agreement text|private approval reason|Private counterparty|external-contact@example\.test/)

  assert.deepEqual(await list({ after, limit: 1 }), { events: [created], cursor: created.id })
  assert.deepEqual(await list({ after: created.id, limit: 1 }), { events: [uploaded], cursor: uploaded.id })
  assert.deepEqual(await list({ after: replay.cursor }), { events: [], cursor: replay.cursor })

  await h.owner.command('repository.access', { version: 0, enabled: false, grants: [], hiddenFields: [{ role: 'viewer', fields: ['value'] }] })
  assert.deepEqual(await list({ after }), { events: [created, uploaded, changed, returnedEvent, last], cursor: last.id })
  await access('revoke')
  const visible = { events: [last], cursor: last.id }
  assert.deepEqual(await list({ after }), visible)
  assert.deepEqual(await list({ after: created.id }), visible)
  assert.deepEqual(await list({ after: restrictedCursor }), visible)
})
