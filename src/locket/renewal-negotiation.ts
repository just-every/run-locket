import { agreementAccessSql, may, newAgreementPolicySql, roleSql, visibleSetSql } from './access'
import { agreementHandlers } from './agreements'
import type { Ctx, Handler } from './commands'
import { entityById, entityValues, requireEntityScope } from './entities'
import { refuseErasedAddress } from './erasure-addresses'
import { requireFamilyClear } from './family-analysis-guard'
import { installationSettings } from './installation'
import { lifecycle } from './lifecycle'
import { bool, fail, integer, json, money, object, oneOf, optionalText, parse, sql, text } from './model'
import { notificationWrites } from './notifications'
import { visibleAgreement, type AgreementRow } from './records'
import { decisionBrief, reviewBriefSources } from './renewal-briefs'
import { renewalClauseText, renewalTemplateClauses, type RenewalClause, type RenewalOffer } from './renewal-template'
import { fullFieldsCheck } from './repository-access'

interface Mandate {
 id: string
 revision: number
 template_version_id: string
 target_cents: number
 maximum_cents: number
 minimum_months: number
 maximum_months: number
 clause_limits: string
}
interface Round {
 id: string
 number: number
 status: 'pending'|'escalated'|'approved'|'rejected'|'accepted'
 counteroffer: string
 response: string | null
 counter_reference: string
 kind: 'counter'|'opening'
 message_draft: string | null
 sent_at: number | null
}
interface NegotiationTemplate {
 id: string
 status: string
 type: string
 entity_id: string | null
 body: string
 fields: string
 clauses: string
 marks: string | null
 pricing: string | null
}

