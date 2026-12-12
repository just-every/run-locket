import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { installation } from './harness.mjs'

test('A mail-off owner uses a one-time sign-in grant and email requests are refused', async t => {
  const h = await installation({ bindings: { MAIL_PROVIDER: 'none', MAIL_FROM: undefined, MAIL_API_KEY: undefined } })
  t.after(() => h.close())
  const email = 'owner@example.test'
  const emailLink = await h.request('/auth/magic-link', { method: 'POST', body: { email } })
  assert.equal(emailLink.status, 503)
  assert.equal((await emailLink.json()).error, 'mail_off')

  // Write the same grant record as the hosted CLI. Only the Worker owns consumption.
  const token = randomBytes(32).toString('base64url')
  const digest = createHash('sha256').update('owner-signin\0' + token).digest('hex')
  const now = Date.now()
  await h.db.prepare(`INSERT INTO oa_owner_signins
    (id,token_hash,operator_id,operator_version,created_at,expires_at)
    SELECT ?,?,id,version,?,? FROM oa_operators WHERE email=?`)
    .bind(randomUUID(), digest, now, now + 60_000, email).run()

  const confirm = () => h.request('/auth/owner-signin', { method: 'POST', body: { token } })
  const signedIn = await confirm()
  assert.equal(signedIn.status, 303)
  const cookie = signedIn.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  const session = await h.request('/auth/session', { as: cookie })
  assert.equal(session.status, 200)
  assert.equal((await session.json()).operator.email, email)
  assert.equal((await confirm()).status, 400)

  const invitation = { email: 'colleague@example.test', displayName: 'Colleague', role: 'member' }
  const invite = as => h.request('/auth/invite', { method: 'POST', as, body: invitation })
  const anonymous = await invite('')
  assert.equal(anonymous.status, 401)
  assert.ok(!('inviteUrl' in await anonymous.json()))

  // The owner can hand over a single-use link even though delivery failed.
  const accepted = await invite(cookie)
  assert.equal(accepted.status, 202)
  const result = await accepted.json()
  assert.equal(result.status, 'accepted')
  assert.equal(result.delivery, 'failed')
  const url = new URL(result.inviteUrl)
  assert.equal(url.origin, h.origin)
  assert.equal(url.pathname, '/auth/confirm')
  const accept = () => h.request(url.pathname, { method: 'POST', as: '', body: { token: url.searchParams.get('token') } })
  const joined = await accept()
  assert.equal(joined.status, 303)
  const memberCookie = joined.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')
  const member = await h.request('/auth/session', { as: memberCookie })
  assert.equal(member.status, 200)
  const { operator } = await member.json()
  assert.equal(operator.email, invitation.email)
  assert.equal(operator.role, 'member')
  assert.equal((await accept()).status, 400)
  assert.equal(h.mails.length, 0)
})
