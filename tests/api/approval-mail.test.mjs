import assert from 'node:assert/strict'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { installation } from './harness.mjs'
import { file, pdf } from './files.mjs'
import { approvalRuleFixture, ruleRequest } from './approval-rule-fixture.mjs'
import { exerciseScenarios } from './scenarios.mjs'

const find = async (client, id) => (await client.state()).agreements.find(a => a.id === id)
async function review(client, { restricted = false, title = 'Confidential acquisition 940271' } = {}) {
  const created = await client.command('request.create', { title, type: 'nda', restricted, value: '940271', party: { name: `Private party ${randomUUID()}`, kind: 'customer' }, file: file('nda.pdf', pdf('Mutual confidentiality agreement.')), text: 'Mutual confidentiality agreement.' })
  const a = await find(client, created.id)
  await client.command('agreement.submit', { agreementId: a.id, version: a.version })
  return find(client, a.id)
}
const payload = (a, recipientId) => ({ agreementId: a.id, version: a.version, versionId: a.current_version_id, recipientId })
const delivery = async (client, a, recipientId, commandId) => (await (await client.request('/api/locket/commands', { method: 'POST', body: { commandId, type: 'approval.email', payload: payload(a, recipientId) } })).json()).mailReceipt

async function emailsAGenericAuthenticated(t) {
  const chats = []
  const h = await installation({bindings:{MAIL_PROVIDER:'postmark',APPROVAL_SLACK_TOKEN:'synthetic-locket-1',APPROVAL_TEAMS_TOKEN:'synthetic-locket-2',APPROVAL_NOOK_TOKEN:'synthetic-locket-3',APPROVAL_NOOK_ORIGIN:'https://nook.example.test'},outboundResponse:async request=>{
    const body=await request.json();chats.push({url:request.url,body})
    return Response.json(new URL(request.url).hostname==='graph.microsoft.com'?{id:`synthetic-locket-${chats.length}`}:{ok:true,ts:`synthetic-locket-${chats.length}`},{status:new URL(request.url).hostname==='graph.microsoft.com'?201:200})
  }}); t.after(() => h.close())
  const requester = await h.invite('requester@example.test', 'requester')
  const approver = await h.invite('approver@example.test', 'approver')
  const a = await review(requester), state = await requester.state(), version = state.versions.find(v => v.id === a.current_version_id)
  const count = h.mails.length, commandId = randomUUID()
  const concurrent = await Promise.all([requester.command('approval.email', payload(a, approver.id), { commandId }), requester.command('approval.email', payload(a, approver.id), { commandId })])
  assert.deepEqual(concurrent[0], concurrent[1], 'SEC-002 concurrent retries return the same first command outcome')
  const sent = await requester.command('approval.email', payload(a, approver.id), { commandId })
  assert.equal(sent.status, 'queued')
  assert.deepEqual(sent, concurrent[0])
  const receipt = await delivery(requester, a, approver.id, commandId)
  assert.equal(receipt.status, 'accepted')
  assert.ok(receipt.providerMessageId)
  assert.equal(h.mails.length, count + 1)
  const received = h.mails.at(-1), link = received.text.match(/https?:\/\/[^\s]+/)[0]
  assert.deepEqual(received.to, ['approver@example.test'])
  assert.equal(link, `${h.origin}/app#agreement/${a.id}/review`)
  assert.equal(sent.reviewUrl, link)
  for (const content of [received.subject, received.text, received.html]) {
    assert.ok(!content.includes(a.title))
    assert.ok(!content.includes('940271'))
    assert.ok(!content.includes(version.digest))
  }
  assert.deepEqual(await requester.command('approval.email', payload(a, approver.id), { commandId }), sent)
  assert.equal(h.mails.length, count + 1)
  const unauthorized = await h.request('/api/locket/state')
  assert.equal(unauthorized.status, 401)
  const opened = await find(approver, new URL(link).hash.split('/')[1])
  const approved = await approver.command('approval.decide', { agreementId: opened.id, version: opened.version, versionId: opened.current_version_id, kind: 'commercial', decision: 'approved' })
  assert.equal(approved.versionDigest, version.digest)
  assert.equal(approved.status, 'approved')
  assert.ok((await requester.state()).audit.some(e => e.action === 'approval.email.accepted' && e.agreement_id === a.id))
  const archive = await (await h.owner.request('/api/locket/export')).json()
  assert.equal(archive.records.lk_approval_mail.find(r => r.id === commandId).provider_message_id, receipt.providerMessageId)
  const stale = await review(requester)
  await requester.command('approval.email', payload(stale, approver.id))
  await requester.command('version.upload', { agreementId: stale.id, version: stale.version, kind: 'counterparty', file: file('new.pdf', pdf('Replaced confidentiality agreement.')), text: 'Replaced confidentiality agreement.' })
  await approver.command('approval.decide', { agreementId: stale.id, version: stale.version, versionId: stale.current_version_id, kind: 'commercial', decision: 'approved' }, { error: 'NOT_CURRENT' })
  assert.notEqual((await find(approver, stale.id)).current_version_id, stale.current_version_id)

  // Each provider sends its real wire payload to a network-edge substitute.
  // Buttons are authenticated review links, never a claimed provider identity.
  let bindingNumber=10
  for(const channel of ['slack','teams','nook'])await h.owner.command('approval.channel.bind',{operatorId:approver.id,channel,destination:`synthetic-locket-${bindingNumber++}`,version:0})
  await approver.command('approval.channel.preferences',{version:0,channels:['email','slack','teams','nook','word','phone']})
  const everywhere=await review(requester),channelsId=randomUUID(),beforeChannelMail=h.mails.length
  const requested=await requester.command('approval.channel.request',{...payload(everywhere,approver.id),kind:'commercial'},{commandId:channelsId})
  assert.equal(requested.status,'queued');assert.equal(h.mails.length,beforeChannelMail+1)
  assert.ok(h.mails.at(-1).TextBody, 'The approval email reached the Postmark network edge.')
  const emailLink=h.mails.at(-1).text.match(/https?:\/\/[^\s]+/)[0]
  assert.equal(emailLink,requested.reviewUrl);assert.equal(chats.length,3)
  for(const id of ['mail','slack','teams','nook']){const c=(await h.owner.state()).connections.find(c=>c.id===id);assert.equal(c.status,'healthy');assert.ok(c.last_sync_at);assert.equal(c.last_success_at,null)}
  const slack=chats.find(m=>new URL(m.url).hostname==='slack.com'),teams=chats.find(m=>new URL(m.url).hostname==='graph.microsoft.com'),nook=chats.find(m=>new URL(m.url).hostname==='nook.example.test')
  assert.equal(slack.url,'https://slack.com/api/chat.postMessage')
  assert.equal(nook.url,'https://nook.example.test/api/slack/chat.postMessage')
  assert.equal(slack.body.blocks[1].elements[0].url,requested.reviewUrl)
  assert.equal(nook.body.blocks[1].elements[0].url,requested.reviewUrl)
  assert.equal(JSON.parse(teams.body.attachments[0].content).actions[0].url,requested.reviewUrl)
  const requestPath='/api/locket/approval-channels/requests/'+channelsId
  assert.equal((await h.request(requestPath)).status,401)
  assert.equal((await requester.request(requestPath)).status,404,'A forwarded link gives no recipient identity or record access.')
  const viewed=await (await approver.request(requestPath)).json()
  assert.equal(viewed.canDecide,true)
  for(const content of [JSON.stringify(slack.body),JSON.stringify(teams.body),JSON.stringify(nook.body),h.mails.at(-1).text,h.mails.at(-1).html]){
    assert.ok(!content.includes(everywhere.title));assert.ok(!content.includes('940271'));assert.ok(!content.includes(viewed.version.digest))
  }
  assert.deepEqual(await requester.command('approval.channel.request',{...payload(everywhere,approver.id),kind:'commercial'},{commandId:channelsId}),requested)
  assert.equal(chats.length,3)
  for(const id of ['mail','slack','teams','nook']){const c=(await h.owner.state()).connections.find(c=>c.id===id);assert.equal(c.status,'healthy');assert.ok(c.last_sync_at);assert.equal(c.last_success_at,null)};assert.equal(h.mails.length,beforeChannelMail+1)
  const acted=await approver.command('approval.channel.decide',{requestId:channelsId,versionId:viewed.request.versionId,versionDigest:viewed.request.versionDigest,contextDigest:viewed.request.contextDigest,decision:'approved'})
  assert.equal(acted.versionDigest,viewed.version.digest)
  const exact=(await requester.state()).approvals.find(r=>r.id===acted.id)
  assert.equal(exact.actor_id,approver.id);assert.equal(exact.version_digest,viewed.version.digest)
  assert.ok((await requester.state()).audit.some(r=>r.action==='approval.channel.decided'&&r.agreement_id===everywhere.id))
  const manifest=await approver.request('/api/locket/approval-channels/word-manifest')
  assert.equal(manifest.status,200);assert.ok((await manifest.text()).includes('/app#approval-word'))
  const receipts=(await approver.state()).approvalChannels.deliveries.filter(r=>r.request_id===channelsId)
  assert.equal(receipts.filter(r=>r.status==='accepted').length,4)
  assert.deepEqual(receipts.filter(r=>r.status==='available').map(r=>r.channel).sort(),['phone','word'])

  const second=await h.invite('second-approver@example.test','approver'),replaced=await review(requester)
  const emailed=await requester.command('approval.channel.request',{...payload(replaced,second.id),kind:'commercial'})
  const captured=await (await second.request('/api/locket/approval-channels/requests/'+emailed.id)).json()
  await requester.command('version.upload',{agreementId:replaced.id,version:replaced.version,kind:'counterparty',file:file('updated.pdf',pdf('Current channel agreement.')),text:'Current channel agreement.'})
  await second.command('approval.channel.decide',{requestId:emailed.id,versionId:captured.request.versionId,versionDigest:captured.request.versionDigest,contextDigest:captured.request.contextDigest,decision:'approved'},{error:'NOT_CURRENT'})
  const current=await (await second.request('/api/locket/approval-channels/requests/'+emailed.id)).json()
  assert.equal(current.current,false);assert.equal(current.canDecide,false);assert.equal(current.version.number,2);assert.equal(current.version.text,'Current channel agreement.')

  await h.owner.command('approval.channel.configure',{version:0,automatic:true})
  const automatic=await review(requester),ownRequests=(await approver.state()).approvalChannels.requests.filter(r=>r.agreement_id===automatic.id)
  assert.equal(ownRequests.length,1);assert.equal(ownRequests[0].source,'automatic')
  const beforeTick={mail:h.mails.length,chat:chats.length}
  await h.scheduled(Date.now());await h.scheduled(Date.now())
  assert.equal(chats.length,beforeTick.chat);assert.equal(h.mails.length,beforeTick.mail)
  const exported=await (await h.owner.request('/api/locket/export')).json()
  assert.ok(exported.records.lk_approval_channel_requests.some(r=>r.id===channelsId))
  assert.equal(exported.records.lk_approval_channel_deliveries.filter(r=>r.request_id===channelsId).length,6)

  // The same channel request joins the recipient's existing daily digest;
  // opting out of email suppresses its next request without changing authority.
  await h.owner.command('approval.channel.configure',{version:1,automatic:false})
  await approver.command('approval.channel.preferences',{version:1,channels:['email','word']})
  await approver.command('notification.preferences',{inApp:true,email:true,digest:true,timezone:'America/New_York'})
  const digestAgreement=await review(requester,{title:'Private digest agreement 940271'}),digestRequest=await requester.command('approval.channel.request',{...payload(digestAgreement,approver.id),kind:'commercial'})
  assert.equal((await approver.state()).approvalChannels.deliveries.find(d=>d.request_id===digestRequest.id&&d.channel==='email').code,'daily_digest')
  const noon=new Date();noon.setUTCHours(18,0,0,0);if(noon.getTime()<Date.now())noon.setUTCDate(noon.getUTCDate()+1)
  const beforeDigest=h.mails.filter(m=>m.to.includes('approver@example.test')).length
  await h.scheduled(noon.getTime());await h.scheduled(noon.getTime())
  const digestMails=h.mails.filter(m=>m.to.includes('approver@example.test'))
  assert.equal(digestMails.length,beforeDigest+1)
  assert.ok(digestMails.at(-1).text.includes(digestRequest.reviewUrl));assert.ok(!JSON.stringify(digestMails.at(-1)).includes(digestAgreement.title))
  assert.equal((await approver.state()).approvalChannels.deliveries.find(d=>d.request_id===digestRequest.id&&d.channel==='email').status,'accepted')
  await approver.command('notification.preferences',{inApp:true,email:false,digest:true,timezone:'America/New_York'})
  const mutedAgreement=await review(requester),muted=await requester.command('approval.channel.request',{...payload(mutedAgreement,approver.id),kind:'commercial'})
  assert.equal((await approver.state()).approvalChannels.deliveries.find(d=>d.request_id===muted.id&&d.channel==='email').code,'email_disabled')
  assert.equal(h.mails.filter(m=>m.to.includes('approver@example.test')).length,digestMails.length)

  await h.owner.command('approval.channel.configure',{version:2,automatic:true})

  // Channel doors inherit the frozen named route, unlocked stage, current
  // delegate and configured manual reminder limit without their own policy.
  const named=await approvalRuleFixture(h)
  for(const [index,person]of [named.finance,named.delegate].entries()){
    await h.owner.command('approval.channel.bind',{operatorId:person.id,channel:'slack',destination:`synthetic-locket-${40+index}`,version:0})
    await person.command('approval.channel.preferences',{version:0,channels:['slack','word']})
  }
  const draft=await h.owner.command('approval.rules.save',{version:0,rules:named.rules})
  await h.owner.command('approval.rules.preview',{version:draft.version,sample:{type:'supplier',value:'600000',departmentId:named.department.id,risk:'medium',dataProcessing:true,findingKeys:[]}})
  await h.owner.command('approval.rules.publish',{version:draft.version})
  const namedId=await ruleRequest(h.owner,named.requester,named.department.id),namedAgreement=await find(named.requester,namedId)
  await named.requester.command('agreement.submit',{agreementId:namedId,version:namedAgreement.version})
  let namedState=await named.finance.state(),financeRequest=namedState.approvalChannels.requests.find(r=>r.agreement_id===namedId&&r.source==='automatic')
  assert.ok(financeRequest)
  assert.equal((await named.security.state()).approvalChannels.requests.filter(r=>r.agreement_id===namedId).length,0)
  await h.owner.command('approval.availability',{operatorId:named.finance.id,version:0,away:true,delegateId:named.delegate.id})
  const displaced=await (await named.finance.request('/api/locket/approval-channels/requests/'+financeRequest.id)).json()
  assert.equal(displaced.canDecide,false)
  await named.finance.command('approval.channel.decide',{requestId:financeRequest.id,versionId:displaced.request.versionId,versionDigest:displaced.request.versionDigest,contextDigest:displaced.request.contextDigest,decision:'approved'},{error:'FORBIDDEN'})
  const delegated=(await named.delegate.state()).approvalChannels.requests.find(r=>r.agreement_id===namedId&&r.source==='automatic')
  assert.ok(delegated)
  const pending=(await h.owner.state()).rulePending.find(r=>r.agreement_id===namedId&&r.active===1)
  const beforeReminder=chats.length,aNamed=await find(named.requester,namedId)
  await named.requester.command('approval.rule.remind',{agreementId:namedId,version:aNamed.version,stepId:pending.step_id})
  assert.equal(chats.length,beforeReminder+1)
  await named.requester.command('approval.rule.remind',{agreementId:namedId,version:aNamed.version,stepId:pending.step_id},{error:'TOO_SOON'})
  const delegateView=await(await named.delegate.request('/api/locket/approval-channels/requests/'+delegated.id)).json()
  const delegateDecision=await named.delegate.command('approval.channel.decide',{requestId:delegated.id,versionId:delegateView.request.versionId,versionDigest:delegateView.request.versionDigest,contextDigest:delegateView.request.contextDigest,decision:'approved'})
  namedState=await h.owner.state()
  assert.equal(namedState.ruleDecisions.find(r=>r.approval_id===delegateDecision.id).acted_as,'delegate')
  assert.ok((await named.security.state()).approvalChannels.requests.some(r=>r.agreement_id===namedId&&r.source==='automatic'))



}

