// A repository answer is an immutable proposal scoped to one human and all of
// its input sources. Provider text cannot select authority or confirm a term.
import type { Bindings } from '../auth.server'
import { agreementAccessSql, canSee, grantsFor, requireRole, visibleSetSql } from './access'
import { auditInsert } from './audit'
import { integrationCommandChecks } from './scoped-tokens'
import { auditSql, commit, type Ctx, type Handler } from './commands'
import { addDays } from './dates'
import { installationSettings } from './installation'
import { lifecycle } from './lifecycle'
import { bool, canonical, fail, json, list, object, parse, sha256, sql, text, integer, type Actor } from './model'
import { evaluation, modelPrompts, modelSettings, requestModel, settingsGuard, taskGate } from './model-settings'
import { fullFieldsCheck, hiddenFields, policyVersionCheck, repositoryPolicy, requireFullFields } from './repository-access'

const people = ['owner','counsel','approver','requester','viewer'] as const
interface QuestionTerm {id:string;key:string;value:string;status:string;quote:string;start?:number;renditionId?:string|null}
interface Source {id:string;revision:number;title:string;reference:string;type:string;status:string;counterparty:string;versionId:string;versionNumber:number;digest:string;text:string;documents:string[];terms:QuestionTerm[];renditionId?:string|null;versionText?:string|null;timezone?:string;created_at?:number;renewal?:string|null}
interface QuestionRow {id:string;requested_by:string;question:string;sources:string;input_digests:string;provider:string;model:string;prompt_version:string;settings_version:number;simulated:number;status:string;content:string|null;input_tokens:number|null;output_tokens:number|null;estimated_usd_micros:number|null;accepted_by:string|null;accepted_at:number|null;created_at:number}

function groupRows<T>(rows:T[],key:(row:T)=>string) {
 const groups=new Map<string,T[]>()
 for(const row of rows){
  const id=key(row),group=groups.get(id)
  if(group)group.push(row)
  else groups.set(id,[row])
 }
 return groups
}

function sourceQuery(local: boolean) {
 const from = 'lk_agreements a JOIN lk_versions v ON v.id=a.current_version_id'
 const text = local ? "COALESCE(r.text,NULLIF(v.text,''))" : 'v.text'
 const renewal = "CASE WHEN n.id IS NOT NULL THEN json_object('id',n.id,'term_number',n.term_number,'decision',n.decision,'decisions',n.decisions,'termination_date',n.termination_date) END"
 const joins = local ? `LEFT JOIN lk_pdf_renditions r ON r.id=(
  SELECT rendition.id FROM lk_pdf_renditions rendition JOIN lk_artifacts f ON f.id=rendition.artifact_id
  WHERE rendition.version_id=v.id AND rendition.agreement_id=a.id AND rendition.status IN ('ready','partial')
  AND f.version_id=v.id AND f.agreement_id=a.id
  AND length(rendition.text)>0 AND rendition.version_digest=v.digest AND f.sha256=rendition.source_sha256
  ORDER BY rendition.id LIMIT 1)
  LEFT JOIN lk_renewals n ON n.agreement_id=a.id` : ''
 return {from:`${from} ${joins}`,text,renewal}
}

