import { canonicalJson, createD1ImportJob, planD1Import, sha256, type SourceBundle, type TargetEffect } from '../../modules/import-kit/src/d1/index'
import { sourceIdentity } from '../../modules/import-kit/src/provenance/identity'
import { may } from '../access'
import { agreementTypes } from '../agreements'
import { encodeBase64 } from '../artifacts'
import type { Handler } from '../commands'
import { entityForNewAgreement } from '../entities'
import { importTimezone } from './timezone'
import { agreementReference, fail, json, oneOf, sql, type Sql } from '../model'
import type { AgreementValue } from './adapter'
import { importContext } from './commands'
import { parseCsv } from './csv'
import { readKitInput, type KitInput } from './docusign'
import { SPOTDRAFT } from './spotdraft-document'

const sourceKind = 'agreement'
const mappingVersion = SPOTDRAFT + '/1'
const columns = {
  link: ['Contract Link'],
  title: ['Contract Name', 'Contract Title', 'Title'],
  party: ['Counterparty Name', 'Counterparty', 'Counterparties'],
  type: ['Contract Type'],
  status: ['Contract Status', 'Status'],
  yourSignatory: ['Your Signatory'],
  counterpartySignatory: ['Counterparty Signatory'],
  start: ['Effective Date', 'Start Date'],
  end: ['Expiration Date', 'Expiry Date', 'End Date'],
  amount: ['Contract Value'],
  currency: ['Currency', 'Contract Currency'],
}
const required = ['link', 'title', 'party'] as const
type AgreementType = typeof agreementTypes[number]
const knownTypes = new Map<string, AgreementType>([
  ['customer', 'customer'], ['customer agreement', 'customer'], ['sales agreement', 'customer'],
  ['supplier', 'supplier'], ['supplier agreement', 'supplier'], ['vendor agreement', 'supplier'],
  ['nda', 'nda'], ['mutual nda', 'nda'], ['non-disclosure agreement', 'nda'],
  ['amendment', 'amendment'], ['order form', 'order_form'], ['other', 'other'],
])

export interface SpotDraftRow {
  row: number
  sourceId: string | null
  title: string
  counterparty: string
  sourceType: string
  sourceStatus: string
  type: AgreementType
  yourSignatory: string
  counterpartySignatory: string
  terms: { key: string; value: string; column: string }[]
  outcome: 'import' | 'duplicate' | 'missing'
  notes: string[]
}

// SpotDraft documents /contracts/v2/<id> links. Keep the host in the ID
// so links from different regional workspaces cannot collide.
function contractLink(value: string) {
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || !url.hostname.endsWith('.spotdraft.com') || url.username || url.password || url.port) return null
  const id = /^\/contracts\/(?:v2\/)?([0-9]+)\/?$/.exec(url.pathname)?.[1]
  return id ? `${url.origin}/contracts/v2/${id}` : null
}

function calendarDate(value: string, format: KitInput['dateFormat']) {
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value)
  let iso = value
  if (parts && format !== 'iso') {
    const [, first, second, year] = parts
    const [month, day] = format === 'mdy' ? [first, second] : [second, first]
    iso = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null
  const at = new Date(iso + 'T00:00:00Z')
  return Number.isFinite(+at) && at.toISOString().slice(0, 10) === iso ? iso : null
}

function contractAmount(rawAmount: string, rawCurrency: string) {
  const parts = /^(?:([A-Z]{3})\s+)?(\d+|\d{1,3}(?:,\d{3})+)(\.\d{1,2})?(?:\s+([A-Z]{3}))?$/i.exec(rawAmount)
  if (!parts) return null
  const [, prefix, whole, fraction = '', suffix] = parts
  const currencies = [rawCurrency, prefix, suffix].filter(Boolean).map(code => code.toUpperCase())
  const [currency] = currencies
  if (!currency || !/^[A-Z]{3}$/.test(currency) || currencies.some(code => code !== currency)) return null
  const value = whole.replaceAll(',', '') + fraction
  if (whole.replaceAll(',', '').length > 12) return null
  return { value, currency }
}

type Party = { id: string; name: string; version: number; merged_into: string | null }

