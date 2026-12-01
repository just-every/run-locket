// A private, authenticated mail relay can assert the verified outer sender.
// Forwarded message headers and email subjects carry no authority.
import type { Bindings } from '../auth.server'
import { authority, may, newAgreementPolicySql, requireRole, roleSql } from './access'
import { createRequest } from './agreements'
import { fileInput, isDocx, isPdf, storeArtifact } from './artifacts'
import { guardSql, runCommand, type Ctx, type Handler, type Outcome } from './commands'
import { docxText } from './docx'
import { guardRecordedAddresses } from './erasure-addresses'
import { originalPdfTextPages } from './execution-comparison'
import { canonical, fail, list, object, optionalText, Problem, sha256, sql, text, type Actor } from './model'
import { agreementGuards, bump, visibleAgreement } from './records'

export const heldEmailSource = 'email-intake-held'
const path = '/api/locket/email-intake/inbound'
const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
const maxEnvelope = 9 * 1024 * 1024
const address = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]+$/
const dispositions = {
  unverified: 'The relay could not verify the sender.',
  operator: 'The sender is not an active operator who can start requests.',
  thread: 'The reply could not be matched to this sender’s open draft.',
  format: 'A new email request needs a PDF or DOCX.',
  policy: 'The request needs to be started through the normal intake form or access policy.',
  entity: 'Choose the contracting entity through the normal intake form.',
  document: 'The first contract attachment could not be read as a Word document.',
}

export function intakeAddress(env: Bindings): string | null {
  const recipient = env.LOCKET_EMAIL_INTAKE_ADDRESS?.trim().toLowerCase()
  return recipient && recipient.length <= 320 && address.test(recipient) && !/[\x00-\x1f\x7f]/.test(recipient)
    && (env.LOCKET_EMAIL_INTAKE_SECRET?.length ?? 0) >= 32 ? recipient : null
}

async function authenticated(request: Request, secret: string) {
  const authorization = request.headers.get('authorization') ?? ''
  if (!authorization.startsWith('Bearer ')) return false
  const expected = await sha256(secret), supplied = await sha256(authorization.slice(7))
  let difference = 0
  for (let i = 0; i < expected.length; i++) difference |= expected.charCodeAt(i) ^ supplied.charCodeAt(i)
  return difference === 0
}

async function envelope(request: Request) {
  const reader = request.body?.getReader()
  if (!reader) fail('INVALID', 'Send an inbound JSON envelope.')
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const chunks: string[] = []
  let size = 0
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxEnvelope) {
      await reader.cancel()
      fail('FILE_SIZE', 'Inbound email is too large.', 413)
    }
    chunks.push(decoder.decode(value, { stream: true }))
  }
  return object(JSON.parse(chunks.join('') + decoder.decode()))
}

// Scope mail-authenticated identities to their sender. An unrelated or
// unverified delivery must never claim another operator's message identity.
const messageIdentity = (sender: string, verified: boolean, value: string) =>
  sha256(canonical(['email-intake', sender, verified, value]))

async function parseMessage(input: Record<string, unknown>) {
  const sender = text(input, 'from', 320).toLowerCase()
  if (!address.test(sender) || /[\x00-\x1f\x7f]/.test(sender)) fail('INVALID', 'Supply a single sender mailbox.')
  if (typeof input.senderVerified !== 'boolean') fail('INVALID', 'The relay must report whether it verified the sender.')
  const messageId = text(input, 'messageId', 998), parent = optionalText(input, 'inReplyTo', 998)
  if (![messageId, ...(parent ? [parent] : [])].every(id => /^<[^\s<>@]+@[^\s<>@]+>$/.test(id)) || parent === messageId) {
    fail('INVALID', 'Supply RFC message identities in angle brackets.')
  }
  const rawFiles = list(input, 'attachments', 10).map(value => {
    const attachment = object(value, 'attachment')
    return {
      filename: text(attachment, 'filename', 255),
      mediaType: 'application/octet-stream',
      base64: text(attachment, 'base64', maxEnvelope),
    }
  })
  const subject = typeof input.subject === 'string' && !input.subject.trim() ? null : optionalText(input, 'subject', 998)
  const body = typeof input.text === 'string' && !input.text.trim() ? null : optionalText(input, 'text', 65_536)
  const payload = { sender, verified: input.senderVerified, parent, subject, body, files: rawFiles }
  // Keep the existing delivery fingerprint. Use the native byte-based type
  // checks for custody and review, including PDFs received as supporting files.
  const files = rawFiles.map(({ filename, base64 }) => fileInput({ filename, base64 }))
  return { ...payload, id: await messageIdentity(sender, payload.verified, messageId), digest: await sha256(canonical(payload)), rawFiles, files }
}

