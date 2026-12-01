import { pdfReadingAt } from './pdf-ocr-reading'
import { pdfRenditionGuard, pdfRenditions, usablePdfText } from './pdf-renditions'
import { reconcileRenewalWrites } from './renewal-lifecycle'
import { remediationCompletionCheck } from './remediation-records'
import { requireFamilyClear } from './family-analysis-guard'
import { sourceChecks } from './notice-agent'
import { notificationWrites } from './notifications'
// Confirmed terms and obligations from the executed document, the renewal
// queue and notices (clauses 10 and 11). Nothing an agent or importer
// proposes drives a deadline until a person confirms it against the signed text.
// Preparing or approving a notice is never evidence that it was sent.
import { may, requireRole } from './access'
import { fileInput, isPdf, PDF, readArtifactBytes, storeArtifact } from './artifacts'
import { originalPdfTextPages, quotedPage, readablePages } from './execution-comparison'
import type { Ctx, Handler } from './commands'
import { renewalSuggestions } from './renewal-suggestions'
import { frozenLetter } from './notice-letters'
import { initialTracking } from './notice-tracking'
import { day, deadline as zoned, termLabel, termValue as termText } from './display'
import { date, fail, integer, json, money, object, oneOf, optionalDate, optionalText, parse, sql, text, type Sql } from './model'
import { agreementGuards, bump, invalidateApprovals, visibleAgreement, type AgreementRow } from './records'
import { riskLevels } from './obligation-risk'
import { advanceObligation } from './owner-obligations'
import { customValueWrites } from './custom-values'
import { isReader, readerSql } from './deadline-reminders'
import { SPOTDRAFT, spotDraftCitation } from './imports/spotdraft-document'
import { extractObligationCandidates } from './obligation-extraction'
import { fullFieldsCheck, hiddenFields } from './repository-access'

export const termKeys = ['effective_date', 'end_date', 'initial_term_months', 'auto_renew', 'renewal_type', 'renewal_term_months', 'renewals_allowed', 'notice_days', 'governing_law', 'payment_terms', 'value'] as const
type TermKey = (typeof termKeys)[number]

export function termValue(key: TermKey, p: Record<string, unknown>): string {
  if (key === 'value') {
    const cents=money(p,'value')
    if(cents===null)fail('INVALID','Supply the proposed contract value in USD.')
    return (cents/100).toFixed(2)
  }
  if (key === 'effective_date' || key === 'end_date') return date(p, 'value')
  if (key === 'renewal_type') return oneOf(p, 'value', ['fixed', 'auto_renew', 'evergreen', 'optional'] as const)
  if (key === 'renewals_allowed') return p.value === '' || p.value === null ? '' : String(integer({ value: Number(p.value) }, 'value', 0, 100000))
  if (key === 'initial_term_months') return String(integer({ value: Number(p.value) }, 'value', 1, 1200))
  if (key === 'auto_renew') return oneOf(p, 'value', ['yes', 'no'] as const)
  if (key === 'renewal_term_months') return String(integer({ value: Number(p.value) }, 'value', 1, 120))
  if (key === 'notice_days') return String(integer({ value: Number(p.value) }, 'value', 0, 730))
  return text(p, 'value', 2000)
}

/** The Locket-recorded execution a person reconciled (EXEC-001); imported history keeps its own evidence. */
async function signedDocument(c: Ctx, a: AgreementRow) {
  const e = await c.db.prepare("SELECT id, signed_artifact_id FROM lk_executions WHERE agreement_id=? AND imported=0 AND status IN ('reconciled','accepted') ORDER BY recorded_at DESC LIMIT 1").bind(a.id).first<{ id: string; signed_artifact_id: string }>()
  return e ? { executionId: e.id, pages: await readablePages(await readArtifactBytes(c.db, e.signed_artifact_id)) } : null
}

/** A citation points into the executed agreement. AGENT-006: when Locket recorded the
 *  execution and the signed PDF has readable text, the quote must be in that signed text,
 *  so a term or obligation never rests on approved wording the signed document changed. */
