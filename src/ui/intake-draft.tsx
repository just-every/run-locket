import type { DraftField, DraftReview, DraftSuggestion } from '../locket/intake-draft'
import type { LocketState } from './api'
import { parse, personName, when } from './format'

export const draftLabels: Record<DraftField, string> = {
  counterparty: 'Counterparty',
  entity: 'Our contracting entity',
  term: 'Term',
  governingLaw: 'Governing law',
}
export const draftFields = Object.keys(draftLabels) as DraftField[]

export function DraftPassage({ suggestion }: { suggestion: DraftSuggestion }) {
  return <small className="lk-draft-passage lk-muted">{suggestion.page ? `Page ${suggestion.page}` : `Line ${suggestion.line} of document text`} · “{suggestion.quote}”</small>
}

export function DraftConfirmation({ state, agreementId }: { state: LocketState; agreementId: string }) {
  const first = state.versions.find(v => v.agreement_id === agreementId && v.number === 1)
  const review = first && parse<{ intakeReview?: DraftReview }>(first.fields ?? '{}').intakeReview
  if (!review) return null
  return (
    <section className="lk-panel" aria-label="Intake draft confirmation">
      <div className="lk-panel-head"><h2>Intake draft confirmation</h2></div>
      <p>Confirmed by {personName(state, review.confirmedBy)} · {when(review.confirmedAt)}</p>
      <ul className="lk-checklist">
        {draftFields.map(key => {
          const suggestion = review.suggestions[key]
          const confirmed = review.confirmed[key]
          if (!confirmed && !suggestion) return null
          return <li key={key}><span><strong>{draftLabels[key]}</strong> · {confirmed ?? 'Cleared'}
            {suggestion && confirmed !== suggestion.value && <small className="lk-draft-passage">Suggested {suggestion.value}</small>}
            {suggestion && <DraftPassage suggestion={suggestion} />}
          </span></li>
        })}
      </ul>
    </section>
  )
}
