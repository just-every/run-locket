import { signaturePacketContext } from './signature-packets'
import { applicablePlaybookGuard, applicableRecommendationPlaybook } from './playbook-recommendation-analysis'
import { ruleRequirements, approvalSample, ruleDecision } from './approval-rules'
import { approvalNotifications } from './notification-events'
// Playbook review findings and exact-version approvals (clauses 6 and 7).
import { may, requireRole } from './access'
import type { Ctx, Handler, Outcome } from './commands'
import { canonical, fail, integer, json, list, object, oneOf, optionalText, parse, sha256, sql, text, type Role, type Sql } from './model'
import { requireEntityScope } from './entities'
import { requiredCustomFields } from './custom-values'
import { agreementGuards, bump, currentVersion, invalidateApprovals, requireStatus, visibleAgreement, type AgreementRow, type VersionRow } from './records'

export interface Requirement {
  kind: 'commercial' | 'exception'
  deviationId: string | null
  label: string
  roles: Role[]
  approverId?:string;delegateId?:string|null;away?:boolean;absenceVersion?:number;order?:number;escalationId?:string|null;escalationDelegateId?:string|null;rulesetId?:string
}

export async function activePlaybook(c: Pick<Ctx, 'db'>) {
  return c.db.prepare("SELECT * FROM lk_playbook_versions WHERE status='active'").first<any>()
}

const reviewable = ['draft', 'in_review', 'approved']
const findingResults = ['met', 'breached', 'undetermined'] as const

interface PlaybookRule {
  key: string
  preferred: string
  alternatives: string[]
  prohibited?: string[]
  entityId?: string | null
}

type Passage = { start: number; end: number; quote: string }
export type LocalReviewFinding = Partial<Passage> & {
  clauseKey: string
  result: typeof findingResults[number]
  explanation: string
  proposedWording?: string
}
export interface LocalReviewProposal {
  versionId: string
  versionDigest: string
  playbookId: string
  findings: [LocalReviewFinding]
}

function wordingPassage(draft: string, wording: string): Passage | null {
  if (!wording || !draft.includes(wording)) return null
  const word = '[\\p{L}\\p{N}\\p{M}_]'
  const start = new RegExp(`^${word}`, 'u').test(wording) ? `(?<!${word})` : ''
  const end = new RegExp(`${word}$`, 'u').test(wording) ? `(?!${word})` : ''
  const literal = wording.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(start + literal + end, 'u').exec(draft)
  return match ? { start: match.index, end: match.index + match[0].length, quote: match[0] } : null
}

function checkWording(draft: string, rule: PlaybookRule): LocalReviewFinding {
  const accepted = [rule.preferred, ...rule.alternatives].map(wording => wordingPassage(draft, wording)).find(Boolean)
  const prohibited = (rule.prohibited ?? []).map(wording => wordingPassage(draft, wording)).find(Boolean)
  const clauseKey = rule.key
  if (accepted && prohibited) return { clauseKey, result: 'undetermined', ...prohibited, explanation: 'The draft contains both accepted and prohibited wording for this rule. Counsel should review which passage governs.' }
  if (prohibited) return { clauseKey, result: 'breached', ...prohibited, proposedWording: rule.preferred, explanation: 'The cited passage matches prohibited wording in the playbook.' }
  if (accepted) return { clauseKey, result: 'met', ...accepted, explanation: 'The cited passage matches preferred or allowed alternative wording in the playbook.' }
  return { clauseKey, result: 'undetermined', explanation: 'No configured wording matched. Counsel should review this rule against the draft.' }
}

