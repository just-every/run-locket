// Agreement summaries preserve their source at save time. Current access applies on every read.
import type { Bindings } from '../auth.server'
import { hiddenFields, requireFullFields } from './repository-access'
import { canSee, grantsFor, may, requireRole } from './access'
import type { Handler } from './commands'
import { day, inCurrency, termLabel, termValue } from './display'
import { agreementGuards, visibleAgreement } from './records'
import { recordReads } from './audit'
import { canonical, fail, json, parse, sha256, sql, type Actor } from './model'

export const summarySections = ['parties', 'entity', 'our_duties', 'their_duties', 'price', 'payment_terms', 'initial_term_months', 'renewal_term_months', 'notice_days', 'notice_deadline', 'termination', 'liability', 'insurance', 'exceptions'] as const
export async function summaryContext(db: D1Database, agreementId: string) {
 const agreement = await db.prepare('SELECT party_id,entity_id FROM lk_agreements WHERE id=?').bind(agreementId).first<any>()
 const terms = (await db.prepare('SELECT id,key,value,status,citation FROM lk_terms WHERE agreement_id=? ORDER BY id').bind(agreementId).all<any>()).results
 const exceptions = (await db.prepare("SELECT d.clause_key,d.quote,d.explanation,p.id AS approval_id,p.at AS approved_at FROM lk_deviations d JOIN lk_approvals p ON p.deviation_id=d.id WHERE d.agreement_id=? AND p.decision='approved' AND p.invalidated_at IS NULL ORDER BY d.id,p.id").bind(agreementId).all<any>()).results
 const party = agreement && await db.prepare('SELECT name FROM lk_parties WHERE id=?').bind(agreement.party_id).first()
 const entity = agreement?.entity_id ? await db.prepare('SELECT legal_name FROM lk_entities WHERE id=?').bind(agreement.entity_id).first() : null
 return { terms, exceptions, party, entity }
}
export const summaryDigest = async (db: D1Database, agreementId: string) => sha256(canonical(await summaryContext(db, agreementId)))
export function summaryLines(proposals: any[], source: string, versionId: string, context: Awaited<ReturnType<typeof summaryContext>>) {
 if (proposals.length !== summarySections.length || new Set(proposals.map(p => p.key)).size !== summarySections.length || summarySections.some(key => !proposals.some(p => p.key === key))) fail('MODEL_RESPONSE', 'A summary needs one cited line for every required section.', 502)
 return proposals.map(p => {
  const confirmed = context.terms.find(t => t.key === p.key && t.status === 'confirmed' && t.value === p.value && parse(t.citation).versionId === versionId && parse(t.citation).quote === p.quote)
  return { ...p, status: confirmed ? 'confirmed' : 'proposed', start: source.indexOf(p.quote), end: source.indexOf(p.quote) + p.quote.length }
 })
}

type Status = 'recorded' | 'confirmed' | 'proposed' | 'completed' | 'waived' | 'accepted' | 'missing'
type SummaryCitation = { href: string; label: string; quote?: string }
export type RecordedSummary = { lines: {
 id: string
 label: string
 status: Status
 value: string
 citations: SummaryCitation[]
}[] }

type Citation = { source?: string; versionId?: string; quote?: string; start?: number; end?: number; page?: number; renditionId?: string; executionId?: string }
type Term = { id: string; key: string; name: string | null; kind?: string; value: string; status: 'confirmed' | 'proposed'; citation: string }
type Obligation = { id: string; description: string; due: string | null; recurrence: string; resolution: 'done' | 'waived' | null; status: 'confirmed' | 'proposed' | 'done'; citation: string }
type Exception = { id: string; clause: string; explanation: string; approvalId: string; quote: string; start: number; end: number }
type RecordedSources = {
 versionId: string; digest: string; partyId: string; party: string; entity: string | null
 amount?: { usd: number; original?: number; currency: string }
 terms: Term[]; obligations: Obligation[]; exceptions: Exception[]
 deadline: string | null; renewalSources: string | null
}

