import { servicePerformanceBindings,servicePerformanceFixture,serviceReportFile } from './service-performance-fixture.mjs'
import { linenMcpFixture,linenTicket } from './service-ticket-fixture.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { installation } from './harness.mjs'
import { reconciliationBindings, reconciliationFake, reconciliationFixture, isCreditMail, installationMailReceipt } from './reconciliation-fixture.mjs'
import { noticeFixture, prepare, signedEvent, postEvent, webhookKey } from './notice-fixture.mjs'
import { serviceLevelBindings,serviceLevelFake,serviceLevelFixture,serviceLevelPolicy } from './service-level-fixture.mjs'
import { exerciseScenarios } from './scenarios.mjs'

async function confirmsSignedSLAPreserves(t) {
 const calls=[],h=await installation({bindings:serviceLevelBindings,outboundResponse:serviceLevelFake(calls)})
 t.after(()=>h.close())
 const f=await serviceLevelFixture(h,{restricted:true,separateOwner:true}),agent=await h.invite('synthetic-locket-agent@example.test','agent'),outside=await h.invite('synthetic-locket-outside@example.test','viewer')
 await h.owner.command('access.set',{agreementId:f.source.id,operatorId:agent.id,grant:'grant'})
 await f.counsel.command('service-level.confirm',await f.confirmPayload())
 const result=await f.read(agent),claim=await f.claim(result.claimId),body=JSON.parse(claim.content),read=(await h.owner.state()).serviceLevels.reads.find(r=>r.id===result.id)
 assert.equal(result.status,'breached');assert.equal(result.amountCents,100000)
 const observed=(await h.owner.state()).connections.find(c=>c.id==='uptime');assert.equal(observed.status,'healthy');assert.ok(observed.last_sync_at);assert.ok(observed.agreementIds.includes(f.source.id))
 assert.equal(body.metrics.upMs,2571264000);assert.equal(body.metrics.observedMs,2592000000)
 assert.equal(body.formula.targetBps,9990);assert.equal(body.formula.creditBps,1000);assert.equal(body.formula.monthlyCents,1000000)
 assert.equal(body.citation.quote,f.quote);assert.equal(claim.deadline_at,Date.parse('2026-10-30T23:59:59Z'))
 assert.equal(claim.owner_id,f.ownerId)
 const state=await h.owner.state(),breach=state.serviceLevels.breaches.find(b=>b.claim_id===claim.id)
 assert.equal(breach.status,'breached');assert.equal(breach.supplier_party_id,(await f.current()).party_id)
 assert.equal(state.obligations.find(o=>o.id===claim.obligation_id).due_date,'2026-10-30')
 const original=await h.owner.request(`/api/locket/files/${read.artifact_id}`),bytes=Buffer.from(await original.arrayBuffer())
 assert.equal(bytes.toString('utf8'),calls[0].responseBody)
 assert.equal(createHash('sha256').update(bytes).digest('hex'),read.response_sha256)
 assert.equal(original.headers.get('x-locket-sha256'),read.response_sha256)
 const url=new URL(calls[0].url)
 assert.equal(url.origin,f.origin);assert.equal(url.pathname,'/api/v1/metrics');assert.equal(calls[0].method,'GET')
 assert.equal(url.searchParams.get('monitor'),f.monitorId);assert.equal(url.searchParams.get('format'),'json')
 assert.equal(url.searchParams.get('from'),'2026-09-01T00:00:00.000Z');assert.equal(url.searchParams.get('to'),'2026-10-01T00:00:00.000Z');assert.equal(url.searchParams.get('timeZone'),'UTC')
 assert.equal(calls[0].authorization,'Bearer synthetic-locket-1')
 assert.equal((await outside.state()).serviceLevels.claims.length,0)
 assert.equal((await outside.request(`/api/locket/files/${read.artifact_id}`)).status,404)
 assert.ok((await f.owner.state()).notifications.items.some(n=>n.agreement_id===f.source.id&&n.kind==='obligation'))
 await h.owner.command('service-level.message',{claimId:claim.id,claimVersion:claim.version,recipient:'synthetic-locket-supplier@example.test',subject:claim.subject,message:claim.message_text},{error:'FORBIDDEN'})
 await h.owner.command('role.set',{operatorId:f.ownerId,role:'requester'})
 await f.owner.command('service-level.message',{claimId:claim.id,claimVersion:claim.version,recipient:'synthetic-locket-supplier@example.test',subject:claim.subject,message:claim.message_text},{error:'FORBIDDEN'})
 await h.owner.command('role.set',{operatorId:f.ownerId,role:'approver'})
 await f.save(claim.id)
 await f.owner.command('service-level.email',await f.sendPayload(claim.id),{error:'APPROVAL'})
 await f.owner.command('service-level.approve',{...await f.sendPayload(claim.id),amountCents:1},{error:'APPROVAL'})
 await f.approve(claim.id)
 assert.equal(h.mails.filter(isCreditMail).length,0)
 const payload=await f.sendPayload(claim.id),commandId=crypto.randomUUID()
 const [sent,again]=await Promise.all([f.owner.command('service-level.email',payload,{commandId}),f.owner.command('service-level.email',payload,{commandId})])
 assert.deepEqual(sent,again)
 const outbound=h.mails.filter(isCreditMail),saved=await f.claim(claim.id)
 assert.equal(outbound.length,1);assert.equal(outbound[0].text,saved.message_text);assert.equal(outbound[0].to[0],saved.recipient)
 assert.equal((await h.owner.state()).serviceLevels.dispatches[0].status,'accepted')
 await f.owner.command('service-level.email',payload,{error:'ALREADY_SENT'})
 const repeated=await f.read(agent)
 assert.equal(repeated.claimId,claim.id);assert.equal((await h.owner.state()).serviceLevels.claims.length,1)
 const archive=await(await h.owner.request('/api/locket/export')).json()
 assert.equal(archive.records.lk_service_level_breaches[0].claim_id,claim.id)
 assert.equal(archive.records.lk_service_level_dispatches[0].message_text,saved.message_text)
 assert.equal(archive.records.lk_service_level_reads[0].response_sha256,read.response_sha256)
 assert.ok(!JSON.stringify(archive).includes('synthetic-locket-1'))
 assert.deepEqual(Buffer.from(await(await h.owner.request(`/api/locket/files/${read.artifact_id}`)).arrayBuffer()),bytes)
}

async function refusesUnconfirmedFormulasAnd(t) {
 let mode='ok';const calls=[],h=await installation({bindings:serviceLevelBindings,outboundResponse:serviceLevelFake(calls,()=>mode)})
 t.after(()=>h.close())
 const f=await serviceLevelFixture(h,{confirm:false,link:false,native:false})
 await h.owner.command('service-level.link',{...await f.linkPayload(),consent:false},{error:'CONSENT'})
 await h.owner.command('service-level.link',{...await f.linkPayload(),origin:'https://synthetic-locket-other.example.test'},{error:'UPTIME_CONFIG'})
 await h.owner.command('service-level.read',{agreementId:f.source.id,month:'2026-09'},{error:'UPTIME_CONSENT'})
 await h.owner.command('service-level.link',await f.linkPayload())
 await h.owner.command('service-level.confirm',await f.confirmPayload(),{error:'FORBIDDEN'})
 await f.counsel.command('service-level.confirm',{...await f.confirmPayload(),denominatorPolicy:'Calendar time, including unknown'},{error:'SLA_FORMULA'})
 await f.counsel.command('service-level.confirm',{...await f.confirmPayload(),citation:{quote:'Unstated credit formula'}},{error:'CITATION'})
 await f.counsel.command('service-level.confirm',await f.confirmPayload())
 await h.owner.command('service-level.read',{agreementId:f.source.id,month:'2026-10'},{error:'PERIOD_OPEN'})
 for(const bad of ['refused','policy','monitor','period','stale','zero','oversized']){
  mode=bad;const result=await f.read()
  assert.equal(result.status,'unavailable',bad)
  assert.equal((await h.owner.state()).serviceLevels.claims.length,0,bad)
  assert.equal((await h.owner.state()).serviceLevels.reads.length,0,bad)
  assert.match((await h.owner.state()).serviceLevels.links[0].last_error,/UPTIME_/)
  assert.equal((await h.owner.state()).connections.find(c=>c.id==='uptime').status,'failing')
 }
 mode='met';assert.equal((await f.read()).status,'met');assert.equal((await h.owner.state()).serviceLevels.claims.length,0)
 assert.equal((await h.owner.state()).connections.find(c=>c.id==='uptime').status,'healthy')
 assert.equal(h.mails.filter(m=>m.subject==='A Locket connection needs attention').length,1)
 mode='tier';const outOfTier=await f.read();assert.equal(outOfTier.code,'SLA_TIER');assert.equal((await h.owner.state()).serviceLevels.claims.length,0)
 mode='exclusions';const result=await f.read(),claim=await f.claim(result.claimId),metrics=JSON.parse(claim.content).metrics
 assert.equal(result.amountCents,100000);assert.equal(metrics.unknownMs,500);assert.equal(metrics.pausedMs,500);assert.equal(metrics.maintenanceMs,500)
 assert.equal(metrics.observedMs,metrics.windowMs-1500);assert.equal(metrics.upMs+metrics.notPassingMs,metrics.observedMs)
 assert.equal(metrics.denominatorPolicy,serviceLevelPolicy)
 assert.equal(h.mails.filter(isCreditMail).length,0)
}

async function cachedResultsAndEvidence(t) {
 const h=await installation({bindings:serviceLevelBindings,outboundResponse:serviceLevelFake([])})
 t.after(()=>h.close())
 const f=await serviceLevelFixture(h,{restricted:true}),viewer=await h.invite('synthetic-locket-viewer@example.test','requester')
 await h.owner.command('access.set',{agreementId:f.source.id,operatorId:viewer.id,grant:'grant'})
 const {file,pdf}=await import('./files.mjs'),amendmentText='The existing monthly service-level credit formula remains unchanged.'
 const amendment=await h.owner.command('legacy.import',{title:'synthetic-locket SLA amendment',type:'amendment',partyId:(await f.current()).party_id,sourceSystem:'Authorized archive',sourceId:crypto.randomUUID(),file:file('amendment.pdf',pdf(amendmentText)),text:amendmentText,signed:true,restricted:true})
 await h.owner.command('family.link',{agreementId:amendment.id,version:(await h.owner.state()).agreements.find(a=>a.id===amendment.id).version,parentId:f.source.id,relation:'amends'})
 await h.owner.command('access.set',{agreementId:amendment.id,operatorId:viewer.id,grant:'grant'})
 await f.counsel.command('service-level.confirm',await f.confirmPayload())
 const commandId=crypto.randomUUID(),payload={agreementId:f.source.id,month:'2026-09'},read=await h.owner.command('service-level.read',payload,{commandId}),claimId=read.claimId
 const viewerCommand=crypto.randomUUID();await viewer.command('service-level.read',payload,{commandId:viewerCommand})
 await f.save(claimId);await f.approve(claimId)
 const approved=await f.sendPayload(claimId),before=await f.claim(claimId)
 await h.owner.command('service-level.message',{claimId,claimVersion:before.version,recipient:before.recipient,subject:before.subject,message:before.message_text+'\nPlease quote our agreement reference.'})
 await h.owner.command('service-level.email',approved,{error:'STALE'})
 await h.owner.command('service-level.email',await f.sendPayload(claimId),{error:'APPROVAL'})
 await f.approve(claimId)
 await h.owner.command('role.set',{operatorId:f.counsel.id,role:'viewer'})
 await h.owner.command('service-level.email',await f.sendPayload(claimId),{error:'AUTHORITY'})
 await h.owner.command('role.set',{operatorId:f.counsel.id,role:'counsel'})
 await h.owner.command('service-level.link',await f.linkPayload())
 await h.owner.command('service-level.email',await f.sendPayload(claimId),{error:'STALE'})
 await f.counsel.command('service-level.confirm',await f.confirmPayload())
 const next=await f.read();await f.save(next.claimId);await f.approve(next.claimId)
 await h.setTime((await f.claim(next.claimId)).deadline_at)
 Object.assign(h.owner,await h.signIn('owner@example.test'))
 Object.assign(viewer,await h.signIn('synthetic-locket-viewer@example.test'))
 await h.owner.command('service-level.email',await f.sendPayload(next.claimId),{error:'CLAIM_CLOSED'})
 assert.equal(h.mails.filter(isCreditMail).length,0)
 await h.owner.command('access.set',{agreementId:amendment.id,operatorId:viewer.id,grant:'revoke'})
 assert.equal((await viewer.state()).serviceLevels.reads.length,0)
 assert.ok((await viewer.state()).agreements.some(a=>a.id===f.source.id))
 const hiddenObligation=(await f.claim(claimId)).obligation_id
 assert.ok(!(await viewer.state()).obligations.some(o=>o.id===hiddenObligation))
 const original=(await h.owner.state()).serviceLevels.reads.find(r=>r.id===read.id)
 assert.equal((await viewer.request(`/api/locket/files/${original.artifact_id}`)).status,404)
 await viewer.command('service-level.read',payload,{commandId:viewerCommand,error:'NOT_FOUND'})
 await h.owner.command('service-level.read',payload,{commandId})
}

