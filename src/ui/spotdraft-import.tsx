import type { SpotDraftRow } from '../locket/imports/spotdraft'
import { fileToPayload, type LocketState, type Row } from './api'
import type { Locket } from './app'
import { Badge, Field, Form, value } from './controls'
import { EntitySelect } from './entities'
import { plural, termLabel, typeLabel } from './format'

export function SpotDraftImport({ state, locket, onPreview }: { state: LocketState; locket: Locket; onPreview: (id: string) => void }) {
  return <Form busy={locket.busy} submit="Run dry run" onSubmit={async (data, form) => {
    const manifest = data.get('manifest') as File | null
    if (!manifest?.size) return locket.setError('Choose the SpotDraft report CSV.')
    if (manifest.size > 1024 * 1024) return locket.setError('Split the SpotDraft report into CSV files of at most 1 MB.')
    const result = await locket.run('import.preview', {
      kit: 'spotdraft-report',
      label: value(data, 'label'),
      dateFormat: value(data, 'dateFormat'),
      fallbackType: value(data, 'fallbackType'),
      ...(state.entities.length ? { entityId: value(data, 'entityId') } : {}),
      manifest: await fileToPayload(manifest),
    })
    if (result) { onPreview(result.batchId); form.reset() }
  }}>
    {state.entities.length > 0 && <EntitySelect state={state} />}
    <Field label="Batch name"><input name="label" required maxLength={200} placeholder="SpotDraft supplier agreements" /></Field>
    <Field label="SpotDraft Repository report (CSV)" hint="In SpotDraft, open a saved Repository view and generate a one-time CSV report with all columns."><input type="file" name="manifest" accept=".csv,text/csv" required /></Field>
    <Field label="Dates in the report"><select name="dateFormat" defaultValue="mdy"><option value="mdy">Month/Day/Year or YYYY-MM-DD</option><option value="dmy">Day/Month/Year or YYYY-MM-DD</option><option value="iso">YYYY-MM-DD only</option></select></Field>
    <Field label="Locket type for unfamiliar contract types"><select name="fallbackType" defaultValue="other">{Object.entries(typeLabel).map(([type, label]) => <option key={type} value={type}>{label}</option>)}</select></Field>
  </Form>
}

type Preview = {
  rows: SpotDraftRow[]
  counts: { rows: number; import: number; duplicate: number; missing: number }
  retainedColumns: string[]
  progress?: { checkpoint: number; total: number }
}

export function SpotDraftPreview({ locket, batch, preview }: { locket: Locket; batch: Row; preview: Preview }) {
  const { counts } = preview
  return <>
    <p>{plural(counts.rows, 'contract')} · {counts.import} to import · {plural(counts.duplicate, 'duplicate')} · {counts.missing} need correction</p>
    <p className="lk-muted">This CSV creates restricted agreement records. Documents are missing, and dates and values require review against the original agreement.</p>
    {!!preview.retainedColumns.length && <details className="lk-disclosure"><summary>Additional columns kept in the original CSV</summary><p>{preview.retainedColumns.join(', ')}</p></details>}
    <div className="lk-table-wrap"><table className="lk-table">
      <thead><tr><th>Report row</th><th>Agreement and counterparty</th><th>Report metadata</th><th>Outcome</th></tr></thead>
      <tbody>{preview.rows.map(row => <tr key={row.row}>
        <td data-label="Report row">{row.row}{row.sourceId && <small>{row.sourceId}</small>}</td>
        <td data-label="Agreement and counterparty">{row.title || '—'}<small>{row.counterparty || '—'} · {typeLabel[row.type]}</small></td>
        <td data-label="Report metadata"><details><summary>{row.sourceStatus || 'Source metadata'} · {plural(row.terms.length, 'proposed value')}</summary>
          {row.sourceType && <small>SpotDraft type · {row.sourceType}</small>}
          {row.yourSignatory && <small>Your Signatory · {row.yourSignatory}</small>}
          {row.counterpartySignatory && <small>Counterparty Signatory · {row.counterpartySignatory}</small>}
          {row.terms.map(term => <small key={term.key}>{termLabel[term.key] ?? term.key} · {term.value}</small>)}
        </details></td>
        <td data-label="Outcome"><Badge value={row.outcome === 'missing' ? 'Needs correction' : row.outcome} />{row.notes.map(note => <small key={note}>{note}</small>)}</td>
      </tr>)}</tbody>
    </table></div>
    {batch.status === 'previewed' && <button type="button" className="lk-primary" disabled={locket.busy || counts.import === 0} onClick={() => void locket.run('import.apply', { batchId: batch.id, version: batch.version, fingerprint: batch.fingerprint })}>
      {preview.progress ? `Continue reviewed import (${preview.progress.checkpoint}/${preview.progress.total})` : `Apply this dry run (${plural(counts.import, 'agreement')})`}
    </button>}
  </>
}