export async function citation(c: Ctx, a: AgreementRow, value: unknown, importedSource?: Record<string, unknown>) {
  if (a.status === 'imported' && !a.current_version_id) fail('IMPORT_EVIDENCE', 'A metadata-only agreement needs an original document before you can cite it.', 409)
  const spotDraft = await spotDraftCitation(c, a, value)
  if (spotDraft) return spotDraft
  const cite = object(value, 'citation')
  const quote = text(cite, 'quote', 4000)
  const page = cite.page === undefined || cite.page === null ? null : integer(cite, 'page', 1, 5000)
  const nativeBinding=cite.source==='pdf-text-rendition'||['renditionId','artifactId','sourceSha256','versionDigest','readingRevision'].some(key=>cite[key]!==undefined)
  const signed = await signedDocument(c, a)
  if (!signed && a.status === 'imported' && await c.db.prepare(`SELECT 1 FROM lk_versions v
    WHERE v.id=? AND json_extract(v.fields,'$.enterpriseImport.source')='search-export'
      AND NOT EXISTS(SELECT 1 FROM lk_artifacts f WHERE f.version_id=v.id AND f.role IN ('original','signed'))`).bind(a.current_version_id).first())
    fail('CITATION', 'This Icertis agreement has metadata only. Confirm terms against an original document.', 409)
  if(signed&&nativeBinding)fail('STALE','Signed execution evidence now takes precedence. Select a signed-document citation.',409)
  if (signed?.pages) {
    const found = quotedPage(signed.pages, quote, page)
    if (found === null) fail('CITATION', page === null ? 'The quoted words are not in the signed PDF text.' : `The quoted words are not on page ${page} of the signed PDF.`, 400)
    return { source: 'signed-pdf-text', executionId: signed.executionId, versionId: a.current_version_id, quote, page: found }
  }
  const original = !signed && a.origin === 'legacy' && a.status === 'imported'
    ? await c.db.prepare(`SELECT id, version_id, sha256, media_type, provenance FROM lk_artifacts
      WHERE agreement_id=? AND version_id=? AND role='original' AND source_system='repository-zip'`)
      .bind(a.id, a.current_version_id).first<{ id: string; version_id: string; sha256: string; media_type: string; provenance: string }>()
    : null
  if (importedSource) {
    const provenance = original ? parse<Record<string, unknown>>(original.provenance) : null
    if (!original || provenance?.batch !== importedSource.batch || provenance?.path !== importedSource.path ||
      (importedSource.artifactId && (importedSource.artifactId !== original.id || importedSource.sourceSha256 !== original.sha256))) {
      fail('STALE', 'The original for this proposal changed. Review a new term against the current document.', 409)
    }
  }
  if (original) {
    c.renditionChecks ??= []
    c.renditionChecks.push(sql('EXISTS(SELECT 1 FROM lk_artifacts WHERE id=? AND version_id=? AND sha256=?)', original.id, original.version_id, original.sha256))
  }
  const version = a.current_version_id ? await c.db.prepare('SELECT number, text FROM lk_versions WHERE id=?').bind(a.current_version_id).first<{ number: number; text: string | null }>() : null
  if(!signed){
    const rendition=(await pdfRenditions(c.db,new Set([a.id]))).find(r=>r.version_id===a.current_version_id)
    if(nativeBinding&&!rendition)fail('STALE','The cited PDF rendition is not the current version source. Select its current passage.',409)
    const originalPdfFallback = original?.media_type === PDF && !nativeBinding && page !== null &&
      !rendition?.pages.some(row => row.page === page && row.status === 'available')
    if(rendition&&!originalPdfFallback&&(usablePdfText(rendition)||nativeBinding)){
      if(nativeBinding&&rendition.status==='stale')fail('STALE','The cited PDF source changed. Reload and select its passage again.',409)
      if(!usablePdfText(rendition))fail('CITATION','The PDF text rendition is unavailable. Review its processing status.',409)
      for(const [key,expected] of Object.entries({renditionId:rendition.id,artifactId:rendition.artifact_id,sourceSha256:rendition.source_sha256,versionDigest:rendition.version_digest,versionId:rendition.version_id}))
        if(cite[key]!==undefined&&cite[key]!==expected)fail('STALE','The cited PDF source changed. Reload and select its passage again.',409)
      const readingRevision = cite.readingRevision === undefined
       ? (nativeBinding ? 0 : rendition.revision)
       : integer(cite, 'readingRevision', 0, rendition.revision)
      const reading = readingRevision === rendition.revision ? rendition : pdfReadingAt(rendition, readingRevision)
      const found=reading.pages.find(p=>p.status==='available'&&(page===null||p.page===page)&&p.text.includes(quote))
      if(!found)fail('CITATION','The quoted words are not on the cited readable PDF page.',400)
      const start=found.start+found.text.indexOf(quote),end=start+quote.length
      const anchors=found.anchors.filter(anchor=>anchor.start<end&&anchor.end>start)
      c.renditionChecks??=[]
      c.renditionChecks.push(pdfRenditionGuard(rendition))
      return {source:'pdf-text-rendition',versionId:rendition.version_id,renditionId:rendition.id,
       ...(reading.pages.some(p=>p.ocr)?{readingRevision}:{}),
       artifactId:rendition.artifact_id,sourceSha256:rendition.source_sha256,versionDigest:rendition.version_digest,quote,page:found.page,start,end,anchors}
    }
  }
  if (original?.media_type === PDF) {
    const pages = await originalPdfTextPages(await readArtifactBytes(c.db, original.id), page ?? undefined)
    if (!pages) fail('CITATION', 'Locket could not verify the original PDF pages.')
    if (page !== null && !pages.length) fail('CITATION', 'That page does not exist in the original PDF.')
    const found = quotedPage(pages, quote, null)
    if (found === null && (page === null || pages[0]?.trim())) {
      fail('CITATION', page === null && !pages.some(body => body.trim())
        ? 'Enter a page number from the original PDF for the visual citation.'
        : 'The quoted words are not in the cited original PDF text.')
    }
    return { source: 'repository-zip-original', versionId: original.version_id, artifactId: original.id,
      sourceSha256: original.sha256, quote, page: page ?? found, checkedText: found !== null }
  }
  if (original && !version?.text) fail('CITATION', 'This Word original has no searchable text to verify the quote.')
  const unread = signed ? { signedText: 'unreadable', executionId: signed.executionId } : {}
  if (version?.text) {
    if (!version.text.includes(quote)) fail('CITATION', `The quoted words are not in the executed text of version ${version.number}.`, 400)
    if (original) return { source: 'repository-zip-original', versionId: original.version_id, artifactId: original.id,
      sourceSha256: original.sha256, quote, page: null, checkedText: true }
    return { source: 'version-text', versionId: a.current_version_id, quote, page, ...unread }
  }
  if (page === null) fail('CITATION', 'This agreement has no text rendition; cite the signed PDF page number with the quoted words.', 400)
  return { source: 'signed-pdf-page', versionId: a.current_version_id, quote, page, ...unread }
}

function requireEffective(a: AgreementRow) {
  if (!['executed', 'imported'].includes(a.status)) fail('NOT_EXECUTED', `${a.reference} is ${a.status.replace(/_/g, ' ')}; terms come from the executed agreement.`, 409)
}

type SuggestionSource = { signedArtifactId: string; sourceSha256: string; executionId: string | null; imported: number }

