import { dateCorrections, deadlineDistance, PersonalDeadlineCalendar, RenewalCalendars, RenewalHistory } from './renewal-history'
import { FamilyBlock } from './family-analysis'
import { RenewalBrief } from './renewal-brief'
import { NoticeAgentSource } from './notice-agent'
import { BulkReminders } from './bulk-reminders'
import { NoticeDelivery } from './notice-delivery'
import { DeadlineReminderLog, DeadlineReminderSettings } from './deadline-reminders'
// Renewals on a calendar: a band of the coming months with each notice
// deadline pinned on it, then the renewals in date order; the chosen one opens
// in place with its two steps, the decision and the notice.
import { useState } from 'react'
import { type LocketState, type Row } from './api'
import type { Locket } from './app'
import { Badge, Empty, Field, Form, value, When } from './controls'
import { addMonths, localDate, type Lifecycle } from '../locket/lifecycle'
import { can, clock, day, deadline, partyName, personName, plural } from './format'

const capital = (word: string) => word[0].toUpperCase() + word.slice(1)

export function Renewals({ state, locket, selectedAgreementId }: { state: LocketState; locket: Locket; selectedAgreementId?: string }) {
  // The saved view and portfolio evaluate the current term at the read time.
  // The stored renewal can still describe yesterday's term until reconciliation.
  const records = new Map(state.renewals.map(r => [r.agreement_id, r]))
  const corrections = dateCorrections(state.terms)
  const renewals = state.agreements.flatMap(a => {
    const r = records.get(a.id), term = state.portfolio.lifecycle[a.id]
    return r && term?.deadline ? [{ a, r, term, due: term.deadline }] : []
  }).sort((x, y) => x.due.at - y.due.at || x.a.id.localeCompare(y.a.id, 'en-US'))
  const [chosen, setSelected] = useState(selectedAgreementId ?? renewals[0]?.a.id)
  const selected = renewals.find(({ a }) => a.id === chosen)?.a.id ?? renewals[0]?.a.id
  return (
    <div className="lk-renewals">
      <div className="lk-titlebar"><div><h1>Renewals</h1><a href="#obligations">My obligations</a><p className="lk-muted">Notice deadlines from confirmed terms, decisions, and notices approved and sent. A prepared or approved notice is not a sent notice.</p></div></div>
      <DeadlineReminderSettings state={state} locket={locket} />
      <BulkReminders state={state} locket={locket} />
      {state.actor.role !== 'agent' && <PersonalDeadlineCalendar state={state} locket={locket} />}
      <RenewalCalendars state={state} locket={locket} />
      {state.agreements.filter(a=>state.portfolio.lifecycle[a.id]?.renewalType==='evergreen').map(a=><RenewalHistory key={a.id} state={state} a={a} locket={locket}/>)}
      {renewals.length === 0 ? <section className="lk-panel"><Empty>{state.renewals.length ? 'No current notice deadlines.' : 'No renewals yet. Confirm an end date and notice period on an executed agreement.'}</Empty></section> : (
        <>
          <Band now={state.now} renewals={renewals} selected={selected} />
          <ol className="lk-renewal-list">
            {renewals.map(({ a, r, term, due }) => {
              const { days } = due, open = a.id === selected
              const changes = corrections.get(a.id)
              const decision = r.decision ? <Badge value="approved" label={capital(r.decision)} /> : days <= 30 ? <Badge value="undetermined" label="Decide soon" /> : <Badge value="draft" label="Open" />
              return (
                <li key={a.id} className={`lk-renewal${open ? ' lk-open' : ''}`}>
                  <div className="lk-renewal-row">
                    <time className="lk-deadline" dateTime={new Date(due.at).toISOString()}>{day(due.date)}<small>{deadlineDistance(days)} · by {clock(due.at, a.timezone)}</small></time>
                    <span className="lk-renewal-title">
                      <button type="button" className="lk-linklike" aria-expanded={open} aria-describedby={`renewal-${a.id}`} onClick={() => setSelected(a.id)}>{a.title}</button>
                      <small id={`renewal-${a.id}`}>{a.reference} · {partyName(state, a.party_id)} · term ends {day(term.end)}{term.renewalType === 'auto_renew' ? ', auto-renews' : ''} · {r.notice_days === 1 ? "1 day's" : `${r.notice_days} days'`} notice
                        {!open && changes && <> · <strong>{changes.length === 1 ? `${changes[0].label} changed` : 'Date corrections recorded'}</strong> · Open for details</>}
                      </small>
                    </span>
                    {decision}
                  </div>
                  {open && <FamilyBlock state={state} a={a} />}
                  {open && <Steps state={state} r={r} a={a} locket={locket} />}
                </li>
              )
            })}
          </ol>
        </>
      )}
    </div>
  )
}

type DatedRenewal = { a: Row; r: Row; due: NonNullable<Lifecycle['deadline']> }

