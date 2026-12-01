import { useEffect,useState } from 'react'
import { fileToPayload,type LocketState,type Row } from './api'
import type { Locket } from './app'
import { Field,Form,value } from './controls'
import { currentVersion,inCurrency,parse } from './format'
import { TemplateFields } from './intake'
import { blankLine,PricingLines,type PricingLine } from './pricing-lines'
import { signatureWorkspace } from './signature-settings'
import { SignatureTagReview } from './signature-tag-review'
import { Tooltip } from './tooltip'
import { SignaturePdfPreview } from './signature-pdf-preview'
interface Recipient {name:string;email:string;action:string;partyRole:string;signingFor?:string|null}

function PacketOrderForm({state,a,locket,onAttach}:{state:LocketState;a:Row;locket:Locket;onAttach:(id:string)=>void}) {
 const [templateId,setTemplateId]=useState('')
 const [items,setItems]=useState<PricingLine[]>([blankLine()])
 const [sourceId,setSourceId]=useState('')
 const templates=state.templates.filter(t=>t.type==='order_form'&&(!t.entity_id||t.entity_id===a.entity_id))
 const approved=state.templateVersions.filter(t=>t.status==='approved'&&templates.some(x=>x.id===t.template_id)&&state.wordTemplates.some(w=>w.id===t.id&&w.pricing))
 const template=approved.find(t=>t.id===templateId)
 const entity=state.entities.find(e=>e.id===a.entity_id)
 const signatory=entity?parse<{name:string;title:string}[]>(entity.signatories)[0]:null
 const automatic={our_entity:entity?.legal_name??'',our_notice_address:entity?.notice_address??'',our_signatory:signatory?`${signatory.name}, ${signatory.title}`:''}
 const defaults={title:a.title,counterparty:state.parties.find(p=>p.id===a.party_id)?.name??''}
 const generated=state.artifacts.filter(f=>f.agreement_id===a.id&&f.role==='attachment').filter(f=>{
  const provenance=parse(f.provenance)
  return provenance.kind==='signature_packet_order_form'&&(provenance.entityId===undefined||provenance.entityId===a.entity_id)
 })
 const source=generated.find(f=>f.id===sourceId)??(generated.length===1?generated[0]:null)
 return <details>
  <summary>Generate a priced order form</summary>
  {approved.length>0?<Form busy={locket.busy||!template} submit="Generate order form DOCX" onSubmit={async data=>{
   const fields:Record<string,string>={},clauseChoices:Record<string,string>={}
   for(const [key,answer] of data){
    if(key.startsWith('field.'))fields[key.slice(6)]=String(answer)
    if(key.startsWith('clause.'))clauseChoices[key.slice(7)]=String(answer)
   }
   const result=await locket.run('package.document.generate',{agreementId:a.id,version:a.version,templateVersionId:templateId,fields,clauseChoices,lineItems:items})
   if(result)setSourceId(result.artifactId)
  }}>
   <Field label="Approved Word order-form template"><select value={templateId} onChange={e=>setTemplateId(e.target.value)} required>
    <option value="">Choose a template</option>
    {approved.map(t=><option key={t.id} value={t.id}>{templates.find(x=>x.id===t.template_id)?.name} v{t.number}</option>)}
   </select></Field>
   {template&&<><TemplateFields key={template.id} template={template} entityId={a.entity_id} defaults={defaults} automatic={automatic}/><PricingLines items={items} onChange={setItems}/></>}
  </Form>:<p>No approved Word order-form template with a pricing table is available for this agreement.</p>}
  {generated.length>1&&<Field label="Generated order form"><select value={source?.id??''} onChange={e=>setSourceId(e.target.value)}>
   <option value="">Choose the DOCX for this PDF</option>
   {generated.map(f=><option key={f.id} value={f.id}>{f.filename} · {inCurrency(parse(f.provenance).totalCents,'USD')} · {f.sha256.slice(0,8)}</option>)}
  </select></Field>}
  {source&&<Form busy={locket.busy} submit="Attach reviewed order form PDF" onSubmit={async(data,form)=>{
   const pdf=data.get('pdf') as File
   const result=await locket.run('package.document.add',{agreementId:a.id,version:a.version,generatedDocumentId:source.id,file:await fileToPayload(pdf)})
   if(result){onAttach(result.artifactId);form.reset()}
  }}>
   <p><a href={`/api/locket/files/${source.id}`} download>Download generated order form DOCX</a> · {inCurrency(parse(source.provenance).totalCents,'USD')}</p>
   <Field key={source.id} label="Reviewed order form PDF" hint="Export and review the DOCX as a PDF in your document editor, then attach it and save the signing packet."><input type="file" name="pdf" accept=".pdf" required/></Field>
  </Form>}
 </details>
}