const aggregate = (query: string) => `(SELECT json_group_array(json(item)) FROM (${query}))`

// The same ordered source projection is used at save, at commit and on reads.
const recordedSourcesSql = `SELECT json_patch(json_object(
 'versionId', v.id, 'digest', v.digest, 'partyId', p.id, 'party', p.name, 'entity', e.legal_name,
 'terms', ${aggregate(`SELECT json_patch(json_object('id',t.id,'key',t.key,'name',f.name,'value',t.value,'status',t.status,'citation',t.citation),json_object('kind',f.kind)) AS item
   FROM lk_terms t LEFT JOIN lk_custom_fields f ON t.key='custom:'||f.id
   WHERE t.agreement_id=a.id AND t.status IN ('proposed','confirmed')
     AND coalesce(json_extract(t.citation,'$.source'),'')!='family-governing' ORDER BY t.key,t.status,t.created_at,t.id`)},
 'obligations', ${aggregate(`SELECT json_object('id',o.id,'description',o.description,'due',o.due_date,'recurrence',o.recurrence,'resolution',o.resolution,'status',o.status,'citation',o.citation) AS item
   FROM lk_obligations o WHERE o.agreement_id=a.id AND o.status IN ('proposed','confirmed','done')
     AND NOT EXISTS(SELECT 1 FROM lk_service_level_claims c WHERE c.obligation_id=o.id)
     AND NOT EXISTS(SELECT 1 FROM lk_service_performance_claims c WHERE c.obligation_id=o.id)
     AND NOT EXISTS(SELECT 1 FROM lk_family_obligation_sources f WHERE f.obligation_id=o.id)
   ORDER BY o.description,o.due_date,o.id`)},
 'exceptions', ${aggregate(`SELECT json_object('id',d.id,'clause',d.clause_key,'explanation',d.explanation,'approvalId',x.id,'quote',d.quote,'start',d.start_offset,'end',d.end_offset) AS item
   FROM lk_deviations d JOIN lk_approvals x ON x.deviation_id=d.id
   WHERE d.agreement_id=a.id AND d.version_id=v.id AND x.agreement_id=a.id AND x.version_id=v.id
     AND x.version_digest=v.digest AND x.kind='exception' AND x.decision='approved' AND x.invalidated_at IS NULL
   ORDER BY d.clause_key,d.id,x.id`)},
 'deadline', nullif(r.deadline_date,''), 'renewalSources', g.sources
 ),json_object('amount',CASE WHEN a.value_cents IS NOT NULL THEN json_object('usd',a.value_cents,'original',a.original_cents,'currency',a.currency) END)) AS sources
 FROM lk_agreements a JOIN lk_versions v ON v.id=a.current_version_id AND v.agreement_id=a.id
 JOIN lk_parties p ON p.id=a.party_id LEFT JOIN lk_entities e ON e.id=a.entity_id
 LEFT JOIN lk_renewals r ON r.agreement_id=a.id
 LEFT JOIN lk_renewal_generations g ON g.id=r.generation_id AND g.agreement_id=a.id AND g.superseded_at IS NULL
 WHERE a.id=?`

const recordedSources = (db: D1Database, agreementId: string) => db.prepare(recordedSourcesSql).bind(agreementId).first<string>('sources')

const recordedLabels: Record<string, string> = {
 value: 'Price', payment_terms: 'Payment terms', effective_date: 'Effective date', end_date: 'End date',
 initial_term_months: 'Initial term', auto_renew: 'Auto-renews', renewal_term_months: 'Renewal term',
 notice_days: 'Notice period', notice_deadline: 'Notice deadline', termination: 'Termination rights',
 liability: 'Liability', insurance: 'Insurance',
}
const missing = (id: string, label: string, value = 'No value recorded.'): RecordedSummary['lines'][number] =>
 ({ id, label, status: 'missing', value, citations: [] })