export function spotDraftReviewChecks(review: {
  entityId: string | null
  entityVersion: number | null
  timezoneChecks?: Sql[]
  parties: Party[]
  newParties?: { id: string; name: string }[]
  identities: string[]
}, jobId?: string): Sql[] {
  return [
    ...(review.timezoneChecks ?? [review.entityId
      ? sql('(SELECT version FROM lk_entities WHERE id=?)=?', review.entityId, review.entityVersion)
      : sql('NOT EXISTS(SELECT 1 FROM lk_entities)')]),
    sql(`NOT EXISTS(SELECT 1 FROM json_each(?) expected LEFT JOIN lk_parties p ON p.id=json_extract(expected.value,'$.id')
      WHERE p.version IS NOT json_extract(expected.value,'$.version') OR p.merged_into IS NOT json_extract(expected.value,'$.merged_into'))`, json(review.parties)),
    sql(`NOT EXISTS(SELECT 1 FROM json_each(?) expected JOIN lk_parties p ON lower(p.name)=lower(json_extract(expected.value,'$.name'))
      WHERE p.id IS NOT json_extract(expected.value,'$.id') OR p.version<>1 OR p.merged_into IS NOT NULL)`, json(review.newParties ?? [])),
    sql('NOT EXISTS(SELECT 1 FROM ik_sources s JOIN json_each(?) ids ON ids.value=s.identity WHERE s.job_id IS NOT ?)', json(review.identities), jobId ?? null),
  ]
}

