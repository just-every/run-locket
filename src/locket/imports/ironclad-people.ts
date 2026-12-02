import { normalizeEmail } from '../../modules/operator-auth/policy.mjs'
import { requireRole } from '../access'
import { decodeBase64 } from '../artifacts'
import type { Ctx, Handler } from '../commands'
import { refuseErasedAddress } from '../erasure-addresses'
import { canonical, fail, json, object, sha256, sql, text } from '../model'

const owners = ['owner'] as const
const listSchema = 'urn:ietf:params:scim:api:messages:2.0:ListResponse'
const userSchema = 'urn:ietf:params:scim:schemas:core:2.0:User'
const mapped = new Set(['schemas', 'id', 'userName', 'displayName', 'active'])
const sourceIdentity = /^[a-z0-9_.:-]{1,200}$/i
type Person = { sourceId: string; email: string; name: string; status: 'active' | 'inactive' }
type Local = { id: string; source_id: string | null; email: string; name: string; status: string; role: string }
type Outcome = 'create' | 'already_carried' | 'invalid' | 'duplicate_row' | 'source_conflict' | 'local_conflict'

async function roster(c: Ctx, p: Record<string, unknown>) {
  requireRole(c.actor, owners, 'move Ironclad people in')
  const manifest = object(p.manifest, 'manifest')
  const bytes = decodeBase64(text(manifest, 'base64', 1_000_000))
  let raw: unknown
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    fail('IRONCLAD_USERS', 'Supply a UTF-8 JSON response from Ironclad List all Users.')
  }
  const page = object(raw, 'SCIM response')
  const resources = page.Resources
  if (!Array.isArray(page.schemas) || !page.schemas.includes(listSchema) || !Array.isArray(resources)
    || resources.length > 1000 || page.totalResults !== resources.length
    || (resources.length > 0 && page.startIndex !== 1)
    || (page.itemsPerPage !== undefined && (typeof page.itemsPerPage !== 'number' || !Number.isInteger(page.itemsPerPage)
      || page.itemsPerPage < resources.length || page.itemsPerPage > 1000))) {
    fail('IRONCLAD_USERS', 'Supply a complete Ironclad SCIM ListResponse (up to 1,000 users). The response count and Resources must agree.')
  }

  const records = resources.map((value, index) => {
    const row: Record<string, unknown> = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    const sourceId = typeof row.id === 'string' && sourceIdentity.test(row.id) ? row.id : null
    let email = ''
    try { email = normalizeEmail(row.userName) } catch (error) {
      if (!(error instanceof Error) || error.message !== 'invalid_email') throw error
    }
    const parts = row.name && typeof row.name === 'object' && !Array.isArray(row.name) ? row.name as Record<string, unknown> : {}
    const givenAndFamily = [parts.givenName, parts.familyName]
    const structuredName = givenAndFamily.every(v => v === undefined || typeof v === 'string') ? givenAndFamily.filter(Boolean).join(' ') : ''
    const displayName = typeof row.displayName === 'string' ? row.displayName : ''
    const name = displayName || structuredName
    const usedStructuredName = !displayName && Boolean(structuredName)
    const unmappedFields = Object.keys(row).filter(key => !mapped.has(key) && !(key === 'name' && usedStructuredName))
    if (usedStructuredName) {
      unmappedFields.push(...Object.keys(parts).filter(key => !['givenName', 'familyName'].includes(key)).map(key => 'name.' + key))
    }
    const person: Person | null = Array.isArray(row.schemas) && row.schemas.includes(userSchema) && sourceId && email
      && name.trim() && name.length <= 120 && !/[\x00-\x1f]/.test(name) && typeof row.active === 'boolean'
      ? { sourceId, email, name, status: row.active ? 'active' : 'inactive' } : null
    return {
      row: index + 1, sourceId, person,
      email: email || null, digest: canonical(row),
      unmappedFields: unmappedFields.sort(),
    }
  })
  const bySource = new Map<string, typeof records>()
  const byEmail = new Map<string, Set<string | null>>()
  for (const row of records) {
    if (row.sourceId) bySource.set(row.sourceId, [...(bySource.get(row.sourceId) ?? []), row])
    if (row.email) {
      const identities = byEmail.get(row.email) ?? new Set<string | null>()
      identities.add(row.sourceId)
      byEmail.set(row.email, identities)
    }
  }
  const local = (await c.db.prepare(`SELECT o.id,p.source_id,o.email,o.display_name AS name,o.status,o.role
    FROM oa_operators o LEFT JOIN lk_ironclad_people p ON p.operator_id=o.id
    WHERE p.source_id IN (SELECT value FROM json_each(?)) OR lower(o.email) IN (SELECT value FROM json_each(?))`)
    .bind(json([...bySource.keys()]), json([...byEmail.keys()])).all<Local>()).results
  const localBySource = new Map(local.filter(r => r.source_id).map(r => [r.source_id, r]))
  const localByEmail = new Map(local.map(r => [r.email.toLowerCase(), r]))
  const create: Person[] = []
  const rows = records.map(record => {
    const { person, sourceId, row, unmappedFields } = record
    const entry = (outcome: Outcome, reason: string, operatorId?: string) => ({
      row, sourceId, outcome, reason, ...(operatorId ? { operatorId } : {}), unmappedFields,
    })
    if (!person) return entry('invalid', 'Requires a SCIM User, Ironclad ID, valid email userName, name and explicit boolean active flag.')
    const sameId = bySource.get(person.sourceId)!
    if (byEmail.get(person.email)!.size !== 1 || sameId.some(other => other.digest !== record.digest)) {
      return entry('source_conflict', 'Different source identities share an email, or rows for this source ID disagree.')
    }
    if (sameId[0] !== record) return entry('duplicate_row', 'Repeated identical source row.')
    const previous = localBySource.get(person.sourceId)
    if (previous?.role === 'member' && previous.email === person.email && previous.name === person.name && previous.status === person.status) {
      return entry('already_carried', 'This source identity is already present.', previous.id)
    }
    if (previous || localByEmail.has(person.email)) {
      return entry('local_conflict', 'An existing account shares this source ID or email. Review the existing account without overwriting it.')
    }
    create.push(person)
    return entry('create', 'Create a member with the exported active state and Locket viewer access.')
  })
  const installation = await c.db.prepare('SELECT claim_id FROM oa_bootstrap WHERE singleton=1').first<string>('claim_id')
  if (!installation) fail('IRONCLAD_USERS', 'The installation owner must be set up before moving people.')
  const fingerprint = await sha256(canonical({ installation, origin: c.env.AUTH_ORIGIN, source: await sha256(bytes), rows }))
  return { rows, fingerprint, create, local }
}