export function SignaturePacketEditor({state,a,locket}:{state:LocketState;a:Row;locket:Locket}) {
 const workspace=signatureWorkspace(state),packet=workspace?.packets.find(p=>p.agreement_id===a.id),v=currentVersion(state,a)
 const party=state.parties.find(p=>p.id===a.party_id),contacts=[...parse<any[]>(party?.signatories??'[]'),...parse<any[]>(party?.contacts??'[]')]
 const [recipients,setRecipients]=useState<Recipient[]>(()=>packet?parse(packet.recipients):contacts.length?[{name:contacts[0].name,email:contacts[0].email,action:'sign',partyRole:'counterparty'}]:[{name:'',email:'',action:'sign',partyRole:'counterparty'}])
 const [documents,setDocuments]=useState<any[]>(()=>packet?parse(packet.documents):[]),[fields,setFields]=useState<any[]>(()=>packet?parse(packet.fields):[])
 useEffect(()=>{if(packet){setRecipients(parse(packet.recipients));setDocuments(parse(packet.documents));setFields(parse(packet.fields))}},[packet?.revision])
 const files=state.artifacts.filter(f=>f.agreement_id===a.id&&['attachment'].includes(f.role)&&f.media_type==='application/pdf')
 const primary=state.artifacts.find(f=>f.version_id===v?.id&&f.role==='rendition')??state.artifacts.find(f=>f.version_id===v?.id&&f.role==='original'&&f.media_type==='application/pdf')
 const [previewReady,setPreviewReady]=useState(false)
 const [previewId,setPreviewId]=useState('main'),[page,setPage]=useState(1),[kind,setKind]=useState('signature'),[partyRole,setPartyRole]=useState('counterparty'),[dimensions,setDimensions]=useState<{width:number;height:number}[]>([])
 const selected=previewId==='main'?primary:files.find(f=>f.id===previewId),size=dimensions[page-1]??{width:595,height:842}
 const patchRecipient=(i:number,key:string,v:string)=>setRecipients(recipients.map((r,j)=>i===j?{...r,[key]:v}:r))
 const addField=(x:number,y:number)=>setFields([...fields,{id:crypto.randomUUID(),documentId:previewId,kind,partyRole,page,x:Math.max(0,Math.min(Math.round(size.width-150),x)),y:Math.max(0,Math.min(Math.round(size.height-24),y)),width:150,height:24}])
 const allowed=workspace?workspace.canCoordinate.includes(a.id):state.actor.role==='owner'||state.actor.role==='approver'||state.actor.role==='requester'&&a.requester_id===state.actor.id
 if(!allowed)return <p className="lk-muted">Your current role or coordinator group cannot change this packet.</p>
 if(!['draft','in_review','approved'].includes(a.status))return null
 return <section className="lk-panel" aria-label="Signing packet review"><h2>Review signing packet</h2><p className="lk-muted">Save documents, recipients and fields before approval. Every change withdraws earlier approvals. Published signer rules select the internal signer; the fallback is used when needed.</p>
  <PacketOrderForm key={a.id} state={state} a={a} locket={locket} onAttach={id=>setDocuments(current=>[...current,{id,artifactId:id,purpose:'sign'}])}/>
  <details><summary>Add a packet document</summary><Form busy={locket.busy} submit="Retain packet document" onSubmit={async data=>{const f=data.get('file') as File|null;await locket.run('package.document.add',{agreementId:a.id,version:a.version,templateVersionId:value(data,'templateVersionId')||undefined,filename:value(data,'filename')||undefined,file:f?.size?await fileToPayload(f):undefined,fields:{},clauseChoices:{}})}}>
   <Field label="Approved attachment template"><select name="templateVersionId"><option value="">Upload a reviewed PDF</option>{state.templateVersions.filter(t=>t.status==='approved').map(t=><option key={t.id} value={t.id}>{state.templates.find(x=>x.id===t.template_id)?.name} v{t.number}</option>)}</select></Field><Field label="Packet PDF filename"><input name="filename" placeholder="DPA.pdf" /></Field><Field label="Reviewed attachment PDF"><input type="file" name="file" accept=".pdf" /></Field>
   <p className="lk-muted">Text templates with no required answers can be generated here. Word templates require their reviewed PDF.</p>
  </Form></details>
  <Form busy={locket.busy} submit="Save signing packet" onSubmit={data=>void locket.run('package.configure',{agreementId:a.id,version:a.version,revision:packet?.revision??0,documents:documents.map(d=>({artifactId:d.artifactId??d.id,purpose:d.purpose})),fields,recipients,reason:value(data,'reason')})}>
   <h3>Documents covered by approval</h3><p>Main agreement: v{v?.number}{primary?` · ${primary.filename}`:' · exact template PDF generated when packaged'}</p>
   {files.map(f=>{const d=documents.find(d=>(d.artifactId??d.id)===f.id);return <div key={f.id} style={{display:'flex',gap:8,flexWrap:'wrap',alignItems:'center'}}><label><input type="checkbox" checked={!!d} onChange={e=>setDocuments(e.target.checked?[...documents,{id:f.id,artifactId:f.id,purpose:'sign'}]:documents.filter(d=>(d.artifactId??d.id)!==f.id))} /> {f.filename}</label>{d&&<select aria-label={`Purpose of ${f.filename}`} value={d.purpose} onChange={e=>setDocuments(documents.map(x=>(x.artifactId??x.id)===f.id?{...x,purpose:e.target.value}:x))}><option value="sign">Signable attachment</option><option value="reference">Reference document</option></select>}<a href={`/api/locket/files/${f.id}`} target="_blank" rel="noreferrer">Review PDF</a><small style={{overflowWrap:'anywhere'}}>SHA-256 {f.sha256}</small></div>})}
   <h3>Recipients in signing order</h3>{contacts.length>0&&<Field label="Add counterparty contact"><select defaultValue="" onChange={e=>{const c=contacts.find(c=>c.email===e.target.value);if(c)setRecipients([...recipients.filter(r=>r.email!==c.email),{name:c.name,email:c.email,action:'sign',partyRole:recipients.some(r=>r.partyRole==='counterparty')?`counterparty:${c.email}`:'counterparty'}]);e.target.value=''}}><option value="">Choose a recorded contact or signatory</option>{contacts.map((c,i)=><option key={i} value={c.email}>{c.name} · {c.email}</option>)}</select></Field>}
   {recipients.map((r,i)=><fieldset key={i} style={{minWidth:0}}><legend>Recipient {i+1}</legend><div style={{display:'flex',gap:8,flexWrap:'wrap'}}><input style={{minWidth:0,maxWidth:'100%'}} aria-label={`Packet recipient ${i+1} name`} placeholder="Name" value={r.name} onChange={e=>patchRecipient(i,'name',e.target.value)} required /><input style={{minWidth:0,maxWidth:'100%'}} aria-label={`Packet recipient ${i+1} email`} type="email" placeholder="Email" value={r.email} onChange={e=>patchRecipient(i,'email',e.target.value)} required /><select aria-label={`Packet recipient ${i+1} action`} value={r.action} onChange={e=>patchRecipient(i,'action',e.target.value)}><option value="sign">Signer</option><option value="copy">CC</option></select><input aria-label={`Packet recipient ${i+1} party role`} placeholder="Party role" value={r.partyRole} onChange={e=>patchRecipient(i,'partyRole',e.target.value)} required /></div><button type="button" disabled={i===0} onClick={()=>{const next=[...recipients];[next[i-1],next[i]]=[next[i],next[i-1]];setRecipients(next)}}>Move recipient {i+1} up</button> <button type="button" onClick={()=>setRecipients(recipients.filter((_,j)=>i!==j))}>Remove recipient {i+1}</button></fieldset>)}
   <button type="button" onClick={()=>setRecipients([...recipients,{name:'',email:'',action:'sign',partyRole:`counterparty:${recipients.length+1}`}])}>Add packet recipient</button>
   <h3>Manual signature fields</h3><p className="lk-muted">Template blocks place fields automatically. For other PDFs choose a page and click its preview, or enter top-left PDF point coordinates.</p>
   <div style={{display:'flex',gap:8,flexWrap:'wrap'}}><Field label="Field document"><select value={previewId} onChange={e=>{setPreviewId(e.target.value);setPage(1);setDimensions([])}}><option value="main">Main agreement</option>{documents.filter(d=>d.purpose==='sign').map(d=>{const f=files.find(f=>f.id===(d.artifactId??d.id));return <option key={d.id} value={d.artifactId??d.id}>{f?.filename}</option>})}</select></Field><Field label="Field page"><input type="number" min={1} max={dimensions.length||1000} value={page} onChange={e=>setPage(Number(e.target.value))} /></Field><Field label="Field kind"><select value={kind} onChange={e=>setKind(e.target.value)}>{['signature','date','name','title','initials'].map(k=><option key={k}>{k}</option>)}</select></Field><Field label="Field party role"><input value={partyRole} onChange={e=>setPartyRole(e.target.value)} /></Field></div>
   {selected&&<><button type="button" disabled={locket.busy} onClick={async()=>{const result=await locket.run('package.document.preview',{agreementId:a.id,artifactId:selected.id});if(result)setDimensions(result.pages)}}>Load PDF page dimensions</button><div style={{position:'relative',width:'100%',maxWidth:595,aspectRatio:`${size.width}/${size.height}`,border:'1px solid var(--border)'}}><SignaturePdfPreview artifactId={selected.id} page={page} onReady={setPreviewReady} /><Tooltip label="Place field"><button type="button" disabled={!previewReady} aria-label={`Place ${kind} on page ${page}`} style={{position:'absolute',inset:0,opacity:0,cursor:'crosshair'}} onClick={e=>{const box=e.currentTarget.getBoundingClientRect();addField(Math.round((e.clientX-box.left)/box.width*size.width),Math.round((e.clientY-box.top)/box.height*size.height))}} /></Tooltip>{fields.filter(f=>f.documentId===previewId&&f.page===page).map(f=><span key={f.id} style={{position:'absolute',pointerEvents:'none',left:`${f.x/size.width*100}%`,top:`${f.y/size.height*100}%`,width:`${f.width/size.width*100}%`,height:`${f.height/size.height*100}%`,background:'#fef3c7',border:'1px solid #b45309',fontSize:11}}>{f.kind} · {f.partyRole}</span>)}</div></>}
   <button type="button" onClick={()=>addField(60,100)}>Add field at coordinates</button>
   {fields.map((f,i)=><fieldset key={f.id} style={{minWidth:0}}><legend>{f.kind} · {f.partyRole} · page {f.page}</legend><div style={{display:'flex',gap:8,flexWrap:'wrap'}}>{['page','x','y','width','height'].map(key=><Field key={key} label={`Field ${i+1} ${key}`}><input style={{width:80}} type="number" value={f[key]} onChange={e=>setFields(fields.map((x,j)=>j===i?{...x,[key]:Number(e.target.value)}:x))} /></Field>)}</div><button type="button" onClick={()=>setFields(fields.filter((_,j)=>i!==j))}>Remove field {i+1}</button></fieldset>)}
   <Field label="Reason for packet changes"><input name="reason" required /></Field>
  </Form>
  <SignatureTagReview state={state} a={a} locket={locket} />
 </section>
}
