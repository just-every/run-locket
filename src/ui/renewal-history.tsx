import { useState } from 'react'
import { fetchJson, type LocketState, type Row } from './api'
import type { Locket } from './app'
import { Badge, Field, Form, value, When } from './controls'
import { addDays } from '../locket/dates'
import { can, day, deadline, personName, plural, termLabel, termValue } from './format'
export interface RenewalLifecycleWorkspace {
 renewalHistory:Row[];renewalGenerations:Row[];renewalSettings:Row[];renewalTerminations:Row[]
 calendarConnections:Row[];calendarEvents:Row[]
 personalCalendarEnabled:boolean
}
export function deadlineDistance(days: number) {
  if (days < 0) return `${plural(-days, 'day')} overdue`
  return days === 0 ? 'Due today' : `${plural(days, 'day')} left`
}

const dateInputs = ['effective_date', 'end_date', 'initial_term_months', 'renewal_term_months', 'notice_days']

// Pair confirmed corrections by their source IDs, never by title, date or
// position in the history. A proposal can carry a reason before confirmation.
export function dateCorrections(terms: Row[]) {
  const earlier = new Map(terms.filter(t => t.status === 'superseded').map(t => [t.id, t]))
  const changes = new Map<string, { term: Row; previous: Row; label: string }[]>()
  for (const term of terms) {
    if (term.status !== 'confirmed' || !dateInputs.includes(term.key)) continue
    const previous = earlier.get(term.supersedes_id)
    if (!previous || previous.agreement_id !== term.agreement_id || previous.key !== term.key || previous.value === term.value) continue
    const list = changes.get(term.agreement_id) ?? []
    list.push({ term, previous, label: termLabel[term.key] })
    changes.set(term.agreement_id, list)
  }
  return changes
}

// For a fixed term there is no committed roll-forward row. The snapshot
// retains the inputs, but not the business-day setting in effect at the time.
function EarlierDate({ sources }: { sources: Row[] }) {
  const values = new Map(sources.map(t => [t.key, t.value]))
  const type = values.get('renewal_type') ?? (values.get('auto_renew') === 'yes' ? 'auto_renew' : 'fixed')
  const end = values.get('end_date'), days = values.get('notice_days')
  if (type !== 'fixed' || !end || days == null) return null
  const date = addDays(end, -Number(days))
  return <p>Earlier calculation · <time dateTime={date}>{day(date)}</time> before any business-day adjustment ({day(end)} minus {plural(Number(days), 'day')}).</p>
}