const runLocalReview: Handler = async (c, p) => {
  requireRole(c.actor, may.review, 'run a local playbook review')
  const a = await visibleAgreement(c, p.agreementId)
  requireStatus(a, reviewable, 'run playbook review')
  const checks = agreementGuards(c, a, p)
  const v = await currentVersion(c, a)
  if (v.id !== p.versionId) fail('NOT_CURRENT', 'Open the current version before running review.', 409)
  if (!v.text?.trim()) fail('NO_TEXT', 'The current version needs readable text for playbook review.', 409)
  const draft = v.text
  const playbook = await applicableRecommendationPlaybook(c, a, await activePlaybook(c))
  if (!playbook) fail('NO_PLAYBOOK', 'Activate a clause playbook before running review.', 409)
  if (playbook.id !== p.playbookId) fail('STALE', 'The applicable playbook changed. Reload before running review.', 409)
  const rules = parse<PlaybookRule[]>(playbook.rules).filter(rule => !rule.entityId || rule.entityId === a.entity_id)
  if (!rules.length) fail('NO_RULES', 'This playbook has no rules for the agreement’s entity.', 409)
  const rows = rules.map(rule => ({
    id: crypto.randomUUID(),
    key: json([v.id, v.digest, playbook.id, rule.key]),
    payload: { versionId: v.id, versionDigest: v.digest, playbookId: playbook.id, findings: [checkWording(draft, rule)] },
  }))
  const evidence = json([`Agreement version ${v.number}`, `Clause playbook v${playbook.number}`])
  const writes: Sql[] = []
  // Bound each JSON parameter even for long citations and a 100-rule playbook.
  for (let i = 0; i < rows.length; i += 5) writes.push(sql(
    `INSERT INTO lk_proposals (id,kind,agreement_id,payload,evidence,assumptions,prepared_by,prepared_at,status,local_review_key)
     SELECT json_extract(value,'$.id'),'review',?,json_extract(value,'$.payload'),?,'',?,?,'pending',json_extract(value,'$.key')
     FROM json_each(?) WHERE 1 ON CONFLICT(agreement_id,local_review_key) DO NOTHING`,
    a.id, evidence, c.actor.id, c.now, json(rows.slice(i, i + 5)),
  ))
  return {
    allowed: may.review,
    result: { versionId: v.id, playbookId: playbook.id, count: rows.length },
    checks: [...checks, applicablePlaybookGuard(a, playbook.id), sql('(SELECT digest FROM lk_versions WHERE id=?)=?', v.id, v.digest)],
    writes,
    audit: [{ action: 'review.run', agreementId: a.id, summary: `Checked ${rows.length} rules from playbook v${playbook.number} on version ${v.number}` }],
  }
}

export async function localReviewDecision(c: Ctx, agreementId: string, proposalId: string, payload: LocalReviewProposal, decision: 'approve' | 'reject', edits: unknown): Promise<Outcome & { decisionReason?: string }> {
  const a = await visibleAgreement(c, agreementId)
  const v = await currentVersion(c, a)
  const playbook = await applicableRecommendationPlaybook(c, a, await activePlaybook(c))
  if (v.id !== payload.versionId || v.digest !== payload.versionDigest || playbook?.id !== payload.playbookId)
    fail('STALE', 'The draft or playbook changed. Run review again before deciding findings.', 409)
  requireStatus(a, reviewable, 'decide review findings')
  const checks = [...agreementGuards(c, a), applicablePlaybookGuard(a, payload.playbookId), sql('(SELECT digest FROM lk_versions WHERE id=?)=?', v.id, v.digest)]
  const out: Outcome = { allowed: may.library, result: null, checks, writes: [], audit: [] }
  if (decision === 'reject') return out
  const original = payload.findings[0]
  const edited = edits === undefined ? {} : object(edits, 'finding')
  const finding = { ...original, ...edited, clauseKey: original.clauseKey, versionId: v.id }
  const result = oneOf(finding, 'result', findingResults)
  if (result === 'undetermined') {
    if (finding.quote !== undefined) checkedPassage(v, finding)
    return { ...out, result: { result }, decisionReason: text(finding, 'explanation', 4000) }
  }
  const recorded = await deviationOutcome(c, a, finding, proposalId)
  return { ...recorded, allowed: may.library, checks: [...checks, ...recorded.checks], result: { ...recorded.result, result } }
}

/** The approvals the current version needs: commercial sign-off plus each open exception. */
export async function routing(db: D1Database, a: AgreementRow): Promise<Requirement[]> {
  const form = await db.prepare('SELECT approval_role FROM lk_request_forms WHERE agreement_id=?').bind(a.id).first<{approval_role:'approver'|'counsel'}>()
  const required: Requirement[] = [{ kind: 'commercial', deviationId: null, label: form?.approval_role === 'counsel' ? 'Counsel approval' : 'Commercial approval', roles: ['owner', form?.approval_role ?? 'approver'] }]
  const named=await ruleRequirements(db,a)
  if(named.length){if(form?.approval_role!=='counsel')required.splice(0,1);required.push(...named)}
  if (!a.current_version_id) return required
  const deviations = (await db.prepare("SELECT id, clause_key, result, authority FROM lk_deviations WHERE version_id=? AND result!='met' ORDER BY created_at").bind(a.current_version_id).all<any>()).results
  for (const d of deviations)
    required.push({ kind: 'exception', deviationId: d.id, label: `${d.authority === 'counsel' ? 'Counsel' : 'Commercial'} exception: ${d.clause_key} (${d.result === 'breached' ? 'rule breached' : 'cannot determine'})`, roles: d.authority === 'counsel' ? ['owner', 'counsel'] : ['owner', 'approver'] })
  return required
}