async function recordedLines(db: D1Database, agreementId: string, sources: RecordedSources): Promise<RecordedSummary> {
 const base = `#agreement/${encodeURIComponent(agreementId)}`
 const cited = [...sources.terms, ...sources.obligations].map(row => parse<Citation>(row.citation))
 const versionIds = [...new Set([sources.versionId, ...cited.flatMap(c => c.versionId ? [c.versionId] : [])])]
 const [versions, signedFiles] = await db.batch<{ id: string; number?: number; text?: string | null; version_id?: string; execution_id?: string; role?: string }>([
  db.prepare('SELECT id,number,text FROM lk_versions WHERE agreement_id=? AND id IN (SELECT value FROM json_each(?))').bind(agreementId, json(versionIds)),
  db.prepare(`SELECT f.id,f.version_id,e.id AS execution_id,f.role FROM lk_artifacts f
    LEFT JOIN lk_executions e ON e.signed_artifact_id=f.id AND e.agreement_id=f.agreement_id
    WHERE f.agreement_id=? AND f.media_type='application/pdf' AND (f.role='signed' OR f.role='original')
    ORDER BY CASE f.role WHEN 'signed' THEN 0 ELSE 1 END,f.id`).bind(agreementId),
 ])
 const byVersion = new Map(versions.results.map(v => [v.id, v]))
 const passage = (c: Citation): SummaryCitation | null => {
  const version = c.versionId ? byVersion.get(c.versionId) : undefined
  if (!version || !c.quote) return null
  const { quote } = c
  const href = `${base}/versions/${version.number}`
  if (c.source === 'pdf-text-rendition' && c.renditionId && c.start !== undefined && c.end !== undefined)
   return { href: `${href}/${c.start}/${c.end}/${encodeURIComponent(c.renditionId)}`, label: `Version ${version.number}, page ${c.page}`, quote }
  if (c.source === 'signed-pdf-text' || c.source === 'signed-pdf-page') {
   const file = c.executionId ? signedFiles.results.find(f => f.execution_id === c.executionId)
    : signedFiles.results.find(f => f.version_id === version.id)
   if (file) return { href: `/api/locket/files/${encodeURIComponent(file.id)}`, label: `Download cited PDF (page ${c.page})`, quote }
   return null
  }
  const start = c.start ?? version.text?.indexOf(quote) ?? -1
  const end = c.end ?? start + quote.length
  if (start >= 0 && version.text?.slice(start, end) === quote)
   return { href: `${href}/${start}/${end}`, label: `Version ${version.number} passage`, quote }
  return null
 }
 const lines: RecordedSummary['lines'] = [
  { id: 'counterparty', label: 'Counterparty', status: 'recorded', value: sources.party, citations: [{ href: `#counterparty/${encodeURIComponent(sources.partyId)}`, label: 'Counterparty record' }] },
  sources.entity
   ? { id: 'entity', label: 'Our entity', status: 'recorded', value: sources.entity, citations: [{ href: `${base}/details`, label: 'Agreement details' }] }
   : missing('entity', 'Our entity', 'No entity assigned.'),
 ]
 const termCitations = new Map<string, SummaryCitation>()
 for (const term of sources.terms) {
  const cite = parse<Citation>(term.citation)
  termCitations.set(term.id, passage(cite) ?? {
   href: `${base}/terms/${encodeURIComponent(term.id)}`, label: cite.source === 'import-manifest' ? 'Recorded import proposal' : 'Recorded term',
  })
 }
 const renewedFrom = parse<{ id: string }[]>(sources.renewalSources ?? '[]')
 const confirmed = new Set(sources.terms.filter(t => t.status === 'confirmed').map(t => t.id))
 const deadlineCitations = renewedFrom.map(s => confirmed.has(s.id) ? termCitations.get(s.id) : undefined)
 const deadline = sources.deadline && deadlineCitations.length && deadlineCitations.every(c => c !== undefined)
  ? { id: 'notice_deadline', label: 'Notice deadline', status: 'recorded' as const, value: day(sources.deadline), citations: deadlineCitations }
  : missing('notice_deadline', 'Notice deadline')
 const termLine = (t: Term): RecordedSummary['lines'][number] => {
  const value = t.kind ? parse<string | number | boolean | null>(t.value) : t.value
  const label = t.name ?? recordedLabels[t.key.replace(/^import:/, '')] ?? termLabel[t.key] ?? t.key.replace(/^import:/, '').replaceAll('_', ' ')
  const citations = [termCitations.get(t.id)!]
  if (value === null) return { ...missing(t.id, label), citations }
  let display = termValue(t.key, String(value))
  if (t.kind === 'money') display = inCurrency(Number(value), 'USD')
  if (t.kind === 'yes_no') display = value ? 'Yes' : 'No'
  return { id: t.id, label, status: t.status, value: display, citations }
 }
 for (const [key, label] of Object.entries(recordedLabels)) {
  const terms = sources.terms.filter(t => t.key === key || (key === 'value' && t.key === 'import:value'))
  const facts = terms.map(termLine)
  if (key === 'value' && sources.amount && !terms.some(t => t.status === 'confirmed')) {
   const { usd, original, currency } = sources.amount
   const value = original === undefined ? inCurrency(usd, 'USD') : `${inCurrency(original, currency)} (${inCurrency(usd, 'USD')})`
   facts.unshift({ id: 'agreement-value', label: 'Agreement value', status: 'recorded', value, citations: [{ href: `${base}/details`, label: 'Agreement details' }] })
  }
  lines.push(...(key === 'notice_deadline' ? [deadline] : facts.length ? facts : [missing(key, label)]))
 }
 lines.push(...sources.terms.filter(t => t.key !== 'import:value' && !Object.hasOwn(recordedLabels, t.key)).map(termLine))
 for (const o of sources.obligations) {
  const citation = passage(parse<Citation>(o.citation)) ?? { href: `${base}/terms/${encodeURIComponent(o.id)}`, label: 'Recorded obligation' }
  const due = o.due ? `${o.status === 'proposed' ? 'Proposed due date' : 'Due'} ${day(o.due)}` : 'No due date recorded'
  const schedule = o.recurrence === 'none' ? due : `${due} · Repeats ${o.recurrence}`
  const status = o.resolution === 'waived' ? 'waived' : o.status === 'done' ? 'completed' : o.status
  lines.push({ id: o.id, label: 'Obligation', status, value: `${o.description} · ${schedule}`, citations: [citation] })
 }
 if (!sources.obligations.length) lines.push(missing('obligations', 'Obligations', 'No obligations recorded.'))
 for (const e of sources.exceptions) {
  const citation = passage({ versionId: sources.versionId, quote: e.quote, start: e.start, end: e.end })
  lines.push({ id: e.approvalId, label: `Playbook exception · ${e.clause}`, status: 'accepted', value: e.explanation,
   citations: [...(citation ? [citation] : []), { href: `${base}/approvals`, label: 'Approval record' }] })
 }
 if (!sources.exceptions.length) lines.push(missing('exceptions', 'Playbook exceptions', 'No accepted exceptions recorded for this version.'))
 return { lines }
}