function receipt(rows: Awaited<ReturnType<typeof roster>>['rows'], fingerprint: string) {
  const carried = rows.filter(r => r.outcome === 'already_carried').length
  const planned = rows.filter(r => r.outcome === 'create').length
  return { fingerprint, counts: { in: rows.length, carried, planned, reportedNotCarried: rows.length - carried - planned }, rows }
}

const preview: Handler = async (c, p) => {
  const plan = await roster(c, p)
  return {
    allowed: owners, result: receipt(plan.rows, plan.fingerprint), writes: [],
    audit: [{ action: 'import.ironclad.people.preview', summary: `Reviewed ${plan.rows.length} Ironclad people.` }],
  }
}

const apply: Handler = async (c, p) => {
  const plan = await roster(c, p)
  if (p.consent !== true) fail('CONSENT', 'Approve creation of members with Locket viewer access.')
  if (p.fingerprint !== plan.fingerprint) fail('STALE', 'The roster or destination changed. Review the current file again.', 409)
  const people = plan.create.map(person => ({ ...person, id: crypto.randomUUID() }))
  const data = json(people)
  const ids = new Map(people.map(person => [person.sourceId, person.id]))
  const rows = plan.rows.map(row => {
    if (row.outcome !== 'create') return row
    return { ...row, outcome: 'already_carried' as const, reason: 'Created with the exported active state; no invitation sent.', operatorId: ids.get(row.sourceId!) }
  })
  const checks = people.length ? [
    ...await refuseErasedAddress(c, 'import.apply', { people }),
    sql(`NOT EXISTS(SELECT 1 FROM json_each(?) j WHERE
      EXISTS(SELECT 1 FROM oa_operators WHERE lower(email)=json_extract(j.value,'$.email'))
      OR EXISTS(SELECT 1 FROM lk_ironclad_people WHERE source_id=json_extract(j.value,'$.sourceId')))`, data),
  ] : []
  if (plan.local.length) {
    // Counts for existing people must still be true when new accounts and the receipt commit.
    checks.push(sql(`NOT EXISTS(SELECT 1 FROM json_each(?) snapshot WHERE NOT EXISTS(
      SELECT 1 FROM oa_operators o LEFT JOIN lk_ironclad_people p ON p.operator_id=o.id
      WHERE o.id=json_extract(snapshot.value,'$.id') AND o.email=json_extract(snapshot.value,'$.email')
        AND o.display_name=json_extract(snapshot.value,'$.name') AND o.status=json_extract(snapshot.value,'$.status')
        AND o.role=json_extract(snapshot.value,'$.role') AND p.source_id IS json_extract(snapshot.value,'$.source_id')))`, json(plan.local)))
  }
  const writes = people.length ? [
    sql(`INSERT INTO oa_operators(id,email,display_name,role,status,created_at)
      SELECT json_extract(value,'$.id'),json_extract(value,'$.email'),json_extract(value,'$.name'),'member',
        json_extract(value,'$.status'),? FROM json_each(?)`, c.now, data),
    sql(`INSERT INTO lk_ironclad_people (source_id,operator_id)
      SELECT json_extract(value,'$.sourceId'),json_extract(value,'$.id') FROM json_each(?)`, data),
  ] : []
  return {
    allowed: owners, result: { ...receipt(rows, plan.fingerprint), created: people.length }, checks, writes,
    audit: [{ action: 'import.ironclad.people.apply', summary: `Moved ${people.length} Ironclad people. No invitations sent.` }],
  }
}

export const ironcladPeopleHandlers = {
  'import.ironclad.people.preview': preview,
  'import.ironclad.people.apply': apply,
}