export const previewSpotDraft: Handler = async (c, p) => {
  if (p.files !== undefined && (!Array.isArray(p.files) || p.files.length)) fail('IMPORT_FILES', 'Choose the SpotDraft report CSV only.')
  const input = await readKitInput(p)
  if (!/\.csv$/i.test(input.manifest.filename)) fail('IMPORT_FORMAT', 'Download the SpotDraft Repository report as CSV.')
  if (input.manifest.bytes.length > 1024 * 1024) fail('IMPORT_LIMIT', 'Split the SpotDraft report into CSV files of at most 1 MB.', 413)
  let csv: string
  try { csv = new TextDecoder('utf-8', { fatal: true }).decode(input.manifest.bytes) }
  catch { fail('CSV', 'Download the SpotDraft report as a UTF-8 CSV.') }
  const { header, rows } = parseCsv(csv)
  if (!rows.length) fail('CSV', 'The report contains no contracts.')
  if (rows.length > 100 || header.length > 250 || rows.some(row => Object.values(row).some(value => value.length > 4000))) {
    fail('IMPORT_LIMIT', 'Use at most 100 contracts, 250 columns and 4000 characters per cell.', 413)
  }
  const headings = header.map(h => h.toLowerCase())
  if (headings.includes('') || new Set(headings).size !== header.length) fail('CSV', 'The report has a blank or repeated column name.')
  const columnNames = Object.keys(columns) as (keyof typeof columns)[]
  const mapping = new Map(columnNames.map(key => [key, columns[key].map(name => header[headings.indexOf(name.toLowerCase())]).find(Boolean)]))
  const column = (key: keyof typeof columns) => mapping.get(key)
  const absent = required.filter(key => !column(key))
  if (absent.length) fail('MANIFEST_COLUMNS', `The SpotDraft report is missing: ${absent.map(key => columns[key][0]).join(', ')}. Generate the report with All columns.`)
  const cell = (row: Record<string, string>, key: keyof typeof columns) => row[column(key) ?? ''] ?? ''
  const fallbackType = p.fallbackType === undefined ? 'other' : oneOf(p, 'fallbackType', agreementTypes)
  const entity = await entityForNewAgreement(c, p)
  const { timezone, checks: timezoneChecks } = await importTimezone(c.db, entity)
  const batchId = crypto.randomUUID()
  const context = importContext(c, batchId, SPOTDRAFT)
  const links = rows.map(row => contractLink(cell(row, 'link')))
  const linkIdentities = links.map(link => link ? sourceIdentity(context.destination, SPOTDRAFT, sourceKind, link) : null)
  const held = await c.db.prepare('SELECT identity FROM ik_sources WHERE identity IN (SELECT value FROM json_each(?))')
    .bind(json(linkIdentities)).all<{ identity: string }>()
  const seen = new Set(held.results.map(row => row.identity))
  const existingParties = (await c.db.prepare('SELECT id,name,version,merged_into FROM lk_parties').all<Party>()).results
  const partiesById = new Map(existingParties.map(party => [party.id, party]))
  const partiesByName = new Map<string, Party | null>()
  for (const party of existingParties) {
    const key = party.name.normalize('NFC').toLowerCase()
    partiesByName.set(key, partiesByName.has(key) ? null : party)
  }
  const reused = new Map<string, Party>()
  const newParties = new Map<string, { id: string; name: string }>()
  const planned = new Map<string, TargetEffect[]>()
  const identities: string[] = []
  const reviewed = rows.map((row, i): SpotDraftRow => {
    const identity = linkIdentities[i]
    const sourceId = links[i]
    const title = cell(row, 'title'), counterparty = cell(row, 'party'), sourceType = cell(row, 'type')
    const sourceStatus = cell(row, 'status'), yourSignatory = cell(row, 'yourSignatory')
    const counterpartySignatory = cell(row, 'counterpartySignatory')
    const mappedType = knownTypes.get(sourceType.toLowerCase())
    const type = mappedType ?? fallbackType
    const terms: SpotDraftRow['terms'] = [], notes: string[] = []
    const base = { row: i + 2, sourceId, title, counterparty, sourceType, sourceStatus, type, yourSignatory, counterpartySignatory, terms }
    if (identity && seen.has(identity)) return { ...base, outcome: 'duplicate', notes: ['This contract link already appears in the batch or in Locket.'] }
    if (!identity || !sourceId) notes.push('Supply the original HTTPS SpotDraft Contract Link.')
    if (!title || title.length > 200) notes.push('Contract Name must contain 1 to 200 characters.')
    if (!counterparty || counterparty.length > 200) notes.push('Counterparty Name must contain 1 to 200 characters.')
    const partyKey = counterparty.normalize('NFC').toLowerCase()
    let existing = partiesByName.get(partyKey)
    if (existing === null) notes.push('Multiple Locket counterparties share this name. Resolve the duplicate before importing.')
    const chain: Party[] = []
    while (existing) {
      chain.push(existing)
      if (!existing.merged_into) break
      const next = partiesById.get(existing.merged_into)
      if (!next || chain.includes(next)) {
        notes.push('This counterparty has an unresolved merge. Correct it in Locket before importing.')
        break
      }
      existing = next
    }
    for (const [key, field] of [['effective_date', 'start'], ['end_date', 'end']] as const) {
      const raw = cell(row, field)
      if (!raw) continue
      const value = calendarDate(raw, input.dateFormat)
      if (value) terms.push({ key, value, column: column(field)! })
      else notes.push(`${column(field)} is not a calendar date in the selected format.`)
    }
    const amount = cell(row, 'amount')
    const currency = cell(row, 'currency')
    if (amount) {
      const value = contractAmount(amount, currency)
      if (value) {
        terms.push({ key: 'import:value', value: value.value, column: column('amount')! })
        terms.push({ key: 'import:currency', value: value.currency, column: currency ? column('currency')! : column('amount')! })
      } else notes.push('Contract Value needs a valid amount and an explicit, matching three-letter currency.')
    }
    if (notes.length || !identity || !sourceId) return { ...base, outcome: 'missing', notes }

    seen.add(identity)
    identities.push(identity)
    const id = crypto.randomUUID(), versionId = crypto.randomUUID()
    const effects: TargetEffect[] = []
    let partyId = existing?.id ?? newParties.get(partyKey)?.id
    for (const party of chain) reused.set(party.id, party)
    if (!partyId) {
      partyId = crypto.randomUUID()
      newParties.set(partyKey, { id: partyId, name: counterparty })
      effects.push({ targetKind: 'party', targetId: partyId, value: { id: partyId, name: counterparty, kind: 'other', tax_id: null, tax_id_kind: null, email: null, created_by: c.actor.id, created_at: c.now, version: 1 } })
    }
    const provenance = { kit: SPOTDRAFT, sourceId, row: base.row, manifest: input.manifest.filename, sha256: input.manifest.sha256 }
    const value = {
      agreement: { id, reference: agreementReference(id), title, type, party_id: partyId, value_cents: null, currency: 'USD', owner_id: c.actor.id, requester_id: c.actor.id, status: 'imported', restricted: 1, needed_by: null, start_date: null, timezone, entity_id: entity?.id ?? null, parent_id: null, relation: null, origin: 'legacy', current_version_id: versionId, created_at: c.now, updated_at: c.now, version: 1 },
      version: { id: versionId, agreement_id: id, number: 1, kind: 'imported', label: `SpotDraft report · ${sourceId}`, template_version_id: null, fields: json({ spotdraft: { ...provenance, sourceType, sourceStatus } }), text: null, text_source: 'none', digest: sha256(canonicalJson(base)), created_by: c.actor.id, created_at: c.now },
      execution: null,
      terms: terms.map(t => ({
        id: crypto.randomUUID(), agreement_id: id, key: t.key, value: t.value, citation: json({ source: 'import-manifest', ...provenance, column: t.column }),
        status: 'proposed', proposed_by: c.actor.id, proposal_id: null, confirmed_by: null, confirmed_at: null, supersedes_id: null, reason: 'Review against the original agreement before use.', created_at: c.now,
      })).sort((a, b) => a.id.localeCompare(b.id)),
    } satisfies AgreementValue
    effects.push({ targetKind: 'agreement', targetId: id, value })
    planned.set(sourceId, effects)
    if (!mappedType) notes.push(`Using the selected fallback type for ${sourceType || 'a blank Contract Type'}.`)
    if (currency && !amount) notes.push(`${column('currency')} has no matching amount. Its value stays in the original CSV.`)
    return { ...base, outcome: 'import', notes }
  })
  const manifest = { filename: input.manifest.filename, sha256: input.manifest.sha256 }
  const source: SourceBundle = {
    artifacts: [{ name: manifest.filename, sha256: manifest.sha256, size: input.manifest.bytes.length, original: { status: 'available', base64: encodeBase64(input.manifest.bytes) } }],
    records: reviewed.map(row => ({
      namespace: SPOTDRAFT, kind: sourceKind, sourceId: row.outcome === 'import' ? row.sourceId! : `report:${batchId}:${row.row}`,
      payload: { ...row }, payloadHash: sha256(canonicalJson(row)), artifactHash: manifest.sha256, location: { artifact: manifest.filename, row: row.row },
    })),
    diagnostics: [],
  }
  const review = { timezoneChecks, entityId: entity?.id ?? null, entityVersion: entity?.version ?? null, parties: [...reused.values()], newParties: [...newParties.values()], identities }
  const checks = spotDraftReviewChecks(review)
  const planContext = importContext(c, batchId, SPOTDRAFT, checks)
  const plan = await planD1Import(source, { version: mappingVersion, map: record => {
    const effects = planned.get(record.sourceId)
    return effects ? { effects } : { effects: [], rejection: 'See the reviewed row outcome.' }
  } }, planContext)
  const job = await createD1ImportJob(plan, { ...planContext, reviewedFingerprint: plan.fingerprint })
  const counts = { rows: reviewed.length, import: planned.size, duplicate: reviewed.filter(row => row.outcome === 'duplicate').length, missing: reviewed.filter(row => row.outcome === 'missing').length }
  const mappedColumns = new Set(mapping.values())
  const summary = { manifest, rows: reviewed, counts, retainedColumns: header.filter(h => !mappedColumns.has(h)), review, jobId: job.id }
  return {
    allowed: may.imports, result: { batchId, counts, fingerprint: plan.fingerprint }, checks,
    writes: [sql('INSERT INTO lk_import_batches VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,1)', batchId, SPOTDRAFT, 'previewed', input.label, json(summary), plan.fingerprint, job.id, c.actor.id, c.now, null, null, null, null, null)],
    audit: [{ action: 'import.preview', summary: `SpotDraft report ${input.label}: ${counts.import} to import, ${counts.duplicate} duplicates, ${counts.missing} need correction.` }],
  }
}
