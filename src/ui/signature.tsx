import { ExecutionFollowups } from './execution-followups'
import { useState } from 'react'
import { fileToPayload, type LocketState, type Row } from './api'
import type { Locket } from './app'
import { Badge, Empty, EnvelopeId, Field, Form, Icon, value } from './controls'
import { SignatureSettings,signatureWorkspace } from './signature-settings'
import { SignaturePacketEditor } from './signature-packet-editor'
import { ExecutionComparison, ExecutionFieldEvidence } from './execution-comparison'
import { effectiveRecipients, type SignerCorrection } from '../locket/signature-corrections'
import type { PacketDocument, PacketRecipient } from '../locket/signature-packets'
import { ExecutionForm } from './execution-form'
import type { ExecutionDocumentEvidence } from '../locket/execution-comparison'
import { can, currentVersion, day, parse, personName, providerName, providers, versionsOf, when } from './format'

const signerCorrections = (pkg: Row) => parse<SignerCorrection[]>(pkg.signer_corrections ?? '[]')

export function Signature({ state, a, locket }: { state: LocketState; a: Row; locket: Locket }) {
  const workspace=signatureWorkspace(state),packages=state.packages.filter(p=>p.agreement_id===a.id).sort((x,y)=>y.created_at-x.created_at)
  const allowed=workspace?workspace.canCoordinate.includes(a.id):can(state,'owner','approver')||state.actor.role==='requester'&&a.requester_id===state.actor.id
  const [provider,setProvider]=useState('docusign')
  return <div className="lk-tab-page">
    <SignatureSettings key={a.id} state={state} a={a} locket={locket} />
    <SignaturePacketEditor key={a.id+'packet'} state={state} a={a} locket={locket} />
    <section className="lk-panel"><h2>Prepare approved packet</h2>{a.status==='approved'&&allowed?<Form busy={locket.busy} submit="Prepare signature package" onSubmit={()=>void locket.run('package.prepare',{agreementId:a.id,version:a.version,provider,recipients:[]})}><Field label="Signing service"><select value={provider} onChange={e=>setProvider(e.target.value)}>{[...providers,...(providers.some(([id])=>id==='inkwell')?[]:[['inkwell','Inkwell']])].map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></Field><p className="lk-muted">The exact approved main PDF and packet attachments travel together. Manual handoff remains available.</p></Form>:<p className="lk-muted">{a.status==='approved'?'Your role or coordinator group cannot prepare this packet.':'Approve the current packet before preparing it for signature.'}</p>}</section>
    <section className="lk-panel"><h2>Signature packages</h2>{packages.length===0?<Empty>No package prepared yet.</Empty>:packages.map(p=>{
      const manifest=parse(p.manifest),dispatch=workspace?.dispatches.find(d=>d.package_id===p.id),connection=workspace?.connections.find(c=>c.provider===p.provider)
      const corrections = signerCorrections(p)
      const recipients = effectiveRecipients(manifest.recipients, corrections)
      const signers = recipients.filter(r => r.action === 'sign')
      const mayCorrect = allowed && p.status === 'sent' && a.status === 'out_for_signature' &&
        p.version_id === a.current_version_id && !state.executions.some(e => e.package_id === p.id) && signers.length > 0
      return <article className="lk-card" key={p.id}><div className="lk-finding-head"><strong>v{manifest.version.number} via {p.provider==='inkwell'?'Inkwell':providerName(p.provider)}</strong><Badge value={p.status} /></div>
        <p className="lk-file-links"><a href={`/api/locket/files/${p.pdf_artifact_id}`} download>Signature-ready PDF</a><a href={`/api/locket/files/${p.manifest_artifact_id}`} download>{corrections.length ? 'Original routing manifest' : 'Routing manifest'}</a></p>
        {(manifest.documents??[]).map((d:any)=><p key={d.id} style={{overflowWrap:'anywhere'}}><a href={`/api/locket/files/${d.artifactId}`} download>{d.filename}</a> · {d.purpose==='reference'?'reference':'signable'}<br/><small>SHA-256 {d.sha256}</small></p>)}
        <ol>{recipients.map(r=><li key={r.order}>{r.name} &lt;{r.email}&gt; · {r.action==='copy'?'CC':'signer'}{r.signingFor?` for ${r.signingFor}`:''}</li>)}</ol>
        {manifest.signerRule&&<p>Internal signer selected by {manifest.signerRule.fallback?'required fallback':'published rule'}.</p>}
        {(manifest.fields??[]).map((f:any)=><p key={f.documentId+f.id}>{f.kind} · {f.partyRole} · page {f.page}{f.anchor?` · template anchor ${f.anchor}`:` · ${f.x}, ${f.y} PDF points`}</p>)}
        <small>Prepared {when(p.created_at)} by {personName(state,p.created_by)}</small>
        {p.envelope_id&&<p>Envelope <EnvelopeId id={p.envelope_id} /> · {when(p.sent_at)}</p>}
        {corrections.length > 0 && <div>
          <h3>Signer change history</h3>
          <ul>{corrections.map(change => <li key={change.evidenceArtifactId}>
            {change.before.name} &lt;{change.before.email}&gt; → {change.after.name} &lt;{change.after.email}&gt;
            <p>{change.reason}</p>
            <p>Recorded by {personName(state, change.recordedBy)} · {when(change.recordedAt)} · <a href={`/api/locket/files/${change.evidenceArtifactId}`} download>Signer change evidence</a></p>
          </li>)}</ul>
        </div>}
        {mayCorrect && <SignerCorrectionForm agreement={a} pkg={p} signers={signers} locket={locket} />}
        {dispatch&&<p role="status">Provider operation: {dispatch.status}{dispatch.envelope_id?` · ${dispatch.envelope_id}`:''}{dispatch.outcome_code?` · ${dispatch.outcome_code}`:''}{['sending','uncertain'].includes(dispatch.status)?' · Inspect the provider account; this operation will not be resent automatically.':''}{dispatch.status==='sent'?' · Provider accepted; signing, recipient delivery and reading remain unconfirmed.':''}{dispatch.status==='provider_prepared'?' · Draft only. Review and send it in Inkwell, then record the handoff here.':''}</p>}
        {p.void_reason&&<p>{p.void_reason}</p>}
        {allowed&&p.status==='prepared'&&a.status==='approved'&&<>
          {state.actor.role==='owner'&&connection&&!dispatch&&<Form busy={locket.busy} submit={p.provider==='inkwell'?'Prepare Inkwell draft':'Send approved packet'} onSubmit={async data=>{const bytes=new TextEncoder().encode(p.manifest),digest=await crypto.subtle.digest('SHA-256',bytes);await locket.run('package.send',{agreementId:a.id,version:a.version,packageId:p.id,connectionVersion:connection.version,manifestDigest:[...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join(''),consent:data.get('consent')==='on',mode:p.provider==='inkwell'?'prepare':'send'})}}><label className="lk-check"><input type="checkbox" name="consent" required /> I authorize this exact packet, recipients, fields and connection for this provider operation.</label></Form>}
          {!dispatch||!['queued','sending','uncertain'].includes(dispatch.status)?<Form busy={locket.busy} submit="Mark sent" className="lk-inline" onSubmit={data=>void locket.run('package.sent',{agreementId:a.id,version:a.version,packageId:p.id,envelopeId:value(data,'envelopeId')})}><input aria-label="Envelope ID" name="envelopeId" placeholder="Envelope ID from signing service" required /></Form>:null}
        </>}
        {allowed&&['prepared','sent'].includes(p.status)&&<button disabled={locket.busy} onClick={()=>{const reason=window.prompt('Why void this package?');if(reason)void locket.run('package.void',{agreementId:a.id,version:a.version,packageId:p.id,reason})}}>Void package</button>}
      </article>
    })}</section>
  </div>
}

function SignerCorrectionForm({ agreement, pkg, signers, locket }: { agreement: Row; pkg: Row; signers: PacketRecipient[]; locket: Locket }) {
  return <details>
    <summary>Record signer correction or reassignment</summary>
    <Form busy={locket.busy} submit="Record signer change" onSubmit={async (data, form) => {
      const evidence = data.get('evidence') as File | null
      if (!evidence?.size) return locket.setError('Choose a PDF record of the signer change.')
      const result = await locket.run('package.signer.correct', {
        agreementId: agreement.id, version: agreement.version, packageId: pkg.id, envelopeId: pkg.envelope_id,
        order: Number(data.get('order')), name: value(data, 'name'), email: value(data, 'email'),
        reason: value(data, 'reason'), confirmed: data.get('confirmed') === 'on', evidence: await fileToPayload(evidence),
      })
      if (result) form.reset()
    }}>
      <Field label="Signer to change"><select name="order" required>
        {signers.map(signer => <option key={signer.order} value={signer.order}>{signer.name} &lt;{signer.email}&gt;</option>)}
      </select></Field>
      <Field label="Corrected or replacement name"><input name="name" maxLength={200} required /></Field>
      <Field label="Corrected or replacement email"><input name="email" type="email" maxLength={200} required /></Field>
      <Field label="Reason for signer change"><textarea name="reason" maxLength={2000} rows={3} required /></Field>
      <Field label="Signer change evidence (PDF)"><input name="evidence" type="file" accept=".pdf" required /></Field>
      <label className="lk-check"><input name="confirmed" type="checkbox" required /> I confirmed the signing service made this change on the same envelope before this signer signed.</label>
      <p className="lk-muted">After saving a signer change, the owner needs to reauthorize any pending automatic retrieval or follow-up actions.</p>
    </Form>
  </details>
}

function focusExecutionEvidence(evidence: HTMLElement | null) {
  evidence?.focus()
}

export function Execution({ state, a, locket }: { state: LocketState; a: Row; locket: Locket }) {
  const { run, busy } = locket
  const [recordedScanId, setRecordedScanId] = useState<string | null>(null)
  const sent = state.packages.find(p => p.agreement_id === a.id && p.status === 'sent')
  const manifest = sent ? parse(sent.manifest) : null
  const corrections = sent ? signerCorrections(sent) : []
  const signers = sent ? effectiveRecipients(manifest.recipients, corrections).filter(r => r.action === 'sign') : []
  const documents: PacketDocument[] = manifest?.documents ?? []
  const attachments = documents.filter(d => d.purpose === 'sign' && d.id !== 'main')
  const workspace = signatureWorkspace(state)
  const allowed = workspace ? workspace.canCoordinate.includes(a.id) : can(state, 'owner', 'approver') || state.actor.role === 'requester' && a.requester_id === state.actor.id
  const retrievals = (state.executionRetrievals ?? []).filter(r => r.agreement_id === a.id)
  const executions = state.executions.filter(e => e.agreement_id === a.id)
  const file = (id: string | null) => state.artifacts.find(f => f.id === id)
  return (
    <div className="lk-tab-page">
      <section className="lk-panel">
        <div className="lk-panel-head"><h2>Record the signed agreement</h2></div>
        {a.status !== 'out_for_signature' || !sent ? <p className="lk-muted">{a.status === 'imported' && !executions.length ? 'This import has no execution evidence.' : a.status === 'executed' || a.status === 'imported' ? 'Executed evidence is recorded under Execution evidence.' : 'Record the signature handoff first.'}</p> : allowed ? (
          <ExecutionForm key={`${sent.id}:${corrections.length}`} agreement={a} sent={sent} attachments={attachments} mainFilename={documents.find(d => d.id === 'main')?.filename ?? manifest.document.filename} signers={signers} corrected={corrections.length > 0} locket={locket} onScanRecorded={setRecordedScanId} />
        ) : <p className="lk-muted">Your role cannot record execution.</p>}
      </section>
      <section className="lk-panel">
        <div className="lk-panel-head"><h2>Automatic retrieval</h2></div>
        <p className="lk-muted">Docusign, Acrobat Sign and Dropbox Sign returns are checked against the sent package. Changed documents stay unsigned for review. Retrieval stops when the authorizing owner session or provider connection changes.</p>
        {retrievals.map(r => <article className="lk-card" key={r.id}>
          <Badge value={r.status} /><p>{r.attempts} retrieval attempts{r.last_error ? ` · ${r.last_error === 'signer_changed' ? 'The signer list changed. Authorize retrieval again to use the updated list.' : r.last_error.startsWith('provider_http_') ? 'Provider returned HTTP '+r.last_error.slice(14) : 'Retrieval could not finish. Review the connection and retry schedule.'}` : ''}</p>
          {['waiting','retrying','retrieving'].includes(r.status) && <p>Next check {when(r.next_attempt_at)}. Signed evidence appears below after reconciliation.</p>}
          {can(state,'owner') && ['waiting','retrying','retrieving'].includes(r.status) && <button type="button" disabled={busy} onClick={() => void run('execution.retrieval.cancel',{agreementId:a.id,version:a.version})}>Cancel retrieval</button>}
        </article>)}
        {can(state,'owner') && sent && ['docusign','adobe-acrobat-sign','dropbox-sign'].includes(sent.provider) && !retrievals.some(r=>r.package_id===sent.id && ['waiting','retrying','retrieving','reconciled','needs_review'].includes(r.status)) && <Form busy={busy} submit="Authorize retrieval" onSubmit={async data => { await run('execution.retrieval.authorize',{agreementId:a.id,version:a.version,packageId:sent.id,consent:data.get('consent')==='on',...(sent.provider==='dropbox-sign'?{signedName:value(data,'signedName'),certificateName:value(data,'certificateName')}:{})}) }}>
          {sent.provider==='dropbox-sign'&&<><p>Name the main signed PDF and separate audit trail in the provider ZIP. Locket retains the complete original ZIP; additional documents need review. No merged PDF is split and no audit trail is created.</p><Field label="Signed PDF name in ZIP"><input name="signedName" required/></Field><Field label="Provider audit trail name in ZIP"><input name="certificateName" required/></Field></>}
          <label className="lk-check"><input type="checkbox" name="consent" required /> Retrieve and reconcile this exact sent package from the connected {providerName(sent.provider)} account.</label>
        </Form>}
      </section>
      <ExecutionFollowups state={state} a={a} locket={locket}/>
      <section className="lk-panel">
        <div className="lk-panel-head"><h2>Execution evidence</h2></div>
        {executions.length === 0 ? <Empty>Unsigned. No executed file is recorded.</Empty> : executions.map(e => {
          const checks = parse<any[]>(e.checks)
          const documents: ExecutionDocumentEvidence[] | undefined = checks.find(c => c.check === 'packet_documents')?.documents
          return (
            <article key={e.id} className="lk-card" tabIndex={-1} ref={e.id === recordedScanId ? focusExecutionEvidence : undefined}>
              <div className="lk-finding-head"><strong>{e.imported ? 'Imported from ' : 'Signed via '}{providerName(e.provider)}</strong><Badge value={e.status} /></div>
              <p>{e.status === 'needs_review' ? 'Returned with stated signing date' : 'Executed'} {day(e.executed_on)} · envelope {e.envelope_id ? <EnvelopeId id={e.envelope_id} /> : '—'}</p>
              <p className="lk-file-links">{!documents && file(e.signed_artifact_id) && <a href={`/api/locket/files/${e.signed_artifact_id}`} title={`sha256 ${file(e.signed_artifact_id)!.sha256}`} download><Icon name="file" /> Signed PDF</a>}{e.certificate_artifact_id && <a href={`/api/locket/files/${e.certificate_artifact_id}`} download><Icon name="file" /> Provider certificate</a>}{state.artifacts.filter(f => { const p = parse(f.provenance); return p.providerArchive && p.executionId === e.id }).map(f => <a key={f.id} href={`/api/locket/files/${f.id}`} download><Icon name="file" /> Provider packet ZIP</a>)}</p>
              <ul className="lk-checks">{checks.map(c => <li key={c.check} className={c.ok ? 'lk-ok' : 'lk-missing'}><span>{c.ok ? '✓' : '!'}</span>{c.detail}</li>)}</ul>
              {checks.filter(c => c.comparison).map(c => <ExecutionComparison key={c.check} comparison={c.comparison} />)}
              {checks.filter(c => c.inspection).map(c => <ExecutionFieldEvidence key={c.check} inspection={c.inspection} />)}
              {documents?.map(d => <PacketExecutionEvidence key={d.documentId} document={d} />)}
              {e.resolution && <p className="lk-muted">Accepted by {personName(state, e.resolved_by)}: {e.resolution}</p>}
              {e.status === 'needs_review' && can(state, 'owner', 'counsel') && <button type="button" disabled={busy} onClick={() => { const reason = window.prompt('Why is this execution acceptable despite the mismatch?'); if (reason) void run('execution.resolve', { agreementId: a.id, version: a.version, executionId: e.id, reason }) }}>Accept with reason</button>}
            </article>
          )
        })}
      </section>
    </div>
  )
}

function PacketExecutionEvidence({ document: doc }: { document: ExecutionDocumentEvidence }) {
  const comparison = doc.comparison
  return <section className="lk-card" aria-label={doc.filename}>
    <h3>{doc.filename}</h3>
    <p>{comparison?.ok ? 'Matches the approved document' : comparison ? 'Needs review' : 'Missing returned PDF · Needs review'}</p>
    <p className="lk-file-links">
      <a href={`/api/locket/files/${doc.approvedArtifactId}`} download>Approved PDF</a>
      {doc.returnedArtifactId && <a href={`/api/locket/files/${doc.returnedArtifactId}`} download>Returned PDF</a>}
    </p>
    {comparison && <>
      <ul className="lk-checks">{[comparison.text, comparison.fields].map(c => <li key={c.check} className={c.ok ? 'lk-ok' : 'lk-missing'}><span>{c.ok ? '✓' : '!'}</span>{c.detail}</li>)}</ul>
      <ExecutionComparison comparison={comparison.text.comparison} />
      <ExecutionFieldEvidence inspection={comparison.fields.inspection} />
    </>}
  </section>
}