async function sources(c: Ctx, disabledTypes: string[], local = false) {
 const access = agreementAccessSql(c.actor.id)
 const query = sourceQuery(local)
 const rows = (await c.db.prepare(`SELECT a.id,a.version AS revision,a.title,a.reference,a.type,a.status,p.name AS counterparty,
  v.id AS versionId,v.number AS versionNumber,v.digest,${query.text} AS text
  ${local ? `,r.id AS renditionId,CASE WHEN r.id IS NOT NULL THEN v.text END AS versionText,a.timezone,a.created_at,${query.renewal} AS renewal` : ''}
  FROM ${query.from} JOIN lk_parties p ON p.id=a.party_id
  WHERE (${access.sql}) AND length(${query.text})>0 AND a.type NOT IN (SELECT value FROM json_each(?)) ORDER BY a.id LIMIT 201`)
  .bind(...access.params,json(disabledTypes)).all<Omit<Source,'documents'|'terms'>>()).results
 const ids=json(rows.map(row=>row.id)),versionIds=json(rows.map(row=>row.versionId))
 const [termRows,artifactRows]=await Promise.all([
  c.db.prepare("SELECT agreement_id,id,key,value,status,citation FROM lk_terms WHERE agreement_id IN (SELECT value FROM json_each(?)) AND status IN ('confirmed','proposed') ORDER BY id").bind(ids).all<Omit<QuestionTerm,'quote'> & {agreement_id:string;citation:string}>(),
  c.db.prepare('SELECT version_id,sha256 FROM lk_artifacts WHERE version_id IN (SELECT value FROM json_each(?)) ORDER BY id').bind(versionIds).all<{version_id:string;sha256:string}>(),
 ])
 const termsByAgreement=groupRows(termRows.results,term=>term.agreement_id)
 const artifactsByVersion=groupRows(artifactRows.results,artifact=>artifact.version_id)
 const result:Source[] = []
 for (const row of rows) {
  const terms = termsByAgreement.get(row.id)??[]
  const documents = (artifactsByVersion.get(row.versionId)??[]).map(r=>r.sha256)
  result.push({...row,documents,terms:terms.flatMap(t=>{
   const citation=parse<{versionId?:string;quote?:string;renditionId?:string;start?:number}>(t.citation)
   if(citation.versionId!==row.versionId || !citation.quote)return []
   if(local && citation.renditionId && citation.renditionId!==row.renditionId)return []
   const useVersionText=local && !citation.renditionId && row.versionText?.includes(citation.quote)
   const body = useVersionText ? row.versionText! : row.text
   const start = local && citation.renditionId ? citation.start : body.indexOf(citation.quote)
   if(start===undefined || start<0 || !body.startsWith(citation.quote,start))return []
   return [{id:t.id,key:t.key,value:t.value,status:t.status,quote:citation.quote,...(local?{start,renditionId:useVersionText?null:row.renditionId}: {})}]
  })})
 }
 return result
}
type Sources = Awaited<ReturnType<typeof sources>>
// One compact JSON-bound guard checks the complete accessible source set, both
// additions and removals, and all agreement revisions inside the write batch.
function sourceCheck(c: Ctx, snapshot: Sources, disabledTypes: string[], local: boolean) {
 const access=agreementAccessSql(c.actor.id)
 const query=sourceQuery(local)
 return sql(`(SELECT COUNT(*) FROM ${query.from}
  WHERE (${access.sql}) AND length(${query.text})>0 AND a.type NOT IN (SELECT value FROM json_each(?)))=json_array_length(?)
  AND (SELECT COUNT(*) FROM json_each(?) saved JOIN (${query.from}) ON a.id=json_extract(saved.value,'$.id')
  JOIN lk_parties p ON p.id=a.party_id WHERE a.version=json_extract(saved.value,'$.revision')
  AND v.id=json_extract(saved.value,'$.versionId') AND p.name=json_extract(saved.value,'$.counterparty')
  AND v.digest=json_extract(saved.value,'$.digest') AND ${query.text}=json_extract(saved.value,'$.text')
  ${local ? `AND r.id IS json_extract(saved.value,'$.renditionId') AND (CASE WHEN r.id IS NOT NULL THEN v.text END) IS json_extract(saved.value,'$.versionText') AND ${query.renewal} IS json_extract(saved.value,'$.renewal')` : ''})=json_array_length(?)`,
  ...access.params,json(disabledTypes),json(snapshot),json(snapshot),json(snapshot))
}
async function guards(c: Ctx, snapshot: Sources, settingsVersion: number, disabledTypes: string[], command='question.ask', local=false) {
 const policy=await repositoryPolicy(c.db)
 const settings = local ? sql("COALESCE((SELECT version FROM lk_installation_settings WHERE id='installation'),0)=?",settingsVersion) : settingsGuard(settingsVersion)
 return [...await integrationCommandChecks(c,command),fullFieldsCheck(c.actor),policyVersionCheck(policy.version),settings,visibleSetSql(c.actor,snapshot.map(s=>s.id)),sourceCheck(c,snapshot,disabledTypes,local)]
}

