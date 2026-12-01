import type { Bindings } from '../auth.server'
import { authority, may, requireRole } from './access'
import type { Ctx } from './commands'
import { canonical, fail, json, object, sql, type Actor } from './model'
import { requireFullFields } from './repository-access'

const endpoint = '/api/rest/v1/deals'
const fields = 'title,value_cents,expected_close_at,products'
const idPattern = /^[a-zA-Z0-9_-]{1,128}$/
const encoder = new TextEncoder()

export interface OrbitDeal {
  id: string
  title: string
  value: string | null
  closeDate: string | null
  products: string[]
}

function orbitConnection(env: Bindings) {
  if (!env.ORBIT_ORIGIN || !env.ORBIT_TOKEN) fail('ORBIT_CONFIG', 'Ask the owner to configure the Orbit connection.', 503)
  const url = URL.parse(env.ORBIT_ORIGIN)
  const local = env.AUTH_LOCAL === 'true' && url?.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (!url || (!local && url.protocol !== 'https:') || url.href !== `${url.origin}/`) {
    fail('ORBIT_CONFIG', 'The Orbit connection needs a valid HTTPS origin.', 503)
  }
  return { origin: url.origin, token: env.ORBIT_TOKEN }
}

type Connection = ReturnType<typeof orbitConnection>

async function readOrbit(connection: Connection, path: string, allowMissing = false) {
  let response: Response
  try {
    response = await fetch(connection.origin + path, {
      headers: { authorization: `Bearer ${connection.token}`, accept: 'application/json' },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    })
  } catch {
    fail('ORBIT_READ', 'Could not reach Orbit. Try again.', 502)
  }
  if (allowMissing && [403, 404, 410].includes(response.status)) {
    fail('ORBIT_STALE', 'This deal is no longer available. Choose a deal from Orbit again.', 409)
  }
  if (!response.ok) fail('ORBIT_READ', `Orbit returned HTTP ${response.status}. Check the connection and try again.`, 502)
  const body = await response.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) return invalidDeal()
  return { body: body as Record<string, unknown>, etag: response.headers.get('etag') }
}

function invalidDeal(): never {
  fail('ORBIT_DATA', 'Orbit returned invalid deal fields. Check the connection and its field permissions.', 502)
}

function dealSummary(row: unknown) {
  if (!row || typeof row !== 'object') return invalidDeal()
  const { id, title } = row as Record<string, unknown>
  if (typeof id !== 'string' || !idPattern.test(id) || typeof title !== 'string' || !title.trim() || title.length > 200) return invalidDeal()
  return { id, title: title.trim() }
}

async function readDeal(connection: Connection, id: string) {
  const { body, etag } = await readOrbit(connection, `${endpoint}/${id}?fields=${fields}`, true)
  const summary = dealSummary(body.deal)
  if (summary.id !== id) return invalidDeal()
  const { title, value_cents: cents, expected_close_at: close, products } = body.deal as Record<string, unknown>
  if (cents !== null && (typeof cents !== 'number' || !Number.isSafeInteger(cents) || cents < 0 || cents > 99_999_999_999_999)) return invalidDeal()
  if (!Array.isArray(products) || products.length > 100 || products.some(name => typeof name !== 'string' || !name.trim() || name.length > 500)) return invalidDeal()
  let closeDate: string | null = null
  if (close !== null) {
    if (typeof close !== 'number' && (typeof close !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T.*(?:Z|[+-]\d{2}:\d{2}))?$/.test(close))) return invalidDeal()
    const date = new Date(close)
    if (!Number.isFinite(date.getTime()) || date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999) return invalidDeal()
    closeDate = date.toISOString().slice(0, 10)
    if (typeof close === 'string' && close.length === 10 && close !== closeDate) return invalidDeal()
  }
  const value = cents === null ? null : `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}`
  const deal: OrbitDeal = { ...summary, value, closeDate, products }
  return { deal, etag, close, title }
}

function reviewBytes(actor: Actor, connection: Connection, source: Awaited<ReturnType<typeof readDeal>>) {
  // Replacing the scoped credential at the same origin can select a different
  // workspace. The credential participates only in the private HMAC input.
  return encoder.encode(canonical(['locket.orbit.review', actor.id, actor.sessionId, connection.origin, connection.token, source]))
}

function reviewKey(env: Bindings) {
  return crypto.subtle.importKey('raw', encoder.encode(env.SESSION_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
}

export async function orbitIntakeView(env: Bindings, actor: Actor, id: string | null) {
  requireRole(actor, may.intake, 'read deals for a request')
  await requireFullFields(env.DB, actor)
  const connection = orbitConnection(env)
  let result
  if (id === null) {
    const { body } = await readOrbit(connection, `${endpoint}?fields=title`)
    if (!Array.isArray(body.deals) || body.deals.length > 100) return invalidDeal()
    result = { deals: body.deals.map(dealSummary) }
  } else {
    if (!idPattern.test(id)) fail('INVALID', 'Choose a deal from Orbit.')
    const source = await readDeal(connection, id)
    const signature = await crypto.subtle.sign('HMAC', await reviewKey(env), reviewBytes(actor, connection, source))
    result = { deal: source.deal, proof: btoa(String.fromCharCode(...new Uint8Array(signature))) }
  }
  const check = authority(actor, may.intake)
  if (!(await env.DB.prepare(`SELECT ${check.sql} AS ok`).bind(...check.params).first<{ ok: number }>())?.ok) {
    fail('AUTHORITY', 'Your session or role changed. Sign in again to review Orbit deals.', 403)
  }
  await requireFullFields(env.DB, actor)
  return result
}

export async function reviewedOrbitDeal(c: Ctx, input: unknown) {
  const { id, proof } = object(input, 'orbitDeal')
  if (typeof id !== 'string' || !idPattern.test(id) || typeof proof !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(proof)) {
    fail('INVALID', 'Review the deal in Orbit intake before creating a request.')
  }
  const connection = orbitConnection(c.env)
  const source = await readDeal(connection, id)
  const signature = Uint8Array.from(atob(proof), letter => letter.charCodeAt(0))
  if (!await crypto.subtle.verify('HMAC', await reviewKey(c.env), signature, reviewBytes(c.actor, connection, source))) {
    fail('ORBIT_STALE', 'Review the current Orbit deal again before creating a request.', 409)
  }
  return { ...source.deal, origin: connection.origin }
}

export function orbitSourceWrite(agreementId: string, deal: Awaited<ReturnType<typeof reviewedOrbitDeal>>) {
  return sql('INSERT INTO lk_orbit_deal_sources (agreement_id,origin,deal_id,products) VALUES (?,?,?,?)', agreementId, deal.origin, deal.id, json(deal.products))
}