async function context(c:Ctx,p:Record<string,unknown>) {
 const {b,snapshot}=await decisionBrief(c,p.briefId)
 const a=await visibleAgreement(c,b.agreement_id)
 const termEnd=snapshot.current.end as string
 const {sources,checks}=await reviewBriefSources(c,b,snapshot.settingsVersion)
 checks.push(await requireFamilyClear(c,a.id))
 const cycleOpen=sql(`NOT EXISTS(SELECT 1 FROM lk_renewal_rounds r JOIN lk_renewal_mandates m ON m.id=r.mandate_id
  JOIN lk_renewal_briefs b ON b.id=m.brief_id WHERE r.renewal_id=? AND r.status='accepted'
  AND (r.deadline_at=? OR json_extract(b.content,'$.current.end')=?))`,b.renewal_id,b.deadline_at,termEnd)
 if (!(await c.db.prepare(`SELECT (${cycleOpen.sql}) AS open`).bind(...cycleOpen.params).first<{open:number}>())?.open)
  fail('OFFER_ACCEPTED','A renewal amendment already exists for this term.',409)
 checks.push(cycleOpen)
 const maker={...c.actor,id:snapshot.decisionMakerId as string}
 const makerAccess=agreementAccessSql(maker.id)
 const sourceIds=sources.map(s=>s.id)
 const familyChecks=[
  sql(`EXISTS(SELECT 1 FROM oa_operators WHERE id=? AND status='active') AND ${roleSql} IN ('owner','approver')`,maker.id,maker.id),
  fullFieldsCheck(maker),
  visibleSetSql(maker,sourceIds),
  sql(`NOT EXISTS(SELECT 1 FROM lk_agreements a WHERE a.parent_id=? AND a.relation='amends'
   AND a.id NOT IN (SELECT value FROM json_each(?)) AND (${makerAccess.sql}))`,a.id,json(sourceIds),...makerAccess.params),
 ]
 const verified=await c.db.batch<{current:number}>(familyChecks.map(check=>c.db.prepare(`SELECT (${check.sql}) AS current`).bind(...check.params)))
 if (verified.some(result=>!result.results[0]?.current))
  fail('STALE','The decision-maker or accessible family changed. Prepare and review a new brief.',409)
 checks.push(...familyChecks)
 const [renewal,terms,notices,settings]=await Promise.all([
  c.db.prepare('SELECT * FROM lk_renewals WHERE id=? AND agreement_id=?').bind(b.renewal_id,a.id).first<Record<string,any>&{id:string}>(),
  c.db.prepare("SELECT * FROM lk_terms WHERE agreement_id=? AND status='confirmed'").bind(a.id).all<{id:string}>(),
  c.db.prepare("SELECT * FROM lk_notices WHERE renewal_id=? AND status='sent'").bind(b.renewal_id).all<{id:string}>(),
  installationSettings(c.db),
 ])
 const current=lifecycle(a,terms.results,renewal?[renewal]:[],notices.results,c.now,settings.rollNoticeDeadlines)
 if (!renewal || current.deadline?.at!==b.deadline_at || current.end!==termEnd || current.chain.at(-1)?.decision==='terminate')
  fail('STALE','This brief is no longer for a current renewal under negotiation.',409)
 const renewalFields=['deadline_at','term_number','generation_id','decisions','decision','decided_at','termination_date']
 checks.push(sql(`EXISTS(SELECT 1 FROM lk_renewals WHERE id=? AND ${renewalFields.map(field=>field+' IS ?').join(' AND ')})`,renewal.id,...renewalFields.map(field=>renewal[field])))
 checks.push(sql("COALESCE((SELECT version FROM lk_installation_settings WHERE id='installation'),0)=?",settings.version))
 return {a,b,checks,makerId:maker.id}
}
async function templateFor(c:Ctx,id:string,entityId:string|null) {
 const template=await c.db.prepare(`SELECT v.id,v.status,v.body,v.fields,v.clauses,t.type,t.entity_id,w.marks,w.pricing
  FROM lk_template_versions v JOIN lk_templates t ON t.id=v.template_id LEFT JOIN lk_word_templates w ON w.id=v.id
  WHERE v.id=?`).bind(id).first<NegotiationTemplate>()
 if (!template || template.type!=='amendment' || template.status!=='approved')
  fail('TEMPLATE_NOT_APPROVED','Choose an approved amendment template version.',409)
 requireEntityScope(template.entity_id,{entity_id:entityId},'The amendment template')
 const clauses=renewalTemplateClauses(template,template.marks===null?null:{marks:template.marks,pricing:template.pricing},entityId)
 if (!clauses) fail('TEMPLATE_FIELDS','Choose an amendment template that places annual_price and term_months and can be filled from the renewal.',409)
 return {clauses,template,check:sql("(SELECT status FROM lk_template_versions WHERE id=?)='approved'",id)}
}
function price(p:Record<string,unknown>,key:string) {
 return money(p,key) ?? fail('INVALID',`${key} is required.`)
}
function exactClauses(clauses:RenewalClause[],input:Record<string,unknown>) {
 if (Object.keys(input).length!==clauses.length || clauses.some(clause=>!Object.hasOwn(input,clause.key)))
  fail('INVALID','Provide a choice for each amendment clause.')
}
async function currentMandate(c:Ctx,briefId:string) {
 const mandate=await c.db.prepare('SELECT * FROM lk_renewal_mandates WHERE brief_id=? ORDER BY revision DESC LIMIT 1').bind(briefId).first<Mandate>()
 const check=sql('COALESCE((SELECT MAX(revision) FROM lk_renewal_mandates WHERE brief_id=?),0)=?',briefId,mandate?.revision??0)
 return {mandate,check}
}
async function latestRound(c:Ctx,mandateId:string) {
 const round=await c.db.prepare('SELECT * FROM lk_renewal_rounds WHERE mandate_id=? ORDER BY number DESC LIMIT 1').bind(mandateId).first<Round>()
 const check=sql("COALESCE((SELECT MAX(number) FROM lk_renewal_rounds WHERE mandate_id=?),0)=?",mandateId,round?.number??0)
 return {round,check}
}
const setMandate:Handler=async(c,p)=>{
 const {a,b,checks}=await context(c,p)
 const {mandate,check}=await currentMandate(c,b.id)
 if (integer(p,'revision')!==(mandate?.revision??0)) fail('STALE','Reload and review the current mandate.',409)
 checks.push(check)
 if (mandate) {
  const {round,check}=await latestRound(c,mandate.id)
  if (round?.status==='pending') fail('REVIEW_REQUIRED','Decide on the pending response before changing the mandate.',409)
  checks.push(check)
 }
 const target=price(p,'targetPrice'),maximum=price(p,'maximumPrice')
 const minMonths=integer(p,'minimumMonths',1,1200),maxMonths=integer(p,'maximumMonths',minMonths,1200)
 if (maximum<target) fail('INVALID','The walk-away price must be at least the target price.')
 const templateId=text(p,'templateVersionId',100),template=await templateFor(c,templateId,a.entity_id)
 const limitsInput=object(p.clauseLimits,'clauseLimits')
 exactClauses(template.clauses,limitsInput)
 const limits=Object.fromEntries(template.clauses.map(clause=>{
  const ids=limitsInput[clause.key]
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size!==ids.length || ids.some(id=>!clause.variants.some(v=>v.id===id)))
   fail('INVALID',`Choose allowed wording for ${clause.title}.`)
  return [clause.key,ids]
 }))
 const revision=(mandate?.revision??0)+1,id=c.commandId
 return {allowed:may.renewalDecision,result:{id,revision},checks:[...checks,template.check],
  writes:[sql('INSERT INTO lk_renewal_mandates VALUES(?,?,?,?,?,?,?,?,?,?,?)',id,b.id,revision,templateId,target,maximum,minMonths,maxMonths,json(limits),c.actor.id,c.now)],
  audit:[{action:'renewal.mandate.set',agreementId:a.id,summary:`Set renewal mandate revision ${revision} with price, term, clause and template limits.`}]}
}
async function negotiation(c:Ctx,p:Record<string,unknown>) {
 const base=await context(c,p)
 const {mandate,check}=await currentMandate(c,base.b.id)
 if (!mandate || mandate.id!==text(p,'mandateId',100)) fail('STALE','Reload and review the current renewal mandate.',409)
 base.checks.push(check)
 const latest=await latestRound(c,mandate.id)
 base.checks.push(latest.check)
 return {...base,mandate,round:latest.round}
}
const amendmentTitle=(a:AgreementRow)=>`Renewal amendment: ${a.title}`.slice(0,200)
const offerFields=(a:AgreementRow,offer:RenewalOffer)=>({
 annual_price:(offer.annualPriceCents/100).toFixed(2),term_months:String(offer.termMonths),agreement_reference:a.reference,
})
async function responseDraft(c:Ctx,a:AgreementRow,offer:RenewalOffer,source:Awaited<ReturnType<typeof templateFor>>,checks:ReturnType<typeof sql>[]) {
 const party=await c.db.prepare('SELECT name,version FROM lk_parties WHERE id=?').bind(a.party_id).first<{name:string;version:number}>()
 if (!party) fail('STALE','The counterparty changed. Review the current agreement.',409)
 const entity=await entityById(c,a.entity_id)
 checks.push(sql('(SELECT version FROM lk_parties WHERE id=?)=?',a.party_id,party.version))
 if(entity)checks.push(sql('(SELECT version FROM lk_entities WHERE id=?)=?',entity.id,entity.version))
 const {template,clauses}=source,fields=offerFields(a,offer)
 const placeholders=parse<{name:string}[]>(template.fields).map(field=>'{{'+field.name+'}}').join(' ')
 const values={...fields,title:amendmentTitle(a),counterparty:party.name,...entityValues(entity,template.body+' '+placeholders)}
 const positions=clauses.map(clause=>`${clause.title} — ${renewalClauseText(clause,offer.clauseChoices[clause.key],values,template.marks)}`)
 return [
  `For renewal of ${a.reference}, we propose USD ${fields.annual_price} per year for ${offer.termMonths} months.`,
  ...positions,
  'These terms are subject to approval and execution of a written amendment.',
 ].join('\n\n')
}