async function approvalEmailChecksSender(t) {
  const h = await installation(); t.after(() => h.close())
  const requester = await h.invite('requester@example.test', 'requester'), approver = await h.invite('approver@example.test', 'approver')
  const viewer = await h.invite('viewer@example.test', 'viewer'), agent = await h.invite('agent@example.test', 'agent')
  const a = await review(requester)
  let count = h.mails.length
  for (const sender of [viewer, agent]) await sender.command('approval.email', payload(a, approver.id), { error: 'FORBIDDEN' })
  for (const id of [viewer.id, requester.id, randomUUID()]) await requester.command('approval.email', payload(a, id), { error: 'RECIPIENT' })
  await requester.command('approval.email', { ...payload(a, approver.id), versionId: randomUUID() }, { error: 'NOT_CURRENT' })
  await requester.command('approval.email', { ...payload(a, approver.id), version: a.version + 1 }, { error: 'STALE' })
  for(const sender of [viewer,agent])await sender.command('approval.channel.request',{...payload(a,approver.id),kind:'commercial'},{error:'FORBIDDEN'})
  for(const id of [viewer.id,requester.id,randomUUID()])await requester.command('approval.channel.request',{...payload(a,id),kind:'commercial'},{error:'RECIPIENT'})
  await requester.command('approval.channel.request',{...payload(a,approver.id),kind:'commercial',versionId:randomUUID()},{error:'NOT_CURRENT'})
  await requester.command('approval.channel.request',{...payload(a,approver.id),kind:'commercial',version:a.version+1},{error:'STALE'})
  await viewer.command('approval.channel.configure',{version:0,automatic:true},{error:'FORBIDDEN'})
  await approver.command('approval.channel.preferences',{operatorId:viewer.id,version:0,channels:['slack']},{error:'FORBIDDEN'})
  assert.equal(h.mails.length, count, 'Refused explicit email commands make no provider calls.')
  const privateAgreement = await review(requester, { restricted: true })
  count = h.mails.length
  await requester.command('approval.email', payload(privateAgreement, approver.id), { error: 'RECIPIENT' })
  await requester.command('approval.channel.request',{...payload(privateAgreement,approver.id),kind:'commercial'},{error:'RECIPIENT'})
  await approver.command('approval.email', payload(privateAgreement, approver.id), { error: 'NOT_FOUND' })
  await h.owner.command('role.set', { operatorId: approver.id, role: 'viewer' })
  await requester.command('approval.email', payload(a, approver.id), { error: 'RECIPIENT' })
  assert.equal(h.mails.length, count)
  const self = await h.invite('self@example.test', 'approver'), own = await review(self)
  await self.command('approval.email', payload(own, self.id), { error: 'RECIPIENT' })
  const ownerId = (await h.owner.state()).actor.id
  const owned = await requester.command('approval.email', payload(privateAgreement, ownerId))
  assert.equal((await delivery(requester, privateAgreement, ownerId, owned.id)).status, 'accepted')
}

