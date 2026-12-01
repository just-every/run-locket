import { useEffect } from 'react'
import { AccountingAllocation } from './accounting-allocation'
import { AccountingSchedules } from './accounting-schedules'
import { RenewalHistory } from './renewal-history'
import { ObligationRemediation } from './obligation-remediation'
import { InvoiceReconciliation } from './reconciliation'
import { ServiceLevels } from './service-levels'
import { ServicePerformance } from './service-performance'
import { FamilyBlock } from './family-analysis'
import { metadataTermLabel, metadataTermValue } from './custom-field-values'
import type { LocketState, Row } from './api'
import type { Locket } from './app'
import { Badge, Empty, Field, Form, Person, value, When } from './controls'
import { DeadlineReminderLog } from './deadline-reminders'
import { can, currentVersion, day, deadline, parse, personName, renewalOf, termLabel, words } from './format'
import { usJurisdictions } from '../locket/us-defaults'
import { fileToPayload } from './api'
import { RiskLabel } from './counterparty'

const keys = ['effective_date', 'end_date', 'initial_term_months', 'auto_renew', 'renewal_type', 'renewal_term_months', 'renewals_allowed', 'notice_days', 'governing_law', 'payment_terms', 'value']
const unread = (c: any) => (c.signedText === 'unreadable' ? ' (the signed PDF has no readable text; not checked against it)' : '')
const cite = (c: any) => (c.source === 'family-governing' && !c.quote ? 'Counsel confirmed in family review.' : c.source === 'family-governing' ? `Counsel-confirmed family source: “${c.quote}”${c.page ? ` (page ${c.page})` : ''}` : c.source === 'custom-field-passage' ? `Document v${c.versionNumber}: “${c.quote}” (characters ${c.start}–${c.end})` : c.source === 'import-manifest' ? `Import ${c.recordId ? `Ironclad record ${c.recordId}` : `manifest row ${c.row}`} (not yet checked against the signed PDF)`
  : c.source === 'spotdraft-pdf-text' ? `Original PDF page ${c.page}: “${c.quote}”`
  : c.source === 'spotdraft-pdf-page' ? `Original PDF page ${c.page}: “${c.quote}” (page cited by reviewer)`
  : c.source === 'signed-pdf-text' ? `${c.imported ? 'Imported' : 'Signed'} PDF page ${c.page}: “${c.quote}” (found in the PDF text)`
  : c.source === 'signed-pdf-page' ? `Signed PDF page ${c.page}: “${c.quote}”${unread(c)}` : `Executed text: “${c.quote}”${c.page ? ` (page ${c.page})` : ''}${unread(c)}`)
function termCitation(c: any) {
  if (c.kit === 'repository-zip') return `CSV proposal from ${c.manifest} for ${c.path}`
  if (c.source === 'repository-zip-original' || c.importedSource?.kit === 'repository-zip') return `Original document${c.page ? `, page ${c.page}` : ''}: “${c.quote}”${c.checkedText === false ? ' (visually checked by reviewer)' : ''}`
  return cite(c)
}

function TermActions({ a, term, terms, locket, needsDocument }: { a: Row; term: Row; terms: Row[]; locket: Locket; needsDocument: boolean }) {
  const { run, busy } = locket
  const { kit } = parse(term.citation)
  const cited = ['ironclad-records', 'icertis', 'agiloft', 'spotdraft-report', 'repository-zip'].includes(kit)
  const pageOptional = ['spotdraft-report', 'repository-zip'].includes(kit)
  const currency = kit === 'spotdraft-report' && term.key === 'import:value' ? terms.find(t => t.key === 'import:currency' && t.status === 'proposed')?.value : null
  return <span className="lk-row-actions">
    {!needsDocument && (cited ? <details>
      <summary>Confirm with citation</summary>
      <Form busy={busy} submit="Confirm imported term" onSubmit={async data => {
        const page = value(data, 'page')
        const command = term.key.startsWith('import:') || term.key.startsWith('custom:') && kit !== 'ironclad-records' ? 'import.value.confirm' : 'term.decide'
        await run(command, {
          agreementId: a.id, termId: term.id, decision: 'confirm',
          citation: { quote: value(data, 'quote'), page: page ? Number(page) : undefined },
          usdRate: value(data, 'usdRate') || undefined,
        })
      }}>
        <Field label="Words from the original document"><textarea name="quote" required rows={2} /></Field>
        <Field label="Original document page" hint={pageOptional ? 'Required when citing a PDF page without readable text.' : undefined}>
          <input name="page" type="number" min={1} required={!pageOptional} />
        </Field>
        {currency && currency !== 'USD' && <Field label={`USD per 1 ${currency}`}><input name="usdRate" inputMode="decimal" required /></Field>}
      </Form>
    </details> : <button type="button" className="lk-small lk-primary" disabled={busy}
      onClick={() => void run('term.decide', { agreementId: a.id, termId: term.id, decision: 'confirm' })}>Confirm</button>)}
    <button type="button" className="lk-small" disabled={busy}
      onClick={() => void run('term.decide', { agreementId: a.id, termId: term.id, decision: 'reject', reason: window.prompt('Why reject this value?') ?? undefined })}>Reject</button>
  </span>
}

