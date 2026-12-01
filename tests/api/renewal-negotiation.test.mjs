import assert from 'node:assert/strict'
import test from 'node:test'
import { docx, file, pdf } from './files.mjs'
import { installation } from './harness.mjs'
import { accountingBindings, accountingFake, renewalBriefFixture } from './renewal-brief-fixture.mjs'
import { exerciseScenarios } from './scenarios.mjs'

test('AGENT-004 reviews renewal wording and carries the approved negotiation through execution', t => exerciseScenarios(t, [
  ['AGENT-004 approves and tracks sending for an opening offer and counter, escalates outside the mandate and carries an accepted offer through manual execution', negotiatesAndExecutes],
  ['AGENT-004 reviews populated Word clause wording and requires a draft for legacy rows', reviewsPopulatedWording],
]))

async function negotiatesAndExecutes(t) {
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
  clauses:[{key:'sla',title:'Availability',variants:[{id:'protected',label:'Keep 99.9%',text:`For {{counterparty}}: ${wording}`},{id:'reduced',label:'Reduce to 99%',text:'Provider guarantees 99% monthly availability.'}]}],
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
 const openingPayload={...scope,termMonths:24,clauseChoices:{sla:'protected'}}
 await maker.command('renewal.offer.propose',{...openingPayload,termMonths:12},{error:'INVALID'})
 await maker.command('renewal.offer.propose',{...openingPayload,clauseChoices:{sla:'reduced'}},{error:'INVALID'})
 const opening=await maker.command('renewal.offer.propose',openingPayload)
 const openingReview={...scope,roundId:opening.id,decision:'approve'}
 const openingSent={...scope,roundId:opening.id,sentReference:'Supplier email thread, opening offer sent.'}
 const openingRound=(await maker.state()).renewalRounds.find(r=>r.id===opening.id)
 assert.equal(openingRound.kind,'opening')
 assert.equal(openingRound.status,'pending')
 assert.match(openingRound.message_draft,/USD 95000\.00 per year for 24 months/)
 assert.ok(openingRound.message_draft.includes(`For synthetic-locket supplier: ${wording}`), openingRound.message_draft)
 assert.equal(openingRound.sent_at,null)
 await maker.command('renewal.response.sent',openingSent,{error:'ROUND_STATUS'})
 await maker.command('renewal.response.review',openingReview)
 await maker.command('renewal.counter.record',{...counter,previousRoundId:opening.id},{error:'SENDING_REQUIRED'})
 const mailCount=h.mails.length
 const sentId=crypto.randomUUID()
 const sent=await maker.command('renewal.response.sent',openingSent,{commandId:sentId})
 assert.deepEqual(await maker.command('renewal.response.sent',openingSent,{commandId:sentId}),sent)
 await maker.command('renewal.response.sent',openingSent,{error:'ALREADY_SENT'})
 assert.equal(h.mails.length,mailCount)

 const pending=await maker.command('renewal.counter.record',{...counter,previousRoundId:opening.id})
 assert.equal(pending.status,'pending')
 let state=await maker.state(),round=state.renewalRounds.find(r=>r.id===pending.id)
 assert.deepEqual(JSON.parse(round.response),{annualPriceCents:9600000,termMonths:24,clauseChoices:{sla:'protected'}})
 assert.match(round.message_draft,/USD 96000\.00 per year for 24 months/)
 assert.equal(round.reviewed_by,null)
 assert.equal(state.agreements.filter(a=>a.parent_id===source.id&&a.status==='draft').length,0)
 assert.equal((await other.state()).renewalMandates.length,0)
 const review={...scope,roundId:pending.id,decision:'approve'}
 const accept={...scope,roundId:pending.id,offer:'response',acceptanceReference:'Supplier acceptance email'}
 await maker.command('renewal.offer.accept',accept,{error:'ROUND_STATUS'})
 await maker.command('renewal.counter.record',{...counter,previousRoundId:pending.id},{error:'REVIEW_REQUIRED'})
 await other.command('renewal.response.review',review,{error:'FORBIDDEN'})
 await maker.command('renewal.response.review',{...review,decision:'reject',reason:'Get the next written counter first.'})

 const escalated=await h.owner.command('renewal.counter.record',{
  ...counter,previousRoundId:pending.id,annualPrice:'98500',termMonths:12,clauseChoices:{sla:'reduced'},counterReference:'Supplier email 2 changes price, term and SLA.',
 })
 assert.equal(escalated.status,'escalated')
 round=(await maker.state()).renewalRounds.find(r=>r.id===escalated.id)
 assert.equal(round.response,null)
 assert.equal(round.message_draft,null)
 const alert=(await maker.state()).notifications.items.find(item=>item.event_key===escalated.id)
 assert.equal(alert.kind,'renewal_escalation')
 assert.ok(alert.link.endsWith(`/app#renewals/${source.id}`))
 assert.ok(!(await other.state()).notifications.items.some(item=>item.event_key===escalated.id))
 assert.deepEqual(JSON.parse(round.escalation),[
  'Annual price exceeds the walk-away limit.','Term length is outside the mandate.','Wording for Availability is outside the mandate.',
 ])
 await maker.command('renewal.response.review',{...review,roundId:escalated.id},{error:'ROUND_STATUS'})
 await maker.command('renewal.offer.accept',{...accept,roundId:escalated.id},{error:'ROUND_STATUS'})

 const final=await maker.command('renewal.counter.record',{...counter,previousRoundId:escalated.id,counterReference:'Supplier email 3 restores the terms of email 1.'})
 await maker.command('renewal.response.review',{...review,roundId:pending.id},{error:'STALE'})
 await maker.command('renewal.response.review',{...review,roundId:final.id})
 const accepted={...accept,roundId:final.id}
 await maker.command('renewal.offer.accept',accepted,{error:'SENDING_REQUIRED'})
 await maker.command('renewal.response.sent',{...scope,roundId:final.id,sentReference:'Supplier email thread, approved counter-response sent.'})
 const commandId=crypto.randomUUID()
 const [opened,retried]=await Promise.all(Array.from({length:2},()=>maker.command('renewal.offer.accept',accepted,{commandId})))
 assert.deepEqual(retried,opened)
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
 assert.ok(version.text.includes(`For synthetic-locket supplier: ${wording}`), version.text)
 assert.equal(state.renewalRounds.find(r=>r.id===final.id).amendment_id,draft.id)
 assert.equal(state.approvals.filter(a=>a.agreement_id===draft.id).length,0)
 assert.equal(state.packages.filter(a=>a.agreement_id===draft.id).length,0)
 assert.equal((await current()).value_cents,baseline.value_cents)
 assert.ok(!(await other.state()).agreements.some(a=>a.id===draft.id))

 await h.owner.command('access.set',{agreementId:familyAmendment.id,operatorId:other.id,grant:'revoke'})
 await h.owner.command('access.set',{agreementId:draft.id,operatorId:other.id,grant:'grant'})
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
 assert.equal((await other.request('/api/locket/files/'+packet.pdfArtifactId)).status,404)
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
 assert.equal(archive.records.lk_renewal_rounds.find(r=>r.id===opening.id).sent_reference,openingSent.sentReference)
 assert.ok(archive.records.lk_renewal_amendment_sources.some(row=>row.agreement_id===draft.id&&row.source_id===familyAmendment.id))
 assert.equal(archive.records.lk_renewal_rounds.find(r=>r.id===final.id).amendment_id,agreementId)

 // Correcting the notice period changes the deadline without starting another term.
 const noticeDays=await h.owner.command('term.propose',{agreementId:source.id,key:'notice_days',value:'30',citation:{quote:'Give 60 days notice.'}})
 await h.owner.command('term.decide',{agreementId:source.id,termId:noticeDays.id,decision:'confirm'})
 await h.owner.command('renewal.brief.configure',{agreementId:source.id,version:(await current()).version,leadDays:45,decisionMakerId:maker.id})
 const updatedBrief=await maker.command('renewal.brief.prepare',{agreementId:source.id})
 const updated=(await maker.state()).renewalBriefs.find(b=>b.id===updatedBrief.id)
 assert.notEqual(updated.deadline_at,archive.records.lk_renewal_rounds.find(r=>r.id===final.id).deadline_at)
 await maker.command('renewal.mandate.set',{...limits,briefId:updatedBrief.id},{error:'OFFER_ACCEPTED'})
}