async function suggestionSource(c: Ctx, a: AgreementRow): Promise<SuggestionSource | null> {
  const source = await c.db.prepare(`
    SELECT f.id AS signedArtifactId, f.sha256 AS sourceSha256, e.id AS executionId, e.imported
    FROM lk_executions e JOIN lk_artifacts f ON f.id=e.signed_artifact_id AND f.agreement_id=e.agreement_id
    LEFT JOIN lk_packages p ON p.id=e.package_id AND p.agreement_id=e.agreement_id
    WHERE e.agreement_id=? AND f.role='signed' AND
      ((e.imported=0 AND e.status IN ('reconciled','accepted') AND p.version_id=?)
        OR (e.imported=1 AND f.version_id=?))
    UNION ALL
    SELECT f.id, f.sha256, NULL, f.imported FROM lk_artifacts f
    WHERE f.agreement_id=? AND f.version_id=? AND f.role='original' AND f.imported=1
      AND json_extract(f.provenance,'$.signedStatus')='stated signed by importer'
    LIMIT 2`).bind(a.id, a.current_version_id, a.current_version_id, a.id, a.current_version_id).all<SuggestionSource>()
  return source.results.length === 1 ? source.results[0] : null
}

const suggestionSourceCheck = (a: AgreementRow, source: SuggestionSource) =>
  sql('EXISTS(SELECT 1 FROM lk_artifacts WHERE agreement_id=? AND id=? AND sha256=?)', a.id, source.signedArtifactId, source.sourceSha256)

/** Builds a term proposal (used directly and by approved agent proposals). */
export async function termProposal(c: Ctx, a: AgreementRow, p: Record<string, unknown>, proposalId: string | null, signed?: SuggestionSource & { pages: string[] }) {
  requireEffective(a)
  const key = oneOf(p, 'key', termKeys)
  const id = crypto.randomUUID()
  let evidence
  if (signed) {
    const cite = object(p.citation, 'citation')
    const quote = text(cite, 'quote', 4000), page = integer(cite, 'page', 1, 5000)
    const { pages, ...source } = signed
    if (quotedPage(pages, quote, page) === null) fail('CITATION', 'The quoted words are not on the signed PDF page.')
    evidence = { ...source, source: 'signed-pdf-text', method: 'renewal-suggestion', versionId: a.current_version_id, quote, page }
  } else evidence = await citation(c, a, p.citation)
  return { id, key, write: sql('INSERT INTO lk_terms VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)', id, a.id, key, termValue(key, p), json(evidence), 'proposed', c.actor.id, proposalId, null, null, null, optionalText(p, 'reason', 1000), c.now) }
}

const proposeTerm: Handler = async (c, p) => {
  requireRole(c.actor, may.review, 'propose terms')
  const a = await visibleAgreement(c, p.agreementId)
  const t = await termProposal(c, a, p, null)
  return { allowed: may.review, result: { id: t.id }, writes: [t.write, bump(c, a)], checks: agreementGuards(c, a), audit: [{ action: 'term.propose', agreementId: a.id, summary: `Proposed ${(termLabel[t.key] ?? t.key.replaceAll('_',' ')).toLowerCase()}` }] }
}

const suggestRenewalTerms: Handler = async (c, p) => {
  requireRole(c.actor, may.review, 'suggest renewal terms')
  const a = await visibleAgreement(c, p.agreementId)
  requireEffective(a)
  const checks = agreementGuards(c, a, p)
  const outcome = { allowed: may.review, checks, writes: [] as Sql[], audit: [] }
  const source = await suggestionSource(c, a)
  if (!source) return { ...outcome, result: { status: 'no_signed_pdf', count: 0 } }
  checks.push(suggestionSourceCheck(a, source))
  const bytes = await readArtifactBytes(c.db, source.signedArtifactId)
  if (!isPdf({ bytes })) return { ...outcome, result: { status: 'no_signed_pdf', count: 0 } }
  const pages = await readablePages(bytes)
  if (!pages) return { ...outcome, result: { status: 'unreadable', count: 0 } }
  const existing = (await c.db.prepare('SELECT key, value, status FROM lk_terms WHERE agreement_id=?')
    .bind(a.id).all<{ key: string; value: string; status: string }>()).results
  const candidates = renewalSuggestions(pages).filter(term => !existing.some(row => row.key === term.key &&
    (['proposed', 'confirmed'].includes(row.status) || row.status === 'rejected' && row.value === term.value)))
  if (!candidates.length) return { ...outcome, result: { status: 'no_new_terms', count: 0 } }
  const terms = await Promise.all(candidates.map(term => termProposal(c, a, { ...term }, null, { ...source, pages })))
  return {
    ...outcome,
    result: { status: 'proposed', count: terms.length },
    writes: [...terms.map(t => t.write), bump(c, a)],
    audit: [{ action: 'term.suggest-renewal', agreementId: a.id, summary: `Proposed ${terms.length} renewal terms from the signed PDF.` }],
  }
}

/** Renewal row from confirmed terms; re-deciding is required when the dates move. */
export async function renewalWrites(c: Ctx, a: AgreementRow, confirmed: Map<string, string>, supplied?: any[]) {
  const stored = supplied ?? (await c.db.prepare('SELECT * FROM lk_terms WHERE agreement_id=?').bind(a.id).all<any>()).results
  const source = [...confirmed].map(([key,value]) => {
    const t = [...stored].reverse().find(t => t.key === key && t.value === value && ['confirmed','proposed'].includes(t.status))
    if (!t) fail('SOURCE','Supply the confirmed source row for each renewal term.',409)
    return { ...t, agreement_id:a.id, key,value,status:'confirmed' }
  })
  const out = await reconcileRenewalWrites(c,a,source)
  return { ...out, summary:out.current.deadline ? `Notice deadline ${zoned(out.current.deadline.at,a.timezone)}` : null }
}