export function RenewalHistory({state,a,locket}:{state:LocketState;a:Row;locket:Locket}) {
 const s=state as LocketState&RenewalLifecycleWorkspace,current=state.portfolio.lifecycle[a.id]
 if(!current)return null
 const generations=s.renewalGenerations.filter(g=>g.agreement_id===a.id)
   .sort((x,y)=>Number(!!x.superseded_at)-Number(!!y.superseded_at)||y.created_at-x.created_at)
   .map(g=>({id:g.id,created_at:g.created_at,superseded_at:g.superseded_at,sources:JSON.parse(g.sources) as Row[]}))
 const r=state.renewals.find(r=>r.agreement_id===a.id)
 const repeats=current.renewalType==='auto_renew'||current.renewalType==='optional'
 const changes=dateCorrections(state.terms.filter(t=>t.agreement_id===a.id)).get(a.id)
 return <section className="lk-panel" aria-label="Current term and renewal history">
  <h2>Current term and renewal history</h2>
  <p><Badge value={current.status}/>{' '}{a.reference} · {current.renewalType.replaceAll('_',' ')} · term {current.term}{repeats && (current.remaining!==null?` · ${plural(current.remaining,'renewal')} remaining`:' · unlimited renewals')}</p>
  <p>{day(current.start)} – {current.end?day(current.end):'Continues until notice'}{current.deadline&&<> · notice by <time dateTime={new Date(current.deadline.at).toISOString()}>{deadline(current.deadline.at,a.timezone)}</time> ({deadlineDistance(current.deadline.days)})</>}</p>
  {changes?.map(({term,previous,label})=><p key={term.id} className="lk-date-correction">
    <strong>{label} changed</strong> from {termValue(term.key, previous.value)} to {termValue(term.key, term.value)}.
    <small>{term.reason ? `Recorded reason · ${term.reason}` : 'No correction reason recorded.'}</small>
  </p>)}
  {current.terminationUnsent&&<p role="alert">Termination decided, notice not recorded by the deadline. Owner or counsel must record the notice with evidence or confirm that the agreement renewed.</p>}
  {current.review&&<p>Anniversary review: {day(current.review.date)}. Review opens {deadline(current.review.dueAt,a.timezone)}.</p>}
  {can(state,'owner')&&current.renewalType==='evergreen'&&<Form busy={locket.busy} submit="Save anniversary review" onSubmit={data=>void locket.run('renewal.review.configure',{agreementId:a.id,version:a.version,leadDays:Number(value(data,'leadDays'))})}><Field label="Days before each anniversary"><input name="leadDays" type="number" min="0" max="365" defaultValue={r?.evergreen_lead_days??30} required/></Field></Form>}
  {generations.map(g=><details key={g.id} open={!g.superseded_at} className="lk-disclosure"><summary>{g.superseded_at?'Superseded derivation':'Current derivation'} · <When at={g.created_at}/></summary>
   {g.superseded_at && <EarlierDate sources={g.sources} />}
   <p>Confirmed source terms: {g.sources.map(t=>`${t.key.replaceAll('_',' ')}: ${t.value===''?'unlimited':t.value}`).join('; ')}</p>
   <ol>{s.renewalHistory.filter(h=>h.generation_id===g.id).sort((x,y)=>x.term_number-y.term_number).map(h=><li key={h.id}>Term {h.term_number}: {day(h.start_date)} – {day(h.end_date)}; {h.deadline_at?<>notice deadline {deadline(h.deadline_at,a.timezone)}; </>:null}renewal committed with {h.decision??'no decision'}{h.decided_by?` by ${personName(state,h.decided_by)}`:''}. {h.derived_at_import?'Derived at import. ':''}Derived <When at={h.derived_at}/>.</li>)}</ol>
  </details>)}
  {s.renewalTerminations.filter(t=>t.agreement_id===a.id).map(t=><p key={t.id}>{t.resolution.replaceAll('_',' ')}{t.effective_date?` effective ${day(t.effective_date)}`:''} recorded by {personName(state,t.recorded_by)}: {t.reason}</p>)}
  {can(state,'owner','counsel','approver')&&r&&<details className="lk-disclosure"><summary>Record an earlier termination permitted by a clause</summary><Form busy={locket.busy} submit="Record cited termination" onSubmit={data=>void locket.run('renewal.terminate',{agreementId:a.id,version:a.version,effectiveDate:value(data,'effectiveDate'),reason:value(data,'reason'),citation:{quote:value(data,'quote'),...(value(data,'page')?{page:Number(value(data,'page'))}:{})}})}><Field label="Termination effective date"><input name="effectiveDate" type="date" required/></Field><Field label="Clause permitting this termination"><textarea name="quote" required/></Field><Field label="Signed PDF page"><input name="page" type="number" min="1"/></Field><Field label="Reason"><input name="reason" required/></Field></Form></details>}
  {current.terminationUnsent&&can(state,'owner','counsel')&&<Form busy={locket.busy} submit="Resolve termination" onSubmit={data=>void locket.run('renewal.termination.resolve',{agreementId:a.id,version:a.version,resolution:value(data,'resolution'),reason:value(data,'reason'),noticeId:value(data,'noticeId')||undefined})}><Field label="Resolution"><select name="resolution"><option value="renewed">Confirm agreement renewed</option><option value="notice_recorded">Notice recorded with evidence</option></select></Field><Field label="Sent notice with evidence"><select name="noticeId"><option value="">Select for notice resolution</option>{state.notices.filter(n=>n.agreement_id===a.id&&n.status==='sent'&&n.evidence_artifact_id).map(n=><option key={n.id} value={n.id}>{n.recipient} · {day(new Date(n.sent_at).toISOString().slice(0,10))}</option>)}</select></Field><Field label="Reason"><textarea name="reason" required/></Field></Form>}
 </section>
}
export function PersonalDeadlineCalendar({state,locket}:{state:LocketState;locket:Locket}) {
 const [link,setLink]=useState('')
 const [loading,setLoading]=useState(false)
 const showLink=async()=>{
  setLoading(true)
  locket.setError('')
  try {
   setLink((await fetchJson<{url:string}>('/api/locket/calendar/subscription')).url)
  } catch (error) {
   locket.setError((error as Error).message)
  } finally {
   setLoading(false)
  }
 }
 const busy=locket.busy||loading
 return <details className="lk-disclosure"><summary>Personal deadline calendar</summary>
  <p>Subscribe to notice deadlines, agreement end dates and open obligation due dates for the agreements you can access. Events link back to Locket.</p>
  {state.fieldAccess.documentsWithheld&&<p>Your current field access prevents calendar subscription.</p>}
  {state.personalCalendarEnabled?<div className="lk-actions">
   {!state.fieldAccess.documentsWithheld&&<button type="button" className="lk-button" disabled={busy} onClick={()=>void showLink()}>Show subscription link</button>}
   <button type="button" className="lk-button" disabled={busy} onClick={async()=>{if(await locket.run('preferences.calendar.revoke',{}))setLink('')}}>Revoke subscription</button>
  </div>:!state.fieldAccess.documentsWithheld&&<button type="button" className="lk-button" disabled={busy} onClick={async()=>{if(await locket.run('preferences.calendar.enable',{}))await showLink()}}>Create subscription</button>}
  {state.personalCalendarEnabled&&!state.fieldAccess.documentsWithheld&&link&&<Field label="Private subscription link" hint="Copy this URL into your calendar’s subscription settings. Anyone with the link can fetch your feed until you revoke it.">
   <input type="text" readOnly value={link} onFocus={event=>event.currentTarget.select()}/>
  </Field>}
 </details>
}

