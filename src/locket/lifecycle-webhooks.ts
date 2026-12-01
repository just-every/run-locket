import type { Bindings } from '../auth.server'
import { authority, requireRole } from './access'
import { alertConnectionFailure } from './connection-health'
import { operationObservation } from './connection-observations'
import type { Ctx, Handler } from './commands'
import { fail, integer, json, sha256, sql, text } from './model'

interface Configuration {
  revision: number
  endpoint: string | null
  key_id: string
  key_digest: string | null
}

const owner = ['owner'] as const
const encoder = new TextEncoder()
const pending = "status IN ('queued','retrying','sending')"
const accessPolicyEnabled = "EXISTS(SELECT 1 FROM lk_repository_policy WHERE id='installation' AND enabled=1)"
// An external endpoint has no Locket group or department membership.
const shareable = `a.restricted=0 AND NOT ${accessPolicyEnabled}
  AND NOT EXISTS(SELECT 1 FROM lk_agreement_groups g WHERE g.agreement_id=a.id)`
const activeOwner = "EXISTS(SELECT 1 FROM oa_operators o WHERE o.id=w.configured_by AND o.role='owner' AND o.status='active')"
const maxAttempts = 5
const minute = 60_000
const connectionId = 'lifecycle-webhook'

async function configuration(db: D1Database) {
  return db.prepare("SELECT revision,endpoint,key_id,key_digest FROM lk_lifecycle_webhook WHERE id='installation'").first<Configuration>()
}

async function hmac(secret: string, message: string) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const bytes = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)))
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

const signingKey = (env: Bindings, keyId: string) => hmac(env.SESSION_SECRET, 'locket.lifecycle.webhook.v1:' + keyId)

function webhookEndpoint(payload: Record<string, unknown>) {
  const raw = text(payload, 'endpoint', 2000)
  let url: URL
  const message = 'Enter a public HTTPS webhook URL without credentials, a custom port, query or fragment.'
  try { url = new URL(raw) } catch { fail('INVALID', message) }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.href.includes('?') || url.href.includes('#')
    || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/i.test(url.hostname)
    || /\.(localhost|local|internal|lan|onion|arpa)$/i.test(url.hostname)) fail('INVALID', message)
  return url.href
}

function requireWebhookOwner(c: Ctx) {
  requireRole(c.actor, owner, 'manage lifecycle webhooks')
  if (c.actor.agentAdmission || c.request?.headers.has('authorization'))
    fail('FORBIDDEN', 'Manage lifecycle webhooks through a signed-in owner session.', 403)
}

const configure: Handler = async (c, p) => {
  requireWebhookOwner(c)
  if (typeof p.enabled !== 'boolean' || p.consent !== true)
    fail('INVALID', 'Confirm the change to lifecycle webhook delivery.')
  const revision = integer(p, 'revision')
  const endpoint = p.enabled ? webhookEndpoint(p) : null
  const keyDigest = endpoint ? await sha256(await signingKey(c.env, c.commandId)) : null
  return {
    allowed: owner,
    result: { revision: revision + 1, enabled: p.enabled },
    checks: [sql("COALESCE((SELECT revision FROM lk_lifecycle_webhook WHERE id='installation'),0)=?", revision)],
    writes: [
      sql(`INSERT INTO lk_lifecycle_webhook VALUES('installation',?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,endpoint=excluded.endpoint,
          key_id=excluded.key_id,key_digest=excluded.key_digest,configured_by=excluded.configured_by`,
        revision + 1, endpoint, c.commandId, keyDigest, c.actor.id),
      sql(`UPDATE lk_lifecycle_webhook_deliveries SET status='cancelled',next_attempt_at=NULL,lease_until=NULL,
        cancellation=? WHERE ${pending}`, revision === 0 ? 'restored_without_consent' : 'configuration_changed'),
    ],
    audit: [{ action: 'connection.lifecycle-webhook', summary: endpoint ? 'Owner configured a signed lifecycle webhook.' : 'Owner disabled lifecycle webhooks.' }],
  }
}

export const lifecycleWebhookHandlers = { 'connection.lifecycle-webhook': configure }