async function localSuppressionAndUncertain(t) {
  const h = await installation({ bindings: { AUTH_LOCAL: 'true' } }); t.after(() => h.close())
  const a = await review(h.owner), ownerId = (await h.owner.state()).actor.id, commandId = randomUUID()
  const sent = await h.owner.command('approval.email', payload(a, ownerId), { commandId })
  assert.equal(sent.status, 'queued')
  const suppressed = await delivery(h.owner, a, ownerId, commandId)
  assert.equal(suppressed.status, 'suppressed')
  assert.equal(suppressed.providerMessageId, null)
  assert.equal(h.mails.length, 0)
  assert.ok((await h.owner.state()).notifications.items.every(n => n.email_status === 'suppressed'))
  assert.deepEqual(await h.owner.command('approval.email', payload(a, ownerId), { commandId }), sent)
  assert.ok((await h.owner.state()).audit.some(e => e.action === 'approval.email.suppressed'))
  await h.owner.command('approval.channel.bind',{operatorId:ownerId,channel:'slack',destination:'synthetic-locket-50',version:0})
  await h.owner.command('approval.channel.preferences',{version:0,channels:['email','slack','word','phone']})
  const localRequest=await h.owner.command('approval.channel.request',{...payload(a,ownerId),kind:'commercial'})
  const local=(await h.owner.state()).approvalChannels.deliveries.filter(d=>d.request_id===localRequest.id)
  assert.equal(local.filter(d=>d.status==='suppressed').length,2)
  assert.equal(local.filter(d=>d.status==='available').length,2)
  assert.equal(h.mails.length,0)

  let chatCalls=0
  const failed = await installation({bindings:{APPROVAL_SLACK_TOKEN:'synthetic-locket-4'},outboundResponse:async()=>{chatCalls++;throw new Error('Network outcome unknown')}, mailResponse: () => new Response('Provider unavailable', { status: 503 }) }); t.after(() => failed.close())
  const pending = await review(failed.owner), recipientId = (await failed.owner.state()).actor.id, failedId = randomUUID()
  const beforeExplicit = failed.mails.length
  const healthBefore=(await failed.owner.state()).connections.find(c=>c.id==='mail');assert.equal(healthBefore.status,'failing');assert.ok(healthBefore.incident_id)
  const outcome = await failed.owner.command('approval.email', payload(pending, recipientId), { commandId: failedId })
  assert.equal(outcome.status, 'queued')
  const uncertain = await delivery(failed.owner, pending, recipientId, failedId)
  assert.equal(uncertain.status, 'uncertain'); assert.equal(uncertain.providerMessageId, null)
  assert.deepEqual(await failed.owner.command('approval.email', payload(pending, recipientId), { commandId: failedId }), outcome)
  assert.equal(failed.mails.length, beforeExplicit + 1)
  assert.ok((await failed.owner.state()).audit.some(e => e.action === 'approval.email.uncertain'))
  await failed.owner.command('approval.channel.bind',{operatorId:recipientId,channel:'slack',destination:'synthetic-locket-5',version:0})
  await failed.owner.command('approval.channel.preferences',{version:0,channels:['slack','word']})
  const chatId=randomUUID(),chatRequest=await failed.owner.command('approval.channel.request',{...payload(pending,recipientId),kind:'commercial'},{commandId:chatId})
  const unknown=(await failed.owner.state()).approvalChannels.deliveries.find(d=>d.request_id===chatId&&d.channel==='slack')
  assert.equal(unknown.status,'uncertain');assert.equal(unknown.provider_message_id,null)
  assert.deepEqual(await failed.owner.command('approval.channel.request',{...payload(pending,recipientId),kind:'commercial'},{commandId:chatId}),chatRequest)
  await failed.scheduled(Date.now());assert.equal(chatCalls,1)
  const health=(await failed.owner.state()).connections
  assert.equal(health.find(c=>c.id==='slack').status,'failing');assert.equal(health.find(c=>c.id==='slack').reason,'provider_outcome_unknown')
  assert.equal(health.find(c=>c.id==='mail').incident_id,healthBefore.incident_id)
  assert.equal(failed.mails.filter(m=>m.subject==='A Locket connection needs attention').length,2,'Each failing connection claims one alert; alert failure cannot recurse')
  const missing=await installation({bindings:{MAIL_API_KEY:''}});t.after(()=>missing.close())
  const unavailable=await review(missing.owner),missingOwner=(await missing.owner.state()).actor.id
  await missing.owner.command('approval.email',payload(unavailable,missingOwner))
  const unconfigured=(await missing.owner.state()).connections.find(c=>c.id==='mail');assert.equal(unconfigured.status,'failing');assert.equal(unconfigured.reason,'mail_outcome_unknown');assert.equal(unconfigured.alert_status,'uncertain');assert.equal(missing.mails.length,0,'Invalid mail configuration makes no provider attempt')

}