async function confirmedTerms(c: Ctx, agreementId: string): Promise<Map<string, string>> {
  const rows = (await c.db.prepare("SELECT key, value FROM lk_terms WHERE agreement_id=? AND status='confirmed'").bind(agreementId).all<{ key: string; value: string }>()).results
  return new Map(rows.map(r => [r.key, r.value]))
}

/** Confirming terms supersedes earlier confirmed values of the same keys and keeps them in history. */
export async function confirmTermsWrites(c: Ctx, a: AgreementRow, terms: { id: string; key: string; value: string; citation?:string }[]) {
  const confirmed = await confirmedTerms(c, a.id)
  const writes: Sql[] = [], checks: Sql[] = [], superseded: string[] = []
  for (const term of terms) {
    if (term.citation) {
      const cite = parse<any>(term.citation)
      if (cite.source === 'pdf-text-rendition') await citation(c, a, cite)
      if (cite.source === 'signed-pdf-text' && cite.method === 'renewal-suggestion') {
        const source = await suggestionSource(c, a)
        if (!source || cite.versionId !== a.current_version_id || cite.signedArtifactId !== source.signedArtifactId ||
          cite.sourceSha256 !== source.sourceSha256 || cite.executionId !== source.executionId)
          fail('STALE', 'The cited signed PDF changed. Review the current document before confirming.', 409)
        checks.push(suggestionSourceCheck(a, source))
      }
    }
    if (term.key === 'value') writes.push(sql('UPDATE lk_agreements SET value_cents=? WHERE id=?', money({value:term.value},'value'), a.id), invalidateApprovals(c,a.id,'Confirmed contract value changed'))
    const previous = await c.db.prepare("SELECT id FROM lk_terms WHERE agreement_id=? AND key=? AND status='confirmed'").bind(a.id, term.key).first<{ id: string }>()
    confirmed.set(term.key, term.value)
    if (previous) {
      writes.push(sql("UPDATE lk_terms SET status='superseded' WHERE id=?", previous.id))
      checks.push(sql("(SELECT status FROM lk_terms WHERE id=?)='confirmed'", previous.id))
      superseded.push(previous.id)
    } else checks.push(sql("NOT EXISTS(SELECT 1 FROM lk_terms WHERE agreement_id=? AND key=? AND status='confirmed')", a.id, term.key))
    writes.push(sql("UPDATE lk_terms SET status='confirmed', confirmed_by=?, confirmed_at=?, supersedes_id=? WHERE id=?", c.actor.id, c.now, previous?.id ?? null, term.id))
  }
  const stored = (await c.db.prepare("SELECT * FROM lk_terms WHERE agreement_id=? AND status='confirmed'").bind(a.id).all<any>()).results
  const keys = new Set(terms.map(t=>t.key))
  const renewal = await renewalWrites(c, a, confirmed, [...stored.filter(t=>!keys.has(t.key)),...terms.map(t=>({...t,agreement_id:a.id,status:'confirmed'}))])
  return { writes: [...writes, ...renewal.writes], checks:[...checks,...renewal.checks], summary: renewal.summary, superseded }
}

const decideTerm: Handler = async (c, p) => {
  requireRole(c.actor, may.confirmTerms, 'confirm terms')
  const a = await visibleAgreement(c, p.agreementId)
  requireEffective(a)
  const term = await c.db.prepare('SELECT * FROM lk_terms WHERE id=? AND agreement_id=?').bind(p.termId, a.id).first<any>()
  if (!term || term.status !== 'proposed') fail('STATUS', 'Only a proposed term can be confirmed or rejected.', 409)
  const decision = oneOf(p, 'decision', ['confirm', 'reject'] as const)
  if (decision === 'reject')
    return { allowed: may.confirmTerms, result: { id: term.id, status: 'rejected' }, writes: [sql("UPDATE lk_terms SET status='rejected', confirmed_by=?, confirmed_at=?, reason=? WHERE id=?", c.actor.id, c.now, optionalText(p, 'reason', 1000), term.id), bump(c, a)], checks: [...agreementGuards(c, a), sql("(SELECT status FROM lk_terms WHERE id=?)='proposed'", term.id)], audit: [{ action: 'term.reject', agreementId: a.id, summary: `Rejected proposed ${(termLabel[term.key] ?? term.key.replaceAll('_',' ')).toLowerCase()}` }] }
  if (term.key.startsWith('import:') || term.key.startsWith('custom:') && ['icertis','agiloft'].includes(parse<any>(term.citation).kit)) fail('IMPORT_CONFIRMATION','Use the cited imported-value confirmation door for this metadata.',409)
  const sourceCitation = parse<any>(term.citation)
  const imported = ['ironclad-records','icertis','agiloft',SPOTDRAFT].includes(sourceCitation.kit)
  const evidence = sourceCitation.kit === 'repository-zip' ? await citation(c, a, p.citation, sourceCitation)
    : imported ? await citation(c, a, p.citation) : null
  const customId=sourceCitation.kit==='ironclad-records'&&term.key.startsWith('custom:')?term.key.slice(7):null
  let custom = null
  if(customId){
    const field=await c.db.prepare('SELECT version,kind FROM lk_custom_fields WHERE id=?').bind(customId).first<{version:number;kind:string}>()
    if(!field||field.version!==sourceCitation.fieldVersion)fail('STALE','The imported custom field definition changed. Review a new proposal before confirming.',409)
    const value=parse<any>(term.value)
    custom=await customValueWrites(c,a.id,a.type,{[customId]:field.kind==='money'?(Number(value)/100).toFixed(2):value},a.status)
  }
  const confirmedCitation = evidence ? json({ ...evidence, importedSource: sourceCitation }) : term.citation
  const out = await confirmTermsWrites(c, a, [{ ...term, citation: confirmedCitation }])
  return {
    allowed: may.confirmTerms,
    result: { id: term.id, status: 'confirmed', superseded: out.superseded[0] ?? null },
    writes: [...(custom?.writes??[]),...out.writes, ...(evidence ? [sql('UPDATE lk_terms SET citation=? WHERE id=?', confirmedCitation, term.id)] : []), bump(c, a)],
    checks: [...agreementGuards(c, a), sql("(SELECT status FROM lk_terms WHERE id=?)='proposed'", term.id), ...out.checks,...(custom?.checks??[])],
    audit: [{ action: 'term.confirm', agreementId: a.id, summary: `Confirmed ${(termLabel[term.key] ?? term.key.replaceAll('_',' ')).toLowerCase()}: ${termText(term.key, term.value)}${out.superseded.length ? ' (corrects an earlier value)' : ''}${out.summary ? '; ' + out.summary : ''}` }],
  }
}

