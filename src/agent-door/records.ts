import type { Bindings } from '../auth.server'
import { state } from '../locket/views'
import { canonical, type Actor } from '../locket/model'
import { ToolRefusal, type ClassAndFacts, type ToolContext } from '../modules/agent-door/index.ts'
import { nativeCall } from './native'

export const recordKinds = {
  agreements: 'agreements', versions: 'versions', files: 'artifacts', counterparties: 'parties',
  templates: 'templates', playbooks: 'playbooks', findings: 'deviations', obligations: 'obligations',
  renewals: 'renewals', notices: 'notices', reports: 'reports',
} as const
export type RecordKind = keyof typeof recordKinds
export type NativeRecord = Record<string, unknown>

/** Use the exact native workspace visibility and field projection, then select a
 * single record. Never return opaque provider, queue or credential state. */
export async function records(env: Bindings, actor: Actor, kind: RecordKind): Promise<NativeRecord[]> {
  const workspace = await nativeCall(() => state(env, actor))
  const rows = workspace[recordKinds[kind]] as NativeRecord[]
  const fields: Record<RecordKind, string[]> = {
    agreements: ['id','reference','title','type','party_id','value_cents','currency','owner_id','requester_id','status','restricted','needed_by','start_date','timezone','parent_id','relation','current_version_id','entity_id','created_at','updated_at','version'],
    versions: ['id','agreement_id','number','kind','label','template_version_id','text','text_source','digest','created_by','created_at'],
    files: ['id','agreement_id','version_id','role','filename','media_type','size','sha256','source_system','imported','uploaded_by','uploaded_at'],
    counterparties: ['id','name','kind','entity_type','formation','registered_address','notice_address','notice_method','tax_id','tax_id_kind','email','version'],
    templates: ['id','name','type','entity_id','created_by','created_at'],
    playbooks: ['id','number','status','rules','created_by','created_at','activated_by','activated_at'],
    findings: ['id','agreement_id','version_id','clause_key','result','start','end','quote','explanation','proposed_wording','questions','created_by','created_at'],
    obligations: ['id','agreement_id','description','owner_id','due_date','recurrence','status','citation','created_by','created_at','version'],
    renewals: ['id','agreement_id','end_date','notice_days','deadline_at','status','decision','reason','decided_by','decided_at'],
    notices: ['id','agreement_id','renewal_id','recipient','body','status','prepared_by','prepared_at','approved_by','approved_at','sent_at','method'],
    reports: ['id','name','view_id','definition','group_by','created_by','created_at','version','schedule','stopped_at'],
  }
  return rows.map(row => Object.fromEntries(fields[kind].filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]])))
}
export async function record(env: Bindings, actor: Actor, kind: RecordKind, id: string) {
  const row = (await records(env, actor, kind)).find(row => row.id === id)
  if (!row) throw new ToolRefusal('resource_unavailable')
  return row
}

/** Classification reads the record's own fields, never a caller-provided risk. */
export function classification(value: unknown): ClassAndFacts[] {
  const sensitive = (v: unknown): boolean => {
    if (Array.isArray(v)) return v.some(sensitive)
    if (!v || typeof v !== 'object') return typeof v === 'string' && /\b\d{2}-\d{7}\b|\b\d{3}-\d{2}-\d{4}\b/.test(v)
    return Object.entries(v).some(([key, item]) => /^(tax_id|taxId|bank_account|ssn)$/.test(key) && Boolean(item) || sensitive(item))
  }
  return [{ class: 'standard', facts: { measure: 1 } }, ...(sensitive(value) ? [{ class: 'sensitive' as const, facts: { measure: 1, kind: 'tax_identifier' } }] : [])]
}

/** Count sensitive records once, even when several returned fields or repeated
 * identifiers in the same record match. Hidden native fields are never inputs. */
export function recordListClassification(rows: NativeRecord[]): ClassAndFacts[] {
  const sensitive = new Set(rows.filter(row => classification(row).some(item => item.class === 'sensitive')).map(row => row.id))
  return [{ class: 'standard', facts: { measure: 1 } }, ...(sensitive.size
    ? [{ class: 'sensitive' as const, facts: { measure: sensitive.size, kind: 'tax_identifier' } }] : [])]
}

/** A retained approval applies to the original disclosure kind and count. */
export async function requireApprovedRecordList(ctx: ToolContext, tool: string, rows: NativeRecord[]) {
  if (!ctx.approvers.length) return
  const approval = await ctx.db.prepare(`SELECT saved FROM agent_door_approvals
    WHERE json_extract(saved,'$.principal.operationId')=? AND json_extract(saved,'$.tool')=?`)
    .bind(ctx.operationId, tool).first<{ saved: string }>()
  if (!approval || canonical(JSON.parse(approval.saved).classes) !== canonical(recordListClassification(rows))) throw new ToolRefusal('resource_changed')
}

/** A reader grant exposes this agreement's currently visible native content,
 * including its counterparty and document text, rather than just its title. */
export async function disclosureClasses(env: Bindings, actor: Actor, id: string) {
  const workspace = await nativeCall(() => state(env, actor))
  const agreement = workspace.agreements.find(row => row.id === id)
  if (!agreement) throw new ToolRefusal('resource_unavailable')
  return classification({ agreement, party: workspace.parties.find(row => row.id === agreement.party_id),
    versions: workspace.versions.filter(row => row.agreement_id === id),
    customValues: workspace.customValues.filter(row => row.agreement_id === id),
  })
}

/** Audit-safe native readback for callers checking whether a write took effect.
 * Revisions and relationship IDs cover every declared mutation without returning
 * private titles, document text, evidence, addresses or audit-read timestamps. */
export async function nativeWitness(env: Bindings, actor: Actor) {
  const workspace = await nativeCall(() => state(env, actor))
  const sort = <T>(rows: T[]) => rows.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  return {
    count: workspace.agreements.length,
    agreements: sort(workspace.agreements.map(row => ({ id: row.id, version: row.version }))),
    people: sort(workspace.operators.map(row => ({ id: row.id, role: row.role, status: row.status }))),
    grants: sort(workspace.access.map(row => ({ agreementId: row.agreement_id, operatorId: row.operator_id }))),
    proposals: sort(workspace.proposals.map(row => ({ id: row.id, status: row.status }))),
  }
}