test("APPROVE-003 / MOBILE-001 approval links, authority and delivery outcomes", t => exerciseScenarios(t, [
  ['APPROVE-003 / MOBILE-001 / SEC-002 emails a generic authenticated review link once, then records the exact version through the normal approval command', emailsAGenericAuthenticated],
  ['MOBILE-001 / NOTIFY-001 approval email checks sender, recipient role, current version, self-approval and restricted visibility on the server', approvalEmailChecksSender],
  ['MOBILE-001 / NOTIFY-001 local suppression and uncertain provider outcomes never claim sending or resend on replay', localSuppressionAndUncertain],
]))

async function chatStatusUpdatesVerify(t) {
 const posts=[],audiences={slack:['synthetic-locket-person'],teams:['synthetic-locket-person']}
 const h=await installation({bindings:{APPROVAL_SLACK_TOKEN:'synthetic-locket-1',APPROVAL_TEAMS_TOKEN:'synthetic-locket-2'},outboundResponse:async request=>{
  const u=new URL(request.url),channel=u.hostname==='slack.com'?'slack':'teams'
  if(u.pathname.endsWith('auth.test'))return Response.json({ok:true,user_id:'synthetic-locket-bot',bot_id:'synthetic-locket-service'})
  if(request.method==='GET')return Response.json(channel==='slack'?{ok:true,members:[...audiences.slack,'synthetic-locket-bot']}:{value:audiences.teams.map(userId=>({userId}))})
  posts.push({channel,body:await request.json()});return Response.json(channel==='slack'?{ok:true,ts:'synthetic-locket-receipt'}:{id:'synthetic-locket-receipt'})
 }});t.after(()=>h.close())
 const owner=(await h.owner.state()).actor.id,viewer=await h.invite('chat-viewer@example.test','viewer'),requester=await h.invite('chat-requester@example.test','requester')
 for(const channel of ['slack','teams']){
  await h.owner.command('notification.chat.identity',{channel,providerId:'synthetic-locket-person',operatorId:owner,version:0})
  await h.owner.command('notification.chat.identity',{channel,providerId:'synthetic-locket-outsider',operatorId:viewer.id,version:0})
  await h.owner.command('approval.channel.bind',{operatorId:owner,channel,destination:'synthetic-locket-conversation',version:0})
 }
 await h.owner.command('notification.chat.preferences',{version:0,channels:['slack','teams','nook']})
 await h.owner.command('approval.channel.bind',{operatorId:owner,channel:'nook',destination:'synthetic-locket-conversation',version:0})
 const a=await review(requester,{restricted:true})
 for(const channel of ['slack','teams'])assert.ok(posts.some(p=>p.channel===channel&&JSON.stringify(p.body).includes(a.id)&&JSON.stringify(p.body).includes('needs approval')))
 audiences.slack.push('synthetic-locket-outsider');audiences.teams.push('synthetic-locket-outsider')
 await h.owner.command('approval.channel.preferences',{version:0,channels:['slack','teams','nook']})
 const beforeApproval=posts.length
 const withheld=await h.owner.command('approval.channel.request',{...payload(a,owner),kind:'commercial'})
 assert.equal(posts.length,beforeApproval,'Existing restricted approval actions enforce the same conversation audience')
 assert.ok((await h.owner.state()).approvalChannels.deliveries.filter(d=>d.request_id===withheld.id).every(d=>['suppressed','cancelled'].includes(d.status)))
 audiences.slack=['synthetic-locket-person'];audiences.teams=['synthetic-locket-person']
 const approved=await h.owner.command('approval.decide',{agreementId:a.id,version:a.version,versionId:a.current_version_id,kind:'commercial',decision:'approved'})
 assert.equal(approved.status,'approved')
 // Make the owner the responsible person so the native signature events address them.
 let current=await find(h.owner,a.id)
 await h.owner.command('request.update',{agreementId:a.id,version:current.version,title:a.title,ownerId:owner})
 current=await find(h.owner,a.id)
 if(current.status==='draft')await h.owner.command('agreement.submit',{agreementId:a.id,version:current.version})
 current=await find(h.owner,a.id)
 if(current.status==='in_review')await h.owner.command('approval.decide',{agreementId:a.id,version:current.version,versionId:current.current_version_id,kind:'commercial',decision:'approved'})
 current=await find(h.owner,a.id)
 const pkg=await h.owner.command('package.prepare',{agreementId:a.id,version:current.version,provider:'docusign',recipients:[{name:'Signer',email:'signer@example.test',action:'sign'}]})
 current=await find(h.owner,a.id)
 await h.owner.command('package.sent',{agreementId:a.id,version:current.version,packageId:pkg.packageId,envelopeId:'synthetic-locket-envelope'})
 const bytes=await (await h.owner.request('/api/locket/files/'+pkg.pdfArtifactId)).arrayBuffer()
 current=await find(h.owner,a.id)
 await h.owner.command('execution.record',{agreementId:a.id,version:current.version,envelopeId:'synthetic-locket-envelope',documentConfirmed:true,signers:[{name:'Signer',email:'signer@example.test'}],signed:file('signed.pdf',Buffer.from(bytes)),certificate:file('certificate.pdf',pdf('Provider-issued evidence')),executedOn:'2026-10-23',terms:{},signaturesConfirmed:true})
 assert.equal((await find(h.owner,a.id)).status,'executed')
 for(const channel of ['slack','teams'])assert.ok(posts.some(p=>p.channel===channel&&JSON.stringify(p.body).includes('signature update')))
 for(const p of posts){assert.ok(!JSON.stringify(p.body).includes(a.title));assert.ok(!JSON.stringify(p.body).includes('940271'))}
 const before=posts.length
 audiences.slack.push('synthetic-locket-outsider');audiences.teams.push('synthetic-locket-outsider')
 const commandId=randomUUID(),mention={agreementId:a.id,versionId:current.current_version_id,body:'Hidden chat comment',mentionIds:[owner]}
 await h.owner.command('comment.add',mention,{commandId})
 assert.equal(posts.length,before,'A mapped member without restricted access prevents channel disclosure')
 assert.ok((await h.owner.state()).chatNotifications.deliveries.some(d=>d.status==='cancelled'||d.code==='audience_unverified'))
 audiences.slack=['synthetic-locket-person'];audiences.teams=['synthetic-locket-person']
 await h.owner.command('comment.add',mention,{commandId})
 assert.equal(posts.length,before,'Withheld deliveries are not automatically retried')
 await requester.command('notification.chat.identity',{channel:'slack',providerId:'synthetic-locket-forged',operatorId:requester.id,version:0},{error:'FORBIDDEN'})
 await requester.command('notification.chat.preferences',{operatorId:owner,channels:[],version:1},{error:'FORBIDDEN'})
 const archive=await(await h.owner.request('/api/locket/export')).json()
 assert.ok(archive.records.lk_chat_deliveries.some(d=>d.status==='accepted'))
 assert.ok(archive.records.lk_chat_deliveries.some(d=>d.code==='audience_unverified'),'Unsupported Nook membership fails closed')
 assert.equal((await requester.state()).chatNotifications.identities.length,0)
}

