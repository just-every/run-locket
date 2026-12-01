import assert from 'node:assert/strict'
import test from 'node:test'
import { file, pdf } from './files.mjs'
import { installation } from './harness.mjs'
import { accountingBindings, accountingFake, renewalBriefFixture } from './renewal-brief-fixture.mjs'

test('AGENT-004 reviews in-range renewal counters, escalates outside the mandate and carries an accepted offer through manual execution', async t => {
 const h=await installation({
  bindings:{...accountingBindings,TEST_NOW:String(Date.parse('2026-10-17T14:00:00Z'))},
  outboundResponse:accountingFake([]),
 })
 t.after(()=>h.close())
 const {source,maker,counsel,due,current}=await renewalBriefFixture(h,{restricted:true})
 const other=await h.invite('another-approver@example.test','approver')
 const baseline=await current()
 await h.setTime(due)
 const brief=await maker.command('renewal.brief.prepare',{agreementId:source.id})
 const wording='Provider guarantees at least 99.9% monthly availability.'
 const template=await counsel.command('template.create',{
  type:'amendment',name:'Supplier renewal amendment',
  body:'Amendment of {{agreement_reference}} with {{counterparty}}. The annual price is USD {{annual_price}} for {{term_months}} months. [[clause:sla]]',
  fields:[['agreement_reference','Parent agreement'],['annual_price','Annual price'],['term_months','Term in months']].map(([name,label])=>({name,label,required:true})),
  clauses:[{key:'sla',title:'Availability',variants:[{id:'protected',label:'Keep 99.9%',text:wording},{id:'reduced',label:'Reduce to 99%',text:'Provider guarantees 99% monthly availability.'}]}],
 })
 const limits={
  briefId:brief.id,revision:0,templateVersionId:template.versionId,targetPrice:'95000',maximumPrice:'98000',
  minimumMonths:24,maximumMonths:24,clauseLimits:{sla:['protected']},
 }
 await maker.command('renewal.mandate.set',limits,{error:'TEMPLATE_NOT_APPROVED'})
 await counsel.command('template.decide',{versionId:template.versionId,decision:'approve'})
 await other.command('renewal.mandate.set',limits,{error:'NOT_FOUND'})
 await h.owner.command('access.set',{agreementId:source.id,operatorId:other.id,grant:'grant'})
 const familyAmendment=(await maker.state()).agreements.find(a=>a.parent_id===source.id)
 await h.owner.command('access.set',{agreementId:familyAmendment.id,operatorId:other.id,grant:'grant'})
 // Access changes move the snapshot. A newly prepared brief records the new source version.
 await maker.command('renewal.mandate.set',limits,{error:'STALE'})
 const latest=await maker.command('renewal.brief.prepare',{agreementId:source.id})
 limits.briefId=latest.id
 const mandate=await maker.command('renewal.mandate.set',limits)
 const scope={briefId:latest.id,mandateId:mandate.id}
 const counter={...scope,annualPrice:'97000',termMonths:24,clauseChoices:{sla:'protected'},counterReference:'Supplier email 1 offers $97,000 annually for 24 months with 99.9% availability.'}
 const pending=await maker.command('renewal.counter.record',counter)
 assert.equal(pending.status,'pending')
 let state=await maker.state(),round=state.renewalRounds.find(r=>r.id===pending.id)
 assert.deepEqual(JSON.parse(round.response),{annualPriceCents:9600000,termMonths:24,clauseChoices:{sla:'protected'}})
 assert.equal(round.reviewed_by,null)
 assert.equal(state.agreements.filter(a=>a.parent_id===source.id&&a.status==='draft').length,0)
 assert.equal((await other.state()).renewalMandates.length,0)
 const review={...scope,roundId:pending.id,decision:'approve'}
 const accept={...scope,roundId:pending.id,offer:'response',acceptanceReference:'Supplier acceptance email'}
 await maker.command('renewal.offer.accept',accept,{error:'ROUND_STATUS'})
 await maker.command('renewal.counter.record',{...counter,previousRoundId:pending.id},{error:'REVIEW_REQUIRED'})
 await other.command('renewal.response.review',review,{error:'FORBIDDEN'})
 await maker.command('renewal.response.review',{...review,decision:'reject',reason:'Get the next written counter first.'})

 const escalated=await maker.command('renewal.counter.record',{
  ...counter,previousRoundId:pending.id,annualPrice:'98500',termMonths:12,clauseChoices:{sla:'reduced'},counterReference:'Supplier email 2 changes price, term and SLA.',
 })
 assert.equal(escalated.status,'escalated')
 round=(await maker.state()).renewalRounds.find(r=>r.id===escalated.id)
 assert.equal(round.response,null)
 assert.deepEqual(JSON.parse(round.escalation),[
  'Annual price exceeds the walk-away limit.','Term length is outside the mandate.','Wording for Availability is outside the mandate.',
 ])
 await maker.command('renewal.response.review',{...review,roundId:escalated.id},{error:'ROUND_STATUS'})
 await maker.command('renewal.offer.accept',{...accept,roundId:escalated.id},{error:'ROUND_STATUS'})

 const final=await maker.command('renewal.counter.record',{...counter,previousRoundId:escalated.id,counterReference:'Supplier email 3 restores the terms of email 1.'})
 await maker.command('renewal.response.review',{...review,roundId:pending.id},{error:'STALE'})
 await maker.command('renewal.response.review',{...review,roundId:final.id})
 const accepted={...accept,roundId:final.id}
 const commandId=crypto.randomUUID()
 const opened=await maker.command('renewal.offer.accept',accepted,{commandId})
 assert.deepEqual(await maker.command('renewal.offer.accept',accepted,{commandId}),opened)
 await maker.command('renewal.offer.accept',accepted,{error:'OFFER_ACCEPTED'})
 state=await maker.state()
 const draft=state.agreements.find(a=>a.id===opened.id),version=state.versions.find(v=>v.id===opened.versionId)
 assert.equal(draft.status,'draft')
 assert.equal(draft.type,'amendment')
 assert.equal(draft.parent_id,source.id)
 assert.equal(draft.relation,'amends')
 assert.equal(draft.party_id,baseline.party_id)
 assert.equal(draft.value_cents,9600000)
 assert.equal(draft.restricted,1)
 assert.equal(version.template_version_id,template.versionId)
 assert.ok(version.text.includes(baseline.reference))
 assert.ok(version.text.includes('USD 96000.00 for 24 months'))
 assert.ok(version.text.includes(wording))
 assert.equal(state.renewalRounds.find(r=>r.id===final.id).amendment_id,draft.id)
 assert.equal(state.approvals.filter(a=>a.agreement_id===draft.id).length,0)
 assert.equal(state.packages.filter(a=>a.agreement_id===draft.id).length,0)
 assert.equal((await current()).value_cents,baseline.value_cents)
 assert.ok(!(await other.state()).agreements.some(a=>a.id===draft.id))

 const agreementId=draft.id,signers=[{name:'Supplier signer',email:'synthetic-signer@example.test'}]
 const revision=async()=>(await h.owner.state()).agreements.find(a=>a.id===agreementId).version
 await h.owner.command('package.prepare',{agreementId,version:await revision(),provider:'paper',recipients:signers.map(s=>({...s,action:'sign'}))},{error:'STATUS'})
 const parentFile=state.artifacts.find(a=>a.agreement_id===source.id&&a.version_id===baseline.current_version_id)
 const original=Buffer.from(await (await maker.request('/api/locket/files/'+parentFile.id)).arrayBuffer())
 for (const requirement of state.requirements.filter(r=>r.agreement_id===agreementId))
  await h.owner.command('requirement.attach',{agreementId,requirementId:requirement.id,file:file('signed-parent.pdf',original)})
 await h.owner.command('agreement.submit',{agreementId,version:await revision()})
 await h.owner.command('approval.decide',{agreementId,version:await revision(),versionId:version.id,kind:'commercial',decision:'approved'})
 const packet=await h.owner.command('package.prepare',{agreementId,version:await revision(),provider:'paper',recipients:signers.map(s=>({...s,action:'sign'}))})
 const packagePdf=Buffer.from(await (await h.owner.request('/api/locket/files/'+packet.pdfArtifactId)).arrayBuffer())
 const envelopeId='manual-renewal-amendment'
 await h.owner.command('package.sent',{agreementId,version:await revision(),packageId:packet.packageId,envelopeId})
 await h.owner.command('execution.record',{
  agreementId,version:await revision(),envelopeId,executedOn:new Date(due).toISOString().slice(0,10),documentConfirmed:true,signers,
  signed:file('signed-amendment.pdf',packagePdf),certificate:file('signing-record.pdf',pdf('Test signing record')),
 })
 assert.equal((await h.owner.state()).agreements.find(a=>a.id===agreementId).status,'executed')
 const amount='The annual price is USD 96000.00 for 24 months.'
 const term=await h.owner.command('term.propose',{agreementId,key:'value',value:'96000.00',citation:{quote:amount,page:1}})
 await h.owner.command('term.decide',{agreementId,termId:term.id,decision:'confirm'})
 await h.owner.command('family.term',{agreementId:source.id,version:(await current()).version,termId:term.id})
 const family=await (await h.owner.request(`/api/locket/families/${source.id}`)).json()
 assert.ok(family.governing.some(p=>p.term.value==='96000.00'&&p.source.id===agreementId&&!p.stale))
 const archive=await (await h.owner.request('/api/locket/export')).json()
 assert.equal(archive.records.lk_renewal_mandates[0].id,mandate.id)
 assert.equal(archive.records.lk_renewal_rounds.find(r=>r.id===final.id).amendment_id,agreementId)
})