const addObligation: Handler = async (c, p) => {
  requireRole(c.actor, may.review, 'record obligations')
  const a = await visibleAgreement(c, p.agreementId)
  requireEffective(a)
  const ownerId = text(p, 'ownerId', 64)
  if (!(await isReader(c, a.id, ownerId))) fail('INVALID', 'The obligation owner must be an active person with current agreement access.', 400)
  const id = crypto.randomUUID()
  const evidence = p.evidence === undefined ? 'none' : oneOf(p, 'evidence', evidenceKinds), risk = p.risk === undefined ? 'medium' : oneOf(p, 'risk', riskLevels)
  return {
    allowed: may.review,
    result: { id },
    writes: [sql('INSERT INTO lk_obligations(id,agreement_id,description,owner_id,due_date,recurrence,citation,status,created_by,confirmed_by,done_by,done_at,created_at,evidence,risk) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', id, a.id, text(p, 'description', 2000), ownerId, optionalDate(p, 'dueDate'), oneOf(p, 'recurrence', ['none', 'monthly', 'quarterly', 'annually'] as const), json(await citation(c, a, p.citation)), 'proposed', c.actor.id, null, null, null, c.now, evidence, risk), bump(c, a)],
    checks: [...agreementGuards(c, a, p.version === undefined ? undefined : p), ...readerSql(c, a.id, ownerId)],
    audit: [{ action: 'obligation.add', agreementId: a.id, summary: 'Proposed an obligation' }],
  }
}

const evidenceKinds = ['none', 'file', 'link', 'note'] as const

type SignedObligationSource = { id: string; sha256: string; imported: number; execution_id: string | null }

/** The recorded return, or an original explicitly identified as signed on import. */
async function signedObligationSource(c: Ctx, a: AgreementRow) {
  const imported = a.status === 'imported'
  // The Ironclad archive uses the first document for imported history. For
  // extraction, require that the reviewed row names it as the sole executed copy.
  const recorded = await c.db.prepare(`SELECT f.id, f.sha256, f.imported, e.id AS execution_id
    FROM lk_executions e JOIN lk_artifacts f ON f.id=e.signed_artifact_id AND f.agreement_id=e.agreement_id
    WHERE e.agreement_id=? AND e.imported=? AND (e.imported=1 OR e.status IN ('reconciled','accepted'))
      AND (e.imported=0 OR e.provider<>'ironclad' OR EXISTS(
        SELECT 1 FROM lk_import_batches b, json_each(b.preview, '$.rows') r
        WHERE b.id=json_extract(f.provenance, '$.batch') AND b.kit='ironclad-records'
          AND json_extract(r.value, '$.recordId')=f.source_id
          AND lower(json_extract(r.value, '$.status')) IN ('signed','executed')
          AND json_extract(r.value, '$.document.sha256')=f.sha256
          AND json_array_length(r.value, '$.schedules')=0))
    ORDER BY e.recorded_at DESC, e.id DESC LIMIT 1`).bind(a.id, Number(imported)).first<SignedObligationSource>()
  if (recorded || !imported) return recorded
  return c.db.prepare(`SELECT id, sha256, imported, NULL AS execution_id FROM lk_artifacts
    WHERE agreement_id=? AND version_id=? AND imported=1 AND role='original'
      AND json_extract(provenance,'$.signedStatus')='stated signed by importer'
    ORDER BY id LIMIT 1`).bind(a.id, a.current_version_id).first<SignedObligationSource>()
}