async function watchLifecycle(t) {
  const posts = []
  const h = await installation({
    bindings: { APPROVAL_SLACK_TOKEN: 'synthetic-locket-slack', APPROVAL_TEAMS_TOKEN: 'synthetic-locket-teams' },
    outboundResponse: async request => {
      if (request.url.includes('auth.test')) return Response.json({ ok: true, user_id: 'service', bot_id: 'bot' })
      const teams = new URL(request.url).hostname === 'graph.microsoft.com'
      if (request.method === 'GET') return Response.json(teams ? { value: [{ userId: 'reader' }] } : { ok: true, members: ['reader', 'service'] })
      posts.push({ channel: teams ? 'teams' : 'slack', body: await request.json() })
      return Response.json(teams ? { id: String(posts.length) } : { ok: true, ts: String(posts.length) })
    },
  })
  t.after(() => h.close())
  const { owner } = h
  const ownerId = (await owner.state()).actor.id
  const reader = await h.invite('watcher@example.test', 'viewer')
  const digest = await h.invite('digest-watcher@example.test', 'viewer')
  const outsider = await h.invite('outside-watch@example.test', 'viewer')
  const agent = await h.invite('watch-agent@example.test', 'agent')
  const prefs = { inApp: true, email: false, digest: false, timezone: 'America/New_York' }
  await reader.command('notification.preferences', prefs)
  await digest.command('notification.preferences', { ...prefs, email: true, digest: true })
  for (const channel of ['slack', 'teams']) {
    await owner.command('notification.chat.identity', { channel, providerId: 'reader', operatorId: reader.id, version: 0 })
    await owner.command('approval.channel.bind', { channel, operatorId: reader.id, destination: `watch-dm-${channel}`, version: 0 })
  }
  await reader.command('notification.chat.preferences', { version: 0, channels: ['slack', 'teams'] })
  const title = 'Restricted contract 940271'
  const a = await owner.command('request.create', { title, type: 'nda', restricted: true,
    party: { name: 'Private watch counterparty', kind: 'customer' }, file: file('draft.pdf', pdf('Confidentiality')), text: 'Confidentiality' })
  const watch = { agreementId: a.id }
  const access = (operatorId, grant) => owner.command('access.set', { ...watch, operatorId, grant })
  const current = () => find(owner, a.id)
  const watched = async client => (await client.state()).notifications.items.filter(item => item.agreement_id === a.id && item.kind.startsWith('watch_'))
  await outsider.command('notification.watch', watch, { error: 'NOT_FOUND' })
  await access(agent.id, 'grant')
  await agent.command('notification.watch', watch, { error: 'FORBIDDEN' })
  await access(reader.id, 'grant')
  await access(digest.id, 'grant')
  await reader.command('notification.watch', { ...watch, operatorId: digest.id }, { error: 'FORBIDDEN' })
  const watchId = randomUUID()
  await reader.command('notification.watch', watch, { commandId: watchId })
  await reader.command('notification.watch', watch, { commandId: watchId })
  await reader.command('notification.watch', watch)
  await digest.command('notification.watch', watch)
  await owner.command('notification.watch', watch)
  assert.deepEqual((await reader.state()).watchedAgreementIds, [a.id])
  assert.deepEqual((await outsider.state()).watchedAgreementIds, [])
  assert.equal((await reader.state()).audit.filter(row => row.action === 'notification.watch' && row.actor_id !== reader.id).length, 0)
  assert.equal((await watched(reader)).length, 0, 'Watching does not backfill activity')

  const submitId = randomUUID(), submit = { ...watch, version: (await current()).version }
  await owner.command('agreement.submit', submit, { commandId: submitId })
  await owner.command('agreement.submit', submit, { commandId: submitId })
  const review = (await watched(reader))[0]
  assert.equal(review.kind, 'watch_review')
  assert.equal(review.link, `${h.origin}/app#agreement/${a.id}/review`)
  assert.equal((await watched(reader)).length, 1)
  assert.equal((await watched(digest)).length, 1)
  assert.equal((await watched(digest))[0].email_status, 'digest')
  assert.equal((await owner.state()).notifications.items.filter(item => item.event_key === submitId).length, 1, 'The existing approver notification also counts as the watcher update')

  const reviewing = await current()
  const approve = { ...watch, version: reviewing.version, versionId: reviewing.current_version_id, kind: 'commercial', decision: 'approved' }
  const approvalId = randomUUID()
  await owner.command('approval.decide', approve, { commandId: approvalId })
  await owner.command('approval.decide', approve, { commandId: approvalId })
  assert.equal((await watched(reader)).filter(item => item.kind === 'watch_approval_approved').length, 1)
  assert.equal((await watched(digest)).filter(item => item.kind === 'watch_approval_approved').length, 1)

  await digest.command('notification.unwatch', watch)
  assert.deepEqual((await digest.state()).watchedAgreementIds, [])
  assert.ok((await watched(digest)).every(item => item.email_status === 'cancelled'))
  const signers = [{ name: 'Signer', email: 'signer@example.test' }]
  const pkg = await owner.command('package.prepare', { ...watch, version: (await current()).version, provider: 'docusign',
    recipients: signers.map(signer => ({ ...signer, action: 'sign' })) })
  const send = { ...watch, version: (await current()).version, packageId: pkg.packageId, envelopeId: 'watch-envelope' }
  const sendId = randomUUID()
  await owner.command('package.sent', send, { commandId: sendId })
  await owner.command('package.sent', send, { commandId: sendId })
  assert.equal((await watched(reader)).filter(item => item.kind === 'watch_signature_sent').length, 1)
  assert.equal((await watched(digest)).length, 2, 'Unwatch keeps inbox history and stops subsequent updates')
  assert.equal((await owner.state()).notifications.items.filter(item => item.event_key === sendId).length, 1, 'A signing recipient who watches receives one item')

  await access(reader.id, 'revoke')
  await reader.command('notification.watch', watch, { commandId: watchId, error: 'NOT_FOUND' })
  assert.deepEqual((await reader.state()).watchedAgreementIds, [])
  assert.deepEqual(await watched(reader), [])
  await digest.command('notification.watch', watch)
  assert.equal((await watched(digest)).length, 2, 'Watching again does not backfill the signing handoff')
  const bytes = await (await owner.request('/api/locket/files/' + pkg.pdfArtifactId)).arrayBuffer()
  const complete = { ...watch, version: (await current()).version, envelopeId: send.envelopeId, documentConfirmed: true,
    signers, signed: file('signed.pdf', Buffer.from(bytes)), certificate: file('certificate.pdf', pdf('Provider evidence')),
    executedOn: '2026-10-23', terms: {}, signaturesConfirmed: true }
  const finishId = randomUUID()
  assert.equal((await owner.command('execution.record', complete, { commandId: finishId })).status, 'reconciled')
  await owner.command('execution.record', complete, { commandId: finishId })
  assert.equal((await current()).status, 'executed')
  assert.deepEqual(await watched(reader), [])
  const completed = (await watched(digest)).filter(item => item.kind === 'watch_signature_completed')
  assert.equal(completed.length, 1)
  assert.equal(completed[0].link, `${h.origin}/app#agreement/${a.id}/signature`)
  const archive = await (await owner.request('/api/locket/export')).json()
  assert.ok(archive.records.lk_request_watches.some(row => row.operator_id === reader.id && row.agreement_id === a.id))
  assert.deepEqual(archive.records.lk_notifications.filter(row => row.event_key === finishId).map(row => row.recipient_id).sort(), [ownerId, digest.id].sort())
  for (const channel of ['slack', 'teams']) {
    const messages = posts.filter(p => p.channel === channel).map(p => JSON.stringify(p.body))
    assert.equal(messages.length, 3)
    for (const [index, phase] of ['submitted for review', 'approval was recorded', 'sent for signature'].entries()) {
      assert.ok(messages[index].includes(phase) && messages[index].includes(a.id))
      assert.ok(!messages[index].includes(title) && !messages[index].includes('Private watch counterparty'))
    }
  }
  assert.ok(!h.mails.some(mail => mail.to.includes('digest-watcher@example.test') && mail.text.includes(a.id)))
  const digestTime = new Date(Date.now() + 86_400_000)
  digestTime.setUTCHours(16, 0, 0, 0)
  await h.scheduled(digestTime)
  await h.scheduled(new Date(+digestTime + 3_600_000))
  const digests = h.mails.filter(mail => mail.to.includes('digest-watcher@example.test') && mail.text.includes(a.id))
  assert.equal(digests.length, 1)
  assert.match(digests[0].text, /Signing was completed/)
  assert.doesNotMatch(digests[0].text, /submitted for review|approval was recorded/)

  const otherCompany = await installation()
  t.after(() => otherCompany.close())
  await otherCompany.owner.command('notification.watch', watch, { error: 'NOT_FOUND' })
  const otherState = await otherCompany.owner.state()
  assert.deepEqual(otherState.watchedAgreementIds, [])
  assert.deepEqual(otherState.notifications.items, [])
}

