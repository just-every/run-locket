import { useState } from 'react'
import type { LocketState } from './api'
import type { Locket } from './app'
import { Field, Form, value } from './controls'
import { when, words } from './format'
export function Connections({state,locket}:{state:LocketState;locket:Locket}){
 if(state.actor.role!=='owner')return <p>Only the owner can inspect installation connections.</p>
 return <div className="lk-tab-page"><div className="lk-titlebar"><h1>Connections</h1></div><p>Read-only probes check account access. They never retry a send, signing request or accounting operation. Credentials stay in server settings. An unverified integration has no completed health proof.</p>
 {state.lifecycleWebhooks&&<LifecycleWebhooks config={state.lifecycleWebhooks} locket={locket}/>}
 <section className="lk-panel"><h2>Execution destinations</h2><p>Credentials stay in private installation settings. Saving an account creates a new revision and stales earlier waiting authorizations.</p><Form busy={locket.busy} submit="Save execution destination" onSubmit={async data=>{const kind=value(data,'kind'),prior=state.executionDestinations?.find(d=>d.kind===kind);await locket.run('execution.destination.configure',{kind,accountId:value(data,'accountId'),revision:prior?.revision??0})}}><Field label="Destination service"><select name="kind"><option value="google-drive">Google Drive</option><option value="onedrive">OneDrive</option><option value="sharepoint">SharePoint</option><option value="chest">Chest</option><option value="hubspot">HubSpot</option></select></Field><Field label="Provider account or drive ID"><input name="accountId" required/></Field></Form>{state.executionDestinations?.map(d=><p key={d.kind}>{d.kind}: {d.account_id} · revision {d.revision}</p>)}</section>
 {!state.connections.length&&!state.lifecycleWebhooks?.endpoint&&<p>No integrations configured.</p>}
 {state.connections.map(c=><section className="lk-panel" key={c.id} aria-label={c.id+' connection'} style={{overflowWrap:'anywhere'}}><h2>{c.label??words(c.id)}</h2><dl><dt>Account</dt><dd>{c.account}</dd><dt>Verified account</dt><dd>{c.provider_account??'Not yet verified'}</dd><dt>Status</dt><dd>{words(c.status)}</dd><dt>Reason</dt><dd>{words(c.reason)}</dd><dt>Last successful probe</dt><dd>{c.last_success_at?when(c.last_success_at):'Not yet recorded'}</dd><dt>Last successful operation</dt><dd>{c.last_sync_at?when(c.last_sync_at):'Not yet recorded'}</dd><dt>Owner alert</dt><dd>{c.alert_status==='accepted'?'Accepted by provider; delivery unconfirmed':c.alert_status?words(c.alert_status):'None'}</dd></dl><h3>Affected agreements</h3>{c.agreementIds.length?<ul>{c.agreementIds.map((id:string)=><li key={id}><a href={'#agreement/'+id}>{state.agreements.find(a=>a.id===id)?.title??id}</a></li>)}</ul>:<p>No linked agreement recorded.</p>}
 {c.probe?<button type="button" disabled={locket.busy} onClick={()=>locket.run('connection.check',{id:c.id})}>{c.status==='failing'?'Retry read-only check':'Check connection'}</button>:<p>A supported read-only probe is not available for this integration yet.</p>}
 <CredentialExpiry connection={c} locket={locket} now={state.now}/>
 </section>)}<p>Reconnect by updating the provider credential in the installation secret store, then retry the read-only check. This screen never accepts credentials.</p></div>
}

