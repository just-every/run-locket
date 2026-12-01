import assert from 'node:assert/strict'
import { randomUUID, webcrypto } from 'node:crypto'
import test from 'node:test'
import surface from '../../agent-surface.json' with { type: 'json' }
import { accessToken, autonomousPolicy, policyEnvelope, seconds, signJws } from '../../src/modules/agent-door/conformance/crypto.mjs'
import { agreementResourceJourney } from '../agent-door/native-journey.mjs'
import { installation } from './harness.mjs'

test('BASE-AGENT-003 follows agreement links with the current sponsor’s record and field access', async t => {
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

  async function agent(person, scope) {
    const bearer = await accessToken({ ...context, person, agentId: randomUUID(), consent: randomUUID() }, { scope })
    return async (method, params = {}) => {
      const response = await h.request('/mcp', { method: 'POST', headers: {
        Authorization: `Bearer ${bearer}`, 'MCP-Protocol-Version': '2025-11-25',
      }, body: { jsonrpc: '2.0', id: 1, method, params } })
      return { status: response.status, body: await response.json() }
    }
  }

  await agreementResourceJourney({
    mcpAsOwner: await agent(owner, 'locket:read locket:write'),
    mcpAsViewer: await agent(colleague, 'locket:read'),
    owner: h.owner, viewer,
  })
})
