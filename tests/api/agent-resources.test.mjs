import assert from 'node:assert/strict'
import { randomUUID, webcrypto } from 'node:crypto'
import test from 'node:test'
import surface from '../../agent-surface.json' with { type: 'json' }
import { accessToken, autonomousPolicy, policyEnvelope, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { agreementResourceJourney } from '../agent-door/native-journey.mjs'
import { installation } from './harness.mjs'

test('the agent door challenges anonymous discovery, lists its declared tools and scopes agreement links to the sponsor', async t => {
  const issuer = 'https://synthetic-business.example.test', installationId = randomUUID(), kid = randomUUID()
  const { publicKey, privateKey } = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const keys = { [kid]: await webcrypto.subtle.exportKey('jwk', publicKey) }
  const owner = { sub: randomUUID(), email: 'owner@example.test' }
  const colleague = { sub: randomUUID(), email: 'resource-viewer@example.test' }
  const h = await installation({ bindings: origin => ({
    RER_OWNER_CLAIM_ISSUER: issuer, RER_OWNER_CLAIM_INSTALLATION_ID: installationId,
    RER_OWNER_CLAIM_PUBLIC_KEYS: JSON.stringify(keys),
    RER_BUSINESS_TRUST: JSON.stringify({ v: 1, issuer, audience: origin, subject: installationId, email: owner.email, keys }),
  }) })
  t.after(() => h.close())
  const context = { origin: h.origin, signer: { issuer, installationId, kid, privateKey }, business: 'resource-test', surface, revision: 0, seq: 0 }
  const anonymous = await h.request('/mcp', { method: 'POST', body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.equal(anonymous.status, 401)
  assert.equal(anonymous.headers.get('www-authenticate'), `Bearer resource_metadata="${h.origin}/.well-known/oauth-protected-resource/mcp"`)
  const iat = seconds()
  const settings = await signJws(privateKey, kid, 'rer-business-settings+jwt', {
    v: 1, iss: issuer, aud: h.origin, sub: installationId, business: context.business, email: owner.email, owner_id: owner.sub,
    jti: randomUUID(), iat, exp: iat + 300, rev: 1, values: {}, logo: null,
    team: [{ id: colleague.sub, email: colleague.email, name: 'Resource Viewer', role: 'member', invite: 1 }],
  })
  assert.equal((await h.request('/api/rer/business-settings', { method: 'POST', body: { settings } })).status, 200)
  const viewerSession = await h.signIn(colleague.email)
  const viewer = { id: (await viewerSession.state()).actor.id, state: viewerSession.state }

  const { policy } = await policyEnvelope(context, autonomousPolicy())
  assert.equal((await h.request('/api/rer/agent-policy', { method: 'POST', body: { policy } })).status, 200)

  async function agent(person, claims, version = '2025-11-25') {
    const bearer = await accessToken({ ...context, person, agentId: randomUUID(), consent: randomUUID() }, claims)
    return async (method, params = {}) => {
      const headers = { Authorization: `Bearer ${bearer}`, 'MCP-Protocol-Version': version }
      const body = { jsonrpc: '2.0', id: 1, method, params }
      if (version === '2026-07-28') {
        headers['Mcp-Method'] = method
        if (method === 'resources/read') headers['Mcp-Name'] = params.uri
        body.params = { ...params, _meta: { 'io.modelcontextprotocol/protocolVersion': version } }
      }
      const response = await h.request('/mcp', { method: 'POST', headers, body })
      return { status: response.status, body: await response.json() }
    }
  }

  const scopes = [...new Set(surface.tools.map(tool => tool.scope))].join(' ')
  const full = await agent(owner, { scope: scopes })
  const listed = await full('tools/list')
  assert.equal(listed.status, 200)
  assert.deepEqual(listed.body.result.tools.map(tool => tool.name).sort(), surface.tools.map(tool => tool.name).sort())
  const mcpAsViewer = await agent(colleague, { scope: 'locket:read' }, '2026-07-28')
  const { id, uri } = await agreementResourceJourney({
    mcpAsOwner: await agent(owner, { scope: 'locket:read locket:write' }),
    mcpAsViewer,
    owner: h.owner, viewer,
  })

  const foreign = await agent(owner, { aud: 'https://other-installation.example.test/mcp', scope: 'locket:read' })
  assert.equal((await foreign('resources/read', { uri })).status, 401)
  const writeOnly = await agent(owner, { scope: 'locket:write' })
  assert.equal((await writeOnly('resources/read', { uri })).status, 403)

  const held = autonomousPolicy()
  held.rules.push(
    { id: 'standard', class: 'standard', do: 'approval', approver: ['sponsor'], wait: 'PT1H' },
    { id: 'sensitive', class: 'sensitive', do: 'approval', approver: ['role:owner'], wait: 'PT1H' },
  )
  const { policy: approvalPolicy } = await policyEnvelope(context, held, { revision: 2, seq: 2 })
  assert.equal((await h.request('/api/rer/agent-policy', { method: 'POST', body: { policy: approvalPolicy } })).status, 200)
  const { body: pending } = await mcpAsViewer('resources/read', { uri })
  assert.equal(pending.error?.data?.code, 'approval_required')
  const { approval, requestState } = pending.error.data
  const approvalPath = `/agents/api/approvals/${approval.id}`
  const review = await viewerSession.request(approvalPath)
  assert.equal(review.status, 200)
  const { revision, summary_sha256 } = (await review.json()).approval
  const approved = await viewerSession.request(`${approvalPath}/approve`, { method: 'POST', body: { revision, summary_sha256 } })
  assert.equal(approved.status, 200)
  assert.equal((await approved.json()).approval.state, 'executed')
  const stored = await h.db.prepare('SELECT result FROM agent_door_approvals WHERE id=?').bind(approval.id).first()
  assert.equal(JSON.parse(stored.result).result, undefined)
  const { body: allowed } = await mcpAsViewer('resources/read', { uri, requestState })
  assert.equal(JSON.parse(allowed.result.contents[0].text).id, id)

  const record = (await h.owner.state()).agreements.find(row => row.id === id)
  const sensitiveTitle = 'Supplier case 12-3456789'
  await h.owner.command('request.update', { agreementId: id, version: record.version, title: sensitiveTitle })
  const { body: changed } = await mcpAsViewer('resources/read', { uri, requestState })
  assert.equal(changed.error?.data?.code, 'approval_evidence_changed')
  assert.equal(changed.result, undefined)
  assert.ok(!JSON.stringify(changed).includes(sensitiveTitle))

  await h.owner.command('access.set', { agreementId: id, operatorId: viewer.id, grant: 'revoke' })
  const revoked = await mcpAsViewer('resources/read', { uri, requestState })
  const missing = await mcpAsViewer('resources/read', { uri: `locket://agreements/${randomUUID()}` })
  assert.deepEqual(revoked, missing)
})