function LifecycleWebhooks({config,locket}:{config:NonNullable<LocketState['lifecycleWebhooks']>;locket:Locket}){
 const [key,setKey]=useState<{revision:number;value:string}|null>(null)
 const save=async (data:FormData)=>{
  const result=await locket.run('connection.lifecycle-webhook',{
   enabled:true,endpoint:value(data,'endpoint'),revision:config.revision,consent:data.has('consent'),
  })
  if(result?.signingKey)setKey({revision:result.revision,value:result.signingKey})
 }
 const disable=async()=>{
  if(await locket.run('connection.lifecycle-webhook',{enabled:false,revision:config.revision,consent:true}))setKey(null)
 }
 return <section className="lk-panel" aria-label="Signed lifecycle webhooks" style={{overflowWrap:'anywhere'}}>
  <h2>Signed lifecycle webhooks</h2>
  <p>Send request creation, approval and execution events for unrestricted, ungrouped agreements. Each event contains the agreement ID, event ID, event type and time.</p>
  <p>{config.endpoint?<><strong>Enabled</strong> · {config.endpoint}</>:<strong>Disabled</strong>}</p>
  {config.policyEnabled&&<p>Delivery is paused while repository access rules are enabled.</p>}
  {config.needsKey&&<p>Save the endpoint again to generate a signing key after the installation secret changed.</p>}
  {config.health&&<dl>
   <dt>Delivery health</dt><dd>{words(config.health.status)} · {config.health.reason}</dd>
   <dt>Last accepted delivery</dt><dd>{config.health.last_sync_at?when(config.health.last_sync_at):'None recorded'}</dd>
   <dt>Owner alert</dt><dd>{config.health.alert_status==='accepted'?'Accepted by mail provider':config.health.alert_status?words(config.health.alert_status):'None pending'}</dd>
  </dl>}
  <Form key={config.revision} busy={locket.busy} submit="Save webhook and generate key" onSubmit={save}>
   <Field label="Webhook endpoint"><input type="url" name="endpoint" defaultValue={config.endpoint??''} required maxLength={2000}/></Field>
   <label className="lk-check"><input type="checkbox" name="consent" required/> I authorize lifecycle event delivery to this endpoint.</label>
   <p>Saving replaces the signing key and cancels pending deliveries for the previous configuration.</p>
  </Form>
  {config.endpoint&&<button type="button" disabled={locket.busy} onClick={disable}>Disable webhook</button>}
  {key?.revision===config.revision&&<div>
   <Field label="Webhook signing key" hint="Save this key in your receiver before leaving this screen."><input readOnly value={key.value} spellCheck={false} autoComplete="off"/></Field>
   <button type="button" onClick={()=>setKey(null)}>Hide signing key</button>
  </div>}
  <h3>Recent webhook deliveries</h3>
  <button type="button" disabled={locket.busy} onClick={()=>void locket.refresh()}>Refresh delivery log</button>
  {config.deliveries.length?<ul>{config.deliveries.map(event=><li key={event.id}>
   <p><strong>{event.kind}</strong> · {words(event.status)} · {when(event.occurred_at)}</p>
   <p>Event ID <code>{event.id}</code> · <a href={'#agreement/'+event.agreement_id}>View agreement</a></p>
   {event.next_attempt_at&&event.status==='retrying'&&<p>Next attempt {when(event.next_attempt_at)}</p>}
   {event.cancellation&&<p>{event.cancellation==='access_changed'?'Agreement access changed.':event.cancellation==='restored_without_consent'?'Delivery ended when the installation was restored.':'Webhook configuration changed.'}</p>}
   {event.history.length>0&&<ol>{event.history.map((attempt,index)=><li key={index}>
    {when(attempt.at)} · {words(attempt.outcome)}{attempt.httpStatus&&` (HTTP ${attempt.httpStatus})`}
   </li>)}</ol>}
  </li>)}</ul>:<p>No webhook deliveries recorded.</p>}
 </section>
}

function CredentialExpiry({connection:c,locket,now}:{connection:any;locket:Locket;now:number}){
 const expiry=c.credentialExpiry
 const [value,setValue]=useState(''),[consent,setConsent]=useState(false)
 const save=async(clear=false)=>{const at=clear?null:Date.parse(value+'Z');if(!clear&&!Number.isFinite(at))return;await locket.run('connection.expiry',{id:c.id,version:expiry?.version??0,expiresAt:at,consent});setConsent(false);setValue('')}
 return <div><h3>Credential expiry</h3><p>{expiry?.expires_at?<>{expiry.source==='provider'?'Provider-discovered expiry':'Owner-recorded expiry'}: {when(expiry.expires_at)}. {expiry.expires_at<=now?'Expired.':expiry.expires_at<=now+7*86400000?'Renew within seven days.':''}</>:'Expiry unknown; no automatic expiry claim.'}</p>
 {expiry?.alert_status&&<p>Renewal alert: {expiry.alert_status==='accepted'?'Accepted by provider; delivery unconfirmed':words(expiry.alert_status)}</p>}
 <p>Record the expiry given by the provider. This does not change the credential. The hourly check sends one generic owner warning within seven days, including overdue dates.</p>
 <label>Credential expiry (UTC)<input type="datetime-local" value={value} onChange={e=>setValue(e.target.value)} /></label>
 <label><input type="checkbox" checked={consent} onChange={e=>setConsent(e.target.checked)}/>I confirm this owner-recorded expiry change.</label>
 <button type="button" disabled={locket.busy||!consent||!value} onClick={()=>save()}>Save credential expiry</button>
 {expiry?.expires_at&&<button type="button" disabled={locket.busy||!consent} onClick={()=>save(true)}>Clear recorded expiry</button>}
 </div>
}
