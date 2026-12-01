import { ApprovalChannelRequest } from './approval-channel-settings'
import { useState } from 'react'
import { SignatureApprovalSummary } from './signature-approval-summary'
import { ReviewRedlines } from './review-redlines'
import { ApprovalRoutingInputs, ApprovalAvailability } from './approval-rules'
import type { LocketState, Row } from './api'
import type { Locket } from './app'
import { ApprovalMail } from './approval-mail'
import { ApprovalReminders } from './approval-reminders'
import { Badge, Empty, Field, Form, value } from './controls'
import { can, currentVersion, parse, personName, roleLabel, versionsOf, when } from './format'
import { decisionLine } from './notes'
import { liveApprovals } from './summary'
import type { LocalReviewFinding, LocalReviewPayload, PlaybookRule } from '../locket/review'

const resultLabel: Record<string, string> = { met: 'Rule met', breached: 'Rule breached', undetermined: 'Cannot determine' }

function FindingDecision({ proposal, finding, version, locket }: { proposal: Row; finding: LocalReviewFinding; version: Row; locket: Locket }) {
  const [result, setResult] = useState(finding.result)
  const { run, busy } = locket
  return <details className="lk-disclosure">
    <summary>Review finding</summary>
    <Form busy={busy} submit="Record finding decision" onSubmit={async data => {
      const decision = value(data, 'decision')
      const payload = { agreementId: proposal.agreement_id, proposalId: proposal.id, decision, reason: value(data, 'reason') || undefined }
      if (decision === 'reject') { await run('review.decide', payload); return }
      const explanation = value(data, 'explanation')
      const proposedWording = value(data, 'proposedWording') || null
      const quote = String(data.get('quote') ?? '')
      if (!quote.trim() && result === 'undetermined') {
        await run('review.decide', { ...payload, result, explanation, proposedWording, citation: null })
        return
      }
      const original = finding.citation
      const unchanged = original && quote === original.quote
      const start = unchanged ? original.start : version.text.indexOf(quote)
      if (!quote.trim() || start < 0) return locket.setError('Paste the passage exactly as it appears in the current version.')
      await run('review.decide', { ...payload, result, explanation, proposedWording, ...(unchanged ? {} : { citation: { quote, start, end: start + quote.length } }) })
    }}>
      <Field label="Result"><select value={result} onChange={event => setResult(event.target.value as LocalReviewFinding['result'])}>{Object.entries(resultLabel).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></Field>
      <Field label={result === 'undetermined' ? 'Exact passage (optional)' : 'Exact passage'}><textarea name="quote" defaultValue={finding.citation?.quote} rows={2} maxLength={20000}/></Field>
      <Field label="Proposed wording (optional)"><textarea name="proposedWording" defaultValue={finding.proposedWording ?? ''} rows={2} maxLength={20000}/></Field>
      <Field label="Explanation"><textarea name="explanation" defaultValue={finding.explanation} rows={2} maxLength={4000}/></Field>
      <div className="lk-segmented"><label><input type="radio" name="decision" value="accept" required /> {result === 'undetermined' ? 'Mark reviewed' : 'Accept'}</label><label><input type="radio" name="decision" value="reject" required /> Reject</label></div>
      <Field label="Decision note (optional)"><textarea name="reason" rows={2} maxLength={2000}/></Field>
    </Form>
  </details>
}

function LocalFindings({ state, a, version, playbook, rules, findings, canRun, locket }: {
  state: LocketState; a: Row; version: Row | null; playbook: Row | undefined; rules: PlaybookRule[]; findings: Row[]; canRun: boolean; locket: Locket
}) {
  const { run, busy } = locket
  const proposals = state.proposals.filter(p => p.agreement_id === a.id && p.local_playbook_id)
  const reviewed = proposals.some(p => {
    const source = parse<LocalReviewPayload>(p.payload)
    return version && p.local_playbook_id === playbook?.id && source.versionId === version.id && source.versionDigest === version.digest
  })
  const recorded = new Set(findings.map(f => f.proposal_id))
  const canDecide = canRun && can(state, 'owner', 'counsel')
  return <section className="lk-panel" aria-label="Local playbook review">
    <div className="lk-panel-head"><h2>Local playbook review</h2>
      {reviewed ? <span className="lk-muted">Draft v{version?.number} checked</span> : canRun && playbook && version?.text?.trim() && rules.length > 0 &&
        <button type="button" className="lk-primary" disabled={busy} onClick={() => void run('review.run', { agreementId: a.id, versionId: version.id, versionDigest: version.digest, playbookVersionId: playbook.id })}>Run review</button>}
    </div>
    {canRun && (!playbook ? <Empty>Activate a clause playbook in the Library to run review.</Empty> : !version?.text?.trim() ? <Empty>Add a readable DOCX or provide the draft text when uploading a PDF.</Empty> : !rules.length ? <Empty>The playbook has no rules for this agreement’s entity.</Empty> : !reviewed && <p>Check draft v{version.number} for exact wording in playbook v{playbook.number}. Findings go to counsel for review.</p>)}
    <ul className="lk-findings">
      {proposals.filter(p => !recorded.has(p.id)).map(p => {
        const { versionId, findings: [proposed] } = parse<LocalReviewPayload>(p.payload)
        const f = parse<{ finding?: LocalReviewFinding } | null>(p.outcome)?.finding ?? proposed
        const source = state.versions.find(v => v.id === versionId)
        const book = state.playbooks.find(b => b.id === p.local_playbook_id)
        const rule = book && parse<PlaybookRule[]>(book.rules).find(r => r.key === f.clauseKey)
        return <li key={p.id} className={p.status === 'stale' ? 'lk-faded' : undefined}>
          <div className="lk-finding-head"><strong>{rule?.title ?? f.clauseKey}</strong><Badge value={f.result} label={resultLabel[f.result]} />
            <Badge value={p.status} label={p.status === 'pending' ? 'Needs counsel review' : p.status === 'stale' ? 'Superseded' : p.status === 'approved' ? 'Reviewed' : 'Rejected'} />
            <span className="lk-muted">Draft v{source?.number} · playbook v{book?.number}</span>
          </div>
          {f.citation && <><blockquote>{f.citation.quote}</blockquote>{source && <a href={`#agreement/${a.id}/versions/${source.number}/${f.citation.start}/${f.citation.end}`}>See cited passage</a>}</>}
          <p>{f.explanation}</p>
          {f.proposedWording && <p className="lk-proposed"><strong>Suggested wording</strong> {f.proposedWording}</p>}
          {p.status === 'pending' && canDecide && version && <FindingDecision proposal={p} finding={f} version={version} locket={locket}/>}
          {p.decided_by && <small>{personName(state, p.decided_by)} · {when(p.decided_at)}{p.decision_reason && ` · ${p.decision_reason}`}</small>}
        </li>
      })}
    </ul>
  </section>
}

export function Review({ state, a, locket }: { state: LocketState; a: Row; locket: Locket }) {
  const { run, busy } = locket
  const v = currentVersion(state, a)
  const playbook = state.playbooks.find(p => p.id===state.agreementPlaybooks[a.id])
  const rules = playbook ? parse<PlaybookRule[]>(playbook.rules).filter(r => !r.entityId || r.entityId === a.entity_id) : []
  const versions = versionsOf(state, a.id)
  // Newest version first; on each, what needs a decision before what is met, then in the order of the text.
  const findings = state.deviations.filter(d => d.agreement_id === a.id).sort((x, y) => y.created_at - x.created_at || Number(x.result === 'met') - Number(y.result === 'met') || x.start_offset - y.start_offset)
  const canReview = can(state, 'owner', 'counsel', 'approver', 'requester') && ['draft', 'in_review', 'approved'].includes(a.status)
  // A breach's exception decision on the current version, worded as the margin note words it.
  const decisionOn = (d: Row) => liveApprovals(state, a).find(x => x.kind === 'exception' && x.deviation_id === d.id)
  return (
    <div className="lk-tab-page">
      {!state.fieldAccess.documentsWithheld && <LocalFindings state={state} a={a} version={v} playbook={playbook} rules={rules} findings={findings} canRun={canReview} locket={locket} />}
      <ApprovalMail state={state} a={a} locket={locket} />
      <ApprovalChannelRequest state={state} a={a} locket={locket}/>
      <ReviewRedlines key={v?.digest} state={state} a={a} locket={locket} />
      <section className="lk-panel">
        <div className="lk-panel-head"><h2>Review findings</h2>{playbook && <span className="lk-muted">Playbook v{playbook.number}</span>}</div>
        {findings.length === 0 ? <Empty>No findings recorded. Each finding cites the exact passage it is about.</Empty> : (
          <ul className="lk-findings">
            {findings.map(d => {
              const source = versions.find(x => x.id === d.version_id)
              const book = state.playbooks.find(book => book.id === d.playbook_version_id)
              const rule = book && parse<PlaybookRule[]>(book.rules).find(rule => rule.key === d.clause_key)
              const local = state.proposals.find(p => p.id === d.proposal_id && p.local_playbook_id)
              const decision = decisionOn(d)
              return (
                <li key={d.id} className={d.version_id === v?.id ? undefined : 'lk-faded'}>
                  <div className="lk-finding-head">
                    <strong>{rule?.title ?? d.clause_key}</strong>
                    <Badge value={d.result} label={resultLabel[d.result]} />
                    {decision && <Badge value={decision.decision} tone={decision.decision === 'approved' ? 'neutral' : 'bad'} label={decision.decision === 'approved' ? 'Accepted ✓' : 'Rejected'} />}
                    <span className="lk-muted">v{source?.number} · characters {d.start_offset}–{d.end_offset} · playbook v{book?.number}{d.proposal_id ? local ? ' · local review' : ' · prepared by agent' : ''}</span>
                  </div>
                  <blockquote>{d.quote}</blockquote>
                  {local && source && <a href={`#agreement/${a.id}/versions/${source.number}/${d.start_offset}/${d.end_offset}`}>See cited passage</a>}
                  <p>{d.explanation}</p>
                  {d.proposed_wording && <p className="lk-proposed"><strong>Proposed wording</strong> {d.proposed_wording}</p>}
                  {parse<string[]>(d.questions).length > 0 && <ul className="lk-questions">{parse<string[]>(d.questions).map(q => <li key={q}>{q}</li>)}</ul>}
                  <small>{d.result === 'met' ? 'No exception needed' : decision ? decisionLine(state, a, decision) : `Needs ${d.authority} exception approval`} · {personName(state, d.created_by)} · {when(d.created_at)}{local?.decision_reason && ` · ${local.decision_reason}`}</small>
                </li>
              )
            })}
          </ul>
        )}
      </section>
      <section className="lk-panel">
        <div className="lk-panel-head"><h2>Record a finding on v{v?.number ?? '–'}</h2></div>
        {!playbook ? <Empty>Activate a clause playbook in the Library first.</Empty> : !rules.length ? <Empty>The playbook has no rules for this agreement’s entity.</Empty> : !v?.text ? <Empty>The current version has no text to cite.</Empty> : canReview ? (
          <Form busy={busy} submit="Record finding" onSubmit={async (data, form) => {
            const quote = value(data, 'quote')
            const start = v.text.indexOf(quote)
            if (!quote || start < 0) return locket.setError('Paste the passage exactly as it appears in the current version.')
            const ok = await run('deviation.add', { agreementId: a.id, versionId: v.id, clauseKey: value(data, 'clauseKey'), result: value(data, 'result'), start, end: start + quote.length, quote, proposedWording: value(data, 'proposedWording') || undefined, explanation: value(data, 'explanation'), questions: value(data, 'questions').split('\n').map(s => s.trim()).filter(Boolean) })
            if (ok) form.reset()
          }}>
            <Field label="Clause"><select name="clauseKey">{rules.map(r => <option key={r.key} value={r.key}>{r.title} ({r.authority} decides)</option>)}</select></Field>
            <Field label="Result"><select name="result"><option value="met">Rule met</option><option value="breached">Rule breached</option><option value="undetermined">Cannot determine</option></select></Field>
            <Field label="Exact passage" hint="Copy it from the version text; Locket stores its position."><textarea name="quote" rows={3} required /></Field>
            <Field label="Explanation"><textarea name="explanation" rows={2} required /></Field>
            <Field label="Proposed wording (optional)"><textarea name="proposedWording" rows={2} /></Field>
            <Field label="Open questions (one per line)"><textarea name="questions" rows={2} /></Field>
          </Form>
        ) : <p className="lk-muted">Your role reads findings; agents submit them as proposals.</p>}
        {rules.length > 0 && (
          <details className="lk-disclosure">
            <summary>Playbook v{playbook!.number} rules ({rules.length})</summary>
            <ul className="lk-rules">{rules.map(r => <li key={r.key}><strong>{r.title}</strong><p>{r.preferred}</p>{r.alternatives.length > 0 && <small>Allowed alternatives: {r.alternatives.join(' / ')}</small>}{r.prohibited && <small>Prohibited wording: {r.prohibited.join(' / ')}</small>}<small>Exception authority: {r.authority}</small></li>)}</ul>
          </details>
        )}
      </section>
    </div>
  )
}

export function Approvals({ state, a, locket }: { state: LocketState; a: Row; locket: Locket }) {
  const { run, busy } = locket
  const v = currentVersion(state, a)
  const route = state.routes[a.id] ?? []
  const live = liveApprovals(state, a)
  const history = state.approvals.filter(x => x.agreement_id === a.id).sort((p, q) => q.at - p.at)
  const versions = versionsOf(state, a.id)
  return (
    <div className="lk-tab-page">
      <ApprovalRoutingInputs state={state} a={a} locket={locket}/>
      <ApprovalAvailability state={state} locket={locket}/>
      <ApprovalMail state={state} a={a} locket={locket} />
      <ApprovalChannelRequest state={state} a={a} locket={locket}/>
      <ApprovalReminders state={state} a={a} locket={locket} />
      <SignatureApprovalSummary state={state} a={a}/>
      <section className="lk-panel">
        <div className="lk-panel-head"><h2>Approval route for v{v?.number ?? '–'}</h2></div>
        {a.status === 'draft' && <p className="lk-muted">Submit the request for review to open its approvals.</p>}
        <ul className="lk-route">
          {route.map(step => {
            const decided = live.find(x => x.kind === step.kind && (x.deviation_id ?? null) === (step.deviationId ?? null))
            const ordered = !step.approverId||!route.some(r=>r.approverId&&r.order!<step.order!&&!live.some(x=>x.deviation_id===r.deviationId&&x.decision==='approved'))
            const named = !step.approverId||state.actor.role==='owner'||(!step.away&&step.approverId===state.actor.id)||(step.away&&step.delegateId===state.actor.id)
            const allowed = !state.fieldAccess.documentsWithheld&&ordered&&named&&step.roles.includes(state.actor.role) && (state.actor.role === 'owner' || a.requester_id !== state.actor.id)
            return (
              <li key={step.label}>
                <div><strong>{step.label}</strong><small>{step.approverId?`Stage ${step.order} · ${personName(state,step.approverId)}${step.away?' (away; delegate: '+personName(state,step.delegateId??'')+')':''}`:'Decided by '+step.roles.map(r=>roleLabel[r]).join(' or ')}</small>{!ordered&&<small>Waiting for earlier stages</small>}</div>
                {decided ? <span>{state.ruleDecisions.some(d=>d.approval_id===decided.id&&d.acted_as==='delegate')&&<small>Acted as away delegate · </small>}{state.ruleDecisions.some(d=>d.approval_id===decided.id&&d.acted_as==='owner_override')&&<small>Owner approval for named approver · </small>}<Badge value={decided.decision} /> <small>{personName(state, decided.actor_id)} · {when(decided.at)}{decided.reason ? ` · ${decided.reason}` : ''}</small></span> : a.status === 'in_review' && allowed ? (
                  <Form busy={busy} submit="Record decision" className="lk-inline" onSubmit={data => void run('approval.decide', { agreementId: a.id, version: a.version, versionId: v!.id, kind: step.kind, deviationId: step.deviationId ?? undefined, decision: value(data, 'decision'), reason: value(data, 'reason') || undefined })}>
                    <select name="decision" aria-label={`Decision for ${step.label}`}><option value="approved">Approve v{v?.number}</option><option value="rejected">Reject</option></select>
                    <input name="reason" placeholder="Reason (optional)" aria-label="Reason" />
                  </Form>
                ) : <Badge value="pending" label={a.status === 'in_review' ? 'Waiting' : 'Not open'} />}
              </li>
            )
          })}
        </ul>
        {v && <p className="lk-muted lk-mono">Approvals pin version identity {v.digest.slice(0, 16)}… and the decision context (value, counterparty, findings).</p>}
      </section>
      <section className="lk-panel">
        <div className="lk-panel-head"><h2>All decisions</h2></div>
        {history.length === 0 ? <Empty>No decisions yet.</Empty> : (
          <ul className="lk-log">{history.map(x => (
            <li key={x.id} className={x.invalidated_at ? 'lk-faded' : undefined}>
              <time>{when(x.at)}</time>
              <span><strong>{personName(state, x.actor_id)}</strong> ({x.actor_role}) {x.decision} {x.kind === 'commercial' ? 'commercial approval' : 'exception'} on v{versions.find(y => y.id === x.version_id)?.number}{x.reason ? ` — ${x.reason}` : ''}{x.invalidated_at && <em> · no longer counts: {x.invalidated_reason}</em>}</span>
            </li>
          ))}</ul>
        )}
      </section>
    </div>
  )
}