const saveSummary: Handler = async (c, payload) => {
 requireRole(c.actor, may.review, 'save agreement summaries')
 const a = await visibleAgreement(c, payload.agreementId)
 const checks = agreementGuards(c, a, payload)
 const source = await recordedSources(c.db, a.id)
 if (!source) fail('NO_VERSION', 'Add a document version before saving a summary.', 409)
 const sources = parse<RecordedSources>(source)
 const content = await recordedLines(c.db, a.id, sources)
 const id = crypto.randomUUID()
 return {
  allowed: may.review, result: { id },
  checks: [...checks, sql(`(${recordedSourcesSql})=?`, a.id, source),
   sql(`NOT EXISTS(SELECT 1 FROM ik_provenance p JOIN ik_jobs j ON j.id=p.job_id
     WHERE p.target_kind='agreement' AND p.target_id=? AND p.reversed=0 AND j.state!='completed')`, a.id)],
  writes: [sql('INSERT INTO lk_agreement_summaries VALUES(?,?,?,?,?,?,?)', id, a.id, sources.versionId, await sha256(source), json(content), c.actor.id, c.now)],
  audit: [{ action: 'summary.save', agreementId: a.id, summary: 'Saved a version-pinned summary of recorded agreement facts.' }],
 }
}

export const agreementSummaryHandlers: Record<string, Handler> = { 'summary.save': saveSummary }