export function RenewalCalendars({state,locket}:{state:LocketState;locket:Locket}) {
 const s=state as LocketState&RenewalLifecycleWorkspace
 return <details className="lk-disclosure"><summary>Connected deadline calendars</summary>
  <p>Calendar events contain deadline labels and a link to sign in. Synchronization uses your current agreement access.</p>
  {s.calendarConnections.map(c=><p key={c.id}>{c.provider}: {c.calendar_id} · {!c.configured?'Reconnect after archive restore':c.last_error?`Synchronization failed: ${c.last_error}`:`${s.calendarEvents.filter(e=>e.connection_id===c.id).length} provider-confirmed events`}</p>)}
  {can(state,'owner')&&<Form busy={locket.busy} submit="Approve calendar connection" onSubmit={async(data,form)=>{if(await locket.run('calendar.connect',{provider:value(data,'provider'),calendarId:value(data,'calendarId'),accessToken:value(data,'accessToken'),scope:'all_accessible',consent:data.get('consent')==='on'}))form.reset()}}><Field label="Provider"><select name="provider"><option value="google">Google Calendar</option><option value="outlook">Outlook</option></select></Field><Field label="Calendar ID"><input name="calendarId" required/></Field><Field label="Provider access token"><input name="accessToken" type="password" autoComplete="off" required/></Field><label><input type="checkbox" name="consent" required/> I approve this provider and calendar to receive deadlines for all agreements I can access.</label></Form>}
 </details>
}