export async function lifecycleWebhookResult(c: Ctx, result: unknown) {
  requireWebhookOwner(c)
  const key = await signingKey(c.env, c.commandId)
  const guard = authority(c.actor, owner)
  const current = await c.db.prepare(`SELECT 1 FROM lk_lifecycle_webhook
    WHERE id='installation' AND endpoint IS NOT NULL AND configured_by=? AND key_id=? AND key_digest=? AND ${guard.sql}`)
    .bind(c.actor.id, c.commandId, await sha256(key), ...guard.params).first()
  if (!current) return result
  return { ...result as object, signingKey: key }
}

/** Follows the workflow history insert in the same guarded transaction. */
export function lifecycleWebhookWrite(historyId: string, actions: string[]) {
  let kind: string, condition: string
  if (actions.includes('request.create')) {
    kind = 'request.created'
    condition = 'h.from_status IS NULL'
  } else if (actions.includes('approval.approved')) {
    kind = 'agreement.approved'
    condition = "h.to_status='approved'"
  } else if (actions.includes('execution.record') || actions.includes('execution.accept')) {
    kind = 'agreement.executed'
    condition = "h.to_status='executed'"
  } else return null

  return sql(`INSERT INTO lk_lifecycle_webhook_deliveries (id,agreement_id,kind,occurred_at,revision,status,next_attempt_at)
    SELECT ?,a.id,?,h.at,w.revision,'queued',h.at FROM lk_workflow_history h
    JOIN lk_agreements a ON a.id=h.agreement_id JOIN lk_lifecycle_webhook w ON w.id='installation'
    WHERE h.id=? AND ${condition} AND w.endpoint IS NOT NULL AND ${activeOwner} AND ${shareable}`,
    crypto.randomUUID(), kind, historyId)
}

export interface LifecycleWebhookAttempt {
  at: number
  outcome: 'accepted' | 'http_error' | 'network_error' | 'interrupted'
  httpStatus?: number
}

interface Delivery {
  id: string
  agreement_id: string
  kind: string
  occurred_at: number
  revision: number
  status: string
  attempts: number
  next_attempt_at: number | null
  history: string
  cancellation: string | null
}

export async function lifecycleWebhookView(env: Bindings) {
  const current = await configuration(env.DB)
  const policy = await env.DB.prepare(`SELECT ${accessPolicyEnabled} AS enabled`).first<{enabled: number}>()
  const health = current?.endpoint ? await env.DB.prepare(`SELECT status,reason,last_sync_at,alert_status
    FROM lk_connection_health WHERE id=? AND account=?`).bind(connectionId, current.key_id)
    .first<{status: string; reason: string; last_sync_at: number | null; alert_status: string | null}>() : null
  const rows = (await env.DB.prepare(`SELECT id,agreement_id,kind,occurred_at,revision,status,attempts,next_attempt_at,history,cancellation
    FROM lk_lifecycle_webhook_deliveries ORDER BY occurred_at DESC,rowid DESC LIMIT 50`).all<Delivery>()).results
  return {
    revision: current?.revision ?? 0,
    endpoint: current?.endpoint ?? null,
    needsKey: Boolean(current?.endpoint && await sha256(await signingKey(env, current.key_id)) !== current.key_digest),
    policyEnabled: Boolean(policy?.enabled),
    health,
    deliveries: rows.map(row => ({
      ...row,
      ...(!current && ['queued','retrying','sending'].includes(row.status)
        ? { status: 'cancelled', next_attempt_at: null, cancellation: 'restored_without_consent' } : {}),
      history: JSON.parse(row.history) as LifecycleWebhookAttempt[],
    })),
  }
}