async function watchDeliveryGuards(t) {
  const audience = ['reader', 'owner', ...Array.from({ length: 10 }, (_, index) => `colleague-${index}`)]
  const posts = []
  let pauseNext = false
  const membershipRequested = Promise.withResolvers()
  const resumeMembership = Promise.withResolvers()
  const h = await installation({
    bindings: { APPROVAL_SLACK_TOKEN: 'synthetic-locket-slack' },
    outboundResponse: async request => {
      if (request.url.includes('auth.test')) return Response.json({ ok: true, user_id: 'service', bot_id: 'bot' })
      if (request.method === 'GET') {
        if (pauseNext) {
          pauseNext = false
          membershipRequested.resolve()
          await resumeMembership.promise
        }
        return Response.json({ ok: true, members: [...audience, 'service'] })
      }
      posts.push(await request.json())
      return Response.json({ ok: true, ts: String(posts.length) })
    },
  })
  t.after(() => h.close())
  const { owner } = h
  const reader = await h.invite('audience-reader@example.test', 'viewer')
  const people = new Map([['owner', (await owner.state()).actor.id], ['reader', reader.id]])
  for (const name of audience.slice(2)) people.set(name, (await h.invite(`${name}@example.test`, 'viewer')).id)
  for (const [providerId, operatorId] of people) {
    await owner.command('notification.chat.identity', { channel: 'slack', providerId, operatorId, version: 0 })
  }
  await owner.command('approval.channel.bind', { channel: 'slack', operatorId: reader.id, destination: 'legal-room', version: 0 })
  await reader.command('notification.chat.preferences', { version: 0, channels: ['slack'] })
  const group = await owner.command('audience.save', { name: 'Limited fields', kind: 'group', memberIds: [] })
  await owner.command('repository.access', { enabled: false, version: 0, grants: [], hiddenFields: [{ audienceId: group.id, fields: ['value'] }] })

  const a = await owner.command('request.create', { title: 'Watched in a shared conversation', type: 'nda',
    party: { name: 'Contract party', kind: 'customer' }, file: file('draft.pdf', pdf('Confidentiality')), text: 'Confidentiality' })
  const watch = { agreementId: a.id }
  const current = () => find(owner, a.id)
  await reader.command('notification.watch', watch)
  await owner.command('agreement.submit', { ...watch, version: (await current()).version })
  assert.equal(posts.length, 1, 'Every mapped authorized member can receive the conversation update')

  const reviewing = await current()
  pauseNext = true
  const approval = owner.command('approval.decide', { ...watch, version: reviewing.version, versionId: reviewing.current_version_id,
    kind: 'commercial', decision: 'approved' })
  try {
    await Promise.race([membershipRequested.promise, approval.then(() => assert.fail('Expected a queued chat delivery'))])
    await reader.command('notification.unwatch', watch)
    await reader.command('notification.watch', watch)
  } finally {
    resumeMembership.resolve()
    await approval
  }
  assert.equal(posts.length, 1, 'Rewatch does not revive a queued update from the old watch')
  const afterRewatch = await reader.state()
  assert.ok(afterRewatch.notifications.items.some(item => item.kind === 'watch_approval_approved' && item.agreement_id === a.id))
  assert.ok(afterRewatch.chatNotifications.deliveries.some(d => d.kind === 'watch_approval_approved' && d.code === 'watch_ended'))

  await owner.command('audience.save', { id: group.id, version: group.version, name: 'Limited fields', kind: 'group', memberIds: [people.get('colleague-9')] })
  const pkg = await owner.command('package.prepare', { ...watch, version: (await current()).version, provider: 'docusign',
    recipients: [{ name: 'Signer', email: 'signer@example.test', action: 'sign' }] })
  await owner.command('package.sent', { ...watch, version: (await current()).version, packageId: pkg.packageId, envelopeId: 'watch-shared-envelope' })
  assert.equal(posts.length, 1, 'One member losing full-field access withholds the chat update')
  const afterSend = await reader.state()
  assert.ok(afterSend.notifications.items.some(item => item.kind === 'watch_signature_sent' && item.agreement_id === a.id))
  assert.ok(afterSend.chatNotifications.deliveries.some(d => d.kind === 'watch_signature_sent' && d.status === 'cancelled'))
}