type InboundMessage = Awaited<ReturnType<typeof parseMessage>>

const commandIdentity = (id: string) =>
  [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20, 32)].join('-')
const receiveCommand = (message: InboundMessage) => ({ type: 'email-intake.receive', payload: { digest: message.digest } })

async function repeat(db: D1Database, message: InboundMessage) {
  const prior = await db.prepare('SELECT digest FROM lk_email_intake_messages WHERE id=?').bind(message.id).first<{ digest: string }>()
  if (prior && prior.digest !== message.digest) fail('IDEMPOTENCY', 'This message identity was already used for different content.', 409)
  if (prior) return true
  // Draft deletion removes the original email and files. Keep retries
  // idempotent through the native command receipt without restoring the data.
  const command = await db.prepare("SELECT digest FROM lk_commands WHERE id=? AND type='email-intake.receive'")
    .bind(commandIdentity(message.id)).first<{ digest: string }>()
  if (command && command.digest !== await sha256(canonical(receiveCommand(message)))) {
    fail('IDEMPOTENCY', 'This message identity was already used for different content.', 409)
  }
  return Boolean(command)
}

async function matchOperator(env: Bindings, sender: string) {
  const row = await env.DB.prepare(`SELECT o.id,o.version,o.display_name,${roleSql.replace('?', 'o.id')} AS role
    FROM oa_operators o WHERE o.email=? COLLATE NOCASE AND o.status='active' LIMIT 2`)
    .bind(sender).all<{ id: string; version: number; display_name: string; role: Actor['role'] }>()
  const person = row.results.length === 1 ? row.results[0] : null
  if (!person || !may.intake.includes(person.role)) return null
  const actor: Actor = { id: person.id, name: person.display_name, email: sender, role: person.role, operatorVersion: person.version, sessionId: '', emailIntake: true }
  const check = authority(actor, may.intake)
  return await env.DB.prepare(`SELECT 1 WHERE ${check.sql}`).bind(...check.params).first() ? actor : null
}

const heldArtifactClause = "agreement_id IS NULL AND source_system='email-intake-held' AND source_id=?"