/** Everything the decision rests on; a change makes earlier approvals stop counting. */
export async function decisionContext(db: D1Database, a: AgreementRow, v: VersionRow) {
  // A finding that a rule is met needs no approval and changes nothing a decision rests on (as in routing).
  const deviations = (await db.prepare("SELECT id, result FROM lk_deviations WHERE version_id=? AND result!='met' ORDER BY id").bind(v.id).all<any>()).results
  const customValues = (await db.prepare('SELECT field_id,value FROM lk_custom_values WHERE agreement_id=? ORDER BY field_id').bind(a.id).all()).results
  const named=await ruleRequirements(db,a),sample=named.length?await approvalSample(db,a):null
  const routeContext=named.length?{ruleRoute:named.map(r=>({id:r.deviationId,approverId:r.approverId,order:r.order,rulesetId:r.rulesetId})),routingAnswers:sample}:{}
  const signaturePacket=await signaturePacketContext(db,a,v)
  const context = { ...routeContext,...(signaturePacket?{signaturePacket}:{}), versionDigest: v.digest, valueCents: a.value_cents, partyId: a.party_id, deviations, ...(customValues.length ? { customValues } : {}) }
  return { context, digest: await sha256(canonical(context)) }
}

const addDeviation: Handler = async (c, p) => {
  requireRole(c.actor, may.review, 'record review findings')
  const a = await visibleAgreement(c, p.agreementId)
  return deviationOutcome(c, a, p, null)
}

/** Shared with agent proposals: every finding cites an exact passage of a version's text. */
export async function deviationOutcome(c: Ctx, a: AgreementRow, p: Record<string, unknown>, proposalId: string | null) {
  requireStatus(a, reviewable, 'take review findings')
  const v = await c.db.prepare('SELECT * FROM lk_versions WHERE id=? AND agreement_id=?').bind(p.versionId, a.id).first<VersionRow>()
  if (!v) fail('NOT_FOUND', 'That version is not on this agreement.', 404)
  const active = await activePlaybook(c)
  const playbook = await applicableRecommendationPlaybook(c,a,active)
  if (!playbook) fail('NO_PLAYBOOK', 'Activate a clause playbook before recording review findings.', 409)
  const clauseKey = text(p, 'clauseKey', 40)
  const rule = parse<any[]>(playbook.rules).find(r => r.key === clauseKey)
  if (!rule) fail('INVALID', `Playbook v${playbook.number} has no rule for ${clauseKey}.`, 400, { field: 'clauseKey' })
  requireEntityScope(rule.entityId, a, `Playbook rule ${clauseKey}`)
  const result = oneOf(p, 'result', findingResults)
  const { start, end, quote } = checkedPassage(v, p)
  const questions = list(p, 'questions', 20).map(q => (typeof q === 'string' && q.trim() ? q.trim().slice(0, 1000) : fail('INVALID', 'Questions must be text.')))
  const id = crypto.randomUUID()
  const writes: Sql[] = [
    sql('INSERT INTO lk_deviations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', id, a.id, v.id, playbook.id, clauseKey, result, start, end, quote, optionalText(p, 'proposedWording', 20_000), text(p, 'explanation', 4000), json(questions), rule.authority, proposalId, c.actor.id, c.now),
    bump(c, a, 'status=?', a.status === 'approved' && result !== 'met' ? 'in_review' : a.status),
  ]
  if (result !== 'met') {
    writes.push(invalidateApprovals(c, a.id, `New review finding on ${clauseKey}`))
    if (v.id === a.current_version_id && a.status !== 'draft') writes.push(...await approvalNotifications(c,a,rule.authority==='counsel'?['owner','counsel']:['owner','approver'],id))
  }
  return {
    allowed: may.prepare,
    result: { id, authority: rule.authority },
    writes,
    checks: [...agreementGuards(c, a), sql("(SELECT status FROM lk_playbook_versions WHERE id=?)='active'", active.id)],
    audit: [{ action: 'deviation.add', agreementId: a.id, summary: `${clauseKey}: ${result === 'met' ? 'rule met' : result === 'breached' ? 'rule breached' : 'cannot determine'} (playbook v${playbook.number})` }],
  }
}