async function uncertainProviderOutcomesNever(t) {
 const h=await installation({bindings:serviceLevelBindings,outboundResponse:serviceLevelFake([]),mailResponse:m=>isCreditMail(m)?new Response('Provider outcome unknown',{status:503}):installationMailReceipt(m)})
 t.after(()=>h.close())
 const f=await serviceLevelFixture(h),r=await f.read();await f.save(r.claimId);await f.approve(r.claimId)
 const payload=await f.sendPayload(r.claimId),commandId=crypto.randomUUID()
 await h.owner.command('service-level.email',payload,{commandId});await h.owner.command('service-level.email',payload,{commandId})
 await h.owner.command('service-level.email',payload,{error:'ALREADY_SENT'})
 assert.equal(h.mails.filter(isCreditMail).length,1)
 assert.equal((await h.owner.state()).serviceLevels.dispatches[0].status,'uncertain')
 const read=(await h.owner.state()).serviceLevels.reads[0],before=Buffer.from(await(await h.owner.request(`/api/locket/files/${read.artifact_id}`)).arrayBuffer())
 const email=(await f.claim(r.claimId)).recipient
 await h.owner.command('party.save',{name:'synthetic-locket-contact',kind:'supplier',contacts:[{name:'Synthetic contact',email}]})
 await f.counsel.command('hold.set',{agreementId:f.source.id,version:(await f.current()).version,holdVersion:0,active:true,reason:'Preserve exact SLA dispute evidence',reviewOn:'2026-11-01'})
 const {erasureRequest,erasureConfirmation}=await import('./erasure-fixture.mjs')
 const held=await h.owner.command('person.erase.preview',{...erasureRequest(email),receivedOn:'2026-10-17'})
 assert.ok(held.retained.some(r=>r.table==='lk_service_level_claims'&&r.reason==='legal_hold'))
 await f.counsel.command('hold.set',{agreementId:f.source.id,version:(await f.current()).version,holdVersion:1,active:false,reason:'Release preservation for verified minimization'})
 const preview=await h.owner.command('person.erase.preview',{...erasureRequest(email),receivedOn:'2026-10-17'})
 await h.owner.command('person.erase',erasureConfirmation(preview,email,[]))
 assert.notEqual((await f.claim(r.claimId)).recipient,email)
 assert.deepEqual(Buffer.from(await(await h.owner.request(`/api/locket/files/${read.artifact_id}`)).arrayBuffer()),before)
}

test("AGENT-002 Uptime evidence, guarded SLA claims and uncertain delivery", t => exerciseScenarios(t, [
  ['AGENT-002 confirms signed SLA, preserves exact Uptime evidence, records supplier breach and sends one owner-approved USD 1000 claim', confirmsSignedSLAPreserves],
  ['AGENT-002 refuses unconfirmed formulas and incomplete, wrong-policy or unavailable monitoring without inventing a zero or credit', refusesUnconfirmedFormulasAnd],
  ['AGENT-002 cached results and evidence respect source scope; changed formulas, owner authority and claim deadlines block supplier contact', cachedResultsAndEvidence],
  ['AGENT-002 uncertain provider outcomes never resend and erasure preserves exact monitoring evidence while respecting legal holds', uncertainProviderOutcomesNever],
]))

async function quickBooksAboveCapBills(t) {
 let mode='ok';const calls=[],h=await installation({bindings:reconciliationBindings,outboundResponse:reconciliationFake(calls,()=>mode)})
 t.after(()=>h.close())
 const f=await reconciliationFixture(h,{restricted:true,separateOwner:true}),outsider=await h.invite('synthetic-locket-outside@example.test','viewer')
 const agent=await h.invite('synthetic-locket-agent@example.test','agent')
 await h.owner.command('access.set',{agreementId:f.source.id,operatorId:agent.id,grant:'grant'})
 // Access mutations update source versions: counsel confirms the exact current context.
 await f.counsel.command('reconciliation.interpret',await f.interpretationPayload())
 const scan=await f.read(),candidate=await f.prepare(scan.id,'synthetic-locket-4',agent)
 let finding=await f.record(candidate.id),evidence=JSON.parse(finding.content)
 assert.equal(candidate.atStakeCents,400000)
 assert.equal(evidence.capBps,300);assert.equal(evidence.observedIncreasePercent,7)
 assert.equal(evidence.allowedCents,10300000);assert.equal(evidence.bill.totalCents,10700000)
 assert.equal(evidence.citation.quote,f.quote);assert.equal(evidence.baseline.id,'synthetic-locket-3')
 assert.equal(evidence.procurement.status,'unavailable');assert.match(evidence.procurement.detail,/cannot read POs/)
 assert.equal((await outsider.state()).reconciliationFindings.length,0)
 assert.equal((await f.finance.state()).notifications.items.filter(n=>n.agreement_id===f.source.id&&n.kind==='approval').length,1)
 assert.equal(h.mails.filter(isCreditMail).length,0)
 await f.save(candidate.id)
 await f.owner.command('reconciliation.message.approve',{...await f.sendPayload(candidate.id)},{error:'APPROVAL'})
 await h.owner.command('reconciliation.finance.confirm',{findingId:candidate.id,findingVersion:(await f.record(candidate.id)).version,confirmComparable:true,confirmAdjustments:true,note:'Not the designated finance person.'},{error:'FORBIDDEN'})
 await f.confirm(candidate.id)
 await h.owner.command('reconciliation.message.approve',await f.sendPayload(candidate.id),{error:'FORBIDDEN'})
 await f.approve(candidate.id)
 assert.equal(h.mails.filter(isCreditMail).length,0)
 const payload=await f.sendPayload(candidate.id),commandId=crypto.randomUUID()
 const [sent,replayed]=await Promise.all([f.owner.command('reconciliation.email',payload,{commandId}),f.owner.command('reconciliation.email',payload,{commandId})])
 assert.deepEqual(sent,replayed)
 const outbound=h.mails.filter(isCreditMail)
 assert.equal(outbound.length,1);assert.match(outbound[0].text,/4000\.00/)
 finding=await f.record(candidate.id)
 assert.equal(outbound[0].text,finding.message_text);assert.equal(outbound[0].to[0],finding.recipient);assert.equal(outbound[0].subject,finding.subject)
 let state=await h.owner.state(),dispatch=state.reconciliationDispatches.find(d=>d.finding_id===candidate.id)
 assert.equal(dispatch.status,'accepted');assert.ok(dispatch.provider_message_id)
 assert.ok(!('delivered_at' in dispatch));assert.ok(!('recovered_cents' in dispatch))
 await f.owner.command('reconciliation.email',payload,{error:'ALREADY_SENT'})
 const other=await f.prepare(scan.id,'synthetic-locket-5')
 await f.finance.command('reconciliation.reject',{findingId:other.id,findingVersion:(await f.record(other.id)).version,reason:'This second invoice duplicates the annual charge; use the ordinary accounting correction workflow.'})
 mode='paid'
 const fresh=await f.read(),suppressed=await f.prepare(fresh.id,'synthetic-locket-5',agent)
 assert.equal(suppressed.suppressed,true);assert.equal(suppressed.id,null)
 assert.equal((await h.owner.state()).reconciliationFindings.length,2)
 assert.ok(calls.every(c=>c.query.includes("VendorRef = '42'")&&c.url==='https://sandbox-quickbooks.api.intuit.com/v3/company/123/query'))
 const archive=await(await h.owner.request('/api/locket/export')).json()
 assert.equal(archive.records.lk_reconciliation_findings.length,2)
 assert.equal(archive.records.lk_reconciliation_dispatches[0].message_text,finding.message_text)
 assert.match(archive.records.lk_reconciliation_findings.find(r=>r.id===other.id).rejection_reason,/duplicates/)
 assert.ok(!JSON.stringify(archive).includes('synthetic-locket-1'))
}

async function refusesWrongRolesUnconsented(t) {
 const h=await installation({bindings:reconciliationBindings,outboundResponse:reconciliationFake([])})
 t.after(()=>h.close())
 const f=await reconciliationFixture(h,{interpret:false}),viewer=await h.invite('synthetic-locket-viewer@example.test','viewer')
 await viewer.command('reconciliation.configure',{agreementId:f.source.id},{error:'FORBIDDEN'})
 await h.owner.command('reconciliation.configure',{agreementId:f.source.id,version:(await f.current()).version,counselId:f.counsel.id,financeId:f.finance.id,ownerId:f.ownerId},{error:'CONSENT'})
 for(const role of ['requester','counsel']){
  const ineligible=role==='counsel'?f.counsel:await h.invite('synthetic-locket-requester@example.test','requester')
  await h.owner.command('reconciliation.configure',{agreementId:f.source.id,version:(await f.current()).version,counselId:f.counsel.id,financeId:f.finance.id,ownerId:ineligible.id,consent:true},{error:'RECIPIENT'})
 }
 await h.owner.command('reconciliation.scan',{agreementId:f.source.id,since:'2025-01-01',through:'2026-10-17'},{error:'INTERPRETATION'})
 await h.owner.command('reconciliation.interpret',await f.interpretationPayload(),{error:'FORBIDDEN'})
 await f.counsel.command('reconciliation.interpret',{...await f.interpretationPayload(),citation:{quote:'Invented cap clause'}},{error:'CITATION'})
 await f.counsel.command('reconciliation.interpret',await f.interpretationPayload())
 const scan=await f.read(),candidate=await f.prepare(scan.id)
 await f.confirm(candidate.id);await f.save(candidate.id)
 await h.owner.command('reconciliation.message.approve',{...await f.sendPayload(candidate.id),messageDigest:'synthetic-locket-wrong-digest'},{error:'APPROVAL'})
 await f.approve(candidate.id)
 const old=await f.sendPayload(candidate.id),oldFinding=await f.record(candidate.id)
 await h.owner.command('reconciliation.message.edit',{findingId:candidate.id,findingVersion:oldFinding.version,recipient:'synthetic-locket-corrected@example.test',subject:oldFinding.subject,message:oldFinding.message_text+'\nPlease reference this agreement in your response.'})
 await h.owner.command('reconciliation.email',old,{error:'STALE'})
 await h.owner.command('reconciliation.email',await f.sendPayload(candidate.id),{error:'APPROVAL'})
 await f.approve(candidate.id)
 await h.owner.command('role.set',{operatorId:f.finance.id,role:'viewer'})
 await h.owner.command('reconciliation.email',await f.sendPayload(candidate.id),{error:'RECIPIENT'})
 assert.equal(h.mails.filter(isCreditMail).length,0)
 await h.owner.command('role.set',{operatorId:f.finance.id,role:'approver'})
 await h.owner.command('accounting.link',{agreementId:f.source.id,version:(await f.current()).version,vendorId:'42',consent:true})
 await h.owner.command('reconciliation.email',await f.sendPayload(candidate.id),{error:'STALE'})
 assert.equal((await h.owner.state()).reconciliationDispatches.length,0)
}

async function unavailableAccountingIsNever(t) {
 let mode='refused',outcome='uncertain';const h=await installation({bindings:reconciliationBindings,outboundResponse:reconciliationFake([],()=>mode),mailResponse:m=>isCreditMail(m)?(outcome==='uncertain'?new Response('Unknown provider outcome',{status:503}):Response.json({message:'Provider refused'},{status:422})):installationMailReceipt(m)})
 t.after(()=>h.close())
 const f=await reconciliationFixture(h)
 await h.owner.command('reconciliation.scan',{agreementId:f.source.id,since:'2025-01-01',through:'2026-10-17'},{error:'ACCOUNTING_UNAVAILABLE'})
 assert.equal((await h.owner.state()).reconciliationScans.length,0)
 mode='currency'
 await h.owner.command('reconciliation.scan',{agreementId:f.source.id,since:'2025-01-01',through:'2026-10-17'},{error:'ACCOUNTING_DATA'})
 assert.equal((await h.owner.state()).reconciliationFindings.length,0)
 mode='ok';const scan=await f.read()
 for(const bill of ['synthetic-locket-4','synthetic-locket-5']){
  const candidate=await f.prepare(scan.id,bill)
  await f.confirm(candidate.id);await f.save(candidate.id);await f.approve(candidate.id)
  const payload=await f.sendPayload(candidate.id),commandId=crypto.randomUUID()
  await h.owner.command('reconciliation.email',payload,{commandId})
  await h.owner.command('reconciliation.email',payload,{commandId})
  await h.owner.command('reconciliation.email',payload,{error:'ALREADY_SENT'})
  assert.equal((await h.owner.state()).reconciliationDispatches.find(d=>d.finding_id===candidate.id).status,outcome)
  outcome='rejected'
 }
 assert.equal(h.mails.filter(isCreditMail).length,2)
}