function checkContext(snapshot: readonly unknown[]) {
 // Refuse an oversized repository explicitly; never silently answer a subset.
 if(snapshot.length>200 || new TextEncoder().encode(json(snapshot)).length>1500000)fail('QUESTION_LIMIT','This repository exceeds the current question context limit (200 agreements / 1.5 MB of source context).',409)
}

async function inputDigests(c: Ctx, snapshot: Sources, question: string) {
 return {sources:await sha256(canonical(snapshot)),question:await sha256(question),asOf:new Date(c.now).toISOString().slice(0,10),documents:snapshot.map(r=>({agreementId:r.id,versionId:r.versionId,digest:r.digest,documents:r.documents})),playbookVersions:[]}
}
const ask: Handler = async (c,p) => {
 requireRole(c.actor,people,'ask the repository')
 const s=await modelSettings(c.db),simulated=bool(p,'simulated'),question=text(p,'question',2000)
 await taskGate(c,s,'questions','',simulated)
 if(!bool(p,'consent'))fail('CONSENT','Approve sending this question and your accessible, AI-enabled source documents for this request.',409)
 const snapshot=await sources(c,s.disabledTypes)
 if(!snapshot.length)fail('NO_SOURCES','No readable, AI-enabled agreements are available to you.',409)
 checkContext(snapshot)
 const id=crypto.randomUUID(),prompt=await sha256(modelPrompts.questions)
 const digests=await inputDigests(c,snapshot,question)
 return {allowed:people,result:{id,status:'queued'},checks:await guards(c,snapshot,s.version,s.disabledTypes),writes:[sql("INSERT INTO lk_repository_questions(id,requested_by,question,sources,input_digests,provider,model,prompt_version,settings_version,simulated,status,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,'queued',?)",id,c.actor.id,question,json(snapshot),json(digests),s.provider,s.model,prompt,s.version,Number(simulated),c.now)],audit:[{action:'question.request',summary:'Person explicitly approved one repository question over their current accessible, AI-enabled sources.'}]}
}

function passage(source: Source, quote: string, start: number, term?: QuestionTerm | null) {
 const renditionId=term ? term.renditionId : source.renditionId
 return {versionId:source.versionId,versionNumber:source.versionNumber,quote,start,end:start+quote.length,termId:term?.id??null,key:term?.key??null,value:term?.value??null,status:term?.status??'proposed',...(renditionId?{renditionId}:{})}
}

function answerMatch(source: Source, value: string, citations: ReturnType<typeof passage>[], status='proposed') {
 return {agreementId:source.id,title:source.title,reference:source.reference,value,status,reliesOnProposed:citations.some(c=>c.status!=='confirmed'),citations}
}

function nextQuarter(now: number) {
 const date=new Date(now),month=Math.floor(date.getUTCMonth()/3)*3+3
 const boundary=(offset:number)=>new Date(Date.UTC(date.getUTCFullYear(),month+offset,1)).toISOString().slice(0,10)
 return {start:boundary(0),end:boundary(3)}
}

