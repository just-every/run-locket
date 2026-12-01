import {file,pdf} from './files.mjs'
import {serviceLevelBindings,serviceLevelFake,serviceLevelFixture} from './service-level-fixture.mjs'
export const accountingBindings={QUICKBOOKS_ACCESS_TOKEN:'synthetic-locket-1',QUICKBOOKS_REALM_ID:'123',QUICKBOOKS_SANDBOX:'true'}
export function accountingFake(calls,mode=()=> 'ok') {
 return async request=>{
  const url=new URL(request.url),query=url.searchParams.get('query')
  calls.push({url:url.origin+url.pathname,query,authorization:request.headers.get('authorization')})
  if(mode()==='refused')return Response.json({Fault:{}},{status:401})
  const bills=Array.from({length:8},(_,i)=>({Id:String(i+1),VendorRef:{value:'42'},TxnDate:`2026-0${i+1}-01`,CurrencyRef:{value:mode()==='currency'?'EUR':'USD'},TotalAmt:10500,Balance:i<4?0:10500}))
  return Response.json({QueryResponse:{Bill:bills}})
 }
}
export async function renewalBriefFixture(h,{restricted=false,native=false,value='100000'}={}) {
 const ownerId=(await h.owner.state()).actor.id
 const maker=await h.invite('synthetic-locket-maker@example.test','approver'),counsel=await h.invite('synthetic-locket-counsel@example.test','counsel')
 const quote='Annual price increases shall not exceed 3 percent.'
 const body=`Supplier services. ${quote} Give 60 days notice. The term is January 1 to December 31, 2026.`
 const bytes=pdf(body),details={title:'synthetic-locket supplier',type:'supplier',party:{name:'synthetic-locket supplier',kind:'supplier'},value,file:file('supplier.pdf',bytes),text:body,restricted}
 const source=native?await h.owner.command('request.create',details):await h.owner.command('legacy.import',{...details,sourceSystem:'Authorized archive',sourceId:crypto.randomUUID(),signed:true})
 if(native){
  const current=async()=>(await h.owner.state()).agreements.find(a=>a.id===source.id)
  const start=(await h.owner.state()).now
  for(const requirement of (await h.owner.state()).requirements.filter(r=>r.agreement_id===source.id))await h.owner.command('requirement.attach',{agreementId:source.id,requirementId:requirement.id,file:file('required.pdf',pdf(requirement.label))})
  await h.setTime(start+3600000)
  await h.owner.command('agreement.submit',{agreementId:source.id,version:(await current()).version})
  await h.owner.command('approval.decide',{agreementId:source.id,version:(await current()).version,versionId:source.versionId,kind:'commercial',decision:'approved'})
  const packet=await h.owner.command('package.prepare',{agreementId:source.id,version:(await current()).version,provider:'paper',recipients:[{name:'Synthetic signer',email:'synthetic-locket-signer@example.test',action:'sign'}]})
  await h.owner.command('package.sent',{agreementId:source.id,version:(await current()).version,packageId:packet.packageId,envelopeId:'synthetic-locket-2'})
  await h.owner.command('execution.record',{agreementId:source.id,version:(await current()).version,envelopeId:'synthetic-locket-2',executedOn:'2026-10-17',documentConfirmed:true,signers:[{name:'Synthetic signer',email:'synthetic-locket-signer@example.test'}],signed:file('signed.pdf',bytes),certificate:file('certificate.pdf',pdf('Synthetic execution certificate'))})
 }

 for(const [key,value]of [['effective_date','2026-01-01'],['end_date','2026-12-31'],['notice_days','60'],['auto_renew','no']]){
  const t=await h.owner.command('term.propose',{agreementId:source.id,key,value,citation:{quote:'Give 60 days notice.'}})
  await h.owner.command('term.decide',{agreementId:source.id,termId:t.id,decision:'confirm'})
 }
 const amendment=await h.owner.command('legacy.import',{title:'synthetic-locket service amendment',type:'amendment',partyId:(await h.owner.state()).agreements.find(a=>a.id===source.id).party_id,sourceSystem:'Authorized archive',sourceId:crypto.randomUUID(),file:file('amendment.pdf',pdf('Service response amended to one business day.')),text:'Service response amended to one business day.',signed:true,restricted})
 const amendmentRow=(await h.owner.state()).agreements.find(a=>a.id===amendment.id)
 await h.owner.command('family.link',{agreementId:amendment.id,version:amendmentRow.version,parentId:source.id,relation:'amends'})
 if(restricted)await h.owner.command('access.set',{agreementId:amendment.id,operatorId:maker.id,grant:'grant'})
 const obligation=await h.owner.command('obligation.add',{agreementId:source.id,description:'Service availability review',ownerId:ownerId,dueDate:'2026-10-01',recurrence:'none',evidence:'note',citation:{quote:'Give 60 days notice.'}})
 await h.owner.command('obligation.update',{agreementId:source.id,obligationId:obligation.id,action:'confirm'})
 await h.owner.command('obligation.update',{agreementId:source.id,obligationId:obligation.id,action:'done',note:'September service report reviewed.'})
 await h.owner.command('comment.add',{agreementId:source.id,versionId:source.versionId,body:'Open issue: confirm next-year support coverage.'})
 const current=async()=> (await h.owner.state()).agreements.find(a=>a.id===source.id)
 if(restricted)await h.owner.command('access.set',{agreementId:source.id,operatorId:maker.id,grant:'grant'})
 await h.owner.command('renewal.cap.confirm',{agreementId:source.id,version:(await current()).version,value:'3% annually',citation:{quote}})
 await h.owner.command('accounting.link',{agreementId:source.id,version:(await current()).version,vendorId:'42',consent:true})
 await h.owner.command('renewal.brief.configure',{agreementId:source.id,version:(await current()).version,leadDays:14,decisionMakerId:maker.id})
 const draft=await h.owner.command('form.save',{definition:{name:'Supplier renewal',type:'supplier',fields:[{key:'contact',label:'Renewal contact',kind:'text',required:false,options:[],when:[]},{key:'security',label:'Security review',kind:'pick_list',required:true,options:['Enhanced review'],when:[]}],requirements:['Pricing schedule'],launch:{roles:['owner','approver'],audienceIds:[]},defaultRoute:{ownerId:maker.id,reviewerId:counsel.id,approvalRole:'counsel'},rules:[]}})
 const published=await h.owner.command('form.publish',draft)
 const s=await h.owner.state(),r=s.renewals.find(r=>r.agreement_id===source.id)
 return {source,maker,counsel,ownerId,published,quote,current,due:r.deadline_at-14*86400000}
}