test("AGENT-001 QuickBooks reconciliation, exact approval and guarded mail outcomes", t => exerciseScenarios(t, [
  ['AGENT-001 QuickBooks above-cap bills require counsel, finance and exact finding-owner approval; the installation mail door sends once and rejected evidence stays suppressed', quickBooksAboveCapBills],
  ['AGENT-001 refuses wrong roles, unconsented reads, changed exact messages, stale sources and revoked finance authority', refusesWrongRolesUnconsented],
  ['AGENT-001 unavailable accounting is never zero; uncertain and rejected installation mail outcomes never resend', unavailableAccountingIsNever],
]))

async function approvedExactPDFRecipient(t) {
  const key = webhookKey(), h = await installation({ bindings: { NOTICE_RESEND_WEBHOOK_SECRET: key } })
  t.after(() => h.close())
  const fixture = await noticeFixture(h.owner)
  const requester = await h.invite('sender@example.test', 'requester')
  const viewer = await h.invite('viewer@example.test', 'viewer')
  const agent = await h.invite('agent@example.test', 'agent')
  const n = await prepare(requester, fixture.renewalId)
  await requester.command('notice.email', { noticeId: n.id }, { error: 'STATUS' })
  const approval = await h.owner.command('notice.approve', { noticeId: n.id })
  let s = await h.owner.state()
  const letter = s.noticeLetters.find(l => l.id === n.id)
  const download = await requester.request(`/api/locket/files/${letter.artifact_id}`)
  const pdf = Buffer.from(await download.arrayBuffer())
  const digest = createHash('sha256').update(pdf).digest('hex')
  assert.equal(digest, approval.pdfDigest)
  assert.equal(digest, letter.sha256)
  assert.match(pdf.toString('latin1'), /December 31, 2026/)
  await viewer.command('notice.email', { noticeId: n.id }, { error: 'FORBIDDEN' })
  await agent.command('notice.email', { noticeId: n.id }, { error: 'FORBIDDEN' })
  const commandId = crypto.randomUUID(), mailCount = h.mails.length
  const results = await Promise.all([1, 2].map(() => requester.command('notice.email', { noticeId: n.id }, { commandId })))
  assert.deepEqual(results[0], results[1])
  assert.deepEqual(await requester.command('notice.email', { noticeId: n.id }, { commandId }), results[0])
  assert.equal(h.mails.length, mailCount + 1)
  const message = h.mails.at(-1)
  assert.deepEqual(message.to, [letter.recipient])
  assert.deepEqual(Buffer.from(message.attachments[0].content, 'base64'), pdf)
  assert.equal(message.attachments[0].content_type, 'application/pdf')
  s = await h.owner.state()
  const dispatch = s.noticeDispatches.find(d => d.notice_id === n.id)
  assert.equal(dispatch.status, 'accepted')
  assert.ok(dispatch.provider_message_id)
  assert.equal(dispatch.pdf_sha256, digest)
  assert.equal(s.notices.find(x => x.id === n.id).status, 'sent')
  assert.equal(s.noticeEvents.length, 0)
  const delivered = signedEvent(key, dispatch.provider_message_id)
  assert.equal((await postEvent(h, delivered)).status, 200)
  assert.equal((await postEvent(h, delivered)).status, 200)
  const tampered = { ...delivered, raw: delivered.raw.replace('email.delivered', 'email.bounced') }
  assert.equal((await postEvent(h, tampered)).status, 401)
  assert.equal((await postEvent(h, signedEvent(key, dispatch.provider_message_id, { id: delivered.headers['svix-id'], type: 'email.bounced' }))).status, 409)
  assert.equal((await postEvent(h, signedEvent(key, dispatch.provider_message_id, { to: 'other@example.test' }))).status, 409)
  assert.equal((await postEvent(h, signedEvent(key, dispatch.provider_message_id, { timestamp: 1 }))).status, 401)
  assert.equal((await postEvent(h, signedEvent(key, dispatch.provider_message_id, { type: 'email.bounced' }))).status, 200)
  s = await h.owner.state()
  assert.equal(s.noticeEvents.filter(e => e.status === 'delivered').length, 1)
  assert.equal(s.noticeEvents.filter(e => e.status === 'bounced').length, 1)
  assert.equal(s.audit.filter(e => e.action === 'notice.delivery').length, 2)
  const paper = await prepare(requester, fixture.renewalId, 'Cardinal Legal, 10 Main St, Raleigh NC')
  await h.owner.command('notice.approve', { noticeId: paper.id })
  await requester.command('notice.sent', { noticeId: paper.id, method: 'post', trackingNumber: '9400-1234-5678', sentAt: new Date(Date.now() - 60000).toISOString() })
  s = await h.owner.state()
  assert.equal(s.noticeTracking.find(r => r.id === paper.id).status, 'unconfirmed')
  await requester.command('notice.tracking', { noticeId: paper.id, trackingNumber: '9400-1234-5678', status: 'delivered', deliveredAt: new Date().toISOString(), detail: 'Carrier receipt uploaded by sender; signed for by reception.' })
  s = await h.owner.state()
  assert.equal(s.noticeTracking.find(r => r.id === paper.id).status, 'delivered')
  assert.equal(s.noticeEvents.find(r => r.notice_id === paper.id).source, 'manual')
  const archive = await (await h.owner.request('/api/locket/export')).json()
  assert.equal(archive.records.lk_notice_dispatches[0].pdf_sha256, digest)
  assert.equal(archive.records.lk_notice_events.length, 3)
  assert.deepEqual(Buffer.from(archive.files.find(f => f.id === letter.artifact_id).base64, 'base64'), pdf)
  assert.equal((await h.request('/api/locket/state')).status, 401)
}

async function restrictedEvidenceStaysHidden(t) {
  const key = webhookKey(), h = await installation({ bindings: { NOTICE_RESEND_WEBHOOK_SECRET: key }, mailResponse: message => message.attachments ? Response.json({ message: 'Rejected' }, { status: 422 }) : Response.json({ id: crypto.randomUUID() }) })
  t.after(() => h.close())
  const { agreementId, renewalId } = await noticeFixture(h.owner, 'Restricted', { restricted: true })
  const viewer = await h.invite('outside@example.test', 'viewer')
  const n = await prepare(h.owner, renewalId)
  await h.owner.command('notice.approve', { noticeId: n.id })
  await h.owner.command('notice.email', { noticeId: n.id })
  let s = await h.owner.state()
  assert.equal(s.noticeDispatches[0].status, 'rejected')
  assert.equal(s.notices[0].status, 'approved')
  s = await viewer.state()
  for (const field of ['noticeLetters', 'noticeDispatches', 'noticeEvents', 'noticeTracking', 'notices']) assert.equal(s[field].length, 0)
  await viewer.command('notice.tracking', { noticeId: n.id }, { error: 'FORBIDDEN' })
  const local = await installation({ bindings: { AUTH_LOCAL: 'true' } })
  t.after(() => local.close())
  const f = await noticeFixture(local.owner, 'Local')
  const ln = await prepare(local.owner, f.renewalId)
  await local.owner.command('notice.approve', { noticeId: ln.id })
  await local.owner.command('notice.email', { noticeId: ln.id })
  const ls = await local.owner.state()
  assert.equal(ls.noticeDispatches[0].status, 'suppressed')
  assert.equal(ls.notices[0].status, 'approved')
  assert.equal(ls.noticeEvents.length, 0)
  assert.equal(local.mails.length, 0)
}

test("RENEW-006 sends approved notices and preserves scoped delivery evidence", t => exerciseScenarios(t, [
  ['RENEW-006 approved exact PDF/recipient email, signed provider events, retries, archive and manual certified-mail evidence', approvedExactPDFRecipient],
  ['RENEW-006 restricted evidence stays hidden and suppressed/rejected sends never claim sent or delivered', restrictedEvidenceStaysHidden],
]))

async function selectedPassageAndDay(t) {
  const key=webhookKey(),h=await installation({bindings:{NOTICE_RESEND_WEBHOOK_SECRET:key}})
  t.after(()=>h.close())
  const {agentFixture,approveAgent}=await import('./notice-fixture.mjs')
  const f=await agentFixture(h),agent=await h.invite('notice-agent@example.test','agent'),approver=await h.invite('notice-approver@example.test','approver')
  await agent.command('notice.source',{agreementId:f.agreementId,quote:'Give 60 days notice.'},{error:'FORBIDDEN'})
  await agent.command('proposal.prepare',{kind:'renewal',payload:{renewalId:f.renewalId,recipient:'notices@cardinal.example',body:'Uncited text'},evidence:['Agent assertion']},{error:'CITATION'})
  await h.owner.command('notice.source',{agreementId:f.agreementId,quote:'Invented passage'},{error:'CITATION'})
  const draft=await agent.command('notice.agent.prepare',{sourceId:f.sourceId})
  let s=await h.owner.state(),n=s.notices.find(n=>n.id===draft.id),letter=s.noticeLetters.find(l=>l.id===draft.id)
  assert.match(n.body,/Prepared draft, not legal advice or proof of service/)
  assert.match(n.body,/terminate/);assert.match(n.body,/Give 60 days notice\./)
  await agent.command('notice.schedule',{noticeId:n.id},{error:'FORBIDDEN'})
  await h.owner.command('notice.approve',{noticeId:n.id},{error:'APPROVAL'})
  await h.owner.command('notice.email',{noticeId:n.id},{error:'APPROVAL'})
  const due=Math.ceil((f.now+3600000)/3600000)*3600000
  await h.owner.command('notice.schedule',{noticeId:n.id,pdfDigest:'wrong',recipient:letter.recipient,method:'email',sendLocal:'2026-09-19T09:00'},{error:'APPROVAL'})
  await h.owner.command('notice.schedule',{noticeId:n.id,pdfDigest:letter.sha256,recipient:letter.recipient,method:'email',sendLocal:'2026-11-01T23:59'},{error:'DEADLINE'})
  const approval=await approveAgent(approver,n.id,due)
  assert.ok(approval.marginMs>3600000)
  const bytes=Buffer.from(await (await h.owner.request(`/api/locket/files/${letter.artifact_id}`)).arrayBuffer())
  const before=h.mails.length
  await h.scheduled(due-1);assert.equal(h.mails.length,before)
  await h.setTime(due);await Promise.all([h.scheduled(due),h.scheduled(due)])
  const sends=h.mails.filter(m=>m.attachments)
  assert.equal(sends.length,1)
  assert.deepEqual(Buffer.from(sends[0].attachments[0].content,'base64'),bytes)
  assert.equal(createHash('sha256').update(bytes).digest('hex'),letter.sha256)
  s=await h.owner.state();const dispatch=s.noticeDispatches.find(d=>d.notice_id===n.id)
  assert.equal(dispatch.status,'accepted');assert.deepEqual(sends[0].to,[letter.recipient])
  assert.equal((await postEvent(h,signedEvent(key,dispatch.provider_message_id,{type:'email.bounced',timestamp:Math.floor(due/1000),createdAt:new Date(due).toISOString()}))).status,200)
  s=await h.owner.state();const alternate=s.noticePlans.find(p=>p.parent_notice_id===n.id)
  assert.equal(alternate.method,'courier');assert.equal(alternate.status,'draft')
  assert.equal(s.notices.find(n=>n.id===alternate.id).recipient,'Cardinal Legal, 10 Main St, Raleigh NC')
  assert.ok(s.noticePlans.find(p=>p.id===n.id).alert_at<f.deadline)
  assert.ok(s.notifications.items.some(i=>i.kind==='deadline'))
  await h.owner.command('notice.sent',{noticeId:alternate.id,method:'courier',sentAt:new Date(due).toISOString(),trackingNumber:'UPS-LOCKET-45'},{error:'STATUS'})
  await approveAgent(approver,alternate.id,due+3600000)
  await h.setTime(due+3600000);await h.scheduled(due+3600000)
  await h.owner.command('notice.sent',{noticeId:alternate.id,method:'courier',sentAt:new Date(due+3600000).toISOString(),trackingNumber:'UPS-LOCKET-45'})
  await h.setTime(due+7200000)
  await h.owner.command('notice.tracking',{noticeId:alternate.id,trackingNumber:'UPS-LOCKET-45',status:'delivered',deliveredAt:new Date(due+7200000).toISOString(),detail:'Courier signed receipt from reception.'})
  await h.owner.command('notice.acknowledge',{noticeId:alternate.id,detail:'Recipient confirmed receipt by telephone.'})
  s=await h.owner.state();assert.equal(s.noticePlans.find(p=>p.id===alternate.id).status,'recorded');assert.ok(s.noticeTracking.find(t=>t.id===alternate.id).delivered_at<f.deadline)
  assert.equal(s.noticePlans.find(p=>p.id===alternate.id).acknowledgment,'Recipient confirmed receipt by telephone.')
  await h.scheduled(due+86400000);assert.equal(h.mails.filter(m=>m.attachments).length,1)
  // Provider delivery alone is not recipient acknowledgment: the watch still alerts.
  const unacknowledged=await h.owner.command('notice.agent.prepare',{sourceId:f.sourceId})
  const later=due+90000000
  const watch=await approveAgent(h.owner,unacknowledged.id,later)
  await h.setTime(later);await h.scheduled(later)
  s=await h.owner.state();const unackDispatch=s.noticeDispatches.find(d=>d.notice_id===unacknowledged.id)
  await postEvent(h,signedEvent(key,unackDispatch.provider_message_id,{timestamp:Math.floor(later/1000),createdAt:new Date(later).toISOString()}))
  await h.setTime(watch.watchAt);await h.scheduled(watch.watchAt)
  s=await h.owner.state();assert.ok(s.noticePlans.find(p=>p.id===unacknowledged.id).alert_at<f.deadline)
  assert.ok(s.noticePlans.some(p=>p.parent_notice_id===unacknowledged.id))
  const archive=await(await h.owner.request('/api/locket/export')).json()
  assert.equal(archive.records.lk_notice_sources[0].quote,'Give 60 days notice.')
  assert.deepEqual(archive.records.lk_notice_plans.map(p=>p.id).sort(),s.noticePlans.map(p=>p.id).sort())
  assert.ok(s.audit.some(a=>a.action==='notice.agent.alternate'))
}