const extractObligations: Handler = async (c, p) => {
  requireRole(c.actor, may.review, 'extract obligations')
  const a = await visibleAgreement(c, p.agreementId)
  requireEffective(a)
  const checks = agreementGuards(c, a, p)
  const source = await signedObligationSource(c, a)
  const bytes = source && await readArtifactBytes(c.db, source.id)
  if (!source || !bytes || !isPdf({ bytes })) fail('SIGNED_PDF', 'A recorded or imported signed PDF is required to extract obligations.', 409)
  const pages = await readablePages(bytes, { allowBlankPages: true })
  if (!pages) fail('UNREADABLE_PDF', 'The signed PDF has no readable text. Review the original and add obligations manually.', 409)

  const existing = (await c.db.prepare(`SELECT json_extract(citation,'$.quote') AS quote FROM lk_obligations
    WHERE agreement_id=? AND json_extract(citation,'$.extractionKind') IS NOT NULL AND json_extract(citation,'$.artifactId')=?`)
    .bind(a.id, source.id).all<{ quote: string }>()).results
  const seen = new Set(existing.map(row => row.quote))
  const candidates = extractObligationCandidates(pages)
  const proposals = candidates.filter(candidate => !seen.has(candidate.quote)).map(candidate => ({
    id: crypto.randomUUID(),
    description: candidate.quote,
    dueDate: candidate.dueDate,
    recurrence: candidate.recurrence,
    evidence: candidate.evidence,
    citation: json({
      source: 'signed-pdf-text', executionId: source.execution_id, artifactId: source.id, sourceSha256: source.sha256,
      versionId: a.current_version_id, imported: !!source.imported,
      quote: candidate.quote, page: candidate.page, extractionKind: candidate.kind,
    }),
  }))
  checks.push(sql('EXISTS(SELECT 1 FROM lk_artifacts WHERE id=? AND agreement_id=? AND sha256=?)', source.id, a.id, source.sha256))
  return {
    allowed: may.review,
    result: { ids: proposals.map(o => o.id), alreadyProposed: candidates.length - proposals.length },
    checks,
    // The legacy owner column is non-null. An empty value leaves extracted proposals unassigned.
    writes: proposals.length ? [sql(`INSERT INTO lk_obligations(id,agreement_id,description,owner_id,due_date,recurrence,citation,status,created_by,created_at,evidence)
      SELECT json_extract(value,'$.id'),?,json_extract(value,'$.description'),'',json_extract(value,'$.dueDate'),
        json_extract(value,'$.recurrence'),json_extract(value,'$.citation'),'proposed',?,?,json_extract(value,'$.evidence')
      FROM json_each(?)`, a.id, c.actor.id, c.now, json(proposals)), bump(c, a)] : [],
    audit: proposals.length ? [{ action: 'obligation.extract', agreementId: a.id, summary: `Proposed ${proposals.length} obligations from the signed PDF` }] : [],
  }
}

const evidenceWords: Record<string, string> = { file: 'a file (such as a certificate of insurance)', link: 'a link', note: 'a note' }
/** OBL-002: the evidence an obligation's type requires before it is done; any other evidence given is kept too. */
async function evidenceFor(c: Ctx, a: AgreementRow, o: { id: string; evidence: string }, p: Record<string, unknown>) {
  const link = optionalText(p, 'link', 2000), note = optionalText(p, 'note', 4000)
  if (link && !/^https?:\/\/[^\s]+$/i.test(link)) fail('INVALID', 'The evidence link must start with https:// or http://.', 400, { field: 'link' })
  const stored = p.file ? await storeArtifact(fileInput(p.file, 'file'), { agreementId: a.id, role: 'attachment', provenance: { obligationEvidence: o.id }, actorId: c.actor.id, at: c.now }) : null
  const given = { file: stored, link, note }[o.evidence as 'file' | 'link' | 'note']
  if (o.evidence !== 'none' && !given) fail('EVIDENCE', `Marking this obligation done needs ${evidenceWords[o.evidence]} as evidence.`, 409, { evidence: o.evidence })
  return { writes: stored?.writes ?? [], artifactId: stored?.id ?? null, link, note }
}

const updateObligation: Handler = async (c, p) => {
  const a = await visibleAgreement(c, p.agreementId)
  const o = await c.db.prepare('SELECT * FROM lk_obligations WHERE id=? AND agreement_id=?').bind(p.obligationId, a.id).first<any>()
  if (!o) fail('NOT_FOUND', 'That obligation is not on this agreement.', 404)
  const action = oneOf(p, 'action', ['confirm', 'reject', 'done', 'waive'] as const)
  const closing = action === 'done' || action === 'waive'
  const checks = agreementGuards(c, a, p.version === undefined ? undefined : p)
  if (closing) {
    if (o.status !== 'confirmed') fail('STATUS', 'Only a confirmed open occurrence can be completed or waived.', 409)
    if (action === 'waive') requireRole(c.actor, may.manageRoles, 'waive an obligation occurrence')
    else if (c.actor.id !== o.owner_id) requireRole(c.actor, may.confirmTerms, 'complete someone else’s obligation')
  } else {
    requireRole(c.actor, may.confirmTerms, 'confirm obligations')
    if (o.status !== 'proposed') fail('STATUS', 'Only a proposed obligation can be confirmed or rejected.', 409)
  }
  let ownerId: string = o.owner_id
  if (action === 'confirm') {
    const evidence = parse(o.citation)
    if (evidence.extractionKind) {
      ownerId = text(p, 'ownerId', 64)
      const source = await signedObligationSource(c, a)
      if (!source || source.id !== evidence.artifactId || source.sha256 !== evidence.sourceSha256 || a.current_version_id !== evidence.versionId)
        fail('STALE', 'The signed PDF source changed. Extract obligations again from the current signed copy.', 409)
      const assignee = { ...c.actor, id: ownerId }
      if ((await hiddenFields(c.db, assignee)).length)
        fail('INVALID', 'Choose an obligation owner who can read the signed passage and obligation details.', 409)
      checks.push(fullFieldsCheck(assignee))
      checks.push(sql('EXISTS(SELECT 1 FROM lk_artifacts WHERE id=? AND agreement_id=? AND sha256=?)', source.id, a.id, source.sha256))
    }
    if (!(await isReader(c, a.id, ownerId))) fail('INVALID', 'Choose an active obligation owner with current agreement access.', 409)
    checks.push(...readerSql(c, a.id, ownerId))
  }
  const status = action === 'confirm' ? 'confirmed' : action === 'reject' ? 'rejected' : 'done'
  const writes: Sql[] = []
  const remediationGuard = action === 'done' ? await remediationCompletionCheck(c, o.id) : null
  let nextId: string | null = null
  if (closing) {
    const reason = action === 'waive' ? text(p, 'reason', 2000) : null
    const proof = action === 'done' ? await evidenceFor(c, a, o, p) : { writes: [], artifactId: null, link: null, note: null }
    writes.push(...proof.writes, sql("UPDATE lk_obligations SET status='done', resolution=?, waiver_reason=?, done_by=?, done_at=?, evidence_artifact_id=?, evidence_link=?, evidence_note=? WHERE id=?", action === 'waive' ? 'waived' : 'done', reason, c.actor.id, c.now, proof.artifactId, proof.link, proof.note, o.id))
    const next = advanceObligation(c, o)
    nextId = next.nextId
    writes.push(...next.writes)
  } else writes.push(sql('UPDATE lk_obligations SET status=?, confirmed_by=?, owner_id=? WHERE id=?', status, c.actor.id, ownerId, o.id))
  if (action === 'confirm') writes.push(...notificationWrites(c, { key: `obligation-assignment:${o.id}`, agreementId: a.id, recipientId: ownerId, kind: 'assignment' }))
  return {
    allowed: action === 'waive' ? may.manageRoles : action === 'done' ? may.review : may.confirmTerms,
    result: { id: o.id, status, lifecycleStatus: action === 'waive' ? 'waived' : status, nextId },
    writes: [...writes, bump(c, a)],
    checks: [...checks, ...(remediationGuard ? [remediationGuard] : []), sql('(SELECT status FROM lk_obligations WHERE id=?)=?', o.id, o.status)],
    audit: [{ action: `obligation.${action}`, agreementId: a.id, summary: `${action === 'waive' ? 'Waived occurrence' : status[0].toUpperCase() + status.slice(1)}: ${o.description.slice(0, 80)}${action === 'waive' ? '; ' + text(p, 'reason', 2000) : ''}${nextId ? '; retained occurrence and advanced confirmed recurrence' : ''}` }],
  }
}

