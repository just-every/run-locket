import type { RecordedSummary } from '../locket/agreement-summaries'
import type { LocketState, Row } from './api'
import type { Locket } from './app'
import { can, parse } from './format'

export function AgreementSummaries({ state, a, locket }: { state: LocketState; a: Row; locket: Locket }) {
 if (state.fieldAccess.documentsWithheld) return null
 const summaries = state.summaries.filter(s => s.agreement_id === a.id)
 const canSave = can(state, 'owner', 'counsel', 'approver', 'requester')
 return <section className="lk-panel" aria-label="Agreement summaries">
  <div className="lk-panel-head">
   <h2>Agreement summaries</h2>
   {canSave && <button type="button" className="lk-small lk-primary" disabled={locket.busy || !a.current_version_id}
    onClick={() => void locket.run('summary.save', { agreementId: a.id, version: a.version })}>Save summary from records</button>}
  </div>
  {!summaries.length && <p>{a.current_version_id ? 'No summary saved. Summaries from records use this agreement’s saved facts and citations.' : 'Add a document version to save a summary.'}</p>}
  {summaries.map(s => <article key={s.id} aria-label="Version-pinned summary" style={{ overflowWrap: 'anywhere' }}>
   <h3>Summary of v{s.version_number} · {s.stale ? 'Stale' : 'Current'}{s.source === 'recorded' ? ' · From records' : s.simulated ? ' · Provider simulation' : ''}</h3>
   {s.stale && <p>The agreement version or source records changed. Save a new summary for current information.</p>}
   {s.source === 'recorded' ? <RecordedLines summary={parse<RecordedSummary>(s.content)} /> :
    parse<any>(s.content).proposals.map((line: any) => <div key={line.key}>
     <p><strong>{line.key.replaceAll('_', ' ')} · {line.status}</strong>: {line.value}</p>
     <blockquote><a href={`#agreement/${a.id}/versions/${s.version_number}/${line.start}/${line.end}`}>{line.quote}</a></blockquote>
    </div>)}
  </article>)}
 </section>
}

function RecordedLines({ summary }: { summary: RecordedSummary }) {
 return <ul className="lk-list">{summary.lines.map(line => <li key={line.id}>
  <div>
   <p><strong>{line.label} · {line.status}</strong> <span>{line.value}</span></p>
   {line.citations.map((citation, i) => <p key={i}>
    <a href={citation.href}>{citation.quote ?? citation.label}</a>
    {citation.quote && <small> · {citation.label}</small>}
   </p>)}
  </div>
 </li>)}</ul>
}