const capQuote='Annual price increases shall not exceed 3 percent.'
const creditQuote='The September availability credit is 10 percent of the USD 8000 monthly service fee.'
const bills=[
 {Id:'synthetic-locket-baseline',TxnDate:'2025-09-01',TotalAmt:96000},
 {Id:'synthetic-locket-increase',TxnDate:'2026-09-01',TotalAmt:101440},
]
export function renewalFindingsInstallation() {
 const uptime=serviceLevelFake([])
 return {
  bindings:{...accountingBindings,...serviceLevelBindings},
  outboundResponse:async request=>{
   const url=new URL(request.url)
   if(url.origin===serviceLevelBindings.UPTIME_ORIGIN)return uptime(request)
   const query=url.searchParams.get('query'),from=query.match(/TxnDate >= '([^']+)'/)[1],through=query.match(/TxnDate <= '([^']+)'/)[1]
   return Response.json({QueryResponse:{Bill:bills.filter(b=>b.TxnDate>=from&&b.TxnDate<=through).map(b=>({...b,Balance:0,VendorRef:{value:'42'},CurrencyRef:{value:'USD'}}))}})
  },
 }
}

export async function renewalFindingsFixture(h) {
 const f=await serviceLevelFixture(h,{confirm:false,extraText:capQuote})
 const maker=await h.invite('synthetic-locket-brief-maker@example.test','approver')
 const agreementId=f.source.id,partyId=(await f.current()).party_id
 const amendment=async(parentId,quote,restricted=false)=>{
  const a=await h.owner.command('legacy.import',{title:quote,type:'amendment',partyId,sourceSystem:'Authorized archive',sourceId:crypto.randomUUID(),signed:true,text:quote,file:file('amendment.pdf',pdf(quote)),restricted})
  const row=(await h.owner.state()).agreements.find(row=>row.id===a.id)
  await h.owner.command('family.link',{agreementId:a.id,version:row.version,parentId,relation:'amends'})
  return a
 }
 const first=await amendment(agreementId,'Executed service amendment.',true)
 const privateSource=await amendment(first.id,creditQuote,true)
 for(const agreementId of [first.id,privateSource.id]){
  for(const operatorId of [maker.id,f.counsel.id])await h.owner.command('access.set',{agreementId,operatorId,grant:'grant'})
 }
 for(const [key,value]of [['effective_date','2026-09-01'],['end_date','2026-12-31'],['notice_days','60'],['auto_renew','no']]){
  const term=await h.owner.command('term.propose',{agreementId,key,value,citation:{quote:capQuote}})
  await h.owner.command('term.decide',{agreementId,termId:term.id,decision:'confirm'})
 }
 await h.owner.command('accounting.link',{agreementId,version:(await f.current()).version,vendorId:'42',consent:true})
 await h.owner.command('renewal.brief.configure',{agreementId,version:(await f.current()).version,leadDays:30,decisionMakerId:maker.id})
 const prepare=()=>maker.command('renewal.brief.prepare',{agreementId})
 const prepareFindings=async()=>{
  await h.owner.command('reconciliation.configure',{agreementId,version:(await f.current()).version,counselId:f.counsel.id,financeId:f.ownerId,ownerId:f.ownerId,consent:true})
  await f.counsel.command('reconciliation.interpret',{agreementId,version:(await f.current()).version,sourceAgreementId:agreementId,capBps:300,interpretation:'Comparable full annual fees under the signed 3 percent cap.',citation:{quote:capQuote},confirmAnnualComparableBasis:true})
  const scan=await h.owner.command('reconciliation.scan',{agreementId,since:'2025-09-01',through:'2026-10-17'})
  const finding=await h.owner.command('reconciliation.prepare',{agreementId,scanId:scan.id,baselineBillId:bills[0].Id,billId:bills[1].Id})
  await f.counsel.command('service-level.confirm',{...await f.confirmPayload(),sourceAgreementId:privateSource.id,citation:{quote:creditQuote},monthlyBasis:'8000',interpretation:'The September amendment sets the service fee at USD 8000 and the applicable observed-time availability tier credits 10 percent.'})
  const credit=await f.read()
  return {finding,credit}
 }
 return {...f,maker,privateSource,capQuote,creditQuote,prepare,prepareFindings}
}
