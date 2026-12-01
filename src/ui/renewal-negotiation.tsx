import { useState } from 'react'
import { renewalTemplateClauses, type RenewalClause, type RenewalOffer } from '../locket/renewal-template'
import type { LocketState, Row } from './api'
import type { Locket } from './app'
import { Badge, Field, Form, When, value } from './controls'
import { CustomFieldInputs, customFieldsFor, readCustomValues } from './custom-field-values'
import { money, parse, personName } from './format'
import { IntakeFormFields, formVisibleFields, readIntakeFormAnswers, type IntakeAnswers } from './intake-form-fields'

interface Props { state:LocketState; a:Row; brief:Row; locket:Locket; active:boolean }

function templateOptions(state:LocketState,a:Row) {
 return state.templateVersions.flatMap(version=>{
  const template=state.templates.find(t=>t.id===version.template_id)
  if (template?.type!=='amendment' || template.entity_id && template.entity_id!==a.entity_id) return []
  const word=state.wordTemplates.find(w=>w.id===version.id)
  const clauses=renewalTemplateClauses(
   {body:version.body,fields:version.fields,clauses:version.clauses},
   word?{marks:word.marks,pricing:word.pricing}:null,a.entity_id,
  )
  return clauses===null?[]:[{id:version.id,label:`${template.name} v${version.number}`,status:version.status,clauses}]
 })
}
type Template = ReturnType<typeof templateOptions>[number]

export function RenewalNegotiation({state,a,brief,locket,active}:Props) {
 const templates=templateOptions(state,a),approved=templates.filter(t=>t.status==='approved')
 const mandates=state.renewalMandates.filter(m=>m.brief_id===brief.id),current=mandates[0]
 const accepted=state.renewalRounds.some(r=>r.renewal_id===brief.renewal_id&&r.deadline_at===brief.deadline_at&&r.status==='accepted')
 const latest=current&&state.renewalRounds.find(r=>r.mandate_id===current.id)
 if (!active && !mandates.length) return null
 return <section aria-label="Renewal negotiation">
  <h4>Renewal negotiation</h4>
  {active&&!accepted&&latest?.status!=='pending'&&<details>
   <summary>{current?'Revise negotiation mandate':'Set negotiation mandate'}</summary>
   {approved.length?<MandateForm key={current?.id??brief.id} brief={brief} current={current} templates={approved} locket={locket}/>:
    <p>In the Library, approve an amendment template with <code>annual_price</code> and <code>term_months</code> fields to start.</p>}
  </details>}
  {mandates.map(mandate=>{
   const template=templates.find(t=>t.id===mandate.template_version_id)
   const rounds=state.renewalRounds.filter(r=>r.mandate_id===mandate.id)
   const editable=active&&!accepted&&mandate.id===current.id
   return <details key={mandate.id} open={mandate.id===current.id}>
    <summary>Mandate revision {mandate.revision} · {money(mandate.target_cents)} USD target</summary>
    <p>Set by {personName(state,mandate.set_by)} <When at={mandate.set_at}/> · {template?.label??'Amendment template'}</p>
    <p>Annual target {money(mandate.target_cents)} USD · Walk-away {money(mandate.maximum_cents)} USD · Term {mandate.minimum_months}–{mandate.maximum_months} months</p>
    {template&&<MandatedClauses clauses={template.clauses} limits={parse(mandate.clause_limits)}/>}
    {editable&&template?.status!=='approved'&&<p>Choose a currently approved template in a revised mandate.</p>}
    {editable&&template?.status==='approved'&&rounds[0]?.status!=='pending'&&
     <CounterForm key={rounds[0]?.id??mandate.id} brief={brief} mandate={mandate} previous={rounds[0]} template={template} locket={locket}/>}
    {rounds.map((round,index)=><NegotiationRound key={round.id} {...{state,a,brief,locket,mandate,round,template}}
     reviewable={editable&&index===0} templateApproved={template?.status==='approved'}/>)}
   </details>
  })}
 </section>
}

