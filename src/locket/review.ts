import { requireCurrentPacketOrderForms, signaturePacketContext } from './signature-packets'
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

export interface PlaybookRule {
  key: string
  title: string
  preferred: string
  alternatives: string[]
  prohibited?: string[]
  entityId?: string | null
  authority: 'counsel' | 'approver'
}

interface Passage { start: number; end: number; quote: string }
const findingResults = ['met', 'breached', 'undetermined'] as const

export interface LocalReviewFinding {
  clauseKey: string
  result: typeof findingResults[number]
  citation: Passage | null
  explanation: string
  proposedWording: string | null
}

export interface LocalReviewPayload {
  versionId: string
  versionDigest: string
  findings: [LocalReviewFinding]
}

const workingStatuses = ['draft', 'in_review', 'approved']
const findingDeciders = ['owner', 'counsel'] as const

/** Match literal wording without making a match inside a longer word. */
function citedWording(source: string, wording: string[]): Passage | null {
  const startsWithWord = /^[\p{L}\p{M}\p{N}_]/u
  const endsWithWord = /[\p{L}\p{M}\p{N}_](?![\s\S])/u
  for (const quote of wording) {
    if (!quote) continue
    const startBoundary = startsWithWord.test(quote)
    const endBoundary = endsWithWord.test(quote)
    for (let start = source.indexOf(quote); start !== -1; start = source.indexOf(quote, start + 1)) {
      const end = start + quote.length
      if (startBoundary && endsWithWord.test(source.slice(Math.max(0, start - 2), start))) continue
      if (endBoundary && startsWithWord.test(source.slice(end, end + 2))) continue
      return { start, end, quote }
    }
  }
  return null
}

function checkWording(source: string, rule: PlaybookRule): LocalReviewFinding {
  const clauseKey = rule.key
  const prohibited = citedWording(source, rule.prohibited ?? [])
  if (prohibited) return { clauseKey, result: 'breached', citation: prohibited, explanation: 'The draft contains wording this rule prohibits.', proposedWording: rule.preferred }
  const accepted = citedWording(source, [rule.preferred, ...rule.alternatives])
  if (accepted) return { clauseKey, result: 'met', citation: accepted, explanation: 'The draft contains wording this rule accepts.', proposedWording: null }
  return { clauseKey, result: 'undetermined', citation: null, explanation: 'No configured wording matched exactly. Counsel should check this rule against the draft.', proposedWording: null }
}

const runLocalReview: Handler = async (c, p) => {
  requireRole(c.actor, may.review, 'run a local playbook review')
  const a = await visibleAgreement(c, p.agreementId)
  requireStatus(a, workingStatuses, 'run a playbook review')
  const v = await currentVersion(c, a)
  if (p.versionId !== v.id) fail('NOT_CURRENT', 'Run review on the current draft.', 409)
  if (p.versionDigest !== undefined && p.versionDigest !== v.digest) fail('STALE', 'The draft changed. Reload before running review.', 409)
  if (!v.text?.trim()) fail('NO_TEXT', 'The current draft needs readable text before it can be reviewed.', 409)
  const playbook = await applicableRecommendationPlaybook(c, a, await activePlaybook(c))
  if (!playbook) fail('NO_PLAYBOOK', 'Activate a clause playbook before running review.', 409)
  if (p.playbookVersionId !== playbook.id) fail('STALE', 'The applicable playbook changed. Reload before running review.', 409)
  const rules = parse<PlaybookRule[]>(playbook.rules).filter(rule => !rule.entityId || rule.entityId === a.entity_id)
  if (!rules.length) fail('NO_RULES', 'This playbook has no rules for the agreement’s entity.', 409)

  const source = v.text
  const existing = `SELECT 1 FROM lk_proposals WHERE agreement_id=? AND local_playbook_id=?
    AND json_extract(payload,'$.versionId')=? AND json_extract(payload,'$.versionDigest')=?`
  const scope = [a.id, playbook.id, v.id, v.digest]
  const alreadyRun = await c.db.prepare(existing + ' LIMIT 1').bind(...scope).first()
  const checks = [...agreementGuards(c, a), applicablePlaybookGuard(a, playbook.id), sql('(SELECT digest FROM lk_versions WHERE id=?)=?', v.id, v.digest)]
  const result = { versionId: v.id, playbookVersionId: playbook.id, findingCount: rules.length }
  if (alreadyRun) return { allowed: may.review, result, checks, writes: [], audit: [] }

  const writes = rules.map(rule => {
    const payload: LocalReviewPayload = { versionId: v.id, versionDigest: v.digest, findings: [checkWording(source, rule)] }
    return sql(`INSERT INTO lk_proposals(id,kind,agreement_id,payload,evidence,assumptions,prepared_by,prepared_at,status,local_playbook_id)
      VALUES(?,'review',?,?,?,'',?,?,'pending',?)`, crypto.randomUUID(), a.id, json(payload), json([`Draft v${v.number}, playbook v${playbook.number}`]), c.actor.id, c.now, playbook.id)
  })
  return {
    allowed: may.review, result, writes,
    checks: [...checks, sql(`NOT EXISTS(${existing})`, ...scope)],
    audit: [{ action: 'review.run', agreementId: a.id, summary: `Checked ${rules.length} playbook rules locally on draft v${v.number} using playbook v${playbook.number}.` }],
  }
}

