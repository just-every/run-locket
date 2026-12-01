import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { installation } from './harness.mjs'
import { applyBulk, prepareBulk } from './repository-bulk-fixture.mjs'
import { executed, find, library, team } from './setup.mjs'
import { exerciseScenarios } from './scenarios.mjs'

const minuteCron = '* * * * *'
const now = Date.parse('2026-12-01T12:00:00Z')
const endpoint = 'https://synthetic-locket.invalid/lifecycle'
const configuration = { endpoint, enabled: true, revision: 0, consent: true }
const requestPayload = { title: 'Webhook verification agreement', type: 'nda', party: { name: 'Test Company', kind: 'customer' } }

async function signsCommittedRequestApproval(t) {
  const requests = []
  const h = await installation({
    bindings: { TEST_NOW: String(now) },
    async outboundResponse(request) {
      const raw = await request.text()
      const event = JSON.parse(raw)
      const status = event.type === 'agreement.approved' && !requests.some(r => r.event.id === event.id) ? 503 : 204
      requests.push({ method: request.method, url: request.url, headers: request.headers, raw, event })
      return new Response(null, { status })
    },
  })
  t.after(() => h.close())
  const tm = await team(h)
  const lib = await library(h, tm)
  assert.equal((await h.owner.state()).lifecycleWebhooks.endpoint, null)
  const { signingKey } = await h.owner.command('connection.lifecycle-webhook', configuration)
  assert.ok(/^[a-f0-9]{64}$/.test(signingKey))
  const { token } = await h.owner.command('token.create', {
    label: 'Lifecycle integration', expiresAt: now + 900_000, reads: ['/state', '/files'],
    commands: ['request.create', 'requirement.attach', 'agreement.submit', 'approval.decide', 'package.prepare', 'package.sent', 'execution.record', 'connection.lifecycle-webhook'],
  })
  const request = (path, options = {}) => h.request(path, { ...options, headers: { authorization: 'Bearer ' + token } })
  const integration = {
    request,
    async state() { return (await request('/api/locket/state')).json() },
    async command(type, payload, { commandId = randomUUID(), error } = {}) {
      const res = await request('/api/locket/commands', { method: 'POST', body: { commandId, type, payload } })
      const body = await res.json()
      if (error) {
        assert.equal(body.error?.code, error)
        return
      }
      assert.equal(res.status, 200, body.error?.message)
      return body.result
    },
  }
  assert.equal((await integration.state()).lifecycleWebhooks, null)
  await integration.command('connection.lifecycle-webhook', { ...configuration, revision: 1 }, { error: 'FORBIDDEN' })
  const requestId = randomUUID()
  const requester = { ...integration, async command(type, payload) {
    if (type !== 'request.create') return integration.command(type, payload)
    const created = await integration.command(type, payload, { commandId: requestId })
    assert.deepEqual(await integration.command(type, payload, { commandId: requestId }), created)
    return created
  } }
  const { id } = await executed(h, { ...tm, requester, approver: integration }, lib)
  assert.equal((await find(h.owner, id)).status, 'executed')
  const before = (await h.owner.state()).lifecycleWebhooks
  assert.equal(before.deliveries.length, 3)
  assert.ok(before.deliveries.every(d => d.agreement_id === id && d.status === 'queued'))
  assert.ok(!JSON.stringify(before).includes(signingKey))
  const archive = await h.owner.request('/api/locket/export')
  assert.ok(!(await archive.text()).includes(signingKey))
  assert.equal(requests.length, 0)

  await Promise.all([h.scheduled(now, minuteCron), h.scheduled(now, minuteCron)])
  const expected = ['request.created', 'agreement.approved', 'agreement.executed']
  assert.deepEqual(requests.map(r => r.event.type).sort(), expected.toSorted())
  const lookup = async type => (await h.owner.state()).lifecycleWebhooks.deliveries.find(d => d.kind === type)
  const failure = await lookup('agreement.approved')
  assert.equal(failure.status, 'retrying')
  assert.equal(failure.attempts, 1)
  assert.deepEqual(failure.history, [{ at: now, outcome: 'http_error', httpStatus: 503 }])
  const retryAt = failure.next_attempt_at
  await h.scheduled(retryAt - 1, minuteCron)
  assert.equal(requests.length, 3)
  await h.setTime(retryAt)
  await h.scheduled(retryAt, minuteCron)
  await h.scheduled(retryAt + 60_000, minuteCron)
  assert.equal(requests.length, 4)
  const retry = requests.at(-1)
  assert.equal(retry.event.id, failure.id)
  assert.equal(retry.raw, requests.find(r => r.event.id === retry.event.id).raw)
  assert.equal(Number(retry.headers.get('x-locket-timestamp')), retryAt / 1000)
  for (const { method, url, headers, raw, event } of requests) {
    assert.equal(method, 'POST')
    assert.equal(url, endpoint)
    assert.equal(headers.get('content-type'), 'application/json')
    assert.equal(headers.get('x-locket-event-id'), event.id)
    assert.deepEqual(event, { id: event.id, type: event.type, agreementId: id, occurredAt: now })
    const signature = createHmac('sha256', signingKey).update(headers.get('x-locket-timestamp') + '.' + raw).digest('hex')
    assert.equal(headers.get('x-locket-signature'), 'v1=' + signature)
  }
  const completed = await lookup('agreement.approved')
  assert.equal(completed.status, 'delivered')
  assert.equal(completed.attempts, 2)
  assert.deepEqual(completed.history, [failure.history[0], { at: retryAt, outcome: 'accepted', httpStatus: 204 }])
  assert.equal((await lookup('request.created')).status, 'delivered')
  assert.equal((await lookup('agreement.executed')).status, 'delivered')
  const workspace = await h.owner.state()
  assert.ok(workspace.audit.some(entry => entry.agreement_id === id && entry.action === 'webhook.delivery_failed' && entry.summary.includes('HTTP 503')))
  assert.equal(h.mails.filter(mail => mail.subject === 'A Locket connection needs attention').length, 1)
}