function MandateForm({brief,current,templates,locket}:{brief:Row;current:Row|undefined;templates:Template[];locket:Locket}) {
 const [templateId,setTemplateId]=useState(templates.find(t=>t.id===current?.template_version_id)?.id??templates[0].id)
 const template=templates.find(t=>t.id===templateId)??templates[0],limits=parse<Record<string,string[]>>(current?.clause_limits??'{}')
 return <Form busy={locket.busy} submit="Save negotiation mandate" onSubmit={data=>void locket.run('renewal.mandate.set',{
  briefId:brief.id,revision:current?.revision??0,templateVersionId:template.id,targetPrice:value(data,'target'),
  maximumPrice:value(data,'maximum'),minimumMonths:Number(value(data,'minimumMonths')),maximumMonths:Number(value(data,'maximumMonths')),
  clauseLimits:Object.fromEntries(template.clauses.map(c=>[c.key,data.getAll('limit-'+c.key)])),
 })}>
  <Field label="Approved amendment template"><select value={template.id} onChange={e=>setTemplateId(e.target.value)}>
   {templates.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}
  </select></Field>
  <Field label="Target annual price (USD)"><input name="target" type="number" min="0" step="0.01" required defaultValue={current ? current.target_cents/100 : undefined}/></Field>
  <Field label="Walk-away annual price (USD)"><input name="maximum" type="number" min="0" step="0.01" required defaultValue={current ? current.maximum_cents/100 : undefined}/></Field>
  <Field label="Minimum term (months)"><input name="minimumMonths" type="number" min="1" max="1200" required defaultValue={current?.minimum_months}/></Field>
  <Field label="Maximum term (months)"><input name="maximumMonths" type="number" min="1" max="1200" required defaultValue={current?.maximum_months}/></Field>
  {template.clauses.map(c=><fieldset key={template.id+'-'+c.key}>
   <legend>Allowed wording for {c.title}</legend>
   {c.variants.map(v=><label key={v.id}>
    <input type="checkbox" name={'limit-'+c.key} value={v.id} defaultChecked={template.id===current?.template_version_id&&limits[c.key]?.includes(v.id)}/> {v.label}{v.text&&<> · {v.text}</>}
   </label>)}
  </fieldset>)}
 </Form>
}

function MandatedClauses({clauses,limits}:{clauses:RenewalClause[];limits:Record<string,string[]>}) {
 return clauses.length>0&&<ul aria-label="Mandated clause positions">{clauses.map(c=><li key={c.key}>{c.title} · {c.variants.filter(v=>limits[c.key]?.includes(v.id)).map(v=>v.label).join(', ')}</li>)}</ul>
}

function CounterForm({brief,mandate,previous,template,locket}:{brief:Row;mandate:Row;previous:Row|undefined;template:Template;locket:Locket}) {
 return <details>
  <summary>Record a counteroffer</summary>
  <Form busy={locket.busy} submit="Assess counteroffer" onSubmit={data=>void locket.run('renewal.counter.record',{
   briefId:brief.id,mandateId:mandate.id,previousRoundId:previous?.id??null,annualPrice:value(data,'price'),
   termMonths:Number(value(data,'term')),counterReference:value(data,'reference'),
   clauseChoices:Object.fromEntries(template.clauses.map(c=>[c.key,c.variants[Number(value(data,'choice-'+c.key))]?.id??null])),
  })}>
   <Field label="Counteroffer annual price (USD)"><input name="price" type="number" min="0" step="0.01" required/></Field>
   <Field label="Counteroffer term (months)"><input name="term" type="number" min="1" max="1200" required/></Field>
   {template.clauses.map(c=><Field key={c.key} label={c.title}>
    <select name={'choice-'+c.key} defaultValue="" required>
     <option value="" disabled>Choose wording</option>
     {c.variants.map((v,i)=><option key={v.id} value={i}>{v.label}</option>)}
     <option value="-1">Other wording</option>
    </select>
   </Field>)}
   <Field label="Counteroffer excerpt or reference" hint="Include any wording that differs from the template."><textarea name="reference" required maxLength={4000}/></Field>
  </Form>
 </details>
}

function OfferTerms({offer,clauses}:{offer:RenewalOffer;clauses:RenewalClause[]}) {
 return <><p>{money(offer.annualPriceCents)} USD per year for {offer.termMonths} months</p>
  {clauses.length>0&&<ul>{clauses.map(c=>{
   const wording=c.variants.find(v=>v.id===offer.clauseChoices[c.key])
   return <li key={c.key}>{c.title} · {wording?.label??'Other wording'}{wording?.text&&<> · {wording.text}</>}</li>
  })}</ul>}
 </>
}