async function missingAcknowledgmentAlertsBefore(t) {
  const key=webhookKey(),h=await installation({bindings:{NOTICE_RESEND_WEBHOOK_SECRET:key},mailResponse:m=>{if(m.attachments)return new Response('Provider outcome unknown',{status:500});return Response.json({id:crypto.randomUUID()})}})
  t.after(()=>h.close())
  const {agentFixture,approveAgent}=await import('./notice-fixture.mjs')
  const f=await agentFixture(h,'Uncertain',true),outside=await h.invite('notice-outside@example.test','viewer')
  const draft=await h.owner.command('notice.agent.prepare',{sourceId:f.sourceId}),due=Math.ceil((f.now+3600000)/3600000)*3600000
  const approval=await approveAgent(h.owner,draft.id,due)
  await h.setTime(due);await h.scheduled(due)
  let s=await h.owner.state();assert.equal(s.noticeDispatches.find(d=>d.notice_id===draft.id).status,'uncertain')
  await h.setTime(approval.watchAt);await h.scheduled(approval.watchAt)
  s=await h.owner.state();assert.ok(s.noticePlans.find(p=>p.id===draft.id).alert_at<f.deadline)
  assert.ok(s.noticePlans.some(p=>p.parent_notice_id===draft.id&&p.status==='draft'))
  await h.scheduled(approval.watchAt+3600000);assert.equal(h.mails.filter(m=>m.attachments).length,1)
  const hidden=await outside.state();assert.equal(hidden.noticeSources.length,0);assert.equal(hidden.noticePlans.length,0)
  // A changed decision makes the approved snapshot unusable.
  const second=await h.owner.command('notice.agent.prepare',{sourceId:f.sourceId})
  await approveAgent(h.owner,second.id,approval.watchAt+7200000)
  await h.owner.command('renewal.decide',{renewalId:f.renewalId,decision:'renew'})
  await h.setTime(approval.watchAt+7200000);await h.scheduled(approval.watchAt+7200000)
  s=await h.owner.state();assert.equal(s.noticePlans.find(p=>p.id===second.id).status,'cancelled')
  const approver=await h.invite('notice-approver@example.test','approver')
  await h.owner.command('access.set',{agreementId:f.agreementId,operatorId:approver.id,grant:'grant'})
  const source=await h.owner.command('notice.source',{agreementId:f.agreementId,quote:'Give 60 days notice.'})
  const third=await h.owner.command('notice.agent.prepare',{sourceId:source.id})
  await approveAgent(approver,third.id,approval.watchAt+10800000)
  await h.owner.command('role.set',{operatorId:approver.id,role:'viewer'})
  await h.setTime(approval.watchAt+10800000);await h.scheduled(approval.watchAt+10800000)
  s=await h.owner.state();assert.equal(s.noticePlans.find(p=>p.id===third.id).status,'cancelled')
  const late=await h.owner.command('notice.agent.prepare',{sourceId:source.id})
  await approveAgent(h.owner,late.id,approval.watchAt+14400000)
  const current=h.mails.filter(m=>m.attachments).length
  await h.setTime(f.deadline+1);await h.scheduled(f.deadline+1)
  assert.equal(h.mails.filter(m=>m.attachments).length,current)
  const renewedOwner=await h.signIn('owner@example.test')
  assert.equal((await renewedOwner.state()).noticePlans.find(p=>p.id===late.id).status,'cancelled')
}

test("AGENT-003 carries an approved notice to delivery and handles late or uncertain attempts", t => exerciseScenarios(t, [
  ['AGENT-003 selected passage and 45-day termination decision to scheduled frozen PDF, bounce, separately approved courier and predeadline delivery evidence', selectedPassageAndDay],
  ['AGENT-003 missing acknowledgment alerts before deadline; uncertain sends never retry; changed source, role and late schedules refuse sending', missingAcknowledgmentAlertsBefore],
]))


async function preparesOneCitedAccounting(t) {
 const {accountingBindings,accountingFake,renewalBriefFixture}=await import('./renewal-brief-fixture.mjs')
 const calls=[],h=await installation({bindings:{...accountingBindings,TEST_NOW:String(Date.parse('2026-10-17T14:00:00Z'))},outboundResponse:accountingFake(calls)})
 t.after(()=>h.close())
 const f=await renewalBriefFixture(h,{native:true}),outside=await h.invite('synthetic-locket-group-outside@example.test','viewer')
 const group=await h.owner.command('audience.save',{name:'Renewal decision team',kind:'group',memberIds:[f.maker.id]})
 const {prepareBulk,applyBulk}=await import('./repository-bulk-fixture.mjs')
 const grouped=await prepareBulk(h.owner,[f.source.id],{changes:{groups:[group.id]}})
 await applyBulk(h.owner,grouped.operationId)
 await h.scheduled(f.due-1)
 assert.equal((await h.owner.state()).renewalBriefs.length,0)
 await h.owner.command('renewal.brief.prepare',{agreementId:f.source.id},{error:'NOT_DUE'})
 await h.setTime(f.due)
 await Promise.all([h.scheduled(f.due),h.scheduled(f.due)])
 let s=await h.owner.state()
 assert.equal(s.renewalBriefs.length,1,JSON.stringify(s.renewalBriefSettings))
 const b=s.renewalBriefs[0],content=JSON.parse(b.content)
 assert.equal(content.spend.totalCents,8400000)
 assert.equal(content.spend.bills.length,8)
 assert.deepEqual(content.accountingComparison,{contractValueCents:10000000,percent:'84.00',allocation:'unconfirmed'})
 assert.equal(content.amendments.length,1)
 assert.equal(content.serviceLevels.length,1)
 assert.equal(content.serviceLevels[0].outcome,'executed')
 assert.equal(content.serviceLevels[0].closed_at-content.serviceLevels[0].started_at,3600000)
 assert.equal(content.obligations[0].status,'done')
 assert.equal(content.obligations[0].evidence_note,'September service report reviewed.')
 assert.match(content.issues[0].body,/next-year support/)
 assert.equal(content.caps[0].value,'3% annually')
 assert.equal(JSON.parse(content.caps[0].citation).quote,f.quote)
 assert.deepEqual(content.options.map(o=>o.decision),['renew','renegotiate','terminate'])
 assert.ok(content.options.every(o=>o.deadline===b.deadline_at))
 assert.equal(content.current.end,'2026-12-31')
 assert.ok(calls.every(c=>c.url==='https://sandbox-quickbooks.api.intuit.com/v3/company/123/query'&&c.query.includes("VendorRef = '42'")&&c.authorization==='Bearer synthetic-locket-1'))
 assert.equal((await f.maker.state()).notifications.items.filter(n=>n.agreement_id===f.source.id&&n.kind==='deadline').length,1)
 const pdfBytes=Buffer.from(await(await h.owner.request(`/api/locket/files/${b.artifact_id}`)).arrayBuffer())
 assert.match(pdfBytes.toString('latin1'),/Spend to date: \$84000.00 USD/)
 assert.match(pdfBytes.toString('latin1'),/Vendor bills equal 84.00%/)
 const {extractText}=await import('unpdf')
 const extracted=await extractText(new Uint8Array(pdfBytes),{mergePages:true})
 assert.match(extracted.text.replace(/\s+/g,' '),/Contract allocation unconfirmed/)
 assert.match(pdfBytes.toString('latin1'),/Annual price increases/)
 assert.match(pdfBytes.toString('latin1'),/Service level 1: executed/)
 await h.scheduled(f.due+3600000)
 assert.equal((await h.owner.state()).renewalBriefs.length,1)
 await f.maker.command('renewal.workflow.open',{briefId:b.id,title:'Renegotiate supplier',decision:'renegotiate'},{error:'FORM_REQUIRED'})
 const {erasureRequest,erasureConfirmation}=await import('./erasure-fixture.mjs'),erased='synthetic-locket-erased@example.test'
 await h.owner.command('party.save',{name:'synthetic-locket-erasure-contact',kind:'supplier',contacts:[{name:'Ann',email:erased}]})
 const erasure=await h.owner.command('person.erase.preview',{...erasureRequest(erased),receivedOn:'2026-10-17'})
 await h.owner.command('person.erase',erasureConfirmation(erasure,erased,[]))
 await f.maker.command('renewal.workflow.open',{briefId:b.id,title:'Renegotiate supplier',decision:'renegotiate',formVersionId:f.published.versionId,formAnswers:{security:'Enhanced review',contact:erased}},{error:'ERASED_CONTACT'})
 const commandId=crypto.randomUUID(),payload={briefId:b.id,title:'Renegotiate supplier',decision:'renegotiate',formVersionId:f.published.versionId,formAnswers:{security:'Enhanced review'}}
 const opened=await f.maker.command('renewal.workflow.open',payload,{commandId})
 assert.deepEqual(await f.maker.command('renewal.workflow.open',payload,{commandId}),opened)
 s=await h.owner.state()
 const request=s.agreements.find(a=>a.id===opened.id),route=s.requestForms.find(r=>r.agreement_id===opened.id)
 assert.equal(request.parent_id,f.source.id);assert.equal(request.relation,'renews')
 assert.equal(request.status,'draft');assert.equal(request.owner_id,f.maker.id)
 assert.ok(!(await outside.state()).agreements.some(a=>a.id===opened.id))
 assert.equal(route.reviewer_id,f.counsel.id);assert.equal(route.approval_role,'counsel')
 assert.equal(s.renewals.find(r=>r.agreement_id===f.source.id).decision,'renegotiate')
 const attached=s.artifacts.find(a=>a.agreement_id===opened.id&&JSON.parse(a.provenance).kind==='renewal_brief')
 assert.deepEqual(Buffer.from(await(await f.maker.request(`/api/locket/files/${attached.id}`)).arrayBuffer()),pdfBytes)
 assert.equal(s.notices.length,0)
 await f.maker.command('renewal.workflow.open',payload,{error:'ALREADY_OPEN'})
 const archive=await(await h.owner.request('/api/locket/export')).json()
 assert.equal(archive.records.lk_renewal_briefs[0].request_id,opened.id)
 assert.equal(archive.records.lk_accounting_links[0].vendor_id,'42')
 assert.ok(archive.records.lk_agreement_groups.some(g=>g.agreement_id===opened.id&&g.audience_id===group.id))
 assert.ok(!JSON.stringify(archive).includes('synthetic-locket-1'))
}