async function receive(env: Bindings, message: InboundMessage) {
  const db = env.DB
  if (await repeat(db, message)) return
  const actor = message.verified ? await matchOperator(env, message.sender) : null
  const parent = message.parent && actor ? await db.prepare(`SELECT a.id FROM lk_email_intake_messages m
    JOIN lk_agreements a ON a.id=m.agreement_id WHERE m.id=? AND m.sender_id=? AND a.requester_id=? AND a.status='draft'`)
    .bind(await messageIdentity(message.sender, true, message.parent), actor.id, actor.id).first<{ id: string }>() : null
  const primary = message.files.findIndex(file => isDocx(file) || isPdf(file))
  let reason = !message.verified ? dispositions.unverified : !actor ? dispositions.operator
    : message.parent ? parent ? null : dispositions.thread : primary < 0 ? dispositions.format : null
  const privacy = await guardRecordedAddresses({ db, env }, {
    sender: message.sender, subject: message.subject, body: message.body, files: message.rawFiles,
  }, () => Promise.all(message.files.map(file => isPdf(file) ? originalPdfTextPages(file.bytes)
    : isDocx(file) ? docxText(file.bytes).catch(() => null) : null)))

  if (!reason && actor) {
    const handler: Handler = async c => {
      const policy = newAgreementPolicySql(c.actor.id, 'other', '')
      if (!parent && !await db.prepare(`SELECT 1 WHERE ${policy.sql}`).bind(...policy.params).first()) fail('FORBIDDEN', dispositions.policy, 403)
      const out = parent ? await attachReply(c, parent.id) : await createRequest(c, {
        title: 'Email request', type: 'other', restricted: true,
        file: { ...message.rawFiles[primary], mediaType: message.files[primary].mediaType },
      })
      const { id: agreementId } = out.result as { id: string }
      out.checks = [...(out.checks ?? []), ...privacy, ...(!parent ? [policy, sql(`NOT EXISTS(SELECT 1 FROM lk_intake_forms f JOIN lk_intake_form_versions v ON v.id=f.published_version_id
        WHERE json_extract(v.definition,'$.type')='other')`)] : [])]
      for (const [index, file] of message.files.entries()) {
        if (!parent && index === primary) continue
        const artifact = await storeArtifact(file, { agreementId, role: 'attachment', sourceSystem: 'email-intake', sourceId: message.id,
          provenance: { kind: 'email-intake' }, actorId: actor.id, at: c.now })
        out.writes.push(...artifact.writes)
      }
      out.writes.push(sql(`INSERT INTO lk_email_intake_messages
        (id,digest,status,agreement_id,sender_id,subject,body,needs_details,received_at) VALUES(?,?,'attached',?,?,?,?,?,?)`,
      message.id, message.digest, agreementId, actor.id, message.subject, message.body, parent ? 0 : 1, c.now))
      out.audit.push({ action: parent ? 'request.email.reply' : 'request.email.receive', agreementId,
        summary: parent ? 'Attached a verified sender’s email reply.' : 'Started a restricted draft from a verified sender’s email.' })
      return out
    }
    try {
      await runCommand(env, actor, { commandId: commandIdentity(message.id), ...receiveCommand(message) }, { 'email-intake.receive': handler })
      return
    } catch (error) {
      if (await repeat(db, message)) return
      if (!(error instanceof Problem)) throw error
      if (error.code === 'AUTHORITY') reason = dispositions.operator
      else if (parent && error.code === 'NOT_FOUND') reason = dispositions.thread
      else if (['FORM_REQUIRED', 'FIELDS', 'FIELD_ACCESS', 'FORBIDDEN', 'ASSIGNMENT'].includes(error.code)) {
        reason = parent ? dispositions.thread : dispositions.policy
      } else if (!parent && error.code === 'ENTITY_REQUIRED') reason = dispositions.entity
      else if (!parent && /^DOCX(?:_|$)/.test(error.code)) reason = dispositions.document
      else throw error
    }
  }

  const now = Date.now()
  const writes = [sql(`INSERT INTO lk_email_intake_messages
    (id,digest,status,sender_email,subject,body,reason,received_at) VALUES(?,?,'held',?,?,?,?,?)`,
  message.id, message.digest, message.sender, message.subject, message.body, reason, now)]
  for (const file of message.files) {
    const artifact = await storeArtifact(file, { agreementId: null, role: 'attachment', sourceSystem: heldEmailSource, sourceId: message.id,
      provenance: { kind: heldEmailSource }, actorId: 'email-intake', at: now })
    writes.push(...artifact.writes)
  }
  try {
    const guard = crypto.randomUUID()
    const batch = [guardSql(guard, privacy), ...writes, sql('DELETE FROM lk_guard WHERE id=?', guard)]
    await db.batch(batch.map(entry => db.prepare(entry.sql).bind(...entry.params)))
  } catch (error) {
    if (!await repeat(db, message)) throw error
  }
}

async function attachReply(c: Ctx, id: string): Promise<Outcome> {
  const agreement = await visibleAgreement(c, id)
  if (agreement.status !== 'draft' || agreement.requester_id !== c.actor.id) fail('NOT_FOUND', 'No open email draft matches this reply.', 404)
  return { allowed: may.intake, result: { id }, writes: [bump(c, agreement)], checks: agreementGuards(c, agreement), audit: [] }
}