async function protectsOwnerSettingsAnd(t) {
  const requests = []
  const h = await installation({
    bindings: { TEST_NOW: String(now) },
    outboundResponse(request) {
      requests.push(request.url)
      return new Response(null, { status: 307, headers: { location: 'https://synthetic-locket.invalid/redirected' } })
    },
  })
  t.after(() => h.close())
  const viewer = await h.invite('viewer@example.test', 'viewer')
  assert.equal((await viewer.state()).lifecycleWebhooks, null)
  await viewer.command('connection.lifecycle-webhook', configuration, { error: 'FORBIDDEN' })
  await h.owner.command('connection.lifecycle-webhook', { ...configuration, consent: false }, { error: 'INVALID' })
  for (const url of ['http://example.test/hook', 'https://127.0.0.1/hook', 'https://user@example.test/', 'https://example.test/?query=1']) {
    await h.owner.command('connection.lifecycle-webhook', { ...configuration, endpoint: url }, { error: 'INVALID' })
  }
  await h.owner.command('request.create', requestPayload)
  await h.owner.command('connection.lifecycle-webhook', configuration)
  await h.owner.command('connection.lifecycle-webhook', configuration, { error: 'STALE' })
  await h.owner.command('request.create', { ...requestPayload, restricted: true })
  const { id: restrictedLater } = await h.owner.command('request.create', requestPayload)
  const { id: groupedLater } = await h.owner.command('request.create', requestPayload)
  const { id: redirected } = await h.owner.command('request.create', requestPayload)
  const agreement = await find(h.owner, restrictedLater)
  await h.owner.command('request.update', { agreementId: agreement.id, version: agreement.version, restricted: true })
  const group = await h.owner.command('audience.save', { name: 'Private group', kind: 'group', memberIds: [viewer.id] })
  const bulk = await prepareBulk(h.owner, [groupedLater], { changes: { groups: [group.id] } })
  assert.equal((await applyBulk(h.owner, bulk.operationId)).applied, 1)
  await h.scheduled(now, minuteCron)
  assert.deepEqual(requests, [endpoint])
  let deliveries = (await h.owner.state()).lifecycleWebhooks.deliveries
  assert.equal(deliveries.length, 3)
  assert.equal(deliveries.find(d => d.agreement_id === restrictedLater).cancellation, 'access_changed')
  assert.equal(deliveries.find(d => d.agreement_id === groupedLater).cancellation, 'access_changed')
  assert.equal(deliveries.find(d => d.agreement_id === redirected).history[0].httpStatus, 307)
  const failing = (await h.owner.state()).lifecycleWebhooks.health
  assert.equal(failing.status, 'failing')
  assert.equal(failing.alert_status, 'accepted')
  assert.match(failing.reason, /HTTP 307/)
  await h.owner.command('connection.lifecycle-webhook', { ...configuration, enabled: false, revision: 1 })
  await h.scheduled(now + 60_000, minuteCron)
  assert.deepEqual(requests, [endpoint])
  await h.owner.command('connection.lifecycle-webhook', { ...configuration, revision: 2 })
  const { id: beforePolicy } = await h.owner.command('request.create', requestPayload)
  await h.owner.command('repository.access', { enabled: true, version: 0, grants: [], hiddenFields: [] })
  await h.owner.command('request.create', requestPayload)
  await h.scheduled(now + 120_000, minuteCron)
  assert.deepEqual(requests, [endpoint])
  deliveries = (await h.owner.state()).lifecycleWebhooks.deliveries
  assert.equal(deliveries.length, 4)
  assert.equal(deliveries.find(d => d.agreement_id === beforePolicy).cancellation, 'access_changed')
  const cancelled = deliveries.find(d => d.agreement_id === redirected)
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(cancelled.cancellation, 'configuration_changed')
  assert.equal(cancelled.history.length, 1)
}