async function reviewsPopulatedWording(t) {
 const h=await installation({bindings:{...accountingBindings,TEST_NOW:String(Date.parse('2026-10-17T14:00:00Z'))},outboundResponse:accountingFake([])})
 t.after(()=>h.close())
 const {source,due}=await renewalBriefFixture(h)
 const paragraphs=['Annual fee PRICE for LENGTH months.','SERVICE receives monthly availability reporting.']
 const body=paragraphs.join('\n')
 const mark=(name,quote,kind='field')=>({name,kind,label:name,start:body.indexOf(quote),end:body.indexOf(quote)+quote.length,quote})
 const template=await h.owner.command('template.word.upload',{type:'amendment',name:'Word renewal amendment',file:file('amendment.docx',docx(paragraphs))})
 const marked=await h.owner.command('template.word.mark',{versionId:template.versionId,revision:1,marks:[
  mark('annual_price','PRICE'),mark('term_months','LENGTH'),mark('counterparty','SERVICE'),mark('reporting',paragraphs[1],'optional'),
 ]})
 await h.owner.command('template.word.preview',{...marked,fields:{annual_price:'100.00',term_months:'24',counterparty:'Example Inc.'}})
 await h.owner.command('template.decide',{versionId:template.versionId,decision:'approve'})
 await h.setTime(due)
 const brief=await h.owner.command('renewal.brief.prepare',{agreementId:source.id})
 const mandate=await h.owner.command('renewal.mandate.set',{
  briefId:brief.id,revision:0,templateVersionId:template.versionId,targetPrice:'95000',maximumPrice:'98000',minimumMonths:24,maximumMonths:24,
  clauseLimits:{reporting:['include','omit']},
 })
 const scope={briefId:brief.id,mandateId:mandate.id}
 const opening=await h.owner.command('renewal.offer.propose',{...scope,termMonths:24,clauseChoices:{reporting:'omit'}})
 const findRound=async id=>(await h.owner.state()).renewalRounds.find(r=>r.id===id)
 assert.match((await findRound(opening.id)).message_draft,/reporting — Omit this clause\./)
 await h.owner.command('renewal.response.review',{...scope,roundId:opening.id,decision:'reject',reason:'Supplier asked us to keep reporting.'})
 const counter={...scope,annualPrice:'97000',termMonths:24,clauseChoices:{reporting:'include'},counterReference:'Recorded supplier email requesting the reporting clause.'}
 const old=await h.owner.command('renewal.counter.record',{...counter,previousRoundId:opening.id})
 // The first migration retained the structured proposal without message text.
 await h.db.prepare('UPDATE lk_renewal_rounds SET message_draft=NULL WHERE id=?').bind(old.id).run()
 await h.owner.command('renewal.response.review',{...scope,roundId:old.id,decision:'approve'},{error:'DRAFT_REQUIRED'})
 await h.owner.command('renewal.response.review',{...scope,roundId:old.id,decision:'reject',reason:'Prepare a message for review.'})
 const prepared=await h.owner.command('renewal.counter.record',{...counter,previousRoundId:old.id})
 const wording='synthetic-locket supplier receives monthly availability reporting.'
 assert.ok((await findRound(prepared.id)).message_draft.includes(wording))
 const review={...scope,roundId:prepared.id}
 await h.owner.command('renewal.response.review',{...review,decision:'approve'})
 await h.owner.command('renewal.response.sent',{...review,sentReference:'Recorded outgoing email.'})
 const amendment=await h.owner.command('renewal.offer.accept',{...review,offer:'response',acceptanceReference:'Accepted by email.'})
 const version=(await h.owner.state()).versions.find(v=>v.id===amendment.versionId)
 assert.ok(version.text.includes(wording))
 assert.ok(version.text.includes('Annual fee 96000.00 for 24 months.'))
}
