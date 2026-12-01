import { agreementAccessSql } from './access'
import type { Ctx } from './commands'
import { json, parse, sql } from './model'

type Source = { id: string; version: number }
type FindingKind = 'invoice' | 'uptime' | 'performance'
export type BriefFinding = {
 id: string
 agreementId: string
 kind: FindingKind
 amountCents: number
 status: string
 dispatchStatus: string | null
 citation: { quote: string; page?: number | null; versionId: string }
 sourceAgreementId: string
 evidence: string
 deadlineAt: number | null
}

export const briefFindingLabels: Record<FindingKind, string> = {
 invoice: 'Potential invoice overcharge',
 uptime: 'Uptime service credit claim',
 performance: 'Supplier performance credit claim',
}
export const briefFindingPath = (finding: BriefFinding) => `/app#agreement/${finding.agreementId}/terms/${finding.id}`
export const briefFindingAmount = (cents: number) =>
 (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' }) + ' USD'
export const briefFindingStatus = (finding: BriefFinding) => {
 const status = finding.status.replaceAll('_', ' ')
 const mail = finding.dispatchStatus?.replaceAll('_', ' ')
 return `Review status: ${status}.${mail ? ` Supplier email: ${mail}.` : ''} Credit recovery unconfirmed.`
}

type RetainedFinding = {
 id: string; agreement_id: string; kind: FindingKind; content: string
 status: string; dispatch_status: string | null; amount_cents: number | null
 deadline_at: number | null; month: string | null; current_sources: Source[]
}

export async function renewalBriefFindings(c: Ctx, agreementIds: string[], makerId: string) {
 const actor = agreementAccessSql(c.actor.id), maker = agreementAccessSql(makerId)
 const query = `WITH scope AS (SELECT value AS id FROM json_each(?)),
  visible AS (SELECT a.id,a.version FROM lk_agreements a WHERE (${actor.sql}) AND (${maker.sql})),
  retained AS (
   SELECT 'invoice' AS kind,f.id,f.agreement_id,f.content,f.status,d.status AS dispatch_status,
          NULL AS amount_cents,NULL AS deadline_at,NULL AS month,s.sources,f.created_at
   FROM scope JOIN lk_reconciliation_findings f ON f.agreement_id=scope.id
   JOIN lk_reconciliation_scans s ON s.id=f.scan_id
   LEFT JOIN lk_reconciliation_dispatches d ON d.finding_id=f.id
   UNION ALL
   SELECT 'uptime',f.id,f.agreement_id,f.content,f.status,d.status,f.amount_cents,f.deadline_at,f.month,f.sources,f.created_at
   FROM scope JOIN lk_service_level_claims f ON f.agreement_id=scope.id
   LEFT JOIN lk_service_level_dispatches d ON d.claim_id=f.id
   UNION ALL
   SELECT 'performance',f.id,f.agreement_id,f.content,f.status,d.status,f.amount_cents,f.deadline_at,f.month,f.sources,f.created_at
   FROM scope JOIN lk_service_performance_claims f ON f.agreement_id=scope.id
   LEFT JOIN lk_service_performance_dispatches d ON d.claim_id=f.id
  )
  SELECT json_group_array(json_object('id',id,'agreement_id',agreement_id,'kind',kind,'content',content,
   'status',status,'dispatch_status',dispatch_status,'amount_cents',amount_cents,'deadline_at',deadline_at,'month',month,
   'current_sources',json(current_sources))) AS value
  FROM (
   SELECT r.*, (SELECT json_group_array(json_object('id',id,'version',version))
    FROM (SELECT id,version FROM visible v WHERE v.id=json_extract(r.content,'$.sourceAgreementId')
     OR v.id IN (SELECT json_extract(s.value,'$.id') FROM json_each(r.sources) s) ORDER BY id)) AS current_sources
   FROM retained r
   WHERE r.agreement_id IN (SELECT id FROM visible)
   AND json_extract(r.content,'$.sourceAgreementId') IN (SELECT id FROM visible)
   AND NOT EXISTS (SELECT 1 FROM json_each(r.sources) s WHERE json_extract(s.value,'$.id') NOT IN (SELECT id FROM visible))
   ORDER BY r.kind,r.created_at,r.id
  )`
 const args = [json(agreementIds), ...actor.params, ...maker.params]
 const value = (await c.db.prepare(query).bind(...args).first<{ value: string }>())!.value
 const sources: Source[] = []
 const findings = parse<RetainedFinding[]>(value).map((row): BriefFinding => {
  sources.push(...row.current_sources)
  const content = parse<any>(row.content)
  const evidence = row.kind === 'invoice'
   ? `QuickBooks bill ${content.bill.id} (${content.bill.date}); baseline bill ${content.baseline.id} (${content.baseline.date}).`
   : row.kind === 'uptime'
    ? `Uptime monitor ${content.metrics.monitorId}, ${row.month}. Retained response SHA-256 ${content.responseSha256}.`
    : `${content.report.sourceName}, record ${content.report.sourceReference}, ${row.month}. Retained report SHA-256 ${content.report.responseSha256}.`
  return {
   id: row.id, agreementId: row.agreement_id, kind: row.kind,
   amountCents: row.amount_cents ?? content.atStakeCents, status: row.status,
   dispatchStatus: row.dispatch_status, citation: content.citation, sourceAgreementId: content.sourceAgreementId,
   evidence, deadlineAt: row.deadline_at,
  }
 })
 return { findings, sources, check: sql(`(${query}) IS ?`, ...args, value) }
}