async function retainsTheOutcomeWhen(t) {
  const arrived = Promise.withResolvers()
  const release = Promise.withResolvers()
  let sends = 0
  const h = await installation({
    bindings: { TEST_NOW: String(now) },
    async outboundResponse() {
      sends++
      arrived.resolve()
      await release.promise
      return new Response(null, { status: 503 })
    },
  })
  t.after(() => h.close())
  const configureId = randomUUID()
  await h.owner.command('connection.lifecycle-webhook', configuration, { commandId: configureId })
  const { id } = await h.owner.command('request.create', requestPayload)
  const scheduled = h.scheduled(now, minuteCron)
  try {
    await Promise.race([arrived.promise, scheduled])
    assert.equal(sends, 1)
    await h.owner.command('connection.lifecycle-webhook', { enabled: false, revision: 1, consent: true })
  } finally {
    release.resolve()
    await scheduled
  }
  await h.scheduled(now + 600_000, minuteCron)
  const state = await h.owner.state()
  const [delivery] = state.lifecycleWebhooks.deliveries
  assert.equal(sends, 1)
  assert.equal(delivery.status, 'cancelled')
  assert.equal(delivery.next_attempt_at, null)
  assert.equal(delivery.agreement_id, id)
  assert.deepEqual(delivery.history, [{ at: now, outcome: 'http_error', httpStatus: 503 }])
  assert.ok(state.audit.some(entry => entry.agreement_id === id && entry.action === 'webhook.delivery_failed'))
  const replay = await h.owner.command('connection.lifecycle-webhook', configuration, { commandId: configureId })
  assert.equal(Object.hasOwn(replay, 'signingKey'), false)
}

test("INT-002 signs lifecycle webhooks, retries with stable IDs and retains in-flight outcomes", t => exerciseScenarios(t, [
  ['INT-002 signs committed request, approval and execution webhooks and logs a same-ID retry', signsCommittedRequestApproval],
  ['INT-002 protects owner settings and drops pending webhooks on access or destination changes', protectsOwnerSettingsAnd],
  ['INT-002 retains the outcome when an owner disables a delivery in flight', retainsTheOutcomeWhen],
]))