async function includesRetainedFindings(t) {
 const {renewalFindingsInstallation,renewalFindingsFixture}=await import('./renewal-brief-fixture.mjs')
 const {PDFDocument,PDFName,PDFArray,PDFDict,PDFString}=await import('pdf-lib')
 const h=await installation(renewalFindingsInstallation());t.after(()=>h.close())
 const f=await renewalFindingsFixture(h)
 const initial=await f.prepare()
 const {finding,credit}=await f.prepareFindings()
 assert.equal(finding.atStakeCents,256000)
 assert.equal(credit.amountCents,80000)
 const open={title:'Review supplier renewal',decision:'renegotiate'}
 await f.maker.command('renewal.workflow.open',{...open,briefId:initial.id},{error:'STALE'})
 const peer=await h.invite('synthetic-locket-other-approver@example.test','approver')
 const limited=await peer.command('renewal.brief.prepare',{agreementId:f.source.id})
 const limitedBrief=JSON.parse((await peer.state()).renewalBriefs.find(b=>b.id===limited.id).content)
 assert.deepEqual(limitedBrief.amendments,[])
 assert.deepEqual(limitedBrief.findings,[])
 const preparePayload={agreementId:f.source.id},prepareId=crypto.randomUUID()
 const result=await f.maker.command('renewal.brief.prepare',preparePayload,{commandId:prepareId})
 assert.notEqual(result.id,initial.id)
 assert.equal((await f.prepare()).id,result.id)
 const record=(await f.maker.state()).renewalBriefs[0]
 assert.equal(record.id,result.id)
 const snapshot=JSON.parse(record.content)
 const invoice=snapshot.findings.find(row=>row.id===finding.id),service=snapshot.findings.find(row=>row.id===credit.claimId)
 assert.equal(snapshot.findings.length,2)
 assert.equal(invoice.amountCents,256000);assert.equal(invoice.status,'proposed');assert.equal(invoice.citation.quote,f.capQuote)
 assert.match(invoice.evidence,/synthetic-locket-increase.*synthetic-locket-baseline/)
 assert.equal(service.amountCents,80000);assert.equal(service.status,'proposed');assert.equal(service.citation.quote,f.creditQuote)
 assert.equal(service.sourceAgreementId,f.privateSource.id)
 assert.match(service.evidence,/Uptime monitor .*2026-09.*SHA-256/)
 assert.ok(JSON.parse(record.sources).some(s=>s.id===f.privateSource.id))
 assert.ok(!snapshot.amendments.some(a=>a.id===f.privateSource.id),'The nested source is included only through the findings')
 const originalPath=`/api/locket/files/${record.artifact_id}`
 const response=await f.maker.request(originalPath)
 assert.equal(response.status,200)
 const bytes=Buffer.from(await response.arrayBuffer()),pdf=bytes.toString('latin1')
 for(const amount of ['$2,560.00 USD','$800.00 USD'])assert.ok(pdf.includes(amount))
 for(const quote of [f.capQuote,f.creditQuote])assert.ok(pdf.replace(/\) Tj T\*\n\(/g,' ').includes(quote))
 assert.match(pdf,/Review status: proposed/)
 const doc=await PDFDocument.load(bytes),targets=[]
 for(const page of doc.getPages()){
  const links=page.node.lookupMaybe(PDFName.of('Annots'),PDFArray)
  for(const link of links?.asArray()??[]){
   const action=doc.context.lookup(link,PDFDict).lookup(PDFName.of('A'),PDFDict)
   targets.push(new URL(action.lookup(PDFName.of('URI'),PDFString).decodeText()).hash)
  }
 }
 assert.deepEqual(targets,[finding.id,credit.claimId].map(id=>`#agreement/${f.source.id}/terms/${id}`))
 const current=(await h.owner.state()).reconciliationFindings.find(row=>row.id===finding.id)
 await h.owner.command('reconciliation.finance.confirm',{findingId:finding.id,findingVersion:current.version,confirmComparable:true,confirmAdjustments:true,note:'Both amounts cover the same annual services and all adjustments were reviewed.'})
 await f.maker.command('renewal.workflow.open',{...open,briefId:record.id},{error:'STALE'})
 const refreshed=await f.prepare()
 assert.notEqual(refreshed.id,record.id)
 assert.equal(JSON.parse((await f.maker.state()).renewalBriefs[0].content).findings[0].status,'finance_confirmed')
 const openPayload={...open,briefId:refreshed.id},openId=crypto.randomUUID()
 const opened=await f.maker.command('renewal.workflow.open',openPayload,{commandId:openId})
 const attached=(await f.maker.state()).artifacts.find(a=>a.agreement_id===opened.id&&JSON.parse(a.provenance).kind==='renewal_brief')
 assert.equal((await f.maker.request(`/api/locket/files/${attached.id}`)).status,200)
 const archive=await (await h.owner.request('/api/locket/export')).json()
 const archived=archive.records.lk_renewal_briefs.find(b=>b.id===record.id)
 assert.equal(archived.content,record.content)
 assert.equal(archived.sources,record.sources)
 assert.deepEqual(Buffer.from(archive.files.find(f=>f.id===record.artifact_id).base64,'base64'),bytes)
 await h.owner.command('access.set',{agreementId:f.privateSource.id,operatorId:f.maker.id,grant:'revoke'})
 await f.maker.command('renewal.brief.prepare',preparePayload,{commandId:prepareId,error:'NOT_FOUND'})
 await f.maker.command('renewal.workflow.open',openPayload,{commandId:openId,error:'NOT_FOUND'})
 const state=await f.maker.state()
 assert.ok(state.agreements.some(a=>a.id===f.source.id))
 assert.ok(!state.renewalBriefs.some(b=>[record.id,refreshed.id].includes(b.id)))
 assert.ok(!state.artifacts.some(a=>[record.artifact_id,attached.id].includes(a.id)))
 for(const path of [originalPath,`/api/locket/files/${refreshed.artifactId}`,`/api/locket/files/${attached.id}`])assert.equal((await f.maker.request(path)).status,404)
 assert.equal((await h.owner.request(originalPath)).status,200)
 await h.owner.command('renewal.brief.configure',{agreementId:f.source.id,version:(await f.current()).version,leadDays:31,decisionMakerId:f.maker.id})
 const scoped=await f.prepare(),scopedContent=(await f.maker.state()).renewalBriefs.find(b=>b.id===scoped.id).content
 assert.deepEqual(JSON.parse(scopedContent).findings,[])
 assert.ok(!scopedContent.includes(f.creditQuote))
 assert.ok(!scopedContent.includes('Supplier commitment breached'))
 await f.maker.command('renewal.workflow.open',{...open,briefId:scoped.id},{error:'ALREADY_OPEN'})
 assert.equal((await h.owner.state()).agreements.filter(a=>a.parent_id===f.source.id&&a.relation==='renews').length,1)
}

async function refusesStaleInaccessibleAnd(t) {
 const {accountingBindings,accountingFake,renewalBriefFixture}=await import('./renewal-brief-fixture.mjs')
 let mode='refused';const calls=[],h=await installation({bindings:{...accountingBindings,TEST_NOW:String(Date.parse('2026-10-17T14:00:00Z'))},outboundResponse:accountingFake(calls,()=>mode)})
 t.after(()=>h.close())
 const f=await renewalBriefFixture(h,{restricted:true}),viewer=await h.invite('synthetic-locket-viewer@example.test','viewer')
 await viewer.command('renewal.brief.configure',{agreementId:f.source.id},{error:'FORBIDDEN'})
 await f.maker.command('accounting.link',{agreementId:f.source.id},{error:'FORBIDDEN'})
 await h.setTime(f.due);await h.scheduled(f.due)
 assert.equal((await h.owner.state()).renewalBriefs.length,0)
 assert.match((await h.owner.state()).renewalBriefSettings[0].last_error,/not prepared/)
 await h.owner.command('renewal.brief.prepare',{agreementId:f.source.id},{error:'ACCOUNTING_UNAVAILABLE'})
 const failed=(await h.owner.state()).connections.find(c=>c.id==='quickbooks');assert.equal(failed.status,'failing');assert.equal(failed.last_sync_at,null);assert.equal(failed.alert_status,'accepted');assert.ok(failed.agreementIds.includes(f.source.id))
 mode='currency';await h.owner.command('renewal.brief.prepare',{agreementId:f.source.id},{error:'ACCOUNTING_DATA'})
 assert.equal((await h.owner.state()).renewalBriefs.length,0)
 mode='ok';await h.scheduled(f.due)
 let s=await h.owner.state();const b=s.renewalBriefs[0]
 const recovered=s.connections.find(c=>c.id==='quickbooks');assert.equal(recovered.status,'healthy');assert.ok(recovered.last_sync_at);assert.equal(recovered.last_success_at,null);assert.equal(h.mails.filter(m=>m.subject==='A Locket connection needs attention').length,1)
 assert.equal((await viewer.state()).renewalBriefs.length,0)
 assert.equal((await viewer.request(`/api/locket/files/${b.artifact_id}`)).status,404)
 await viewer.command('renewal.workflow.open',{briefId:b.id},{error:'FORBIDDEN'})
 await h.owner.command('accounting.link',{agreementId:f.source.id,version:(await f.current()).version,vendorId:'42',consent:true})
 await f.maker.command('renewal.workflow.open',{briefId:b.id,decision:'renew',title:'stale'},{error:'STALE'})
 await h.owner.command('access.set',{agreementId:f.source.id,operatorId:f.maker.id,grant:'revoke'})
 await h.scheduled(f.due+3600000)
 assert.equal((await f.maker.state()).renewalBriefs.length,0)
 assert.equal((await f.maker.request(`/api/locket/files/${b.artifact_id}`)).status,404)
 s=await h.owner.state();assert.equal(s.agreements.filter(a=>a.relation==='renews').length,0)
 for(const [value,percent] of [['0',null],['99999.99','84.00']]) {
  const isolated=await installation({bindings:{...accountingBindings,TEST_NOW:String(Date.parse('2026-10-17T14:00:00Z'))},outboundResponse:accountingFake([])})
  try {
   const caseFixture=await renewalBriefFixture(isolated,{value})
   await isolated.setTime(caseFixture.due)
   const result=await isolated.owner.command('renewal.brief.prepare',{agreementId:caseFixture.source.id})
   const comparison=JSON.parse((await isolated.owner.state()).renewalBriefs.find(b=>b.id===result.id).content).accountingComparison
   if(percent===null) assert.equal(comparison,null)
   else {assert.equal(comparison.percent,percent);assert.equal(comparison.contractValueCents,9999999)}
  }finally{await isolated.close()}
 }

}

test("RENEW-005 prepares cited renewal briefs with scoped current accounting evidence", t => exerciseScenarios(t, [
  ['RENEW-005 includes retained invoice findings and service credits in the brief and PDF under current source access', includesRetainedFindings],
  ['RENEW-005 prepares one cited accounting brief at lead time and opens the current intake-routed renewal with exact PDF custody', preparesOneCitedAccounting],
  ['RENEW-005 refuses stale, inaccessible and unauthorized workflows; failed accounting never saves a zero-spend brief', refusesStaleInaccessibleAnd],
]))


async function nativeSupplierResponseResolution(t) {
 const h=await installation({bindings:servicePerformanceBindings});t.after(()=>h.close())
 const f=await servicePerformanceFixture(h,{confirm:false})
 assert.equal((await f.current()).status,'executed')
 let sent=0
 for(const metric of ['response','resolution','delivery']){
  const confirmed=await f.counsel.command('service-performance.confirm',{...await f.confirmPayload(),metric,thresholdMinutes:metric==='delivery'?0:60})
  const result=await f.read({termId:confirmed.id}),claim=await f.claim(result.claimId),content=JSON.parse(claim.content)
  assert.equal(result.status,'breached');assert.equal(result.amountCents,150000)
  assert.equal(content.comparison.breachedCount,1);assert.equal(content.comparison.unknownCount,1)
  assert.equal(content.formula.selectedTier.creditBps,2000);assert.equal(content.formula.eligibleFeeCents,1000000);assert.equal(content.formula.capCents,150000)
  assert.equal(content.citation.quote,f.quote);assert.equal(content.metric,metric)
  const download=await h.owner.request(`/api/locket/files/${content.report.artifactId}`)
  assert.deepEqual(Buffer.from(await download.arrayBuffer()),Buffer.from(f.reportFile.base64,'base64'))
  await f.save(claim.id)
  await h.owner.command('service-level.email',await f.sendPayload(claim.id),{error:'APPROVAL'})
  await f.approve(claim.id)
  const payload=await f.sendPayload(claim.id),commandId=crypto.randomUUID()
  await h.owner.command('service-level.email',payload,{commandId});await h.owner.command('service-level.email',payload,{commandId})
  await h.owner.command('service-level.email',payload,{error:'ALREADY_SENT'})
  const state=await h.owner.state(),dispatch=state.serviceLevels.performanceDispatches.find(d=>d.claim_id===claim.id)
  assert.equal(dispatch.status,'accepted');assert.ok(dispatch.provider_message_id)
  const mail=h.mails.filter(isCreditMail);assert.equal(mail.length,++sent);assert.equal(mail.at(-1).text,(await f.claim(claim.id)).message_text)
 }
 const archive=await(await h.owner.request('/api/locket/export')).json()
 assert.equal(archive.records.lk_service_performance_claims.length,3);assert.equal(archive.records.lk_service_performance_reports.length,3)
 assert.equal(archive.records.lk_service_performance_breaches.length,3)
}