/** An instant determines queue order, but the agreement's calendar date determines its month. */
function Band({ now, renewals, selected }: { now: number; renewals: DatedRenewal[]; selected: string }) {
  const zones = new Set(renewals.map(({ a }) => a.timezone))
  const first = [...zones].map(zone => localDate(now, zone)).sort()[0].slice(0, 7)
  const byMonth = new Map<string, DatedRenewal[]>()
  for (const entry of renewals) {
    const month = entry.due.date.slice(0, 7)
    if (!byMonth.has(month)) byMonth.set(month, [])
    byMonth.get(month)!.push(entry)
  }
  const last = [...byMonth.keys()].sort().at(-1)!
  const months: string[] = []
  for (let i = 0; i < 12; i++) {
    const month = addMonths(first + '-01', i).slice(0, 7)
    if (i >= 4 && month > last) break
    months.push(month)
  }
  const earlier = renewals.filter(({ due }) => due.date.slice(0, 7) < first).length
  const later = renewals.filter(({ due }) => due.date.slice(0, 7) > months.at(-1)!).length
  const next = renewals.find(({ r }) => !r.decision)
  const heading = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', timeZone: 'UTC' })
  const monthDay = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  return (
    <section className="lk-band" aria-label="Notice deadlines by month">
      {next && <p><strong>{next.due.at < now ? 'Oldest overdue deadline' : 'Next open deadline'} · {next.a.reference}</strong> · {next.a.title} · {deadline(next.due.at, next.a.timezone)}</p>}
      <p className="lk-muted">{plural(renewals.length, 'deadline')} total · Dates, including “today”, use each agreement’s time zone
        {earlier > 0 && <> · {earlier} before this range</>}{later > 0 && <> · {later} after this range</>}
      </p>
      <ol className="lk-band-months">
        {months.map(month => {
          const entries = byMonth.get(month) ?? []
          return <li key={month}>
            <strong><time dateTime={month}>{heading.format(new Date(month + '-01T00:00:00Z'))}</time></strong> · {plural(entries.length, 'deadline')}
            <div className="lk-band-dates">
              {entries.map(({ a, r, due }) => {
                const label = `${a.reference} · ${a.title} · ${deadline(due.at, a.timezone)}`
                return <time key={a.id} dateTime={due.date} title={label} aria-label={label}
                  className={`lk-pin${a.id === selected ? ' lk-pin-active' : ''}${r.decision ? ' lk-pin-decided' : ''}`}>
                  {monthDay.format(Date.parse(due.date))} · {a.reference}
                  {due.days === 0 && <small>Today · {clock(due.at, a.timezone)}</small>}
                </time>
              })}
            </div>
          </li>
        })}
      </ol>
    </section>
  )
}

function Steps({ state, r, a, locket }: { state: LocketState; r: Row; a: Row; locket: Locket }) {
  const { run, busy } = locket
  const notices = state.notices.filter(n => n.renewal_id === r.id).sort((x, y) => y.created_at - x.created_at)
  return (
    <div className="lk-steps">
      <RenewalHistory state={state} a={a} locket={locket}/>
      <RenewalBrief state={state} a={a} locket={locket}/>
      <section className="lk-card lk-step">
        <h3>1. Decision</h3>
        {r.decision ? <p className="lk-decided"><Badge value="approved" label={capital(r.decision)} /> <span className="lk-muted">by {personName(state, r.decided_by)} <When at={r.decided_at} />{r.decision_reason ? ` — ${r.decision_reason}` : ''}</span></p> : can(state, 'owner', 'approver') ? (
          <Form busy={busy} submit="Record decision" onSubmit={data => void run('renewal.decide', { renewalId: r.id, decision: value(data, 'decision'), reason: value(data, 'reason') || undefined })}>
            <div className="lk-segmented">{['renew', 'renegotiate', 'terminate'].map(d => <label key={d}><input type="radio" name="decision" value={d} defaultChecked={d === 'renew'} /> {capital(d)}</label>)}</div>
            <Field label="Internal note"><input name="reason" /></Field>
          </Form>
        ) : <p className="lk-muted">Waiting for the owner or an approver to decide.</p>}
        <a className="lk-text-link" href={`#agreement/${a.id}/terms`}>Open the agreement's terms</a>
      </section>
      <section className="lk-card lk-step" aria-label="Deadline reminders sent">
        <h3>Reminders</h3>
        <DeadlineReminderLog state={state} subjectId={r.id} />
      </section>
      <section className="lk-card lk-step">
        <h3>2. Notice</h3>
        {notices.length === 0 && <p className="lk-muted">No notice drafted.</p>}
        {notices.map(n => <NoticeDelivery key={n.id} state={state} notice={n} renewal={r} locket={locket} />)}
        <NoticeAgentSource state={state} renewal={r} agreement={a} locket={locket} />
        {r.decision && can(state, 'owner', 'counsel', 'approver', 'requester') && (
          <details className="lk-disclosure">
            <summary>Draft a notice</summary>
            <Form busy={busy} submit="Save draft" onSubmit={async (data, form) => { if (await run('notice.prepare', { renewalId: r.id, recipient: value(data, 'recipient'), body: value(data, 'body') })) form.reset() }}>
              <Field label="Recipient"><input name="recipient" required /></Field>
              <Field label="Notice text"><textarea name="body" rows={5} required /></Field>
            </Form>
          </details>
        )}
      </section>
    </div>
  )
}