async function requireCurrentDraft(c:Ctx,a:AgreementRow,round:Round,source:Awaited<ReturnType<typeof templateFor>>,checks:ReturnType<typeof sql>[]) {
 if (!round.message_draft || !round.response) fail('DRAFT_REQUIRED','Record a new counteroffer to prepare a reviewable response.',409)
 if (round.message_draft!==await responseDraft(c,a,parse<RenewalOffer>(round.response),source,checks))
  fail('STALE','The proposed wording changed. Review a new response before continuing.',409)
}

const proposeOpening:Handler=async(c,p)=>{
 const {a,b,mandate,round,checks}=await negotiation(c,p)
 if (round) fail('ROUND_STATUS','An opening offer can only start a mandate with no recorded round.',409)
 const template=await templateFor(c,mandate.template_version_id,a.entity_id)
 const limits=parse<Record<string,string[]>>(mandate.clause_limits),input=object(p.clauseChoices,'clauseChoices')
 exactClauses(template.clauses,input)
 const clauseChoices=Object.fromEntries(template.clauses.map(clause=>{
  const choice=text(input,clause.key,100)
  if (!limits[clause.key].includes(choice)) fail('INVALID',`Choose a position inside the mandate for ${clause.title}.`)
  return [clause.key,choice]
 }))
 const offer:RenewalOffer={annualPriceCents:mandate.target_cents,termMonths:integer(p,'termMonths',mandate.minimum_months,mandate.maximum_months),clauseChoices}
 const id=c.commandId,draft=await responseDraft(c,a,offer,template,checks)
 return {allowed:may.renewalDecision,result:{id,status:'pending'},
  checks:[...checks,template.check,...await refuseErasedAddress(c,'request.create',{draft})],
  writes:[sql(`INSERT INTO lk_renewal_rounds
   (id,mandate_id,agreement_id,renewal_id,deadline_at,number,counteroffer,counter_reference,response,escalation,status,recorded_by,recorded_at,kind,message_draft)
   VALUES(?,?,?,?,?,1,'null','',?,'[]','pending',?,?,'opening',?)`,id,mandate.id,a.id,b.renewal_id,b.deadline_at,json(offer),c.actor.id,c.now,draft)],
  audit:[{action:'renewal.offer.propose',agreementId:a.id,summary:'Drafted the opening renewal offer for human review.'}]}
}