async function supplierReportsRefuseBusiness(t) {
 const h=await installation({bindings:servicePerformanceBindings});t.after(()=>h.close())
 const f=await servicePerformanceFixture(h)
 await f.counsel.command('service-performance.confirm',{...await f.confirmPayload(),clock:'business'},{error:'SLA_CLOCK'})
 await f.counsel.command('service-performance.report',await f.reportPayload(),{error:'FORBIDDEN'})
 const invalid=serviceReportFile([{record_id:'synthetic-locket-bad',created_at:'2026-09-10T00:00:00+00:00'}])
 await h.owner.command('service-performance.report',{...await f.reportPayload(),file:invalid},{error:'REPORT_DATA'})
 const unknown=await f.read({file:serviceReportFile([f.records[1]])})
 assert.equal(unknown.status,'unavailable');assert.equal((await h.owner.state()).serviceLevels.performanceClaims.length,0)
 const report=(await h.owner.state()).serviceLevels.performanceReports.find(r=>r.id===unknown.id)
 assert.equal(JSON.parse(report.metrics).unknownCount,1)
 const result=await f.read();await f.save(result.claimId);await f.approve(result.claimId)
 await f.counsel.command('service-performance.confirm',await f.confirmPayload())
 await h.owner.command('service-level.email',await f.sendPayload(result.claimId),{error:'STALE'})
 assert.equal(h.mails.filter(isCreditMail).length,0)
}

async function exactScopedLinenMCP(t) {
 const ticket=linenTicket(),responseAt='2026-09-01T12:00:00.000Z'
 ticket.response_at=responseAt;ticket.sla.firstResponse.metAt=responseAt
 let selected=ticket
 const bindings={...servicePerformanceBindings,LINEN_ORIGIN:'https://synthetic-locket-linen.example.test',LINEN_MCP_TOKEN:'synthetic-locket-1'}
 const h=await installation({bindings,outboundResponse:request=>linenMcpFixture({tickets:[selected]}).handle(request)});t.after(()=>h.close())
 const f=await servicePerformanceFixture(h),term=(await h.owner.state()).serviceLevels.performanceTerms[0]
 const payload={agreementId:f.source.id,termId:term.id,month:'2026-09',queueIds:[ticket.group.id],recordIds:[ticket.id],windowNote:'Exact owner-selected September ticket; provider closure is not contractual resolution.',consent:true}
 await f.counsel.command('service-performance.tickets',payload,{error:'FORBIDDEN'})
 const response=await h.owner.command('service-performance.tickets',payload)
 assert.equal(response.status,'breached');assert.equal(response.amountCents,150000)
 const synced=(await h.owner.state()).connections.find(c=>c.id==='linen');assert.equal(synced.status,'healthy');assert.ok(synced.last_sync_at)
 const report=(await h.owner.state()).serviceLevels.performanceReports.find(r=>r.id===response.id),original=JSON.parse(await(await h.owner.request(`/api/locket/files/${report.artifact_id}`)).text())
 assert.equal(original.provider,'linen');assert.equal(JSON.parse(original.responses[0].body).result.structuredContent.response_at,responseAt)
 selected={...ticket,sla:{...ticket.sla,policy:{...ticket.sla.policy,hours:'business'}}}
 const business=await h.owner.command('service-performance.tickets',payload)
 assert.equal(business.status,'unavailable')
 selected=ticket
 const resolutionTerm=await f.counsel.command('service-performance.confirm',{...await f.confirmPayload(),metric:'resolution'})
 const resolution=await h.owner.command('service-performance.tickets',{...payload,termId:resolutionTerm.id})
 assert.equal(resolution.status,'unavailable')
 const deliveryTerm=await f.counsel.command('service-performance.confirm',{...await f.confirmPayload(),metric:'delivery',thresholdMinutes:0})
 await h.owner.command('service-performance.tickets',{...payload,termId:deliveryTerm.id},{error:'REPORT_UNAVAILABLE'})
 await h.owner.command('service-performance.tickets',{...payload,queueIds:['synthetic-locket-unselected']},{error:'LINEN_SCOPE'})
 const failed=(await h.owner.state()).connections.find(c=>c.id==='linen');assert.equal(failed.status,'failing');assert.ok(failed.last_sync_at);assert.equal(failed.alert_status,'accepted')
 await h.owner.command('service-performance.tickets',payload);assert.equal((await h.owner.state()).connections.find(c=>c.id==='linen').status,'healthy')
 assert.equal((await h.owner.state()).serviceLevels.performanceClaims.length,1)
}

test("AGENT-002 supplier performance claims from native reports and scoped Linen evidence", t => exerciseScenarios(t, [
  ['AGENT-002 native supplier response, resolution and delivery reports retain exact evidence and send one capped owner-approved credit per metric', nativeSupplierResponseResolution],
  ['AGENT-002 supplier reports refuse business clocks, unauthorized uploads and malformed timestamps; missing completion and stale formulas never authorize contact', supplierReportsRefuseBusiness],
  ['AGENT-002 exact scoped Linen MCP evidence supports observed response time while business clocks, closure-derived resolution and delivery remain unknown', exactScopedLinenMCP],
]))

async function confirmedPaymentObligationBecomes(t) {
 const {pantryBindings,pantryFake,scheduleFixture}=await import('./accounting-schedule-fixture.mjs')
 const calls=[];let mode='draft'
 const h=await installation({bindings:pantryBindings,outboundResponse:pantryFake(calls,()=>mode)});t.after(()=>h.close())
 await h.setTime(Date.parse('2026-10-27T12:00:00Z'))
 const f=await scheduleFixture(h,{restricted:true});await f.confirm()
 const proposal=await f.prepare(),row=await f.row(proposal.id)
 assert.equal(row.status,'draft');assert.equal(calls.length,0)
 assert.equal((await h.owner.state()).connections.find(c=>c.id==='pantry').status,'unverified')
 const payload=JSON.parse(row.payload)
 assert.equal(payload.post,false);assert.equal(payload.lines[0].amount,'1250.50');assert.equal(payload.dueDate,'2026-11-01')
 const command={scheduleId:row.id,payload:row.payload,consent:true}
 const commandId=crypto.randomUUID()
 await h.owner.command('accounting.schedule.send',command,{commandId})
 await h.owner.command('accounting.schedule.send',command,{commandId})
 assert.equal(calls.length,1);assert.equal(calls[0].key,row.id);assert.deepEqual(calls[0].body,payload)
 assert.equal(calls[0].url,pantryBindings.PANTRY_ORIGIN+'/api/pantry/integration/v1/bills')
 assert.equal(calls[0].authorization,'Bearer synthetic-locket-3');assert.equal((await f.row(row.id)).status,'pending')
 const connection=(await h.owner.state()).connections.find(c=>c.id==='pantry');assert.equal(connection.status,'healthy');assert.equal(connection.last_success_at,null);assert.ok(connection.agreementIds.includes(f.source.id))
 await h.owner.command('accounting.schedule.check',{scheduleId:row.id})
 assert.equal((await f.row(row.id)).status,'pending')
 mode='posted';await h.owner.command('accounting.schedule.check',{scheduleId:row.id})
 assert.equal((await f.row(row.id)).status,'accepted')
 mode='changed';await h.owner.command('accounting.schedule.check',{scheduleId:row.id},{error:'PANTRY_DATA'})
 assert.equal((await f.row(row.id)).status,'accepted')
 const outsider=await h.invite('synthetic-locket-outsider@example.test','requester')
 assert.equal((await outsider.state()).accountingSchedules.length,0)
 await outsider.command('accounting.schedule.check',{scheduleId:row.id},{error:'FORBIDDEN'})
 const archive=await(await h.owner.request('/api/locket/export')).json();assert.equal(archive.records.lk_accounting_schedules[0].id,row.id)
 const retained=archive.records.lk_accounting_schedules[0],actor=(await h.owner.state()).actor
 assert.equal(retained.payload,row.payload);assert.equal(retained.citation,row.citation)
 assert.equal(retained.prepared_by,actor.id);assert.equal(retained.prepared_at,Date.parse('2026-10-27T12:00:00Z'));assert.equal(retained.sent_at,retained.prepared_at)
 const {createHash}=await import('node:crypto')
 const outcomes=archive.records.lk_audit.filter(a=>a.action==='accounting.schedule.outcome'&&a.agreement_id===f.source.id)
 assert.equal(outcomes.length,1)
 assert.deepEqual(JSON.parse(outcomes[0].summary),{scheduleId:row.id,payloadDigest:createHash('sha256').update(row.payload).digest('hex'),outcome:'pending'})
 assert.equal(outcomes[0].actor_id,actor.id);assert.equal(outcomes[0].actor_role,'owner');assert.equal(outcomes[0].at,retained.sent_at)
 const decisions=archive.records.lk_audit.filter(a=>a.agreement_id===f.source.id&&['accounting.schedule.prepare','accounting.schedule.send','accounting.schedule.check'].includes(a.action))
 assert.deepEqual(decisions.map(a=>a.action).sort(),['accounting.schedule.check','accounting.schedule.check','accounting.schedule.prepare','accounting.schedule.send'])
 assert.ok(decisions.every(a=>a.actor_id===actor.id&&a.actor_role==='owner'&&Number.isSafeInteger(a.at)))
 assert.ok(!JSON.stringify(archive).includes(pantryBindings.PANTRY_TOKEN))
}

async function refusesUnconfirmedStaleAnd(t) {
 const {pantryBindings,pantryFake,scheduleFixture}=await import('./accounting-schedule-fixture.mjs')
 const calls=[];let mode='unknown'
 const h=await installation({bindings:pantryBindings,outboundResponse:pantryFake(calls,()=>mode)});t.after(()=>h.close())
 const f=await scheduleFixture(h)
 await h.owner.command('accounting.schedule.prepare',{agreementId:f.source.id,version:(await f.current()).version,obligationId:f.obligation.id},{error:'OBLIGATION'})
 await f.confirm()
 const proposal=await f.prepare(),row=await f.row(proposal.id),send={scheduleId:row.id,payload:row.payload,consent:true}
 await h.owner.command('accounting.schedule.send',{...send,consent:false},{error:'CONSENT'})
 await h.owner.command('accounting.schedule.send',{...send,payload:'{}'},{error:'CONSENT'})
 assert.equal(calls.length,0)
 await h.owner.command('accounting.schedule.send',send)
 assert.equal((await f.row(row.id)).status,'uncertain');assert.equal(calls.length,1)
 await h.owner.command('accounting.schedule.send',send,{error:'STATUS'})
 assert.equal(calls.length,1)
 const other=await scheduleFixture(h);await other.confirm()
 const stale=await other.prepare(),before=await other.row(stale.id)
 await h.owner.command('term.propose',{agreementId:other.source.id,key:'payment_terms',value:'Review changed payment terms',citation:{quote:other.quote}})
 await h.owner.command('accounting.schedule.send',{scheduleId:stale.id,payload:before.payload,consent:true},{error:'STALE'})
 assert.equal(calls.length,1)
 await (await import('./accounting-schedule-fixture.mjs')).accountingDestinationChanges()
 await accountingCompletionRevocation()
}

test("LINK-001 confirmed payments and exact, scoped Pantry draft handoff", t => exerciseScenarios(t, [
  ['LINK-001 confirmed payment obligation becomes one exact pending Pantry draft until accepted there', confirmedPaymentObligationBecomes],
  ['LINK-001 refuses unconfirmed, stale and unconsented schedules and never retries an unknown outbound outcome', refusesUnconfirmedStaleAnd],
]))