export async function emailIntakeResponse(request: Request, env: Bindings): Promise<Response | null> {
  if (new URL(request.url).pathname !== path) return null
  try {
    if (request.method !== 'POST') fail('METHOD', 'Use POST for inbound email.', 405)
    const recipient = intakeAddress(env)
    if (!recipient) fail('INBOUND_UNAVAILABLE', 'Request email intake is not configured.', 503)
    if (!await authenticated(request, env.LOCKET_EMAIL_INTAKE_SECRET!)) fail('AUTH', 'Mail relay authentication failed.', 401)
    if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') fail('INVALID', 'Send JSON.', 415)
    if (Number(request.headers.get('content-length') ?? 0) > maxEnvelope) fail('FILE_SIZE', 'Inbound email is too large.', 413)
    const input = await envelope(request)
    if (text(input, 'recipient', 320).toLowerCase() !== recipient) fail('RECIPIENT', 'This is not the installation’s intake address.', 403)
    await receive(env, await parseMessage(input))
    return Response.json({ ok: true }, { headers })
  } catch (error) {
    if (error instanceof Problem) return Response.json({ ok: false, error: { code: error.code, message: error.message } }, { status: error.status, headers })
    if (error instanceof SyntaxError || (error instanceof TypeError && error.message.includes('encoding'))) {
      return Response.json({ ok: false, error: { code: 'INVALID', message: 'Send a valid UTF-8 inbound JSON envelope.' } }, { status: 400, headers })
    }
    return Response.json({ ok: false, error: { code: 'SERVER', message: 'The relay could not record this email.' } }, { status: 500, headers })
  }
}

export async function emailIntakeState(env: Bindings, actor: Actor, ids: Set<string>) {
  const db = env.DB
  const shared = 'id,agreement_id,sender_id,sender_email,subject,body,reason,needs_details,received_at'
  const messages = ids.size ? (await db.prepare(`SELECT ${shared} FROM lk_email_intake_messages
    WHERE status='attached' AND agreement_id IN (SELECT value FROM json_each(?)) ORDER BY received_at,id`)
    .bind(JSON.stringify([...ids])).all<EmailMessage>()).results : []
  const held = actor.role !== 'owner' ? [] : (await db.prepare(`SELECT ${shared}
    FROM lk_email_intake_messages WHERE status='held' ORDER BY received_at,id LIMIT 50`).all<EmailMessage>()).results
  return { address: may.intake.includes(actor.role) ? intakeAddress(env) : null, messages, held }
}

interface EmailMessage {
  id: string
  agreement_id: string | null
  sender_id: string | null
  sender_email: string | null
  subject: string | null
  body: string | null
  reason: string | null
  needs_details: number
  received_at: number
}

export const dismissHeldEmail: Handler = async (c, payload) => {
  requireRole(c.actor, may.manageRoles, 'dismiss held intake email')
  const id = text(payload, 'id', 64)
  const pending = sql("EXISTS(SELECT 1 FROM lk_email_intake_messages WHERE id=? AND status='held')", id)
  if (!await c.db.prepare(`SELECT 1 WHERE ${pending.sql}`).bind(id).first()) fail('NOT_FOUND', 'No held email has that identity.', 404)
  return {
    allowed: may.manageRoles, result: { id }, checks: [pending],
    writes: [
      sql(`DELETE FROM lk_artifact_chunks WHERE artifact_id IN (SELECT id FROM lk_artifacts WHERE ${heldArtifactClause})`, id),
      sql(`DELETE FROM lk_artifacts WHERE ${heldArtifactClause}`, id),
      sql("UPDATE lk_email_intake_messages SET status='dismissed',sender_email=NULL,subject=NULL,body=NULL,reason=NULL WHERE id=?", id),
    ],
    audit: [{ action: 'request.email.dismiss', summary: 'Dismissed one held intake email and removed its contents.' }],
  }
}