function parseLocalQuestion(question: string) {
 const plain=question.trim().replace(/[‘’]/g,"'").replace(/[‐‑–—]/g,'-').replace(/[?.]+$/,'').replace(/\s+/g,' ')
 const renewal=plain.match(/^(?:which|list|show me) (?:the )?(?:(supplier|customer|nda|amendment|order form|other) )?agreements? (?:that )?(?:will )?(?:auto[- ]?renew|automatically renew) (?:in the )?next quarter (?:with|and require) (?:(more than|over|at least|a minimum of) )?(\d+)(\+)? days?'? (?:of )?notice$/i)
 if(renewal && (!renewal[4] || !renewal[2]) && Number.isSafeInteger(Number(renewal[3]))) {
  const [,type,comparison,days,plus]=renewal
  const minimum=Number(days)+(comparison&&/^(more than|over)$/i.test(comparison)?1:0)
  return {kind:'renewal' as const,type:type?.toLowerCase().replace(' ','_'),minimum,exact:!comparison&&!plus}
 }
 const liability=plain.match(/^(?:what(?:'s| is) (?:our|the) (?:aggregate )?liability cap|show (?:me )?(?:our|the) liability cap) (?:with|for|under) (.+)$/i)
 if(liability)return {kind:'liability' as const,counterparty:liability[1]}
 return null
}

function renewalMatch(source: Source, query: Extract<ReturnType<typeof parseLocalQuestion>,{kind:'renewal'}>, now: number, roll: boolean) {
 if(!['executed','imported'].includes(source.status) || (query.type && source.type!==query.type))return []
 const term=(key:string)=>{
  const candidates=source.terms.filter(t=>t.key===key)
  return candidates.find(t=>t.status==='confirmed') ??
   (candidates.every(t=>t.value===candidates[0]?.value)?candidates[0]:undefined)
 }
 const renewalType=term('renewal_type'),legacyAuto=term('auto_renew')
 const auto=renewalType?.status==='confirmed' || legacyAuto?.status!=='confirmed' ? renewalType??legacyAuto : legacyAuto
 const notice=term('notice_days'),end=term('end_date'),renewalMonths=term('renewal_term_months'),limit=term('renewals_allowed')
 const effective=term('effective_date'),initialMonths=term('initial_term_months')
 if(!auto || !['auto_renew','yes'].includes(auto.value) || !notice || !(end || effective && initialMonths))return []
 if(query.exact ? Number(notice.value)!==query.minimum : Number(notice.value)<query.minimum)return []
 const renewal=source.renewal?parse<{id:string;termination_date:string|null}>(source.renewal):null
 const inputs=[auto,notice,end,renewalMonths,limit,effective,initialMonths].flatMap(t=>t?[{...t,agreement_id:source.id,status:'confirmed'}]:[])
 const current=lifecycle(source,inputs,renewal?[{...renewal,agreement_id:source.id}]:[],[],now,roll)
 const quarter=nextQuarter(now)
 const periods=current.chain.length?current.chain:current.end && !renewal ? [{end:current.end,term:1,decision:null}] : []
 const hit=periods.find(period=>{
  const renewsOn=addDays(period.end,1)
  return renewsOn>=quarter.start && renewsOn<quarter.end && period.decision!=='terminate' &&
   (!renewal?.termination_date || renewal.termination_date>renewsOn) && (!limit?.value || period.term<=Number(limit.value))
 })
 if(!hit)return []
 const cited=[auto,notice,...(end?[end]:[effective,initialMonths]),...(hit.term>1?[renewalMonths]:[]),limit]
 const citations=cited.flatMap(t=>t?[passage(source,t.quote,t.start??source.text.indexOf(t.quote),t)]:[])
 return [answerMatch(source,`Auto-renews ${addDays(hit.end,1)} · ${notice.value} days’ notice`,citations,citations.every(c=>c.status==='confirmed')?'confirmed':'proposed')]
}

const capVerb = /(?:capped at|limited to|(?:shall|may|will|must) not exceed)/
const capSubject = /\bliability(?: (?:of (?:either|each) party|under this agreement))*\s+/
const capAmount = /(?:(?:USD|CAD|AUD|EUR|GBP|JPY|CHF|NZD|US\$|CA\$|AU\$|[$€£])\s*)\d+(?:,\d{3})*(?:\.\d+)?(?:\s+(?:thousand|million|billion)\b)?(?![\w]|[.,]\d)/
const capFees = /(?:(?:the|\d+(?:\.\d+)?\s*times)\s+)?(?:total\s+|aggregate\s+)?fees\s+(?:paid|payable)[^.!?;\n]*/

const partyName=(value:string)=>value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu,' ').trim()
const legalSuffix=/ (?:incorporated|inc|corporation|corp|llc|l l c|limited|ltd|plc|llp|l l p)$/

function counterpartySources(snapshot: Sources,counterparty: string) {
 const name=partyName(counterparty)
 const exact=snapshot.filter(source=>partyName(source.counterparty)===name)
 if(exact.length || !name)return exact
 const candidates=snapshot.filter(source=>partyName(source.counterparty).replace(legalSuffix,'')===name)
 if(new Set(candidates.map(source=>partyName(source.counterparty))).size>1)
  fail('QUESTION_AMBIGUOUS','More than one readable counterparty has that short name. Ask again using the full counterparty name.')
 return candidates
}

function liabilityMatch(source: Source) {
 // Only explicit caps with a stated amount or fee formula are interpreted.
 const caps=new RegExp(`(?:${capSubject.source}(?:(?:is|shall be|will be)\\s+)?${capVerb.source}|\\b(?:cap on liability|liability cap)\\s*(?:is\\b|:))\\s*(${capAmount.source}|${capFees.source})`,'gi')
 const found=[...source.text.matchAll(caps)].flatMap(m=>{
  const boundary=m.index===0?-1:Math.max(...['.','!','?',';','\n'].map(char=>source.text.lastIndexOf(char,m.index-1)))
  const prefix=source.text.slice(boundary+1,m.index)
  if(/\b(?:no|any)\s+(?:(?:aggregate|total|general|monetary)\s+)*$/i.test(prefix))return []
  const start=m.index-prefix.trimStart().length, end=m.index+m[0].length
  const tail=source.text.slice(end).match(/^[^.!?;\n]*[.!?;]?/)?.[0]??''
  const quote=source.text.slice(start,end+tail.length).trimEnd()
  return [{value:m[1].trim(),citation:passage(source,quote,start)}]
 })
 return found.length?[answerMatch(source,[...new Set(found.map(m=>m.value))].join(' · '),found.map(m=>m.citation))]:[]
}

const askLocal: Handler = async (c,p) => {
 requireRole(c.actor,people,'ask the repository')
 const question=text(p,'question',2000),query=parseLocalQuestion(question)
 if(!query)fail('QUESTION_UNSUPPORTED',"Ask which agreements auto-renew next quarter with a given notice period, or ask for the liability cap with a named counterparty.")
 const installation=await installationSettings(c.db),snapshot=await sources(c,[],true)
 checkContext(snapshot)
 const matches=query.kind==='renewal'
  ?snapshot.flatMap(source=>renewalMatch(source,query,c.now,installation.rollNoticeDeadlines))
  :counterpartySources(snapshot,query.counterparty).flatMap(liabilityMatch)
 const id=crypto.randomUUID(),digests={...await inputDigests(c,snapshot,question),...(query.kind==='renewal'?{quarter:nextQuarter(c.now).start}:{})}
 return {allowed:people,result:{id,status:'proposed'},checks:await guards(c,snapshot,installation.version,[],'question.askLocal',true),writes:[
  sql("INSERT INTO lk_repository_questions(id,requested_by,question,sources,input_digests,provider,model,prompt_version,settings_version,simulated,status,content,created_at) VALUES(?,?,?,?,?,'local','','',?,0,'proposed',?,?)",id,c.actor.id,question,json(snapshot),json(digests),installation.version,json({matches}),c.now),
 ],audit:[{action:'question.request',summary:'Asked a local question over currently accessible records.'},{action:'question.output',summary:'Retained a cited local answer; no terms, deadlines or agreements changed.'}]}
}

function matches(raw: unknown, snapshot: Sources) {
 const rows=list(object(raw),'matches',200),seen=new Set<string>()
 return rows.map(value=>{
  const m=object(value),id=text(m,'agreementId',100),source=snapshot.find(s=>s.id===id)
  if(!source || seen.has(id))fail('MODEL_RESPONSE','An answer named an unavailable or duplicate source.',502)
  seen.add(id)
  const citations=list(m,'citations',20).map(value=>{
   const cite=object(value),quote=text(cite,'quote',20000),start=source.text.indexOf(quote)
   if(start<0)fail('CITATION','The answer quote is absent from its exact source version.',502)
   const term=cite.termId===undefined?null:source.terms.find(t=>t.id===cite.termId&&t.quote===quote)
   if(cite.termId!==undefined&&!term)fail('CITATION','The answer term does not match its cited record.',502)
   return passage(source,quote,start,term)
  })
  if(!citations.length)fail('CITATION','Every answer match needs a source passage.',502)
  return answerMatch(source,text(m,'value',4000),citations)
 })
}
async function ownRow(c: Ctx,id: string) {
 requireRole(c.actor,people,'read repository answers')
 await requireFullFields(c.db,c.actor)
 const row=await c.db.prepare('SELECT * FROM lk_repository_questions WHERE id=? AND requested_by=?').bind(id,c.actor.id).first<QuestionRow>()
 if(!row)fail('NOT_FOUND','No repository answer you can access has that identity.',404)
 const snapshot=parse<Sources>(row.sources),grants=await grantsFor(c.env,c.actor)
 const available=(await c.db.prepare('SELECT * FROM lk_agreements').all<any>()).results
 if(snapshot.some(s=>!available.some(a=>a.id===s.id&&canSee(c.actor,a,grants))))fail('NOT_FOUND','This answer includes sources you can no longer access. Ask a new question.',404)
 return row
}
export async function completeQuestionCommand(c: Ctx,type: string,result: any) {
 if(!type.startsWith('question.'))return result
 let row=await ownRow(c,result.id)
 if(row.provider==='local'){await guardRead(c,row);return result}
 // The guarded command batch retained its acknowledgement before dispatch.
 // Answer lifecycle changes belong to the read endpoint, never a replay result.
 if(type!=='question.ask'||row.status!=='queued')return result
 const s=await modelSettings(c.db),snapshot=parse<Sources>(row.sources)
 await taskGate(c,s,'questions','',row.simulated===1)
 const digest=parse<any>(row.input_digests).sources
 if(s.version!==row.settings_version || digest!==await sha256(canonical(await sources(c,s.disabledTypes))))fail('STALE','Question sources or settings changed before dispatch. Ask a new question.',409)
 const checks=[...await guards(c,snapshot,s.version,s.disabledTypes),sql('EXISTS(SELECT 1 FROM lk_repository_questions WHERE id=? AND sources=? AND question=?)',row.id,row.sources,row.question)]
 try {
  await commit(c,people,[...checks,sql("EXISTS(SELECT 1 FROM lk_repository_questions WHERE id=? AND status='queued')",row.id)],[sql("UPDATE lk_repository_questions SET status='uncertain' WHERE id=?",row.id),sql('INSERT INTO lk_model_usage VALUES(?,?,?,?,NULL,NULL,NULL,?)',row.id,s.provider,s.model,row.simulated,row.created_at)])
 } catch(error) {
  row=await ownRow(c,row.id)
  if(row.status!=='queued')return result
  throw error
 }
 try {
  const response=await requestModel(c.env,s,modelPrompts.questions,{question:row.question,asOf:parse<any>(row.input_digests).asOf,sources:snapshot})
  if(!response.ok)throw Error('provider refused')
  const envelope:any=await response.json(),body=envelope.result??envelope
  // Re-evaluate complete context before retaining even usage after egress.
  if(digest!==await sha256(canonical(await sources(c,s.disabledTypes))))throw Error('source changed')
  const input=integer({n:body.usage?.prompt_tokens??body.usage?.input_tokens},'n',0,10000000),output=integer({n:body.usage?.completion_tokens??body.usage?.output_tokens},'n',0,10000000),micros=Math.round(input*s.inputUsdPerMillion+output*s.outputUsdPerMillion)
  await commit(c,people,checks,['lk_repository_questions','lk_model_usage'].map(table=>sql(`UPDATE ${table} SET input_tokens=?,output_tokens=?,estimated_usd_micros=? WHERE id=?`,input,output,micros,row.id)))
  const raw=body.choices?.[0]?.message?.content??body.content?.[0]?.text??body.response
  const content=matches(typeof raw==='string'?JSON.parse(raw):raw,snapshot)
  await commit(c,people,checks,[sql("UPDATE lk_repository_questions SET content=?,status='proposed' WHERE id=?",json({matches:content}),row.id),auditSql(c,{action:'question.output',summary:'Retained a cited repository answer proposal; no terms, deadlines or agreements changed.'})])
 } catch {
  // A claimed provider request is never automatically resent. Invalid, stale or
  // interrupted replies retain an honest unknown outcome without answer text.
 }
 // Never return content or identifiers from a source whose access ended midflight.
 await ownRow(c,row.id)
 return result
}
async function guardRead(c: Ctx,row: QuestionRow,audit=false) {
 const snapshot=parse<Sources>(row.sources),policy=await repositoryPolicy(c.db)
 await commit(c,people,[fullFieldsCheck(c.actor),policyVersionCheck(policy.version),visibleSetSql(c.actor,snapshot.map(s=>s.id)),sql('EXISTS(SELECT 1 FROM lk_repository_questions WHERE id=? AND requested_by=? AND sources=? AND question=? AND content IS ?)',row.id,c.actor.id,row.sources,row.question,row.content)],audit?[auditInsert(c,snapshot.map(source=>({action:'question.read',agreementId:source.id,summary:'Read an own cited repository answer.'})))]:[])
}
export async function readRepositoryQuestion(env: Bindings,actor: Actor,id: string) {
 const c:Ctx={env,db:env.DB,actor,now:Date.now(),commandId:crypto.randomUUID()},row=await ownRow(c,id)
 const {stale}=await currentSources(c,row)
 await guardRead(c,row,true)
 const {sources:_,...record}=row
 return {...record,stale,content:row.content?parse<{matches:ReturnType<typeof matches>}>(row.content):null,playbookVersion:null}
}
async function currentSources(c: Ctx,row: QuestionRow) {
 const local=row.provider==='local'
 const settings=local ? await installationSettings(c.db) : await modelSettings(c.db)
 const disabledTypes='disabledTypes' in settings ? settings.disabledTypes : []
 const digests=parse<{sources:string;quarter?:string;asOf:string}>(row.input_digests)
 const quarter=digests.quarter??(local && parseLocalQuestion(row.question)?.kind==='renewal'?nextQuarter(Date.parse(digests.asOf)).start:undefined)
 const stale=(local && row.settings_version!==settings.version) || (!!quarter && quarter!==nextQuarter(c.now).start) ||
  digests.sources!==await sha256(canonical(await sources(c,disabledTypes,local)))
 return {stale,local,settingsVersion:settings.version,disabledTypes}
}
const accept: Handler=async(c,p)=>{
 const row=await ownRow(c,text(p,'id',100)),snapshot=parse<Sources>(row.sources)
 const {stale,local,settingsVersion,disabledTypes}=await currentSources(c,row)
 if(row.status!=='proposed'||stale)fail('STALE','Only a current, unaccepted answer can be accepted.',409)
 return {allowed:people,result:{id:row.id,status:'accepted'},checks:[...await guards(c,snapshot,settingsVersion,disabledTypes,'question.accept',local),sql("EXISTS(SELECT 1 FROM lk_repository_questions WHERE id=? AND status='proposed')",row.id)],writes:[sql("UPDATE lk_repository_questions SET status='accepted',accepted_by=?,accepted_at=? WHERE id=?",c.actor.id,c.now,row.id)],audit:[{action:'question.accept',summary:'Person accepted an own repository answer record; cited values keep their existing confirmation status.'}]}
}
export async function questionWorkspace(env: Bindings,actor: Actor) {
 if(!people.includes(actor.role as any)||(await hiddenFields(env.DB,actor)).length)return {localAvailable:false,available:false,simulationAvailable:false,reason:'Document access is required to ask repository questions.',records:[] as any[]}
 const s=await modelSettings(env.DB),record=await evaluation(s,'questions'),available=s.enabled&&!!s.model&&(s.provider==='workers-ai'||s.noTrainingZeroRetention)&&record?.status==='passed'
 const c:Ctx={env,db:env.DB,actor,now:Date.now(),commandId:crypto.randomUUID()},rows=(await env.DB.prepare('SELECT id,question,status,created_at,simulated FROM lk_repository_questions WHERE requested_by=? ORDER BY created_at DESC,id').bind(actor.id).all<any>()).results,records=[]
 for(const r of rows){try{const row=await ownRow(c,r.id);await guardRead(c,row);records.push({id:row.id,question:row.question,status:row.status,created_at:row.created_at,simulated:row.simulated})}catch{ /* Withdraw the complete record after loss of any input source. */ }}
 return {localAvailable:true,available,simulationAvailable:s.enabled&&!!s.model&&(s.provider==='workers-ai'||s.noTrainingZeroRetention)&&env.LOCKET_MODEL_SIMULATION==='true',reason:!s.enabled?'AI is switched off for this installation.':!s.model?'The owner must choose a model in Settings.':s.provider!=='workers-ai'&&!s.noTrainingZeroRetention?'The owner must confirm the provider data policy in Settings.':available?'':'Questions are not evaluated: a passing REVIEW-006 live record is required.',records}
}
export const questionHandlers:Record<string,Handler>={'question.askLocal':askLocal,'question.ask':ask,'question.accept':accept}