const recordCounter:Handler=async(c,p)=>{
 const {a,b,makerId,mandate,round,checks}=await negotiation(c,p)
 if ((round?.id??null)!==(p.previousRoundId??null)) fail('STALE','Reload and review the latest negotiation round.',409)
 if (round?.status==='pending') fail('REVIEW_REQUIRED','Decide on the pending response before recording another counteroffer.',409)
 if (round?.kind==='opening' && round.status==='approved' && round.sent_at===null)
  fail('SENDING_REQUIRED','Record sending the approved opening offer before recording its counteroffer.',409)
 const template=await templateFor(c,mandate.template_version_id,a.entity_id)
 const limits=parse<Record<string,string[]>>(mandate.clause_limits),input=object(p.clauseChoices,'clauseChoices')
 exactClauses(template.clauses,input)
 const choices=Object.fromEntries(template.clauses.map(({key,title,variants})=>{
  const choice=input[key]
  if (choice!==null && !variants.some(v=>v.id===choice)) fail('INVALID',`Select the recorded wording for ${title}, or identify it as other wording.`)
  return [key,choice as string|null]
 }))
 const counter:RenewalOffer={annualPriceCents:price(p,'annualPrice'),termMonths:integer(p,'termMonths',1,1200),clauseChoices:choices}
 const reference=text(p,'counterReference',4000)
 checks.push(...await refuseErasedAddress(c,'request.create',{counterReference:reference}))
 const escalation=[
  ...(counter.annualPriceCents>mandate.maximum_cents?['Annual price exceeds the walk-away limit.']:[]),
  ...(counter.termMonths<mandate.minimum_months||counter.termMonths>mandate.maximum_months?['Term length is outside the mandate.']:[]),
  ...template.clauses.filter(({key})=>!limits[key].some(id=>id===choices[key])).map(({title})=>`Wording for ${title} is outside the mandate.`),
  ...(bool(p,'additionalChanges')?['The counteroffer includes additional changes outside the mandate.']:[]),
 ]
 // Split the gap between the target and an acceptable higher counter, rounding down to a cent.
 const annualPriceCents=counter.annualPriceCents<=mandate.target_cents?counter.annualPriceCents:mandate.target_cents+Math.floor((counter.annualPriceCents-mandate.target_cents)/2)
 const response:RenewalOffer|null=escalation.length?null:{...counter,annualPriceCents}
 const number=(round?.number??0)+1,id=c.commandId,status=response?'pending':'escalated'
 const draft=response?await responseDraft(c,a,response,template,checks):null
 if (draft) checks.push(...await refuseErasedAddress(c,'request.create',{draft}))
 const escalationAlert=!response&&makerId!==c.actor.id
  ?notificationWrites(c,{key:id,agreementId:a.id,recipientId:makerId,kind:'renewal_escalation'}):[]
 return {allowed:may.renewalDecision,result:{id,status},checks:[...checks,template.check],
  writes:[sql(`INSERT INTO lk_renewal_rounds
   (id,mandate_id,agreement_id,renewal_id,deadline_at,number,counteroffer,counter_reference,response,escalation,status,recorded_by,recorded_at,message_draft)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,id,mandate.id,a.id,b.renewal_id,b.deadline_at,number,json(counter),reference,response?json(response):null,json(escalation),status,c.actor.id,c.now,draft),...escalationAlert],
  audit:[{action:'renewal.counter.record',agreementId:a.id,summary:response?'Recorded a counteroffer and drafted a response for human review.':'Escalated a counteroffer outside the mandate to the decision-maker.'}]}
}
function requireRound(p:Record<string,unknown>,round:Round|null,status:Round['status']) {
 if (!round || round.id!==text(p,'roundId',100)) fail('STALE','Reload and review the latest negotiation round.',409)
 if (round.status!==status) fail('ROUND_STATUS',status==='pending'?'Only a pending response can be reviewed.':'Approve the proposed response before recording an accepted offer.',409)
 return round
}
const reviewResponse:Handler=async(c,p)=>{
 const {a,mandate,round,checks}=await negotiation(c,p)
 const selected=requireRound(p,round,'pending')
 const decision=oneOf(p,'decision',['approve','reject'] as const),status=decision==='approve'?'approved':'rejected'
 const reason=decision==='reject'?text(p,'reason',2000):optionalText(p,'reason',2000)
 if (reason) checks.push(...await refuseErasedAddress(c,'request.create',{reason}))
 if (decision==='approve') {
  const template=await templateFor(c,mandate.template_version_id,a.entity_id)
  await requireCurrentDraft(c,a,selected,template,checks)
  checks.push(template.check)
 }
 return {allowed:may.renewalDecision,result:{id:selected.id,status},
  checks:[...checks,sql("EXISTS(SELECT 1 FROM lk_renewal_rounds WHERE id=? AND status='pending' AND counter_reference=? AND message_draft IS ?)",selected.id,selected.counter_reference,selected.message_draft)],
  writes:[sql('UPDATE lk_renewal_rounds SET status=?,reviewed_by=?,reviewed_at=?,review_reason=? WHERE id=?',status,c.actor.id,c.now,reason,selected.id)],
  audit:[{action:'renewal.response.'+decision,agreementId:a.id,summary:`${decision==='approve'?'Approved':'Rejected'} the exact proposed renewal response.`}]}
}
const recordResponseSent:Handler=async(c,p)=>{
 const {a,mandate,round,checks}=await negotiation(c,p)
 const selected=requireRound(p,round,'approved')
 if (selected.sent_at!==null) fail('ALREADY_SENT','Manual sending for this response is already recorded.',409)
 const reference=text(p,'sentReference',4000)
 const template=await templateFor(c,mandate.template_version_id,a.entity_id)
 await requireCurrentDraft(c,a,selected,template,checks)
 return {allowed:may.renewalDecision,result:{id:selected.id,sentAt:c.now},
  checks:[...checks,template.check,...await refuseErasedAddress(c,'request.create',{reference}),
   sql("EXISTS(SELECT 1 FROM lk_renewal_rounds WHERE id=? AND status='approved' AND sent_at IS NULL AND message_draft IS ?)",selected.id,selected.message_draft)],
  writes:[sql('UPDATE lk_renewal_rounds SET sent_reference=?,sent_by=?,sent_at=? WHERE id=?',reference,c.actor.id,c.now,selected.id)],
  audit:[{action:'renewal.response.sent',agreementId:a.id,summary:'Recorded manual sending of the approved renewal response.'}]}
}

const acceptOffer:Handler=async(c,p)=>{
 const {a,b,makerId,mandate,round,checks}=await negotiation(c,p)
 const selected=requireRound(p,round,'approved')
 const choice=oneOf(p,'offer',selected.kind==='opening'?['response'] as const:['counteroffer','response'] as const)
 if (choice==='response' && selected.sent_at===null)
  fail('SENDING_REQUIRED','Record sending the approved response before recording its acceptance.',409)
 const offer=parse<RenewalOffer>(selected[choice]),reference=text(p,'acceptanceReference',4000)
 const template=await templateFor(c,mandate.template_version_id,a.entity_id)
 await requireCurrentDraft(c,a,selected,template,checks)
 const fields=offerFields(a,offer)
 const payload={
  title:amendmentTitle(a),type:'amendment',parentId:a.id,partyId:a.party_id,entityId:a.entity_id,
  timezone:a.timezone,restricted:true,ownerId:makerId,currency:'USD',value:fields.annual_price,templateVersionId:mandate.template_version_id,
  fields,clauseChoices:offer.clauseChoices,
  formVersionId:p.formVersionId,formAnswers:p.formAnswers,customValues:p.customValues,
 }
 const erasureChecks=await refuseErasedAddress(c,'request.create',{...payload,counterReference:selected.counter_reference,acceptanceReference:reference,draft:selected.message_draft})
 const out=await agreementHandlers['request.create'](c,payload)
 const result=out.result as {id:string;reference:string;versionId:string}
 const department=await c.db.prepare(`SELECT COALESCE((SELECT department_id FROM lk_agreement_departments WHERE agreement_id=?),
  (SELECT json_extract(answers,'$.department') FROM lk_request_forms WHERE agreement_id=?),'') AS id`).bind(a.id,a.id).first<{id:string}>()
 const dept=department?.id || String(object(p.formAnswers??{},'formAnswers').department??'')
 const policy=newAgreementPolicySql(c.actor.id,'amendment',dept)
 const access=sql(`(${policy.sql}) AND (${roleSql} IN ('owner','counsel')
  OR NOT EXISTS(SELECT 1 FROM lk_agreement_groups WHERE agreement_id=?)
  OR EXISTS(SELECT 1 FROM lk_agreement_groups g JOIN lk_intake_members m ON m.audience_id=g.audience_id WHERE g.agreement_id=? AND m.operator_id=?))`,
  ...policy.params,c.actor.id,a.id,a.id,c.actor.id)
 if (!(await c.db.prepare(`SELECT (${access.sql}) AS allowed`).bind(...access.params).first<{allowed:number}>())?.allowed)
  fail('FORBIDDEN','This role needs access to amendments in the agreement’s department.',403)
 return {...out,allowed:may.renewalDecision,result:{...result,briefId:b.id,roundId:selected.id},
  checks:[...checks,...(out.checks??[]),...erasureChecks,template.check,access,
   sql("EXISTS(SELECT 1 FROM lk_renewal_rounds WHERE id=? AND status='approved' AND counter_reference=? AND sent_at IS ? AND message_draft IS ?)",selected.id,selected.counter_reference,selected.sent_at,selected.message_draft)],
  writes:[...out.writes,
   sql(`INSERT INTO lk_renewal_amendment_sources(agreement_id,source_id)
    SELECT ?,json_extract(value,'$.id') FROM json_each(?)
    UNION SELECT ?,source_id FROM lk_renewal_amendment_sources
      WHERE agreement_id IN (SELECT json_extract(value,'$.id') FROM json_each(?))`,result.id,b.sources,result.id,b.sources),
   sql('INSERT INTO lk_agreement_groups SELECT ?,audience_id FROM lk_agreement_groups WHERE agreement_id=?',result.id,a.id),
   ...(department?.id?[sql('INSERT INTO lk_agreement_departments VALUES(?,?)',result.id,department.id)]:[]),
   sql(`UPDATE lk_renewal_rounds SET status='accepted',accepted_offer=?,acceptance_reference=?,accepted_by=?,accepted_at=?,amendment_id=? WHERE id=?`,
    choice,reference,c.actor.id,c.now,result.id,selected.id)],
  audit:[...out.audit,{action:'renewal.offer.accept',agreementId:a.id,summary:'Recorded a human-confirmed offer and generated the linked amendment draft for ordinary review.'}]}
}
export const renewalNegotiationHandlers={
 'renewal.mandate.set':setMandate,
 'renewal.offer.propose':proposeOpening,
 'renewal.counter.record':recordCounter,
 'renewal.response.review':reviewResponse,
 'renewal.response.sent':recordResponseSent,
 'renewal.offer.accept':acceptOffer,
}

export async function authorizeNegotiationResult(c:Ctx,type:string,p:Record<string,unknown>,result:unknown) {
 if (!Object.hasOwn(renewalNegotiationHandlers,type)) return
 await decisionBrief(c,p.briefId)
 if (type==='renewal.offer.accept') await visibleAgreement(c,(result as {id:string}).id)
}