function NegotiationRound({state,brief,locket,mandate,round,template,reviewable,templateApproved}:Omit<Props,'active'>&{
 mandate:Row;round:Row;template:Template|undefined;reviewable:boolean;templateApproved:boolean
}) {
 const payload={briefId:brief.id,mandateId:mandate.id,roundId:round.id}
 const counter=parse<RenewalOffer>(round.counteroffer),response=parse<RenewalOffer|null>(round.response)
 const clauses=template?.clauses??[]
 const amendment=state.agreements.find(draft=>draft.id===round.amendment_id)
 return <article className="lk-card" aria-label={`Negotiation round ${round.number}`}>
  <h5>Round {round.number} <Badge value={round.status} label={round.status==='pending'?'Response needs approval':round.status==='escalated'?'Escalated to decision-maker':undefined} tone={round.status==='escalated'?'warn':undefined}/></h5>
  <p>Counteroffer recorded by {personName(state,round.recorded_by)} <When at={round.recorded_at}/></p>
  <OfferTerms offer={counter} clauses={clauses}/><blockquote>{round.counter_reference}</blockquote>
  {round.status==='escalated'&&<ul>{parse<string[]>(round.escalation).map((reason,i)=><li key={i}>{reason}</li>)}</ul>}
  {response&&<><strong>Proposed response</strong><OfferTerms offer={response} clauses={clauses}/></>}
  {round.reviewed_at!==null&&<p>Reviewed by {personName(state,round.reviewed_by)} <When at={round.reviewed_at}/>{round.review_reason&&<> · {round.review_reason}</>}</p>}
  {reviewable&&round.status==='pending'&&<Form busy={locket.busy} submit="Record response decision" onSubmit={data=>void locket.run('renewal.response.review',{
   ...payload,decision:value(data,'decision'),reason:value(data,'reason'),
  })}>
   <Field label="Response decision"><select name="decision" required>
    <option value="">Choose a decision</option>{templateApproved&&<option value="approve">Approve response</option>}
    <option value="reject">Reject response</option>
   </select></Field>
   <Field label="Decision reason" hint="Required when rejecting the response."><textarea name="reason" maxLength={2000}/></Field>
  </Form>}
  {reviewable&&templateApproved&&round.status==='approved'&&response&&<AcceptanceForm state={state} locket={locket} payload={payload} counter={counter} response={response}/>}
  {round.status==='accepted'&&<>
   <strong>Accepted {round.accepted_offer==='response'?'approved response':'counteroffer'}</strong>
   <p>Recorded by {personName(state,round.accepted_by)} <When at={round.accepted_at}/> · {round.acceptance_reference}</p>
   {amendment&&<a href={`#agreement/${amendment.id}`}>Open linked amendment · {amendment.reference}</a>}
  </>}
 </article>
}

function AcceptanceForm({state,locket,payload,counter,response}:{state:LocketState;locket:Locket;payload:Record<string,string>;counter:RenewalOffer;response:RenewalOffer}) {
 const forms=state.intakeForms.filter(f=>f.canLaunch&&f.published?.definition.type==='amendment')
 const [formId,setFormId]=useState(forms[0]?.id??''),[answers,setAnswers]=useState<IntakeAnswers>({}),[offer,setOffer]=useState('response')
 const form=forms.find(f=>f.id===formId)?.published
 const terms=offer==='response'?response:counter
 const fields=form?formVisibleFields(form.definition,{...answers,value:(terms.annualPriceCents/100).toFixed(2)}):[]
 const custom=customFieldsFor(state,'amendment')
 return <Form busy={locket.busy} submit="Record accepted offer and draft amendment" onSubmit={async data=>{
  await locket.run('renewal.offer.accept',{...payload,offer,acceptanceReference:value(data,'reference'),
   ...(form?{formVersionId:form.id,formAnswers:await readIntakeFormAnswers(answers,fields)}:{}),
   customValues:readCustomValues(data,custom),
  })
 }}>
  <Field label="Accepted offer"><select value={offer} onChange={e=>setOffer(e.target.value)}>
   <option value="response">Approved response · {money(response.annualPriceCents)} USD</option>
   <option value="counteroffer">Recorded counteroffer · {money(counter.annualPriceCents)} USD</option>
  </select></Field>
  <Field label="Acceptance excerpt or reference"><textarea name="reference" required maxLength={4000}/></Field>
  {forms.length>0&&<Field label="Amendment request form"><select value={formId} onChange={e=>{setFormId(e.target.value);setAnswers({})}}>
   {forms.map(f=><option key={f.id} value={f.id}>{f.published!.definition.name}</option>)}
  </select></Field>}
  {form&&<>
   <Field label="Amendment department"><select value={String(answers.department??'')} onChange={e=>setAnswers({...answers,department:e.target.value})}>
    <option value="">Choose…</option>{state.intakeAudiences.filter(d=>d.kind==='department').map(d=><option key={d.id} value={d.id}>{d.name}</option>)}
   </select></Field>
   <Field label="Amendment region"><input value={String(answers.region??'')} onChange={e=>setAnswers({...answers,region:e.target.value})}/></Field>
   <IntakeFormFields fields={fields} answers={answers} onChange={(key,answer)=>setAnswers({...answers,[key]:answer})} state={state}/>
  </>}
  <CustomFieldInputs state={state} fields={custom} stage="draft" stored={false}/>
  <p>Record terms already agreed by the parties. The linked draft goes through agreement review, approval and signature.</p>
 </Form>
}