async function renewalOf(c: Ctx, id: unknown) {
  const r = await c.db.prepare('SELECT * FROM lk_renewals WHERE id=?').bind(id).first<any>()
  if (!r) fail('NOT_FOUND', 'No such renewal.', 404)
  return { r, a: await visibleAgreement(c, r.agreement_id) }
}

const decideRenewal: Handler = async (c, p) => {
  requireRole(c.actor, may.renewalDecision, 'decide renewals')
  const { r, a } = await renewalOf(c, p.renewalId)
  const decision = oneOf(p, 'decision', ['renew', 'renegotiate', 'terminate'] as const)
  const family = await requireFamilyClear(c,a.id)
  if (!r.deadline_at && !r.termination_date) fail('NO_DEADLINE','There is no current notice deadline to decide.',409)
  const decisions = JSON.parse(r.decisions ?? '{}')
  decisions[String(r.term_number ?? 1)] = { decision, decidedBy:c.actor.id, decidedAt:c.now }
  return {
    allowed: may.renewalDecision,
    result: { renewalId: r.id, decision },
    writes: [sql('UPDATE lk_renewals SET decision=?, decided_by=?, decided_at=?, decision_reason=?, decisions=? WHERE id=?', decision, c.actor.id, c.now, optionalText(p, 'reason', 2000), json(decisions), r.id), bump(c, a)],
    checks: [family,...agreementGuards(c, a), sql('(SELECT end_date FROM lk_renewals WHERE id=?)=? AND (SELECT generation_id FROM lk_renewals WHERE id=?) IS ? AND (SELECT term_number FROM lk_renewals WHERE id=?)=?', r.id, r.end_date,r.id,r.generation_id,r.id,r.term_number)],
    audit: [{ action: 'renewal.decide', agreementId: a.id, summary: `Decided to ${decision} (term ends ${day(r.end_date)})` }],
  }
}

export async function noticeDraft(c: Ctx, renewalId: unknown, p: Record<string, unknown>, proposalId: string | null) {
  const { r, a } = await renewalOf(c, renewalId)
  const familyCheck=await requireFamilyClear(c,a.id)
  if (!r.decision) fail('NO_DECISION', 'Decide renew, renegotiate or terminate before preparing a notice.', 409)
  const id = crypto.randomUUID()
  const recipient = text(p, 'recipient', 1000), body = text(p, 'body', 20_000)
  const letter = await frozenLetter(c, { id, agreement_id: a.id, recipient, body })
  return { id, a, r, familyCheck, writes: [sql('INSERT INTO lk_notices(id,renewal_id,agreement_id,recipient,body,prepared_by,proposal_id,status,approved_by,approved_at,sent_method,sent_at,sent_recorded_by,evidence_artifact_id,created_at,term_number,generation_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', id, r.id, a.id, recipient, body, c.actor.id, proposalId, 'draft', null, null, null, null, null, null, c.now,r.term_number??1,r.generation_id??null), ...letter.writes] }
}

const prepareNotice: Handler = async (c, p) => {
  requireRole(c.actor, may.review, 'prepare notices')
  const n = await noticeDraft(c, p.renewalId, p, null)
  return { allowed: may.review, result: { id: n.id, status: 'draft' }, writes: [...n.writes, bump(c, n.a)], checks: [n.familyCheck,...agreementGuards(c, n.a),sql('(SELECT generation_id FROM lk_renewals WHERE id=?) IS ? AND (SELECT term_number FROM lk_renewals WHERE id=?)=?',n.r.id,n.r.generation_id,n.r.id,n.r.term_number)], audit: [{ action: 'notice.prepare', agreementId: n.a.id, summary: `Prepared a ${n.r.decision} notice draft` }] }
}

async function noticeOf(c: Ctx, id: unknown) {
  const n = await c.db.prepare('SELECT * FROM lk_notices WHERE id=?').bind(id).first<any>()
  if (!n) fail('NOT_FOUND', 'No such notice.', 404)
  return { n, a: await visibleAgreement(c, n.agreement_id) }
}