async function chatDeliveryClaimsPreserve(t) {
 let mode='ok',posts=0,ownerId
 const h=await installation({bindings:{APPROVAL_SLACK_TOKEN:'synthetic-locket-1'},outboundResponse:async request=>{
  if(request.url.includes('auth.test'))return Response.json({ok:true,user_id:'synthetic-locket-bot',bot_id:'synthetic-locket-service'})
  if(request.method==='GET')return Response.json({ok:true,members:mode==='unknown'?['synthetic-locket-person','synthetic-locket-unknown']:['synthetic-locket-person'],response_metadata:{next_cursor:mode==='paged'?'synthetic-locket-next':''}})
  posts++;return mode==='uncertain'?new Response('',{status:503}):Response.json({ok:true,ts:'synthetic-locket-receipt'})
 }});t.after(()=>h.close());ownerId=(await h.owner.state()).actor.id
 await h.owner.command('notification.chat.identity',{channel:'slack',providerId:'synthetic-locket-person',operatorId:ownerId,version:0})
 await h.owner.command('approval.channel.bind',{operatorId:ownerId,channel:'slack',destination:'synthetic-locket-dm',version:0})
 const a=await h.owner.command('request.create',{title:'Private update',type:'nda',party:{name:'Party',kind:'customer'},file:file('draft.pdf',pdf('Confidentiality')),text:'Confidentiality'})
 assert.equal(posts,0,'No status messages without separate personal consent')
 await h.owner.command('notification.chat.preferences',{version:0,channels:['slack']})
 assert.equal(posts,0,'Opt-in never backfills historical notifications')
 const mention={agreementId:a.id,versionId:a.versionId,body:'Private mention',mentionIds:[ownerId]},commandId=randomUUID()
 await Promise.all([h.owner.command('comment.add',mention,{commandId}),h.owner.command('comment.add',mention,{commandId})])
 assert.equal(posts,1,'Concurrent command retries claim exactly one provider send')
 const synced=(await h.owner.state()).connections.find(c=>c.id==='slack');assert.equal(synced.status,'healthy');assert.ok(synced.last_sync_at)
 for(const refusal of ['unknown','paged']){mode=refusal;await h.owner.command('comment.add',mention);assert.equal(posts,1)}
 mode='uncertain';const uncertain=randomUUID();await h.owner.command('comment.add',mention,{commandId:uncertain});assert.equal(posts,2)
 await h.owner.command('comment.add',mention,{commandId:uncertain});assert.equal(posts,2)
 assert.ok((await h.owner.state()).chatNotifications.deliveries.some(d=>d.status==='uncertain'))
 const failed=(await h.owner.state()).connections.find(c=>c.id==='slack');assert.equal(failed.status,'failing');assert.equal(failed.last_sync_at,synced.last_sync_at);assert.equal(failed.alert_status,'accepted')
 mode='ok';await h.owner.command('comment.add',mention);assert.equal(posts,3)
 assert.equal((await h.owner.state()).connections.find(c=>c.id==='slack').status,'healthy')
 mode='ok';await h.owner.command('notification.preferences',{inApp:true,email:true,digest:true,timezone:'America/New_York'})
 await h.owner.command('comment.add',mention);assert.equal(posts,3,'Digest preference never becomes an immediate chat send')
 assert.ok((await h.owner.state()).chatNotifications.deliveries.some(d=>d.code==='chat_digest_not_available'))
 await h.owner.command('notification.chat.preferences',{version:1,channels:[]})
 await h.owner.command('notification.preferences',{inApp:true,email:true,digest:false,timezone:'America/New_York'})
 await h.owner.command('comment.add',mention);assert.equal(posts,3)
}