const decideLocalFinding: Handler = async (c, p) => {
  requireRole(c.actor, findingDeciders, 'decide local playbook findings')
  const a = await visibleAgreement(c, p.agreementId)
  requireStatus(a, workingStatuses, 'decide review findings')
  const v = await currentVersion(c, a)
  const id = text(p, 'proposalId', 100)
  const proposal = await c.db.prepare('SELECT local_playbook_id, payload, status FROM lk_proposals WHERE id=? AND agreement_id=? AND local_playbook_id IS NOT NULL')
    .bind(id, a.id).first<{ local_playbook_id: string; payload: string; status: string }>()
  if (!proposal) fail('NOT_FOUND', 'No local finding has that identity on this agreement.', 404)
  const { versionId, versionDigest, findings: [finding] } = parse<LocalReviewPayload>(proposal.payload)
  if (v.id !== versionId || v.digest !== versionDigest) fail('NOT_CURRENT', 'This finding belongs to an earlier draft. Run review again on the current draft.', 409)
  const playbook = await applicableRecommendationPlaybook(c, a, await activePlaybook(c))
  if (playbook?.id !== proposal.local_playbook_id) fail('STALE', 'The applicable playbook changed. Run review again.', 409)
  if (proposal.status !== 'pending') fail('STATUS', `This finding is already ${proposal.status}.`, 409)

  const decision = oneOf(p, 'decision', ['accept', 'reject'] as const)
  const reason = optionalText(p, 'reason', 2000)
  let outcome: Outcome | null = null
  let reviewedFinding: LocalReviewFinding | null = null
  if (decision === 'accept') {
    const result = p.result === undefined ? finding.result : oneOf(p, 'result', findingResults)
    const explanation = p.explanation === undefined ? finding.explanation : text(p, 'explanation', 4000)
    const citation = p.citation === undefined ? finding.citation : p.citation === null ? null : checkedPassage(v, object(p.citation, 'citation'), 20_000, true)
    const proposedWording = p.proposedWording === undefined ? finding.proposedWording : optionalText(p, 'proposedWording', 20_000)
    if (result !== 'undetermined') {
      if (!citation) fail('CITATION', 'Cite an exact passage to record a finding as met or breached.', 400)
      outcome = await deviationOutcome(c, a, { ...citation, clauseKey: finding.clauseKey, result, explanation, versionId, proposedWording }, id, playbook.id)
    }
    reviewedFinding = { ...finding, result, citation, explanation, proposedWording }
  }
  const status = decision === 'accept' ? 'approved' : 'rejected'
  return {
    allowed: findingDeciders,
    result: { id, status, deviationId: (outcome?.result as { id: string } | undefined)?.id ?? null },
    checks: [
      ...(outcome?.checks ?? [...agreementGuards(c, a), applicablePlaybookGuard(a, playbook.id)]),
      sql('(SELECT digest FROM lk_versions WHERE id=?)=?', v.id, v.digest),
      sql("EXISTS(SELECT 1 FROM lk_proposals WHERE id=? AND status='pending' AND payload=?)", id, proposal.payload),
    ],
    writes: [
      ...(outcome?.writes ?? []),
      sql('UPDATE lk_proposals SET status=?, decided_by=?, decided_at=?, decision_reason=?, outcome=? WHERE id=?', status, c.actor.id, c.now, reason, outcome ? json(outcome.result) : reviewedFinding ? json({ finding: reviewedFinding }) : null, id),
    ],
    audit: [{ action: `review.${decision}`, agreementId: a.id, summary: `${decision === 'accept' ? 'Accepted' : 'Rejected'} local playbook finding for ${finding.clauseKey} on draft v${v.number}.` }, ...(outcome?.audit ?? [])],
  }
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
export async function deviationOutcome(c: Ctx, a: AgreementRow, p: Record<string, unknown>, proposalId: string | null, localPlaybookId?: string) {
  requireStatus(a, workingStatuses, 'take review findings')
  const v = await c.db.prepare('SELECT * FROM lk_versions WHERE id=? AND agreement_id=?').bind(p.versionId, a.id).first<VersionRow>()
  if (!v) fail('NOT_FOUND', 'That version is not on this agreement.', 404)
  if (v.text === null) fail('NO_TEXT', `Version ${v.number} has no text to cite. Upload a DOCX or supply the text with the version.`, 409)
  const active = await activePlaybook(c)
  const playbook = await applicableRecommendationPlaybook(c,a,active)
  if (!playbook) fail('NO_PLAYBOOK', 'Activate a clause playbook before recording review findings.', 409)
  if (localPlaybookId && playbook.id !== localPlaybookId) fail('STALE', 'The applicable playbook changed. Run review again.', 409)
  const clauseKey = text(p, 'clauseKey', 40)
  const rule = parse<any[]>(playbook.rules).find(r => r.key === clauseKey)
  if (!rule) fail('INVALID', `Playbook v${playbook.number} has no rule for ${clauseKey}.`, 400, { field: 'clauseKey' })
  requireEntityScope(rule.entityId, a, `Playbook rule ${clauseKey}`)
  const result = oneOf(p, 'result', findingResults)
  const { start, end, quote } = checkedPassage(v, p, localPlaybookId ? v.text.length : 20_000, !!localPlaybookId)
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
    checks: [...agreementGuards(c, a), applicablePlaybookGuard(a, playbook.id)],
    audit: [{ action: 'deviation.add', agreementId: a.id, summary: `${clauseKey}: ${result === 'met' ? 'rule met' : result === 'breached' ? 'rule breached' : 'cannot determine'} (playbook v${playbook.number})` }],
  }
}

function checkedPassage(v: VersionRow, p: Record<string, unknown>, maxLength: number, preserveWhitespace = false): Passage {
  if (v.text === null) fail('NO_TEXT', `Version ${v.number} has no text to cite.`, 409)
  const start = integer(p, 'start', 0, v.text.length), end = integer(p, 'end', start + 1, v.text.length)
  const trimmedQuote = text(p, 'quote', maxLength)
  const quote = preserveWhitespace ? p.quote as string : trimmedQuote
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
  if (decision === 'approved') await requireCurrentPacketOrderForms(c.db, a)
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
    events: [{ type: 'approval.decided', agreementId: a.id, versionId: v.id, approvalId: id, approvalKind: kind, decision }],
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
  'review.decide': decideLocalFinding,
  'deviation.add': addDeviation,
  'approval.decide': decide,
}