async function accountingCompletionRevocation(){
 const {pantryBindings,pantryFake,scheduleFixture}=await import('./accounting-schedule-fixture.mjs')
 for(const changed of ['session','role','source','field-policy','erasure']){
  const calls=[],entered=Promise.withResolvers(),release=Promise.withResolvers(),fake=pantryFake(calls)
  const h=await installation({bindings:pantryBindings,outboundResponse:async request=>{
   const response=await fake(request);entered.resolve();await release.promise;return response
  }})
  let pending
  try{
   await h.setTime(Date.parse('2026-10-27T12:00:00Z'))
   const email='synthetic-locket-flight@example.test'
   if(changed==='erasure')await h.owner.command('party.save',{name:'Synthetic flight organization',kind:'supplier',contacts:[{name:'Synthetic flight contact',email}]})
   const f=await scheduleFixture(h,changed==='erasure'?{quoteSuffix:email,description:'Implementation payment for '+email}:{});await f.confirm()
   const proposed=await f.prepare(),row=await f.row(proposed.id),firstOwner=h.owner
   let observer=firstOwner
   if(changed==='role'){
    const stepUp=async client=>{
     assert.equal((await client.request('/auth/step-up',{method:'POST',body:{action:'owner:transfer'}})).status,202)
     const link=new URL(h.mails.at(-1).text.match(/https?:\/\/[^\s]+/)[0])
     assert.equal((await client.request('/auth/confirm',{method:'POST',body:{token:link.searchParams.get('token')}})).status,303)
    }
    observer=await h.invite('synthetic-locket-accounting-owner@example.test','viewer')
    await stepUp(firstOwner)
    const promoted=await firstOwner.request('/auth/operator/role',{method:'POST',body:{operatorId:observer.id,role:'owner'}})
    assert.equal(promoted.status,200,await promoted.text())
    observer=await h.signIn('synthetic-locket-accounting-owner@example.test');await stepUp(observer)
   }
   const commandId=crypto.randomUUID(),payload={scheduleId:row.id,payload:row.payload,consent:true}
   pending=firstOwner.command('accounting.schedule.send',payload,{commandId})
   let timer
   try{await Promise.race([entered.promise,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('Pantry dispatch did not arrive')),10000)})])}finally{clearTimeout(timer)}
   let before=await(await observer.request('/api/locket/export')).json()
   assert.ok(Array.isArray(before.records.lk_connection_health))
   assert.equal(before.records.lk_accounting_schedules[0].status,'uncertain')
   assert.equal(before.records.lk_accounting_schedules[0].remote_id,null)
   assert.deepEqual(before.records.lk_connection_health.filter(r=>r.id==='pantry'),[])
   if(changed==='session'){
    assert.equal((await firstOwner.request('/auth/signout',{method:'POST',body:{}})).status,204)
    observer=await h.signIn('owner@example.test')
   }else if(changed==='role'){
    const result=await observer.request('/auth/operator/role',{method:'POST',body:{operatorId:(await firstOwner.state()).actor.id,role:'member'}})
    assert.equal(result.status,200,await result.text())
   }else if(changed==='source'){
    await observer.command('term.propose',{agreementId:f.source.id,key:'payment_terms',value:'Changed payment terms',citation:{quote:f.quote}})
   }else if(changed==='erasure'){
    const {erasureRequest,erasureConfirmation}=await import('./erasure-fixture.mjs')
    const preview=await observer.command('person.erase.preview',erasureRequest(email))
    await observer.command('person.erase',erasureConfirmation(preview,email,[]))
    const minimized=await(await observer.request('/api/locket/export')).json()
    assert.notEqual(minimized.records.lk_accounting_schedules[0].payload,before.records.lk_accounting_schedules[0].payload)
    assert.equal(minimized.records.lk_accounting_schedules[0].status,'uncertain')
    before=minimized
   }else await observer.command('repository.access',{version:0,enabled:false,grants:[],hiddenFields:[{role:'viewer',fields:['value']}]})
   release.resolve();await pending
   const after=await(await observer.request('/api/locket/export')).json()
   assert.deepEqual(after.records.lk_accounting_schedules,before.records.lk_accounting_schedules,changed+': stale authority cannot commit pending outcome or provider identity')
   assert.deepEqual(after.records.lk_connection_health.filter(r=>r.id==='pantry'),[],changed+': stale authority cannot record Pantry provider health')
   assert.deepEqual(after.records.lk_audit.filter(a=>a.command_id===commandId),before.records.lk_audit.filter(a=>a.command_id===commandId),changed+': no completion audit')
   await observer.command('accounting.schedule.send',payload,{error:'STATUS'})
   assert.equal(calls.length,1,changed+': uncertainty cannot revive a send')
  }finally{release.resolve();if(pending)await pending.catch(()=>{});await h.close()}
 }
}

async function eightQuickBooksBillsBecome(t) {
 const {accountingBindings,accountingFake}=await import('./renewal-brief-fixture.mjs')
 const {scheduleFixture}=await import('./accounting-schedule-fixture.mjs')
 const h=await installation({bindings:accountingBindings,outboundResponse:accountingFake([])});t.after(()=>h.close())
 const f=await scheduleFixture(h)
 const read=async fixture=>{
  await h.owner.command('accounting.link',{agreementId:fixture.source.id,version:(await fixture.current()).version,vendorId:'42',consent:true})
  const snapshot=await h.owner.command('accounting.read',{agreementId:fixture.source.id,version:(await fixture.current()).version,since:'2026-01-01',through:'2026-10-26'})
  const retained=(await h.owner.state()).accountingReads.find(r=>r.id===snapshot.id)
  return {snapshot,spend:JSON.parse(retained.content)}
 }
 const {snapshot,spend}=await read(f)
 assert.equal(spend.bills.length,8);assert.equal(spend.totalCents,8400000)
 assert.equal((await h.owner.state()).accountingAllocations.length,0)
 const payload={agreementId:f.source.id,version:(await f.current()).version,readId:snapshot.id,allocations:spend.bills.map(b=>({billId:b.id,amount:(b.totalCents/100).toFixed(2)})),confirmAllocation:true}
 await h.owner.command('accounting.allocate',{...payload,confirmAllocation:false},{error:'CONSENT'})
 await h.owner.command('accounting.allocate',{...payload,allocations:[{billId:'missing',amount:'1'}]},{error:'ALLOCATION'})
 await h.owner.command('accounting.allocate',payload)
 const allocations=(await h.owner.state()).accountingAllocations.filter(r=>r.active)
 assert.equal(allocations.reduce((n,r)=>n+r.amount_cents,0),8400000)
 assert.equal(allocations[0].agreement_version,(await f.current()).version)
 const other=await scheduleFixture(h),second=await read(other)
 await h.owner.command('accounting.allocate',{agreementId:other.source.id,version:(await other.current()).version,readId:second.snapshot.id,allocations:[{billId:'1',amount:'0.01'}],confirmAllocation:true},{error:'STALE'})
 assert.equal((await h.owner.state()).accountingAllocations.filter(r=>r.agreement_id===other.source.id).length,0)
 const archive=await(await h.owner.request('/api/locket/export')).json()
 assert.equal(archive.records.lk_accounting_allocations.length,8)
 assert.equal(JSON.parse(archive.records.lk_accounting_reads[0].content).bills.length,8)
}

async function providerReadsRetainExact(t) {
 const {accountingReadFake,netsuiteBindings}=await import('./accounting-read-fixture.mjs')
 const {pantryBindings,scheduleFixture}=await import('./accounting-schedule-fixture.mjs')
 await accountingAmbiguousComparison()
 const {accountingBindings}=await import('./renewal-brief-fixture.mjs')
 for(const provider of ['quickbooks','pantry','netsuite'])for(const customer of [false,true]){
  const calls=[],h=await installation({bindings:{...accountingBindings,...pantryBindings,...netsuiteBindings},outboundResponse:accountingReadFake(provider,customer,calls)})
  try{
   const f=await scheduleFixture(h,{type:customer?'customer':'supplier',recurrence:'monthly',restricted:true})
   await f.confirm()
   await h.owner.command('accounting.link',{agreementId:f.source.id,version:(await f.current()).version,provider,...(customer?{customerId:'42'}:{vendorId:'42'}),consent:true})
   const schedule=await f.prepare({occurrences:2})
   assert.equal(schedule.ids.length,2)
   const read=await h.owner.command('accounting.read',{agreementId:f.source.id,version:(await f.current()).version,since:'2026-11-01',through:'2026-12-31'})
   const snapshot=JSON.parse((await h.owner.state()).accountingReads.find(r=>r.id===read.id).content),documents=snapshot[customer?'invoices':'bills']
   assert.equal(snapshot.totalCents,325050);assert.equal(snapshot.paymentTotalCents,50000)
   assert.equal(snapshot.direction,customer?'revenue':'spend')
   assert.deepEqual(documents.map(d=>[d.id,d.totalCents,d.dueDate]),[[customer?'invoice:synthetic-locket-10':'synthetic-locket-10',125050,'2026-11-01'],[customer?'invoice:synthetic-locket-11':'synthetic-locket-11',200000,'2026-12-01']])
   assert.equal(snapshot[customer?'bills':'invoices'].length,0)
   assert.equal(snapshot.payments[0].totalCents,50000)
   if(provider==='pantry'){assert.equal(snapshot.payments.length,2);assert.equal(snapshot.payments[1].reversed,true);assert.equal(calls.length,3);assert.ok(!JSON.stringify(snapshot).includes('synthetic-locket-16'))}
   if(provider==='netsuite'){assert.equal(calls[0].method,'POST');assert.equal(calls[0].prefer,'transient');assert.ok(calls[0].body.q.includes('t.entity=42'));assert.ok(calls[0].url.startsWith('https://1234567-sb1.suitetalk.api.netsuite.com/'))}
   await h.owner.command('accounting.allocate',{agreementId:f.source.id,version:(await f.current()).version,readId:read.id,allocations:[{billId:documents[0].id,amount:'1250.50'},{billId:documents[1].id,amount:'1000.00'}],confirmAllocation:true})
   const comparisonCommandId=crypto.randomUUID(),comparisonPayload={agreementId:f.source.id,version:(await f.current()).version,readId:read.id}
   const comparison=await h.owner.command('accounting.compare',comparisonPayload,{commandId:comparisonCommandId})
   assert.equal(comparison.allocatedCents,225050);assert.equal(comparison.percent,'2.25');assert.equal(comparison.allocation,'confirmed')
   assert.equal(comparison.paymentTotalCents,50000);assert.equal(comparison.paymentsAllocation,'unconfirmed');assert.equal(comparison.counterpartyTotalCents,325050)
   assert.deepEqual(comparison.schedule.map(s=>[s.dueDate,s.plannedCents,s.billedCents,s.differenceCents]),[['2026-11-01',125050,125050,0],['2026-12-01',125050,100000,-25050]])
   assert.equal(comparison.unmatchedAllocatedCents,0)
   const outsider=await h.invite('synthetic-locket-18@example.test','requester'),count=calls.length
   await outsider.command('accounting.read',{agreementId:f.source.id},{error:'FORBIDDEN'})
   await outsider.command('accounting.compare',{agreementId:f.source.id,readId:read.id},{error:'FORBIDDEN'})
   await outsider.command('accounting.allocate',{agreementId:f.source.id,readId:read.id},{error:'FORBIDDEN'})
   assert.equal(calls.length,count);assert.equal((await outsider.state()).accountingReads.length,0)
   const other=await scheduleFixture(h,{type:customer?'customer':'supplier'})
   await h.owner.command('accounting.link',{agreementId:other.source.id,version:(await other.current()).version,provider,...(customer?{customerId:'42'}:{vendorId:'42'}),consent:true})
   const another=await h.owner.command('accounting.read',{agreementId:other.source.id,version:(await other.current()).version,since:'2026-11-01',through:'2026-12-31'})
   await h.owner.command('accounting.allocate',{agreementId:other.source.id,version:(await other.current()).version,readId:another.id,allocations:[{billId:documents[0].id,amount:'0.01'}],confirmAllocation:true},{error:'STALE'})
   assert.equal((await h.owner.state()).accountingAllocations.filter(a=>a.active).length,2)
   const archive=await(await h.owner.request('/api/locket/export')).json()
   assert.equal(archive.records.lk_accounting_reads.length,2);assert.equal(archive.records.lk_accounting_schedules.length,2)
   assert.ok(!JSON.stringify(archive).includes('synthetic-locket-9'))
   await h.owner.command('accounting.link',{agreementId:f.source.id,version:(await f.current()).version,provider,...(customer?{customerId:'42'}:{vendorId:'42'}),consent:true})
   await h.owner.command('accounting.compare',comparisonPayload,{commandId:comparisonCommandId,error:'STALE'})
  }finally{await h.close()}
 }
}