export const approveNotice = async (c: Ctx, p: Record<string, unknown>, scheduled = false) => {
  requireRole(c.actor, may.renewalDecision, 'approve notices for sending')
  const { n, a } = await noticeOf(c, p.noticeId)
  if (n.status !== 'draft') fail('STATUS', `This notice is already ${n.status}.`, 409)
  const current = await c.db.prepare('SELECT generation_id,term_number FROM lk_renewals WHERE id=?').bind(n.renewal_id).first<any>()
  if (!current || current.generation_id !== n.generation_id || current.term_number !== n.term_number) fail('STALE','This notice belongs to an earlier term or superseded derivation. Prepare a current notice.',409)
  if (!scheduled && await c.db.prepare('SELECT id FROM lk_notice_plans WHERE id=?').bind(n.id).first()) fail('APPROVAL', 'Approve this prepared draft with its exact method, PDF and local schedule.', 409)
  // The drafter is whoever prepared the text: the proposal's preparer when it came through one.
  const drafter = n.proposal_id ? (await c.db.prepare('SELECT prepared_by FROM lk_proposals WHERE id=?').bind(n.proposal_id).first<{ prepared_by: string }>())?.prepared_by : null
  if (c.actor.role !== 'owner' && (n.prepared_by === c.actor.id || drafter === c.actor.id)) fail('SELF_APPROVAL', 'Another approver or the owner must approve a notice you prepared.', 403)
  const letter = await c.db.prepare('SELECT sha256 FROM lk_notice_letters WHERE id=?').bind(n.id).first<{ sha256: string }>()
  if (!letter) fail('LETTER', 'Prepare and review the PDF letter before approval.', 409)
  return { allowed: may.renewalDecision, result: { id: n.id, status: 'approved', pdfDigest: letter.sha256 }, writes: [sql("UPDATE lk_notices SET status='approved', approved_by=?, approved_at=? WHERE id=?", c.actor.id, c.now, n.id), bump(c, a)], checks: [...agreementGuards(c, a), sql("(SELECT status FROM lk_notices WHERE id=?)='draft'", n.id),sql('(SELECT generation_id FROM lk_renewals WHERE id=?) IS ? AND (SELECT term_number FROM lk_renewals WHERE id=?)=?',n.renewal_id,n.generation_id,n.renewal_id,n.term_number)], audit: [{ action: 'notice.approve', agreementId: a.id, summary: 'Approved notice for sending (not yet sent)' }] }
}

/** Separate evidence that the approved notice actually went out. */
const recordSent: Handler = async (c, p) => {
  requireRole(c.actor, may.signature, 'record that a notice was sent')
  const { n, a } = await noticeOf(c, p.noticeId)
  if (n.status !== 'approved') fail('STATUS', n.status === 'draft' ? 'Approve the notice before recording that it was sent.' : 'This notice is already recorded as sent.', 409)
  const plan = await c.db.prepare('SELECT * FROM lk_notice_plans WHERE id=?').bind(n.id).first<any>()
  const source = plan ? await c.db.prepare('SELECT * FROM lk_notice_sources WHERE id=?').bind(plan.source_id).first<any>() : null
  const sentAt = text(p, 'sentAt', 40)
  const at = Date.parse(sentAt)
  if (Number.isNaN(at) || at > c.now) fail('INVALID', 'sentAt must be an actual date and time no later than now.', 400)
  const method = oneOf(p, 'method', ['email', 'post', 'courier', 'hand', 'portal'] as const)
  if (plan && (plan.status !== 'ready' || method !== plan.method || at < plan.send_at || at > c.now || at >= source.deadline_at)) fail('APPROVAL', 'Record only the approved method after its scheduled time and before the deadline.', 409)
  const writes: Sql[] = initialTracking(c, p, n, method)
  let evidenceId: string | null = null
  if (p.evidence) {
    const stored = await storeArtifact(fileInput(p.evidence, 'evidence'), { agreementId: a.id, role: 'notice_evidence', provenance: { notice: n.id, method }, actorId: c.actor.id, at: c.now })
    writes.push(...stored.writes)
    evidenceId = stored.id
  }
  if (plan) writes.push(sql("UPDATE lk_notice_plans SET status='recorded',outcome='Actual sending recorded; inspect delivery and acknowledgment evidence separately.' WHERE id=?", plan.id))
  writes.push(sql("UPDATE lk_notices SET status='sent', sent_method=?, sent_at=?, sent_recorded_by=?, evidence_artifact_id=? WHERE id=?", method, at, c.actor.id, evidenceId, n.id), bump(c, a))
  return { allowed: may.signature, result: { id: n.id, status: 'sent' }, writes, checks: [...agreementGuards(c, a), sql("(SELECT status FROM lk_notices WHERE id=?)='approved'", n.id), sql('NOT EXISTS(SELECT 1 FROM lk_notice_dispatches WHERE notice_id=?)', n.id), ...(source ? sourceChecks(source) : [])], audit: [{ action: 'notice.sent', agreementId: a.id, summary: `Recorded notice sent by ${method} on ${zoned(at, a.timezone)}${evidenceId ? ' with evidence' : ''}` }] }
}

export const obligationHandlers: Record<string, Handler> = {
  'term.propose': proposeTerm,
  'term.suggest-renewal': suggestRenewalTerms,
  'term.decide': decideTerm,
  'obligation.add': addObligation,
  'obligation.extract': extractObligations,
  'obligation.update': updateObligation,
  'renewal.decide': decideRenewal,
  'notice.prepare': prepareNotice,
  'notice.approve': approveNotice,
  'notice.sent': recordSent,
}
