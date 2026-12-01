import { file, pdf } from './files.mjs'
export const minute = 60_000
export const base = Date.parse('2026-10-22T12:00:00Z')
export const find = async (client, id) =>
  client.readFixtureAgreement ? client.readFixtureAgreement(id) : (await client.state()).agreements.find(a => a.id === id)
export const fixtureAgreementClient = (h, client = h.owner) => ({
  ...client,
  readFixtureAgreement: id => h.db.prepare('SELECT version, current_version_id FROM lk_agreements WHERE id=?').bind(id).first(),
})
export async function request(client, title, extra = {}) {
  return client.command('request.create', { title, type: 'nda', party: { name: 'Northwind Health', kind: 'customer' }, file: file('nda.pdf', pdf(`Mutual confidentiality agreement. ${title}`)), text: `Mutual confidentiality agreement. ${title}`, ...extra })
}
export async function submit(client, id) {
  return client.command('agreement.submit', { agreementId: id, version: (await find(client, id)).version })
}
export async function approve(client, id) {
  const a = await find(client, id)
  return client.command('approval.decide', { agreementId: id, version: a.version, versionId: a.current_version_id, kind: 'commercial', decision: 'approved' })
}
export async function dispatch(client, id) {
  let a = await find(client, id)
  const pkg = await client.command('package.prepare', { agreementId: id, version: a.version, provider: 'docusign', recipients: [{ name: 'Alex Morgan', email: 'alex@example.test', action: 'sign' }] })
  a = await find(client, id)
  await client.command('package.sent', { agreementId: id, version: a.version, packageId: pkg.packageId, envelopeId: `synthetic-locket-${id}` })
  return pkg
}
export async function finish(client, id, pkg) {
  const a = await find(client, id)
  const signed = Buffer.from(await (await client.request('/api/locket/files/' + pkg.pdfArtifactId)).arrayBuffer())
  return client.command('execution.record', { agreementId: id, version: a.version, envelopeId: `synthetic-locket-${id}`, executedOn: '2026-10-22', documentConfirmed: true, signers: [{ name: 'Alex Morgan', email: 'alex@example.test' }], signed: file('signed.pdf', signed), certificate: file('certificate.pdf', pdf('Provider certificate test fixture')) })
}

export async function stage(client, id, name, opts = {}) {
  return client.command('request.stage', { agreementId:id, version:(await find(client,id)).version, stage:name, reason:'Recorded fixture work handoff' }, opts)
}

export async function timedRequests(h, count = 20, { late = 0 } = {}) {
  // Every transition still goes through the public command door. Fixture
  // setup only needs the current revision and due date, so it can avoid
  // loading the growing workspace before every transition.
  const client = fixtureAgreementClient(h)
  const deadline = h.db.prepare('SELECT due_at FROM lk_request_work WHERE agreement_id=?')
  const ids = [], signatureDurations = []
  let lastFinish = 0
  for (let i = 1; i <= count; i++) {
    // Independent agreements overlap in time, as real requests do.
    const start = base + i * 120 * minute
    await h.setTime(start)
    const a = await request(client, `synthetic-locket-${i}`); ids.push(a.id)
    await h.setTime(start + i * minute); await stage(client,a.id,'drafting')
    await h.setTime(start + 2 * i * minute); await stage(client,a.id,'negotiation')
    await h.setTime(start + 3 * i * minute); await submit(client, a.id)
    await h.setTime(start + 5 * i * minute); await approve(client, a.id)
    await h.setTime(start + (5 * i + 1) * minute); const pkg = await dispatch(client, a.id)
    const { due_at: due } = await deadline.bind(a.id).first()
    const finishedAt=i>count-late?due+minute:start+(6*i+1)*minute
    lastFinish=Math.max(lastFinish,finishedAt)
    signatureDurations.push(finishedAt-(start+5*i*minute))
    await h.setTime(finishedAt); await finish(client, a.id, pkg)
  }
  await h.setTime(lastFinish)
  return Object.assign(ids,{signatureDurations,lastFinish})
}