test("Chat status updates verify current access and preserve delivery consent", t => exerciseScenarios(t, [
  ['INTAKE-005 watchers receive one review, approval and signing update per event, with live access and consent', watchLifecycle],
  ['INTAKE-005 chat sends check the entire audience and cancel an old queued event after rewatch', watchDeliveryGuards],
  ['Chat status updates verify current conversation members before disclosing generic approval and execution links', chatStatusUpdatesVerify],
  ['Chat delivery claims preserve consent, uncertain outcomes, complete membership and current access across retries', chatDeliveryClaimsPreserve],
]))

test('Signed Slack commands and shortcuts launch native requests only for the mapped current person and consume each launch once',async t=>{
 const {slackLaunch,launchToken}=await import('./chat-fixture.mjs'),replies=[]
 const h=await installation({bindings:{CHAT_SLACK_SIGNING_SECRET:'synthetic-locket-signing'},outboundResponse:async request=>{assert.equal(new URL(request.url).hostname,'hooks.slack.com');replies.push(await request.json());return new Response('ok')}});t.after(()=>h.close())
 const requester=await h.invite('slack-person@example.test','requester'),outsider=await h.invite('slack-other@example.test','requester')
 await h.owner.command('notification.chat.identity',{channel:'slack',providerId:'synthetic-locket-person',operatorId:requester.id,version:0})
 const input={title:'Chat intake',type:'nda',party:{name:'Intake party',kind:'customer'},file:file('draft.pdf',pdf('Confidentiality')),text:'Confidentiality'}
 assert.equal((await slackLaunch(h,'synthetic-locket-person',{secret:'synthetic-locket-wrong'})).status,401)
 assert.equal((await slackLaunch(h,'synthetic-locket-person',{timestamp:Math.floor(Date.now()/1000)-301})).status,401)
 assert.ok(!(await(await slackLaunch(h,'synthetic-locket-unmapped')).json()).text.includes('#new'))
 const slash=await(await slackLaunch(h,'synthetic-locket-person')).json(),token=launchToken(slash)
 assert.equal(slash.response_type,'ephemeral')
 await outsider.command('request.create',{...input,chatLaunch:token},{error:'CHAT_LAUNCH'})
 const commandId=randomUUID(),created=await requester.command('request.create',{...input,chatLaunch:token},{commandId})
 assert.equal((await find(requester,created.id)).requester_id,requester.id)
 assert.deepEqual(await requester.command('request.create',{...input,chatLaunch:token},{commandId}),created)
 await requester.command('request.create',{...input,chatLaunch:token},{error:'CHAT_LAUNCH'})
 const body=new URLSearchParams({payload:JSON.stringify({type:'message_action',callback_id:'locket_contract',user:{id:'synthetic-locket-person'},response_url:'https://hooks.slack.com/actions/synthetic-locket-2'})}).toString()
 const timestamp=Math.floor(Date.now()/1000)
 assert.equal((await slackLaunch(h,'synthetic-locket-person',{body,timestamp})).status,200);assert.equal(replies.length,1)
 await slackLaunch(h,'synthetic-locket-person',{body,timestamp});assert.equal(replies.length,1,'Provider retries do not repeat private outbound replies')
 const shortcut=await requester.command('request.create',{...input,chatLaunch:launchToken(replies[0])})
 assert.equal((await find(requester,shortcut.id)).requester_id,requester.id)
 assert.ok((await h.owner.state()).audit.some(a=>a.action==='request.chat'&&a.actor_id===requester.id))
 const draft=await h.owner.command('form.save',{definition:{name:'Chat NDA',type:'nda',fields:[{key:'purpose',label:'Purpose',kind:'text',required:true,options:[],when:[]}],requirements:[],launch:{roles:['requester'],audienceIds:[]},defaultRoute:{ownerId:requester.id,reviewerId:(await h.owner.state()).actor.id,approvalRole:'approver'},rules:[]}})
 const published=await h.owner.command('form.publish',draft),formLaunch=launchToken(await(await slackLaunch(h,'synthetic-locket-person')).json())
 await requester.command('request.create',{...input,chatLaunch:formLaunch},{error:'FORM_REQUIRED'})
 await requester.command('request.create',{...input,chatLaunch:formLaunch,formVersionId:published.versionId,formAnswers:{}},{error:'FIELDS'})
 const typed=await requester.command('request.create',{...input,chatLaunch:formLaunch,formVersionId:published.versionId,formAnswers:{purpose:'Supplier review'}})
 const snapshot=(await requester.state()).requestForms.find(f=>f.agreement_id===typed.id)
 assert.equal(snapshot.form_version_id,published.versionId);assert.equal(JSON.parse(snapshot.answers).purpose,'Supplier review')
 const remapped=launchToken(await(await slackLaunch(h,'synthetic-locket-person')).json())
 await h.owner.command('notification.chat.identity',{channel:'slack',providerId:'synthetic-locket-person',operatorId:outsider.id,version:1})
 await requester.command('request.create',{...input,formVersionId:published.versionId,formAnswers:{purpose:'Supplier review'},chatLaunch:remapped},{error:'CHAT_LAUNCH'})
 const expired=launchToken(await(await slackLaunch(h,'synthetic-locket-person')).json())
 await h.setTime(Date.now()+601000)
 await outsider.command('request.create',{...input,formVersionId:published.versionId,formAnswers:{purpose:'Supplier review'},chatLaunch:expired},{error:'CHAT_LAUNCH'})
 const archive=JSON.stringify(await(await h.owner.request('/api/locket/export')).json())
 assert.ok(!archive.includes(token));assert.ok(!archive.includes('synthetic-locket-signing'))
})