function checkedPassage(v: VersionRow, p: Record<string, unknown>): Passage {
  if (v.text === null) fail('NO_TEXT', `Version ${v.number} has no text to cite.`, 409)
  const start = integer(p, 'start', 0, v.text.length), end = integer(p, 'end', start + 1, v.text.length)
  const quote = text(p, 'quote', 20_000)
  if (v.text.slice(start, end) !== quote) fail('CITATION', `The quoted passage does not match version ${v.number} at characters ${start}–${end}.`, 400, { actual: v.text.slice(start, end) })
  return { start, end, quote }
}

const decide: Handler = async (c, p) => {
  const a = await visibleAgreement(c, p.agreementId)
  requireStatus(a, ['in_review'], 'take approvals (submit it for review first)')
  const v = await currentVersion(c, a)
  if (p.versionId !== v.id) fail('NOT_CURRENT', `Approve the current version (v${v.number}); the one you reviewed was replaced.`, 409)
  const kind = oneOf(p, 'kind', ['commercial', 'exception'] as const)
  const decision = oneOf(p, 'decision', ['approved', 'rejected'] as const)
  const required = await routing(c.db, a)
  const target = required.find(r => r.kind === kind && (r.deviationId??null) === (p.deviationId??null))
  if (!target) fail('NOT_REQUIRED', 'That approval is not part of this agreement’s route.', 409)
  requireRole(c.actor, target.roles, `decide ${target.label.toLowerCase()}`)
  const customChecks = decision === 'approved' ? await requiredCustomFields(c, a.id, a.type, 'approved') : []
  if (c.actor.role !== 'owner' && a.requester_id === c.actor.id) fail('SELF_APPROVAL', 'The requester cannot approve their own request; ask another approver or the owner.', 403)
  const { context, digest } = await decisionContext(c.db, a, v)
  const live = (await c.db.prepare('SELECT kind, deviation_id, decision, context_digest FROM lk_approvals WHERE agreement_id=? AND version_id=? AND version_digest=? AND invalidated_at IS NULL').bind(a.id, v.id, v.digest).all<any>()).results
  const counted = live.filter(x => x.context_digest === digest)
  if (counted.some(x => x.kind === kind && (x.deviation_id ?? null) === (target.deviationId ?? null))) fail('ALREADY_DECIDED', `${target.label} is already decided for v${v.number}.`, 409)
  const delegation=await ruleDecision(c,a,target,required,counted)
  const id = crypto.randomUUID()
  const after = [...counted, { kind, deviation_id: target.deviationId, decision }]
  const satisfied = required.every(r => after.some(x => x.kind === r.kind && (x.deviation_id ?? null) === (r.deviationId ?? null) && x.decision === 'approved'))
  const rejected = after.some(x => x.decision === 'rejected')
  const status = satisfied && !rejected ? 'approved' : 'in_review'
  return {
    allowed: target.roles,
    result: { id, status, versionId: v.id, versionDigest: v.digest },
    writes: [
      sql('INSERT INTO lk_approvals VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', id, a.id, v.id, v.digest, kind, target.deviationId, decision, c.actor.id, c.actor.role, json(context), digest, optionalText(p, 'reason', 2000), c.now, null, null),
      ...(target.approverId?[sql('INSERT INTO lk_approval_rule_decisions VALUES(?,?,?,?,?)',id,target.deviationId,target.approverId,delegation.actedAs,target.absenceVersion??0)]:[]),
      bump(c, a, 'status=?', status),
    ],
    checks: [...agreementGuards(c, a, p), ...delegation.checks, ...customChecks, sql('(SELECT digest FROM lk_versions WHERE id=?)=?', v.id, v.digest)],
    audit: [{ action: `approval.${decision}`, agreementId: a.id, summary: `${target.label} ${decision} on v${v.number}${delegation.actedAs==='delegate'?' as the named away delegate':delegation.actedAs==='owner_override'?' by the owner for the named approver':''}${status === 'approved' ? '; agreement approved' : ''}` }],
  }
}

export const reviewHandlers: Record<string, Handler> = {
  'review.run': runLocalReview,
  'deviation.add': addDeviation,
  'approval.decide': decide,
}