async function accountingAmbiguousComparison(){
 const {accountingReadFake}=await import('./accounting-read-fixture.mjs')
 const {pantryBindings,scheduleFixture}=await import('./accounting-schedule-fixture.mjs')
 const h=await installation({bindings:pantryBindings,outboundResponse:accountingReadFake('pantry',false,[])})
 try{
  const f=await scheduleFixture(h);await f.confirm();await f.prepare()
  const second=await h.owner.command('obligation.add',{agreementId:f.source.id,description:'Separate same-day implementation payment',ownerId:(await h.owner.state()).actor.id,dueDate:'2026-11-01',recurrence:'none',evidence:'note',citation:{quote:f.quote}})
  await h.owner.command('obligation.update',{agreementId:f.source.id,obligationId:second.id,action:'confirm'})
  await f.prepare({obligationId:second.id,amount:'500.00'})
  await h.owner.command('accounting.link',{agreementId:f.source.id,version:(await f.current()).version,provider:'pantry',vendorId:'42',consent:true})
  const read=await h.owner.command('accounting.read',{agreementId:f.source.id,version:(await f.current()).version,since:'2026-11-01',through:'2026-12-31'})
  await h.owner.command('accounting.allocate',{agreementId:f.source.id,version:(await f.current()).version,readId:read.id,allocations:[{billId:'synthetic-locket-10',amount:'1250.50'},{billId:'synthetic-locket-11',amount:'1000.00'}],confirmAllocation:true})
  const result=await h.owner.command('accounting.compare',{agreementId:f.source.id,version:(await f.current()).version,readId:read.id})
  assert.equal(result.unmatchedAllocatedCents,100000,'Allocated December bill has no proposed due date')
  assert.equal(result.allocatedCents,225050)
  assert.deepEqual(result.schedule.map(r=>[r.dueDate,r.plannedCents,r.billedCents,r.differenceCents,r.comparison]).sort((a,b)=>a[1]-b[1]),[
   ['2026-11-01',50000,null,null,'ambiguous_due_date'],['2026-11-01',125050,null,null,'ambiguous_due_date'],
  ],'Two obligations on one date never infer which obligation a bill settles')
  assert.equal(result.paymentsAllocation,'unconfirmed')
 }finally{await h.close()}
}

async function incompleteProviderEvidencePreserves(t) {
 await accountingErasureAndHold()
 const {accountingReadFake,netsuiteBindings}=await import('./accounting-read-fixture.mjs')
 const {pantryBindings,pantryFake,scheduleFixture}=await import('./accounting-schedule-fixture.mjs')
 for(const provider of ['pantry','netsuite']){
  const calls=[];let mode='ok'
  const h=await installation({bindings:{...pantryBindings,...netsuiteBindings},outboundResponse:accountingReadFake(provider,false,calls,()=>mode)})
  try{
   const f=await scheduleFixture(h)
   await h.owner.command('accounting.link',{agreementId:f.source.id,version:(await f.current()).version,provider,vendorId:'42',consent:true})
   const payload={agreementId:f.source.id,version:(await f.current()).version,since:'2026-11-01',through:'2026-12-31'}
   await h.owner.command('accounting.read',payload)
   const retained=structuredClone((await h.owner.state()).accountingReads)
   assert.equal(retained.length,1)
   const healthy=(await h.owner.state()).connections.find(c=>c.id===provider),mailCount=h.mails.length
   assert.equal(healthy.status,'healthy',provider+' successful read is visible')
   assert.ok(Number.isSafeInteger(healthy.last_sync_at));assert.equal(healthy.provider_account,null)
   assert.deepEqual(healthy.agreementIds,[f.source.id])
   for(const broken of ['failure','counterparty','incomplete',...(provider==='netsuite'?['currency']:[])]){
    mode=broken
    await h.owner.command('accounting.read',payload,{error:broken==='failure'?'ACCOUNTING_UNAVAILABLE':'ACCOUNTING_DATA'})
    assert.deepEqual((await h.owner.state()).accountingReads,retained,'Failed read preserves every retained snapshot byte')
    const failed=(await h.owner.state()).connections.find(c=>c.id===provider)
    assert.equal(failed.status,'failing',provider+' failure is visible')
    assert.equal(failed.reason,broken==='failure'?'accounting_read_failed':'invalid_provider_receipt')
    assert.equal(failed.last_sync_at,healthy.last_sync_at);assert.equal(failed.alert_status,'accepted')
    assert.deepEqual(failed.agreementIds,[f.source.id])
    assert.equal(h.mails.length,mailCount+1,'Repeated failed reads claim one owner alert')
   }
   const alert=h.mails.at(-1);assert.deepEqual(alert.to,['owner@example.test'])
   assert.ok(!alert.text.includes(f.quote));assert.ok(!alert.text.includes(f.source.id))
   mode='ok';await h.owner.command('accounting.read',payload)
   const recovered=(await h.owner.state()).connections.find(c=>c.id===provider)
   assert.equal(recovered.status,'healthy');assert.equal(recovered.incident_id,null);assert.equal(recovered.alert_status,null)
   assert.deepEqual((await h.owner.state()).accountingReads.filter(r=>r.id===retained[0].id),retained)
  }finally{await h.close()}
 }
 for(const [recurrence,dueDate,expected] of [
  ['quarterly','2027-01-31',['2027-01-31','2027-04-30','2027-07-31']],
  ['annually','2028-02-29',['2028-02-29','2029-02-28','2030-02-28']],
 ]){
  const calls=[],h=await installation({bindings:pantryBindings,outboundResponse:pantryFake(calls)})
  try{
   const f=await scheduleFixture(h,{recurrence,dueDate});await f.confirm()
   const proposed=await f.prepare({occurrences:3,billDate:'2027-01-01'})
   const rows=(await h.owner.state()).accountingSchedules.filter(r=>proposed.ids.includes(r.id)).sort((a,b)=>a.due_date.localeCompare(b.due_date))
   assert.deepEqual(rows.map(r=>r.due_date),expected,recurrence)
   assert.equal(calls.length,0)
  }finally{await h.close()}
 }
 for(const customer of [false,true]){
  const calls=[];let mode='draft'
  const h=await installation({bindings:pantryBindings,outboundResponse:pantryFake(calls,()=>mode)})
  try{
   const f=await scheduleFixture(h,{type:customer?'customer':'supplier',recurrence:'monthly',dueDate:'2027-01-31'})
   await f.confirm()
   if(customer)await h.owner.command('accounting.schedule.prepare',{agreementId:f.source.id,version:(await f.current()).version},{error:'BILLING_MAPPING'})
   if(customer)await h.owner.command('accounting.schedule.prepare',{agreementId:f.source.id,version:(await f.current()).version,obligationId:f.obligation.id},{error:'BILLING_MAPPING'})
   const proposed=await f.prepare({occurrences:3,billDate:'2027-01-01'})
   let rows=(await h.owner.state()).accountingSchedules.filter(s=>proposed.ids.includes(s.id)).sort((a,b)=>a.due_date.localeCompare(b.due_date))
   assert.deepEqual(rows.map(s=>s.due_date),['2027-01-31','2027-02-28','2027-03-31'])
   assert.equal(calls.length,0);assert.ok(rows.every(s=>s.status==='draft'))
   await h.owner.command('accounting.schedule.prepare',{agreementId:f.source.id,version:(await f.current()).version,obligationId:f.obligation.id,amount:'1250.50',billDate:'2027-01-01',...(customer?{customerId:'synthetic-locket-7',taxCode:'exempt'}:{vendorId:'synthetic-locket-7'}),accountId:'synthetic-locket-8',citation:{quote:f.quote},confirmAllocation:true,occurrences:3},{error:'DUPLICATE_SCHEDULE'})
   const ownerless=await h.invite('synthetic-locket-19@example.test','requester')
   await ownerless.command('accounting.schedule.send',{scheduleId:rows[0].id,payload:rows[0].payload,consent:true},{error:'FORBIDDEN'})
   const send={scheduleId:rows[0].id,payload:rows[0].payload,consent:true},commandId=crypto.randomUUID()
   await h.owner.command('accounting.schedule.send',{...send,consent:false},{error:'CONSENT'})
   await h.owner.command('accounting.schedule.send',send,{commandId});await h.owner.command('accounting.schedule.send',send,{commandId})
   assert.equal(calls.length,1);assert.equal(calls[0].body.post,false)
   assert.equal(calls[0].url,pantryBindings.PANTRY_ORIGIN+'/api/pantry/integration/v1/'+(customer?'invoices':'bills'))
   assert.equal((await f.row(rows[0].id)).status,'pending');assert.equal((await f.row(rows[1].id)).status,'draft')
   mode='posted';await h.owner.command('accounting.schedule.check',{scheduleId:rows[0].id})
   assert.equal((await f.row(rows[0].id)).status,'accepted')
   mode='changed';await h.owner.command('accounting.schedule.check',{scheduleId:rows[0].id},{error:'PANTRY_DATA'})
   assert.equal((await f.row(rows[0].id)).status,'accepted')
   mode='unknown';await h.owner.command('accounting.schedule.send',{scheduleId:rows[1].id,payload:rows[1].payload,consent:true})
   assert.equal((await f.row(rows[1].id)).status,'uncertain')
   await h.owner.command('accounting.schedule.send',{scheduleId:rows[1].id,payload:rows[1].payload,consent:true},{error:'STATUS'})
   assert.equal(calls.filter(c=>c.method==='POST').length,2)
  }finally{await h.close()}
 }
}

test("LINK-001 QuickBooks allocation and complete evidence for recurring draft approvals", t => exerciseScenarios(t, [
  ['LINK-001 eight QuickBooks bills become 84 percent contract consumption only after exact owner allocation, with shared-vendor cents fenced', eightQuickBooksBillsBecome],
  ['LINK-001 provider reads retain exact bills, customer revenue and separate payments with fresh allocation and contract schedule comparisons', providerReadsRetainExact],
  ['LINK-001 incomplete provider evidence preserves snapshots and finite recurring drafts need separate exact consent for every occurrence', incompleteProviderEvidencePreserves],
]))

async function accountingErasureAndHold(){
 const {accountingReadFake}=await import('./accounting-read-fixture.mjs')
 const {pantryBindings,scheduleFixture}=await import('./accounting-schedule-fixture.mjs')
 const {erasureRequest,erasureConfirmation}=await import('./erasure-fixture.mjs')
 const email='synthetic-locket-person@example.test'
 const h=await installation({bindings:pantryBindings,outboundResponse:accountingReadFake('pantry',false,[],()=> 'ok',email)})
 try{
  await h.setTime(Date.parse('2026-10-27T12:00:00Z'))
  await h.owner.command('party.save',{name:'Synthetic contact organization',kind:'supplier',contacts:[{name:'Synthetic contact',email}]})
  const fixtures=[]
  for(const held of [false,true]){
   const f=await scheduleFixture(h,{quoteSuffix:email,description:'Implementation payment for '+email});await f.confirm()
   const schedule=await f.prepare()
   await h.owner.command('accounting.link',{agreementId:f.source.id,version:(await f.current()).version,provider:'pantry',vendorId:'42',consent:true})
   const read=await h.owner.command('accounting.read',{agreementId:f.source.id,version:(await f.current()).version,since:'2026-11-01',through:'2026-12-31'})
   if(held)await h.owner.command('hold.set',{agreementId:f.source.id,version:(await f.current()).version,holdVersion:0,active:true,reason:'Preserve accounting evidence',reviewOn:'2027-12-31'})
   fixtures.push({f,held,schedule,read})
  }
  const before=await(await h.owner.request('/api/locket/export')).json()
  const preview=await h.owner.command('person.erase.preview',erasureRequest(email))
  for(const {held,schedule,read} of fixtures)for(const [table,id,fields] of [['lk_accounting_reads',read.id,['content']],['lk_accounting_schedules',schedule.id,['payload','citation']]]){
   const row=before.records[table].find(r=>r.id===id)
   for(const field of fields)assert.ok(row[field].includes(email),table+' populated '+field)
   if(held){
    assert.ok(preview.retained.some(r=>r.table===table&&r.id===id&&r.reason==='legal_hold'))
    assert.ok(!preview.patches.some(r=>r.table===table&&r.id===id))
   }else{
    const patch=preview.patches.find(r=>r.table===table&&r.id===id);assert.ok(patch)
    for(const field of fields){assert.ok(Object.hasOwn(patch.before,field));assert.ok(!patch.before[field].includes(email),'Preview withholds personal data');assert.ok(!patch.after[field].includes(email))}
   }
  }
  await h.owner.command('person.erase',erasureConfirmation(preview,email,preview.drafts.map(d=>({agreementId:d.id,action:'retain',reason:'business_retention'}))))
  const after=await(await h.owner.request('/api/locket/export')).json()
  for(const {held,schedule,read} of fixtures)for(const [table,id,fields] of [['lk_accounting_reads',read.id,['content']],['lk_accounting_schedules',schedule.id,['payload','citation']]]){
   const original=before.records[table].find(r=>r.id===id),retained=after.records[table].find(r=>r.id===id)
   if(held)assert.deepEqual(retained,original,'Legal hold preserves complete accounting evidence')
   else{
    const expected={...original}
    for(const field of fields)expected[field]=original[field].split(email).join('erased-'+preview.subjectToken+'@invalid.example')
    assert.deepEqual(retained,expected,'Erasure changes only the exact personal address and preserves every other accounting byte')
   }
  }
 }finally{await h.close()}
}