type SummaryRow = {
 id: string; agreement_id: string; version_id: string; version_number: number; current_version_id: string
 content: string; simulated: number; source: 'recorded' | 'model'; source_digest: string; created_at: number
}
export async function agreementSummaries(env: Bindings, actor: Actor, ids: Set<string>, summaryId: string | null = null) {
 if (!ids.size || (await hiddenFields(env.DB, actor)).length) return []
 const rows = (await env.DB.prepare(`WITH summaries AS (
   SELECT id,agreement_id,version_id,content,simulated,'model' AS source,json_extract(input_digests,'$.summaryContext') AS source_digest,created_at
   FROM lk_model_outputs WHERE task='summaries' AND content IS NOT NULL
   UNION ALL
   SELECT id,agreement_id,version_id,content,0,'recorded',source_digest,created_at FROM lk_agreement_summaries
 )
 SELECT s.*,v.number AS version_number,a.current_version_id FROM summaries s
 JOIN lk_versions v ON v.id=s.version_id JOIN lk_agreements a ON a.id=s.agreement_id
 WHERE s.agreement_id IN (SELECT value FROM json_each(?)) AND (? IS NULL OR s.id=?)
 ORDER BY s.created_at DESC,s.id`).bind(json([...ids]), summaryId, summaryId).all<SummaryRow>()).results
 const digests = new Map<string, string>()
 const visible = []
 for (const { current_version_id, source_digest, created_at, ...row } of rows) {
  let stale = row.version_id !== current_version_id
  if (!stale) {
   const key = `${row.source}/${row.agreement_id}`
   if (!digests.has(key)) digests.set(key, row.source === 'recorded'
    ? await sha256(await recordedSources(env.DB, row.agreement_id) ?? '')
    : await summaryDigest(env.DB, row.agreement_id))
   stale = source_digest !== digests.get(key)
  }
  visible.push({ ...row, stale })
 }
 return visible
}
export async function readAgreementSummary(env: Bindings, actor: Actor, id: string) {
 await requireFullFields(env.DB, actor)
 const row = await env.DB.prepare(`SELECT a.* FROM lk_agreements a JOIN (
   SELECT agreement_id FROM lk_model_outputs WHERE id=? AND task='summaries'
   UNION ALL SELECT agreement_id FROM lk_agreement_summaries WHERE id=?
 ) s ON s.agreement_id=a.id`).bind(id, id).first<{ id: string; restricted: number; requester_id: string; owner_id: string }>()
 if (!row || !canSee(actor, row, await grantsFor(env, actor))) fail('NOT_FOUND', 'No summary you can access has that identity.', 404)
 const [summary] = await agreementSummaries(env, actor, new Set([row.id]), id)
 if (!summary) fail('NOT_FOUND', 'No readable summary has that identity.', 404)
 await recordReads(env, actor, [{ action: 'summary.read', agreementId: row.id, summary: 'Read a version-pinned agreement summary.' }])
 return summary
}
