import { agreementAccessSql } from './access'
import type { Ctx } from './commands'
import { json, parse, sql } from './model'
import type { BriefFinding, FindingKind } from './renewal-brief-finding-display'

type Source = { id: string; version: number }
type RetainedFinding = {
 id: string; agreement_id: string; kind: FindingKind
 source_agreement_id: string; citation: BriefFinding['citation']; evidence: string
 status: string; dispatch_status: string | null; amount_cents: number
 deadline_at: number | null; obligation_id: string | null; current_sources: Source[]
}

// Project only the retained details rendered in the brief. The same read fences
// preparation and workflow opening against concurrent findings and access changes.
export async function renewalBriefFindings(c: Ctx, agreementIds: string[], makerId: string) {
 const actor = agreementAccessSql(c.actor.id), maker = agreementAccessSql(makerId)
 const query = `WITH scope AS (SELECT value AS id FROM json_each(?)),
  visible AS (SELECT a.id,a.version FROM lk_agreements a WHERE (${actor.sql}) AND (${maker.sql})),
  retained AS (
   SELECT 'invoice' AS kind,f.id,f.agreement_id,f.content,f.status,d.status AS dispatch_status,
          json_extract(f.content,'$.atStakeCents') AS amount_cents,NULL AS deadline_at,NULL AS month,
          NULL AS obligation_id,s.sources,f.created_at
   FROM scope JOIN lk_reconciliation_findings f ON f.agreement_id=scope.id
   JOIN lk_reconciliation_scans s ON s.id=f.scan_id
   LEFT JOIN lk_reconciliation_dispatches d ON d.finding_id=f.id
   UNION ALL
   SELECT 'uptime',f.id,f.agreement_id,f.content,f.status,d.status,f.amount_cents,f.deadline_at,f.month,f.obligation_id,f.sources,f.created_at
   FROM scope JOIN lk_service_level_claims f ON f.agreement_id=scope.id
   LEFT JOIN lk_service_level_dispatches d ON d.claim_id=f.id
   UNION ALL
   SELECT 'performance',f.id,f.agreement_id,f.content,f.status,d.status,f.amount_cents,f.deadline_at,f.month,f.obligation_id,f.sources,f.created_at
   FROM scope JOIN lk_service_performance_claims f ON f.agreement_id=scope.id
   LEFT JOIN lk_service_performance_dispatches d ON d.claim_id=f.id
  )
  SELECT json_group_array(json_object('id',id,'agreement_id',agreement_id,'kind',kind,
   'source_agreement_id',json_extract(content,'$.sourceAgreementId'),'citation',json_extract(content,'$.citation'),
   'status',status,'dispatch_status',dispatch_status,'amount_cents',amount_cents,'deadline_at',deadline_at,'obligation_id',obligation_id,
   'evidence',CASE kind
    WHEN 'invoice' THEN 'QuickBooks bill ' || json_extract(content,'$.bill.id') || ' (' || json_extract(content,'$.bill.date') ||
     '); baseline bill ' || json_extract(content,'$.baseline.id') || ' (' || json_extract(content,'$.baseline.date') || ').'
    WHEN 'uptime' THEN 'Uptime monitor ' || json_extract(content,'$.metrics.monitorId') || ', ' || month || ': ' ||
     json_extract(content,'$.observedPercent') || '% observed availability. Retained response SHA-256 ' || json_extract(content,'$.responseSha256') || '.'
    WHEN 'performance' THEN json_extract(content,'$.report.sourceName') || ', record ' || json_extract(content,'$.report.sourceReference') ||
     ', ' || month || '. Retained report SHA-256 ' || json_extract(content,'$.report.responseSha256') || '.'
   END,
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
 const serviceObligationIds: string[] = []
 const findings = parse<RetainedFinding[]>(value).map((row): BriefFinding => {
  sources.push(...row.current_sources)
  if (row.obligation_id) serviceObligationIds.push(row.obligation_id)
  return {
   id: row.id, agreementId: row.agreement_id, kind: row.kind,
   amountCents: row.amount_cents, status: row.status,
   dispatchStatus: row.dispatch_status, citation: row.citation, sourceAgreementId: row.source_agreement_id,
   evidence: row.evidence, deadlineAt: row.deadline_at,
  }
 })
 return { findings, sources, serviceObligationIds, check: sql(`(${query}) IS ?`, ...args, value) }
}