export async function runLifecycleWebhooks(env: Bindings, now: number) {
  const db = env.DB
  const current = await configuration(db)
  if (!current?.endpoint) return
  const key = await signingKey(env, current.key_id)
  if (await sha256(key) !== current.key_digest) return
  // Recover a pending incident alert if the prior scheduled run stopped after recording the failure.
  await alertConnectionFailure(env, connectionId, current.key_id)
  const eligible = `EXISTS(SELECT 1 FROM lk_lifecycle_webhook w JOIN lk_agreements a ON a.id=d.agreement_id
    WHERE w.id='installation' AND w.revision=d.revision AND w.endpoint IS NOT NULL AND ${activeOwner} AND ${shareable})`
  await db.batch([
    db.prepare(`UPDATE lk_lifecycle_webhook_deliveries AS d
      SET status='cancelled',next_attempt_at=NULL,lease_until=NULL,cancellation='access_changed'
      WHERE revision=? AND ${pending} AND NOT ${eligible}`).bind(current.revision),
    db.prepare(`UPDATE lk_lifecycle_webhook_deliveries
      SET status=CASE WHEN attempts>=? THEN 'failed' ELSE 'retrying' END,
          next_attempt_at=CASE WHEN attempts>=? THEN NULL ELSE ? END,lease_until=NULL,
          history=json_insert(history,'$[#]',json(?))
      WHERE revision=? AND status='sending' AND lease_until<=?`)
      .bind(maxAttempts, maxAttempts, now, json({ at: now, outcome: 'interrupted' }), current.revision, now),
  ])
  const due = (await db.prepare(`SELECT id,agreement_id,kind,occurred_at FROM lk_lifecycle_webhook_deliveries
    WHERE revision=? AND status IN ('queued','retrying') AND next_attempt_at<=?
    ORDER BY next_attempt_at,rowid LIMIT 10`).bind(current.revision, now).all<Delivery>()).results
  for (const event of due) {
    const body = json({ id: event.id, type: event.kind, agreementId: event.agreement_id, occurredAt: event.occurred_at })
    const at = Date.now()
    const timestamp = Math.floor(at / 1000)
    const signature = await hmac(key, `${timestamp}.${body}`)
    const claim = await db.prepare(`UPDATE lk_lifecycle_webhook_deliveries AS d
      SET status='sending',attempts=attempts+1,lease_until=?
      WHERE id=? AND revision=? AND status IN ('queued','retrying') AND next_attempt_at<=? AND ${eligible}
      RETURNING attempts`).bind(at + 2 * minute, event.id, current.revision, now).first<{attempts: number}>()
    if (!claim) continue

    let attempt: LifecycleWebhookAttempt
    try {
      const response = await fetch(current.endpoint, {
        method: 'POST', body, redirect: 'manual', signal: AbortSignal.timeout(5000),
        headers: {
          'content-type': 'application/json',
          'x-locket-event-id': event.id,
          'x-locket-timestamp': String(timestamp),
          'x-locket-signature': 'v1=' + signature,
        },
      })
      attempt = { at, outcome: response.ok ? 'accepted' : 'http_error', httpStatus: response.status }
      void response.body?.cancel().catch(() => {})
    } catch {
      attempt = { at, outcome: 'network_error' }
    }
    const accepted = attempt.outcome === 'accepted'
    const status = accepted ? 'delivered' : claim.attempts < maxAttempts ? 'retrying' : 'failed'
    const retryAt = status === 'retrying' ? Date.now() + minute * 2 ** (claim.attempts - 1) : null
    const reason = accepted ? 'The endpoint accepted a lifecycle webhook.'
      : attempt.httpStatus ? `The endpoint returned HTTP ${attempt.httpStatus}.` : 'The endpoint could not be reached.'
    const observation = operationObservation(connectionId, current.key_id, at, accepted, reason, sql(`EXISTS(
      SELECT 1 FROM lk_lifecycle_webhook_deliveries d WHERE d.id=? AND d.attempts=? AND d.status='sending' AND ${eligible})`,
    event.id, claim.attempts))
    const statements = [db.prepare(observation.sql).bind(...observation.params)]
    if (!accepted) {
      statements.push(db.prepare(`INSERT INTO lk_audit
        SELECT ?,?,'locket','Locket','system','webhook.delivery_failed',agreement_id,?,NULL
        FROM lk_lifecycle_webhook_deliveries WHERE id=? AND attempts=? AND status IN ('sending','cancelled')`)
        .bind(crypto.randomUUID(), at, `Lifecycle webhook ${event.kind} failed. ${reason}`, event.id, claim.attempts))
    }
    // A withdrawal can end retries while this request is in flight. Keep its outcome.
    statements.push(db.prepare(`UPDATE lk_lifecycle_webhook_deliveries
      SET status=CASE WHEN status='cancelled' THEN status ELSE ? END,
          next_attempt_at=CASE WHEN status='cancelled' THEN NULL ELSE ? END,
          lease_until=NULL,history=json_insert(history,'$[#]',json(?))
      WHERE id=? AND status IN ('sending','cancelled') AND attempts=?`)
      .bind(status, retryAt, json(attempt), event.id, claim.attempts))
    await db.batch(statements)
    if (!accepted) await alertConnectionFailure(env, connectionId, current.key_id)
  }
}