function Evidence({ state, agreementId, citation }: { state: LocketState; agreementId: string; citation: any }) {
 const version = state.versions.find(v => v.id === citation.versionId && v.agreement_id === agreementId)
 if (citation.source !== 'pdf-text-rendition' || !version) return termCitation(citation)
 return <a href={`#agreement/${agreementId}/versions/${version.number}/${citation.start}/${citation.end}/${citation.renditionId}${citation.readingRevision ? `/${citation.readingRevision}` : ''}`}>
  PDF page {citation.page}: “{citation.quote}”
 </a>
}

export function Terms({ state, a, locket, reviewId }: { state: LocketState; a: Row; locket: Locket; reviewId: string }) {
  const { run, busy, setNotice } = locket
  const effective = ['executed', 'imported'].includes(a.status)
  const terms = state.terms.filter(t => t.agreement_id === a.id)
  const spotDraftReport = a.status === 'imported' && state.versions.find(v => v.agreement_id === a.id && v.number === 1 && parse(v.fields)?.spotdraft)
  const spotDraftOriginal = state.artifacts.find(f => f.agreement_id === a.id && f.version_id === a.current_version_id && f.source_system === 'spotdraft-report' && f.role === 'original')
  const spotDraftNeedsDocument = Boolean(spotDraftReport && !spotDraftOriginal)
  const obligations = state.obligations.filter(o => o.agreement_id === a.id)
  const renewal = renewalOf(state, a.id)
  const confirmer = can(state, 'owner', 'counsel', 'approver')
  const canPropose = can(state, 'owner', 'counsel', 'approver', 'requester')
  const people = state.operators.filter(o => o.status === 'active' && o.role !== 'agent')
  const current = currentVersion(state, a)
  const metadataOnly = a.status === 'imported' && current?.fields
    && parse(current.fields)?.enterpriseImport?.source === 'search-export'
    && !state.artifacts.some(f => f.version_id === current.id && ['original', 'signed'].includes(f.role))
  const hasEvidence = !metadataOnly && (a.status !== 'imported' || !!a.current_version_id)
  useEffect(() => {
    if (!reviewId) return
    const record = document.getElementById(`claim-${reviewId}`)
    record?.focus({ preventScroll: true })
    record?.scrollIntoView({ block: 'start' })
  }, [reviewId])
  if (!effective) return <Empty>Terms and obligations are confirmed against the executed agreement. This one is not executed yet.</Empty>
  return (
    <div className="lk-tab-page">
      <FamilyBlock state={state} a={a} />
      {['supplier','customer'].includes(a.type)&&<AccountingAllocation key={a.id} state={state} a={a} locket={locket}/>}
      {['supplier','customer'].includes(a.type)&&<AccountingSchedules state={state} a={a} locket={locket}/>}
      <RenewalHistory state={state} a={a} locket={locket} />
      {a.type==='supplier'&&<InvoiceReconciliation state={state} a={a} locket={locket} />}
      {a.type==='supplier'&&<ServiceLevels state={state} a={a} locket={locket} />}
      {a.type==='supplier'&&<ServicePerformance state={state} agreement={a} locket={locket} />}
      <section className="lk-panel">
        <div className="lk-panel-head"><h2>Terms</h2>{renewal && renewal.deadline_at > 0 && <span className="lk-muted">Notice deadline <span className="lk-nowrap">{deadline(renewal.deadline_at, renewal.timezone)}</span></span>}</div>
        {!hasEvidence && !metadataOnly && <p><a href={`#agreement/${a.id}/versions`}>Attach the original document</a> before confirming terms.</p>}
        {metadataOnly && <p className="lk-muted">This Icertis CSV import has no original document. Its terms are proposals.</p>}
        {spotDraftNeedsDocument && <p className="lk-muted">SpotDraft report terms need the original agreement on file before confirmation.</p>}
        {spotDraftNeedsDocument && spotDraftReport && a.current_version_id === spotDraftReport.id && can(state, 'owner') && (
          <Form busy={busy} submit="Attach original agreement" onSubmit={async (data, form) => {
            const file = data.get('file') as File | null
            if (!file?.size) return locket.setError('Choose the original agreement downloaded from SpotDraft.')
            if (await run('import.spotdraft.document', { agreementId: a.id, version: a.version, executed: data.get('executed') === 'on', file: await fileToPayload(file) })) form.reset()
          }}>
            <Field label="Original SpotDraft agreement (PDF or DOCX)"><input name="file" type="file" accept=".pdf,.docx" required /></Field>
            <label className="lk-check"><input name="executed" type="checkbox" required />I reviewed this file as the executed agreement</label>
          </Form>
        )}
        {spotDraftOriginal && <p><a href={`/api/locket/files/${spotDraftOriginal.id}`} download>Download original SpotDraft agreement</a></p>}
        <table className="lk-table">
          <thead><tr><th>Term</th><th>Value</th><th>Evidence</th><th>Status</th><th><span className="lk-visually-hidden">Actions</span></th></tr></thead>
          <tbody>
            {[...keys, 'import:value', 'import:currency', ...state.customFields.map(f => `custom:${f.id}`)].flatMap(k => terms.filter(t => t.key === k).sort((x, y) => y.created_at - x.created_at)).map(t => (
              <tr key={t.id} className={['superseded', 'rejected'].includes(t.status) ? 'lk-faded' : undefined}>
                <td data-label="Term">{metadataTermLabel(state, t.key)}</td>
                <td data-label="Value">{metadataTermValue(state, t.key, t.value)}</td>
                <td data-label="Evidence" className="lk-evidence"><Evidence state={state} agreementId={a.id} citation={parse(t.citation)} /><small>{t.confirmed_by ? <>{t.status === 'rejected' ? 'Rejected' : 'Confirmed'} by {personName(state, t.confirmed_by)} <When at={t.confirmed_at} /></> : `Proposed by ${personName(state, t.proposed_by)}`}</small></td>
                <td data-label="Status"><Badge value={t.status} />{t.proposal_id && <small>agent proposal</small>}</td>
                <td>{t.status === 'proposed' && t.key !== 'import:currency' && confirmer && <TermActions a={a} term={t} terms={terms} locket={locket} needsDocument={!hasEvidence || spotDraftNeedsDocument} />}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {terms.length === 0 && <Empty>No terms yet. Propose them with the clause they come from.</Empty>}
        {hasEvidence && !spotDraftNeedsDocument && canPropose && (
          <div className="lk-row-actions">
            <button type="button" className="lk-small" disabled={busy} onClick={async () => {
              const result = await run('term.suggest-renewal', { agreementId: a.id, version: a.version })
              if (!result) return
              if (result.status === 'no_signed_pdf') locket.setNotice('This agreement needs a single recorded signed PDF to suggest terms.')
              else if (result.status === 'unreadable') locket.setNotice('The signed PDF does not have readable text on every page. You can propose terms manually.')
              else if (!result.count) locket.setNotice('No new explicit renewal terms found. Review the signed PDF to add any missing values.')
              else locket.setNotice(`${result.count} renewal term ${result.count === 1 ? 'suggestion is' : 'suggestions are'} ready for review.`)
            }}>Suggest renewal terms from signed PDF</button>
          </div>
        )}
        {hasEvidence && !spotDraftNeedsDocument && canPropose && (
          <details className="lk-disclosure">
            <summary>Propose or correct a term</summary>
            <Form busy={busy} submit="Propose term" onSubmit={async (data, form) => {
              const page = value(data, 'page')
              if (await run('term.propose', { agreementId: a.id, key: value(data, 'key'), value: value(data, 'value'), reason: value(data, 'reason') || undefined, citation: { quote: value(data, 'quote'), page: page ? Number(page) : undefined } })) form.reset()
            }}>
              <Field label="Term"><select name="key">{keys.map(k => <option key={k} value={k}>{termLabel[k] ?? k.replaceAll('_',' ')}</option>)}</select></Field>
              <Field label="Value" hint="Dates as YYYY-MM-DD; renewal type: fixed, auto_renew, evergreen or optional; auto renew: yes or no; days, months and renewals allowed: whole numbers. Blank renewals allowed means unlimited."><input name="value" list="lk-governing-law" /></Field>
              <datalist id="lk-governing-law">{usJurisdictions.map(j => <option key={j} value={j} />)}</datalist>
              <Field label="Words from the signed clause"><textarea name="quote" rows={2} required /></Field>
              <Field label="PDF page (required when the text is unavailable)"><input name="page" inputMode="numeric" /></Field>
              <Field label="Why (for corrections)"><input name="reason" /></Field>
            </Form>
          </details>
        )}
      </section>
      <section className="lk-panel">
        <div className="lk-panel-head"><h2>Obligations</h2><a href="#obligations">My obligations</a></div>
        {hasEvidence && !spotDraftNeedsDocument && canPropose && !state.fieldAccess.documentsWithheld && (
          <button type="button" className="lk-small" disabled={busy} onClick={async () => {
            const result = await run('obligation.extract', { agreementId: a.id, version: a.version })
            if (!result) return
            const count = result.ids.length
            setNotice(count ? `Proposed ${count} ${count === 1 ? 'obligation' : 'obligations'}. Review the signed passages and assign owners to confirm.`
              : result.alreadyProposed ? 'The matching obligations have already been reviewed or proposed.'
              : 'No matching obligations with explicit due dates were found. You can add an obligation manually.')
          }}>Extract obligations from signed PDF</button>
        )}
        {obligations.length === 0 ? <Empty>No obligations recorded.</Empty> : (
          <ul className="lk-obligations">{obligations.map(o => {
            const source = parse(o.citation)
            const extracted = !!source.extractionKind
            const decision = { agreementId: a.id, version: a.version, obligationId: o.id }
            return (
              <li key={o.id} data-obligation-id={o.id}>
                <div className="lk-finding-head"><strong>{o.description}</strong><Badge value={o.lifecycle_status ?? o.status} /></div>
                <dl className="lk-obligation-facts">
                  <div><dt>Owner</dt><dd>{o.owner_id ? <Person name={personName(state, o.owner_id)} /> : 'Unassigned'}</dd></div>
                  <div><dt>Due</dt><dd>{day(o.due_date)}</dd></div>
                  <div><dt>Next due</dt><dd>{day(o.next_due_date)}</dd></div>
                  <div><dt>Repeats</dt><dd>{o.recurrence === 'none' ? 'Once' : words(o.recurrence)}</dd></div>
                  <div><dt>Risk</dt><dd><RiskLabel state={state} o={o} /></dd></div>
                  <div><dt>Evidence</dt><dd>{evidenceLabel[o.evidence] ?? 'None required'}</dd></div>
                </dl>
                {o.status === 'done' && <ObligationEvidence state={state} o={o} />}
                {o.waiver_reason && <p>Waiver reason: {o.waiver_reason}</p>}
                <small>{extracted
                  ? <a href={`/api/locket/files/${source.artifactId}`}>{source.imported ? 'Imported signed PDF' : 'Signed PDF'}, page {source.page}</a>
                  : <Evidence state={state} agreementId={a.id} citation={source} />}</small>
                {o.status === 'confirmed' && o.due_date && <DeadlineReminderLog state={state} subjectId={o.id} />}
                {o.status === 'proposed' && confirmer && (
                  <div className="lk-row-actions">
                    {extracted
                      ? <Form busy={busy} submit="Confirm" onSubmit={async data => {
                        await run('obligation.update', { ...decision, action: 'confirm', ownerId: value(data, 'ownerId') })
                      }}><Field label="Obligation owner"><select name="ownerId" defaultValue="" required>
                        <option value="" disabled>Choose an owner</option>
                        {people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select></Field></Form>
                      : <button type="button" className="lk-small lk-primary" disabled={busy} onClick={() => void run('obligation.update', { ...decision, action: 'confirm' })}>Confirm</button>}
                    <button type="button" className="lk-small" disabled={busy} onClick={() => void run('obligation.update', { ...decision, action: 'reject' })}>Reject</button>
                  </div>
                )}
                {['confirmed','done'].includes(o.status)&&<ObligationRemediation obligationId={o.id} ownerId={o.owner_id} actorId={state.actor.id} workspace={state.remediation} run={run} busy={busy} canConfigure={o.status==='confirmed'&&confirmer} canPrepare={o.status==='confirmed'&&can(state,'owner','counsel','approver','requester','agent')}/>}
                {o.status === 'confirmed' && can(state, 'owner') && <details className="lk-disclosure"><summary>Waive this occurrence</summary><Form busy={busy} submit="Record waiver" onSubmit={data => run('obligation.update', { agreementId: a.id, version: a.version, obligationId: o.id, action: 'waive', reason: value(data, 'reason') })}><Field label="Waiver reason"><input name="reason" required /></Field></Form></details>}
                {o.status === 'confirmed' && !state.remediation.requirements.some(r=>r.obligation_id===o.id) && (o.owner_id === state.actor.id || confirmer) && <MarkDone a={a} o={o} locket={locket} />}
              </li>
            )
          })}</ul>
        )}
        {hasEvidence && !spotDraftNeedsDocument && canPropose && (
          <details className="lk-disclosure">
            <summary>Add an obligation</summary>
            <Form busy={busy} submit="Propose obligation" onSubmit={async (data, form) => {
              const page = value(data, 'page')
              if (await run('obligation.add', { agreementId: a.id, version: a.version, description: value(data, 'description'), ownerId: value(data, 'ownerId'), dueDate: value(data, 'dueDate') || undefined, evidence: value(data, 'evidence'), risk: value(data, 'risk'), recurrence: value(data, 'recurrence'), citation: { quote: value(data, 'quote'), page: page ? Number(page) : undefined } })) form.reset()
            }}>
              <Field label="What must be done"><input name="description" required /></Field>
              <Field label="Responsible person"><select name="ownerId">{people.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
              <Field label="Due"><input type="date" name="dueDate" /></Field>
              <Field label="Repeats"><select name="recurrence"><option value="none">Once</option><option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="annually">Annually</option></select></Field>
              <Field label="Evidence needed to mark it done"><select name="evidence"><option value="none">None</option><option value="file">A file, such as a certificate of insurance</option><option value="link">A link</option><option value="note">A note</option></select></Field>
              <Field label="Risk rating" hint="Raised one level while the obligation is overdue."><select name="risk" defaultValue="medium"><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select></Field>
              <Field label="Words from the signed clause"><textarea name="quote" rows={2} required /></Field>
              <Field label="PDF page (required when the text is unavailable)"><input name="page" inputMode="numeric" /></Field>
            </Form>
          </details>
        )}
      </section>
    </div>
  )
}

const evidenceLabel: Record<string, string> = { none: 'None required', file: 'A file is required', link: 'A link is required', note: 'A note is required' }

/** OBL-002: marking done carries the evidence the obligation requires (and any other given). */
function MarkDone({ a, o, locket }: { a: Row; o: Row; locket: Locket }) {
  return (
    <Form busy={locket.busy} submit="Mark done" onSubmit={async data => {
      const file = data.get('file') as File | null
      await locket.run('obligation.update', { agreementId: a.id, version: a.version, obligationId: o.id, action: 'done', ...(file?.size ? { file: await fileToPayload(file) } : {}), link: value(data, 'link') || undefined, note: value(data, 'note') || undefined })
    }}>
      {o.evidence === 'file' && <Field label="Evidence file"><input type="file" name="file" /></Field>}
      {o.evidence === 'link' && <Field label="Evidence link"><input name="link" type="url" placeholder="https://" /></Field>}
      {o.evidence === 'note' && <Field label="Evidence note"><textarea name="note" rows={2} /></Field>}
    </Form>
  )
}
function ObligationEvidence({ state, o }: { state: LocketState; o: Row }) {
  const f = state.artifacts.find(x => x.id === o.evidence_artifact_id)
  if (!f && !o.evidence_link && !o.evidence_note) return null
  return <p className="lk-muted">Evidence: {f && <a href={`/api/locket/files/${f.id}`} download>{f.filename}</a>}{o.evidence_link && <a href={o.evidence_link} rel="noreferrer noopener" target="_blank">{o.evidence_link}</a>}{o.evidence_note && <span>{o.evidence_note}</span>}</p>
}
