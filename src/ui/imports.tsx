import { EnterpriseImport, EnterprisePreview, runImportOperation } from './enterprise-imports'
import { useState } from 'react'
import { fileToPayload, type LocketState } from './api'
import type { Locket } from './app'
import { Badge, Empty, EnvelopeId, Field, Form, value } from './controls'
import { can, day, parse, personName, plural, when, words } from './format'
import { EntitySelect } from './entities'
import { IroncladImport } from './ironclad-import'
import { SpotDraftImport, SpotDraftPreview } from './spotdraft-import'
import type { RepositoryZipReport } from '../locket/imports/repository-zip'
import { termLabel, termValue } from '../locket/display'

const repositoryZip = 'repository-zip'

/** Paths relative to the chosen archive folder: ENVELOPE_ID/file.pdf. */
function relativePath(file: File) {
  const path = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name
  const parts = path.split('/')
  return parts.length > 2 ? parts.slice(1).join('/') : path
}

export function Imports({ state, locket }: { state: LocketState; locket: Locket }) {
  const { run, busy } = locket
  const [kit,setKit]=useState('docusign-archive')
  const [selected, setSelected] = useState(state.imports[0]?.id ?? '')
  const batch = state.imports.find(b => b.id === selected) ?? state.imports[0]
  if (!can(state, 'owner')) return <p className="lk-empty">Only the owner moves archives into Locket.</p>
  const preview = batch ? parse(batch.preview) : null
  return (
    <div className="lk-imports">
      <div className="lk-titlebar"><div><h1>Imports</h1><p className="lk-muted">Review contract records before applying a batch. The journal keeps the files you supplied, and you can undo an unused batch.</p></div></div>
        <div className="lk-columns lk-import-start">
          <section className="lk-panel">
            <div className="lk-panel-head"><h2>New archive dry run</h2></div>
            <Field label="Move-in kit"><select value={kit} onChange={e=>setKit(e.target.value)}><option value="docusign-archive">DocuSign archive</option><option value="ironclad-records">Ironclad repository</option><option value={repositoryZip}>PDF and Word ZIP</option><option value="spotdraft-report">SpotDraft Repository report</option></select></Field>
            {kit===repositoryZip?<RepositoryZipForm state={state} locket={locket} onPreview={setSelected}/>:kit==='spotdraft-report'?<SpotDraftImport state={state} locket={locket} onPreview={setSelected}/>:kit==='ironclad-records'?<IroncladImport state={state} locket={locket} onPreview={setSelected}/>:<>
            <Form busy={busy} submit="Run dry run" onSubmit={async (data, form) => {
              const manifest = data.get('manifest') as File | null
              const files = (data.getAll('files') as File[]).filter(f => f.size && /\.pdf$/i.test(f.name))
              if (!manifest?.size) return locket.setError('Choose the envelope report CSV.')
              const payloadFiles = await Promise.all(files.map(async f => ({ path: relativePath(f), base64: (await fileToPayload(f)).base64 })))
              const result = await run('import.preview', { kit: 'docusign-archive', label: value(data, 'label'), ...(state.entities.length ? { entityId: value(data, 'entityId') } : {}), dateFormat: value(data, 'dateFormat'), manifest: await fileToPayload(manifest), files: payloadFiles })
              if (result) { setSelected(result.batchId); form.reset() }
            }}>
              {state.entities.length > 0 && <EntitySelect state={state} />}
              <Field label="Batch name"><input name="label" required placeholder="DocuSign archive to Sep 30, 2026" /></Field>
              <Field label="Envelope report (CSV)" hint="Reports → Envelope Report → Download CSV, with Envelope ID, Subject, Status, Completed On, Recipient Name and Recipient Email columns."><input type="file" name="manifest" accept=".csv" required /></Field>
              <Field label="Downloaded envelopes folder" hint="One folder per envelope ID holding its signed PDFs and Summary.pdf (Certificate of Completion)."><input type="file" name="files" multiple {...{ webkitdirectory: '' }} /></Field>
              <Field label="Dates in the report are"><select name="dateFormat" defaultValue="mdy"><option value="mdy">Month/Day/Year (US account)</option><option value="dmy">Day/Month/Year (account outside the US)</option><option value="iso">Year-Month-Day</option></select></Field>
            </Form></>}
          </section>
          <section className="lk-panel">
            <div className="lk-panel-head"><h2>Batches</h2></div>
            {state.imports.length === 0 ? <Empty>No move-in batches yet.</Empty> : (
              <ul className="lk-pick-list">{state.imports.map(b => <li key={b.id}><button type="button" className={b.id === batch?.id ? 'lk-selected' : undefined} onClick={() => setSelected(b.id)}><strong>{b.source_label}</strong><small>{when(b.created_at)} · {personName(state, b.created_by)}</small><Badge value={b.status} /></button></li>)}</ul>
            )}
          </section>
        </div>
        <EnterpriseImport state={state} locket={locket} selected={setSelected}/>
        {batch && preview && (
          <section className="lk-panel lk-wide-panel">
            <div className="lk-panel-head"><h2 title={`Source ${(preview.source ?? preview.manifest)?.filename}, SHA-256 ${(preview.source ?? preview.manifest)?.sha256}. Dry-run fingerprint ${batch.fingerprint}. Journal ${preview.jobId}.`}>{batch.source_label}</h2><Badge value={batch.status} /></div>
            {batch.kit==='spotdraft-report' ? <SpotDraftPreview locket={locket} batch={batch} preview={preview}/> : batch.kit===repositoryZip ? <RepositoryZipPreview report={preview} batch={batch} locket={locket}/> : ['icertis','agiloft'].includes(batch.kit) ? <EnterprisePreview key={batch.id} state={state} locket={locket} batch={batch} preview={preview} selected={setSelected}/> : <>
            {batch.kit==='ironclad-records'&&<details className="lk-disclosure" open><summary>Reviewed Ironclad mapping</summary><p>Our contracting entity: {state.entities.find(e=>e.id===preview.entityId)?.legal_name??'No entity recorded'}. Entity and custom field definitions are pinned to this review. Changing a mapping produces a new dry run.</p><div className="lk-columns"><div><h3>Record types</h3><dl>{Object.entries(preview.mapping.types).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{String(v)}</dd></div>)}</dl></div><div><h3>Properties</h3><dl>{Object.entries(preview.mapping.properties).map(([k,v])=><div key={k}><dt>{k}</dt><dd>{String(v).startsWith('custom:')?state.customFields.find(f=>f.id===String(v).slice(7))?.name??'Custom field unavailable':String(v)}</dd></div>)}</dl></div></div><p>Imported executions retain their history; signature evidence needs human review. No new signature event or certificate is created.</p></details>}
            {preview.metadataOnly&&<><p className="lk-warning">These agreements start restricted. Attach an original document from the agreement before confirming terms.</p>
              {preview.journalOnlyColumns?.length>0&&<p>Kept only in the original CSV: {preview.journalOnlyColumns.join(', ')}.</p>}</>}
            <div className="lk-dry-run">
              <div className="lk-stats">
                <div><strong>{preview.counts.rows}</strong><span>{batch.kit==='ironclad-records'?'Records in source':'Envelopes in report'}</span></div>
                <div><strong>{preview.counts.import}</strong><span>To import</span></div>
                <div><strong>{batch.kit==='ironclad-records'?preview.rows.filter((r:any)=>r.parentId&&r.outcome==='import').length:preview.counts.withoutCertificate}</strong><span>{batch.kit==='ironclad-records'?'Family links':'Missing certificates'}</span></div>
                <div><strong>{preview.counts.duplicate}</strong><span>Duplicates</span></div>
                <div><strong>{preview.counts.missing}</strong><span>{preview.metadataOnly?'Invalid source rows':'Missing evidence'}</span></div>
                <div><strong>{preview.counts.skip}</strong><span>Not completed</span></div>
              </div>
            </div>
            {preview.retainedColumns?.length > 0 && <p>Columns kept only in the original report: {preview.retainedColumns.join(', ')}.</p>}
            {preview.orphans.length > 0 && <p className="lk-warning">Files not in the report (not imported): {preview.orphans.join(', ')}</p>}
            <div className="lk-table-wrap">
              <table className="lk-table">
                <thead><tr><th>{batch.kit==='ironclad-records'?'Source record':'Envelope'}</th><th>Subject</th><th>Counterparty</th><th>Completed</th><th>Files</th><th>Outcome</th></tr></thead>
                <tbody>{preview.rows.map((r: any) => (
                  <tr key={r.row}>
                    <td data-label="Source record">{r.envelopeId ? <EnvelopeId id={r.envelopeId} /> : `Row ${r.row}`}{r.workflowId&&<small>Workflow {r.workflowId}</small>}{r.parentId&&<small>{r.relation} {r.parentId}{r.parentReference&&` (existing ${r.parentReference})`}</small>}</td>
                    <td data-label="Subject">{r.subject}{r.proposedTerms?.length>0&&<details><summary>Proposed terms ({r.proposedTerms.length})</summary><dl>{r.proposedTerms.map((t:any)=><div key={t.key}><dt>{t.key.startsWith('custom:')?state.customFields.find(f=>f.id===t.key.slice(7))?.name??'Custom field':t.key.replaceAll('_',' ')}</dt><dd>{t.value||'Unlimited'}</dd></div>)}</dl></details>}</td>
                    <td data-label="Counterparty">{r.counterparty}{r.counterpartyInferred && <small>inferred</small>}</td>
                    <td data-label="Completed">{day(r.completedOn)}</td>
                    <td data-label="Files">{r.document ? (batch.kit==='ironclad-records'?r.document.path:'Signed PDF') : '—'}{r.certificate ? ' + certificate' : ''}{r.schedules.length ? ` + ${r.schedules.length} more` : ''}</td>
                    <td data-label="Outcome"><Badge value={r.outcome} />{r.notes.map((n: string) => <small key={n}>{n}</small>)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            {batch.status === 'previewed' && <button type="button" className="lk-primary" disabled={busy || preview.counts.import === 0} onClick={() => void run('import.apply', { batchId: batch.id, version: batch.version, fingerprint: batch.fingerprint })}>{preview.progress?`Continue reviewed import (${preview.progress.checkpoint}/${preview.progress.total})`:`Apply this dry run (${plural(preview.counts.import, 'agreement')})`}</button>}
            </>}
            {batch.status === 'applied' && <p>Applied {when(batch.applied_at)} by {personName(state, batch.applied_by)}. <button type="button" disabled={busy} onClick={() => { const reason = window.prompt('Why undo this move-in? Agreements used since import keep it from being undone.'); if (reason) { if(![repositoryZip,'icertis','agiloft'].includes(batch.kit))void run('import.undo', { batchId: batch.id, version: batch.version, reason });else void runImportOperation(locket,'import.undo',batch,{reason}) } }}>{preview.undoing?'Continue undo':'Undo batch'}</button></p>}
            {batch.status === 'undone' && <p>Undone {when(batch.undone_at)} by {personName(state, batch.undone_by)}: {batch.undo_reason}. The journal and original files remain.</p>}
          </section>
        )}
        {!(batch && preview) && <section className="lk-panel"><p className="lk-empty">Run a dry run to see what each record would become before anything is written.</p></section>}
    </div>
  )
}

function RepositoryZipForm({ state, locket, onPreview }: { state: LocketState; locket: Locket; onPreview: (id: string) => void }) {
  return <Form busy={locket.busy} submit="Run dry run" onSubmit={async (data, form) => {
    const archive = data.get('archive') as File | null
    const manifest = data.get('manifest') as File | null
    if (!archive?.size) return locket.setError('Choose a ZIP containing PDF and DOCX files.')
    const result = await locket.run('import.preview', {
      kit: repositoryZip, label: value(data, 'label'), archive: await fileToPayload(archive),
      ...(manifest?.name ? { manifest: await fileToPayload(manifest) } : {}),
      ...(state.entities.length ? { entityId: value(data, 'entityId') } : {}),
      restricted: data.get('restricted') === 'on',
    })
    if (result) { onPreview(result.batchId); form.reset() }
  }}>
    <Field label="Batch name"><input name="label" required /></Field>
    {state.entities.length > 0 && <EntitySelect state={state} />}
    <Field label="PDF and Word archive (ZIP)" hint="Up to 100 files and 6 MiB expanded. The ZIP and each document can be up to 5 MiB. Use .docx for Word files.">
      <input name="archive" type="file" accept=".zip" required />
    </Field>
    <Field label="Metadata (CSV, optional)" hint="Use one row per file with a path matching its ZIP entry. Dates use YYYY-MM-DD.">
      <input name="manifest" type="file" accept=".csv" />
    </Field>
    <details className="lk-disclosure"><summary>Supported CSV columns</summary>
      <p><code>path</code> is required. Optional columns are <code>title</code>, <code>type</code>, <code>counterparty</code>, <code>effective_date</code>, <code>end_date</code>, <code>initial_term_months</code>, <code>auto_renew</code>, <code>renewal_type</code>, <code>renewal_term_months</code>, <code>renewals_allowed</code>, and <code>notice_days</code>.</p>
    </details>
    <Field label="Restrict imported agreements"><input name="restricted" type="checkbox" /></Field>
  </Form>
}

function RepositoryZipPreview({ report, batch, locket }: { report: RepositoryZipReport; batch: LocketState['imports'][number]; locket: Locket }) {
  const { counts } = report
  return <>
    <p>{report.source.filename}{report.manifest && <> · {report.manifest.filename}</>}{report.restricted && ' · Restricted agreements'}</p>
    <div className="lk-dry-run"><div className="lk-stats">
      <div><strong>{counts.files}</strong><span>Files in ZIP</span></div>
      <div><strong>{counts.import}</strong><span>{batch.status === 'applied' ? 'Imported' : 'To import'}</span></div>
      <div><strong>{counts.duplicate}</strong><span>Duplicates</span></div>
      <div><strong>{counts.unreadable}</strong><span>Unreadable</span></div>
      <div><strong>{counts.needsReview}</strong><span>Need review</span></div>
    </div></div>
    {report.unmatchedPaths.length > 0 && <p className="lk-warning">CSV paths missing from the ZIP: {report.unmatchedPaths.join(', ')}</p>}
    {!!report.unmappedColumns?.length && <p className="lk-warning">CSV columns retained in the journal but skipped during import: {report.unmappedColumns.join(', ')}</p>}
    <div className="lk-table-wrap"><table className="lk-table">
      <thead><tr><th>ZIP path</th><th>Agreement</th><th>Outcome</th></tr></thead>
      <tbody>{report.rows.map(row => <tr key={row.path}>
        <td data-label="ZIP path">{row.path}
          <details><summary>SHA-256</summary><code style={{ overflowWrap: 'anywhere' }}>{row.sha256}</code></details>
        </td>
        <td data-label="Agreement">{row.title ?? '—'}{row.counterparty && <small>{row.counterparty}{row.type && ` · ${words(row.type)}`}</small>}
          {!!row.terms?.length && <details><summary>Proposed terms ({row.terms.length})</summary>
            <dl>{row.terms.map(term => <div key={term.key}><dt>{termLabel[term.key]}</dt><dd>{termValue(term.key, term.value)}</dd></div>)}</dl>
          </details>}
        </td>
        <td data-label="Outcome"><Badge value={row.outcome} />{row.notes.map(note => <small key={note}>{note}</small>)}</td>
      </tr>)}</tbody>
    </table></div>
    <p className="lk-muted">Review renewal terms on each imported agreement’s Terms screen before Locket uses them to calculate deadlines.</p>
    {batch.status === 'previewed' && <>
      {!report.undoing && <button type="button" className="lk-primary" disabled={locket.busy || counts.import === 0}
        onClick={() => void runImportOperation(locket, 'import.apply', batch, { fingerprint: batch.fingerprint })}>
        {report.progress ? `Continue reviewed import (${report.progress.checkpoint}/${report.progress.total})` : `Apply this dry run (${plural(counts.import, 'agreement')})`}
      </button>}
      <button type="button" disabled={locket.busy} onClick={() => {
        const reason = window.prompt('Why discard this dry run? Agreements already imported can be removed while they are unused.')
        if (reason) void runImportOperation(locket, 'import.undo', batch, { reason })
      }}>{report.undoing ? 'Continue discarding' : 'Discard dry run'}</button>
    </>}
  </>
}
