import test from 'node:test'
import assert from 'node:assert/strict'
import { installation } from './harness.mjs'
import {repositoryExceptionsJourney} from './repository-exceptions-journey.mjs'
import {repositoryPolicyJourney} from './repository-policy-journey.mjs'
import { portfolioFixture } from './portfolio-fixture.mjs'
import { file, pdf } from './setup.mjs'
import { fieldSpec, metadataFields, metadataAgreement, metadataText, customKey, customDefinition } from './custom-metadata-fixture.mjs'
import {repositoryBulkFixture,prepareBulk,applyBulk,bulkView,reviewBulk,unzipStored,digest,csvRecords,writeCsv} from './repository-bulk-fixture.mjs'
import { exerciseScenarios } from './scenarios.mjs'

const clock = Date.parse('2026-10-17T12:00:00Z')
const get = async (client, params) => {
  const response = await client.request('/api/locket/repository?' + new URLSearchParams(params))
  assert.equal(response.status, 200, await response.clone().text())
  return response.json()
}
const csvRows = text => {
  const rows = []; let row = [], cell = '', quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '"') {
      if (quoted && text[i + 1] === '"') { cell += '"'; i++ } else quoted = !quoted
    } else if (!quoted && c === ',') { row.push(cell); cell = '' }
    else if (!quoted && c === '\r' && text[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++ }
    else cell += c
  }
  return rows
}

test('REPO-007 ROLE-001 saved views execute current visible agreements identically on screen and CSV, with personal pins and creator revisions', async t => {
  const h = await installation({ bindings: { TEST_NOW: String(clock) } }); t.after(() => h.close())
  const ids = await portfolioFixture(h.owner)
  const approver = await h.invite('views-approver@example.test', 'approver')
  const viewer = await h.invite('views-viewer@example.test', 'viewer')
  const agent = await h.invite('views-agent@example.test', 'agent')
  const definition = { query: 'agreement', filters: [
    { field: 'type', operator: 'eq', value: 'supplier' },
    { field: 'notice_deadline', operator: 'gte', value: '2026-10-01' },
    { field: 'notice_deadline', operator: 'lte', value: '2026-12-31' },
    { field: 'value', operator: 'gte', value: '100000.25' },
  ], sort: { field: 'value', direction: 'desc' }, columns: ['value', 'owner', 'notice_deadline', 'title'] }
  const name = 'Supplier renewals next quarter'
  const saved = await h.owner.command('view.save', { name, definition, sharedRoles: ['approver'] })
  let ownerResult = await get(h.owner, { viewId: saved.id }), shared = await get(approver, { viewId: saved.id })
  assert.equal(ownerResult.name, name)
  assert.deepEqual(ownerResult.rows.map(r => r.id), [ids.hidden, ids.old])
  assert.deepEqual(shared.rows.map(r => r.id), [ids.old])
  assert.deepEqual(shared.columns.map(c => c.id), definition.columns)
  assert.deepEqual(shared.rows[0].values, { value: 10000025, owner: 'Olive Owner', notice_deadline: '2026-12-30', title: 'old agreement API' })
  assert.equal(shared.evaluatedAt, clock)
  const csv = await approver.request('/api/locket/repository?' + new URLSearchParams({ viewId: saved.id, format: 'csv' }))
  assert.equal(csv.status, 200)
  const parsed = csvRows(await csv.text())
  assert.deepEqual(parsed[0], shared.columns.map(c => c.label))
  const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
  assert.deepEqual(parsed.slice(1), shared.rows.map(r => shared.columns.map(c => c.kind === 'money' ? usd.format(r.values[c.id] / 100) : String(r.values[c.id] ?? ''))))
  assert.equal((await viewer.request('/api/locket/repository?viewId=' + saved.id)).status, 404)
  assert.ok(!(await viewer.state()).savedViews.some(v => v.id === saved.id))
  await approver.command('view.save', { ...saved, name, definition, sharedRoles: [] }, { error: 'NOT_FOUND' })
  await approver.command('view.pin', { viewId: saved.id, pinned: true })
  assert.equal((await approver.state()).savedViews.find(v => v.id === saved.id).pinned, true)
  assert.equal((await h.owner.state()).savedViews.find(v => v.id === saved.id).pinned, false)
  await h.owner.command('access.set', { agreementId: ids.hidden, operatorId: approver.id, grant: 'grant' })
  assert.deepEqual((await get(approver, { viewId: saved.id })).rows.map(r => r.id), [ids.hidden, ids.old])
  await h.owner.command('access.set', { agreementId: ids.hidden, operatorId: approver.id, grant: 'revoke' })
  assert.deepEqual((await get(approver, { viewId: saved.id })).rows.map(r => r.id), [ids.old])
  const revision = await h.owner.command('view.save', { ...saved, name, definition, sharedRoles: [] })
  await h.owner.command('view.save', { ...saved, name, definition, sharedRoles: [] }, { error: 'STALE' })
  await h.owner.command('view.delete', saved, { error: 'STALE' })
  assert.equal((await approver.request('/api/locket/repository?viewId=' + saved.id)).status, 404)
  await approver.command('view.pin', { viewId: saved.id, pinned: false }, { error: 'NOT_FOUND' })
  await h.owner.command('view.delete', revision)
  assert.equal((await h.owner.request('/api/locket/repository?viewId=' + saved.id)).status, 404)
  const own = await viewer.command('view.save', { name: 'My private view', definition, sharedRoles: [] })
  assert.equal((await h.owner.request('/api/locket/repository?viewId=' + own.id)).status, 404)
  await viewer.command('view.pin', { viewId: own.id, pinned: true })
  const archive = await (await h.owner.request('/api/locket/export')).json()
  assert.equal(archive.records.lk_saved_views.find(v => v.id === own.id).name, 'My private view')
  assert.ok(archive.records.lk_view_pins.some(p => p.view_id === own.id && p.operator_id === viewer.id))
  await agent.command('view.save', { name, definition, sharedRoles: [] }, { error: 'FORBIDDEN' })
  await agent.command('view.pin', { viewId: own.id, pinned: true }, { error: 'FORBIDDEN' })
  await agent.command('view.delete', own, { error: 'FORBIDDEN' })
  assert.equal((await h.request('/api/locket/repository')).status, 401)

  // Ad hoc CSV exports preserve quoted multiline cells and neutralize formulas.
  const title = '=SUM(1,2)\n"Supplier"'
  const agreement = await h.owner.command('legacy.import', { title, type: 'supplier', party: { name: '@Supplier', kind: 'supplier' }, value: '10.01', sourceSystem: 'Archive', sourceId: 'csv', file: file('agreement.pdf', pdf('Terms')), text: 'Terms', signed: true })
  const adHoc = { query: '', filters: [{ field: 'value', operator: 'eq', value: '10.01' }], sort: { field: 'title', direction: 'asc' }, columns: ['title', 'counterparty', 'value'] }
  const result = await get(h.owner, { definition: JSON.stringify(adHoc) })
  assert.deepEqual(result.rows.map(r => r.id), [agreement.id])
  const response = await h.owner.request('/api/locket/repository?' + new URLSearchParams({ definition: JSON.stringify(adHoc), format: 'csv' }))
  assert.equal(response.status, 200)
  assert.deepEqual(csvRows(await response.text()).slice(1), [["'" + title, "'@Supplier", '$10.01']])
  for (const filter of [{ field: 'value', operator: 'eq', value: '0.001' }, { field: 'notice_deadline', operator: 'eq', value: '2026-02-30' }, { field: 'value', operator: 'contains', value: '10' }, { field: 'unknown', operator: 'eq', value: 'x' }]) {
    const response = await h.owner.request('/api/locket/repository?' + new URLSearchParams({ definition: JSON.stringify({ ...adHoc, filters: [filter] }) }))
    assert.equal(response.status, 400)
  }
})

test('REPO-005 typed metadata through intake, repository and the agreement lifecycle', t => exerciseScenarios(t, [
  ['REPO-005 typed metadata enforces owner definitions, edit roles, stage requirements and approval context through commands', typedMetadata],
  ['REPO-005 REPO-006 REPO-007 typed custom queries, ordering, scoped CSV and report groups use confirmed values', typedRepositoryQueries],
  ['REPO-005 REPO-008 cited custom proposals require human acceptance and preserve scoped, stale governing family sources', citedMetadataProposals],
  ['REPO-005 required metadata fences review, signature handoff and reconciled execution atomically', requiredMetadata],
]))

async function typedMetadata(t) {
  const h = await installation(); t.after(() => h.close())
  const requester = await h.invite('metadata-requester@example.test', 'requester')
  const viewer = await h.invite('metadata-viewer@example.test', 'viewer')
  const agent = await h.invite('metadata-agent@example.test', 'agent')
  await requester.command('field.save', fieldSpec('Not allowed', 'text'), { error: 'FORBIDDEN' })
  const ids = await metadataFields(h.owner)
  const specs = [['Memo', 'text'], ['Quantity', 'number'], ['Budget', 'money'], ['Review date', 'date'], ['Contact', 'person'], ['Affiliate', 'counterparty']]
  for (const [name, kind] of specs) ids[kind] = (await h.owner.command('field.save', fieldSpec(name, kind, { editRoles: ['owner'] }))).id
  const own = (await h.owner.state()).actor.id
  const a = await metadataAgreement(h.owner, { values: { [ids.yes]: false } })
  let current = (await h.owner.state()).agreements.find(x => x.id === a.id)
  await h.owner.command('agreement.submit', { agreementId: a.id, version: current.version })
  current = (await h.owner.state()).agreements.find(x => x.id === a.id)
  const decision = { agreementId: a.id, version: current.version, versionId: a.versionId, kind: 'commercial', decision: 'approved' }
  await h.owner.command('approval.decide', decision, { error: 'FIELDS' })
  assert.equal((await h.owner.state()).approvals.length, 0)
  await viewer.command('field.values.set', { agreementId: a.id, expectedVersion: current.version, values: { [ids.cost]: 'Operations' } }, { error: 'FORBIDDEN' })
  await agent.command('field.values.set', { agreementId: a.id, expectedVersion: current.version, values: { [ids.cost]: 'Operations' } }, { error: 'FORBIDDEN' })
  const set = async (values, error) => h.owner.command('field.values.set', { agreementId: a.id, expectedVersion: (await h.owner.state()).agreements.find(x => x.id === a.id).version, values }, error ? { error } : {})
  for (const values of [{ [ids.yes]: 'yes' }, { [ids.number]: '4' }, { [ids.money]: '1.001' }, { [ids.date]: '2026-02-30' }, { [ids.cost]: 'Unconfigured' }, { [ids.person]: 'unknown-person' }, { [ids.counterparty]: 'unknown-party' }]) await set(values, 'INVALID')
  await set({ [ids.cost]: 'Operations', [ids.text]: '=review\nthis', [ids.number]: 0, [ids.money]: '1200.50', [ids.date]: '2027-02-01', [ids.person]: own, [ids.counterparty]: current.party_id })
  let state = await h.owner.state()
  const recorded = Object.fromEntries(state.customValues.filter(v => v.agreement_id === a.id).map(v => [v.field_id, JSON.parse(v.value)]))
  assert.deepEqual(recorded, { [ids.yes]: false, [ids.cost]: 'Operations', [ids.text]: '=review\nthis', [ids.number]: 0, [ids.money]: 120050, [ids.date]: '2027-02-01', [ids.person]: own, [ids.counterparty]: current.party_id })
  assert.equal(state.customFields.find(f => f.id === ids.yes).help_text, 'Record the value from the agreement.')
  const partyName = state.parties.find(p => p.id === current.party_id).name
  const typed = await get(h.owner, { definition: JSON.stringify({ query: '', filters: [
    { field: customKey(ids.yes), operator: 'eq', value: 'no' }, { field: customKey(ids.cost), operator: 'eq', value: 'Operations' },
    { field: customKey(ids.text), operator: 'contains', value: 'review' }, { field: customKey(ids.number), operator: 'eq', value: '0' },
    { field: customKey(ids.money), operator: 'eq', value: '1200.50' }, { field: customKey(ids.date), operator: 'eq', value: '2027-02-01' },
    { field: customKey(ids.person), operator: 'eq', value: state.actor.name }, { field: customKey(ids.counterparty), operator: 'eq', value: partyName },
  ], sort: { field: customKey(ids.person), direction: 'asc' }, columns: [customKey(ids.person), customKey(ids.counterparty)] }) })
  assert.deepEqual(typed.rows.map(r => r.id), [a.id])
  assert.deepEqual(Object.values(typed.rows[0].values), [state.actor.name, partyName])
  await requester.command('field.values.set', { agreementId: a.id, expectedVersion: state.agreements.find(x => x.id === a.id).version, values: { [ids.text]: 'cannot' } }, { error: 'FORBIDDEN' })
  current = state.agreements.find(x => x.id === a.id)
  await h.owner.command('approval.decide', { ...decision, version: current.version })
  await set({ [ids.cost]: null }, 'FIELDS')
  await set({ [ids.yes]: true })
  state = await h.owner.state()
  assert.equal(state.agreements.find(x => x.id === a.id).status, 'in_review')
  assert.ok(state.approvals.every(x => x.invalidated_at))
  await h.owner.command('field.values.set', { agreementId: a.id, expectedVersion: current.version, values: { [ids.yes]: false } }, { error: 'STALE' })
  const definition = state.customFields.find(f => f.id === ids.cost)
  await h.owner.command('field.save', { ...fieldSpec('Cost center', 'pick_list', { options: ['Operations','Finance'], requiredStages: ['approved'], helpText: 'Choose the budget owner.' }), id: ids.cost, version: definition.version })
  await h.owner.command('field.save', { ...fieldSpec('Cost center', 'pick_list', { options: ['Operations','Finance'], requiredStages: ['approved'] }), id: ids.cost, version: definition.version }, { error: 'STALE' })
  await h.owner.command('field.save', { ...fieldSpec('Cost center', 'text'), id: ids.cost, version: definition.version + 1 }, { error: 'FIELD_IN_USE' })
  const before = await h.owner.command('field.save', fieldSpec('Before intake', 'text', { requiredStages: ['draft'] }))
  await h.owner.command('request.create', { title: 'Incomplete', type: 'other', partyId: current.party_id }, { error: 'FIELDS' })
  const complete = await h.owner.command('request.create', { title: 'Complete', type: 'other', partyId: current.party_id, customValues: { [before.id]: 'Provided' } })
  assert.ok((await h.owner.state()).customValues.some(v => v.agreement_id === complete.id && JSON.parse(v.value) === 'Provided'))
  const notApplicable = await h.owner.command('request.create', { title: 'A customer', type: 'customer', partyId: current.party_id })
  await h.owner.command('field.values.set', { agreementId: notApplicable.id, expectedVersion: 1, values: { [ids.yes]: true } }, { error: 'INVALID' })
  const archive = await (await h.owner.request('/api/locket/export')).json()
  assert.ok(archive.records.lk_custom_fields.some(f => f.id === ids.yes))
  assert.ok(archive.records.lk_custom_values.some(v => v.agreement_id === a.id && v.field_id === ids.money))
  assert.ok(state.audit.some(x => x.action === 'field.values.set' && x.agreement_id === a.id))
}

async function typedRepositoryQueries(t) {
  const h = await installation({ bindings: { TEST_NOW: String(clock) } }); t.after(() => h.close())
  const viewer = await h.invite('custom-query-viewer@example.test', 'viewer')
  const ids = await metadataFields(h.owner)
  const number = (await h.owner.command('field.save', fieldSpec('Score', 'number'))).id
  const budget = (await h.owner.command('field.save', fieldSpec('Budget', 'money'))).id
  const date = (await h.owner.command('field.save', fieldSpec('Review day', 'date'))).id
  const memo = (await h.owner.command('field.save', fieldSpec('Memo', 'text'))).id
  const values = { [ids.yes]: true, [ids.cost]: 'Operations', [number]: -2.5, [budget]: '100.25', [date]: '2027-01-31', [memo]: '=special\nmetadata' }
  const visible = await metadataAgreement(h.owner, { title: 'Visible processing', values })
  const hidden = await metadataAgreement(h.owner, { title: 'Hidden processing', values: { ...values, [number]: 3 }, restricted: true })
  const missing = await metadataAgreement(h.owner, { title: 'Unfilled processing', values: { [number]: null } })
  const definition = { ...customDefinition(ids), filters: [...customDefinition(ids).filters, { field: customKey(number), operator: 'gte', value: '-2.5' }, { field: customKey(budget), operator: 'lte', value: '100.25' }, { field: customKey(date), operator: 'eq', value: '2027-01-31' }], sort: { field: customKey(number), direction: 'desc' }, columns: [customKey(ids.cost), customKey(budget), 'title', customKey(ids.yes), customKey(number), customKey(memo)] }
  const view = await h.owner.command('view.save', { name: 'Processing fields', definition, sharedRoles: ['viewer'] })
  assert.deepEqual((await get(h.owner, { viewId: view.id })).rows.map(r => r.id), [hidden.id, visible.id])
  const result = await get(viewer, { viewId: view.id })
  assert.deepEqual(result.rows.map(r => r.id), [visible.id])
  assert.deepEqual(result.columns.map(c => c.id), definition.columns)
  assert.deepEqual(Object.values(result.rows[0].values), ['Operations', 10025, 'Visible processing', 'yes', -2.5, '=special\nmetadata'])
  const csv = csvRows(await (await viewer.request('/api/locket/repository?' + new URLSearchParams({ viewId: view.id, format: 'csv' }))).text())
  assert.deepEqual(csv[0], ['Cost center','Budget','Agreement','Data processing','Score','Memo'])
  assert.deepEqual(csv[1], ['Operations','$100.25','Visible processing','yes',"'-2.5","'=special\nmetadata"])
  assert.equal(csv.length, 2)
  const search = await (await viewer.request('/api/locket/search?q=' + encodeURIComponent('special\nmetadata'))).json()
  assert.deepEqual(search.results.map(r => r.id), [visible.id])
  assert.equal(search.results[0].match, null)
  assert.ok(!(await viewer.state()).customValues.some(v => v.agreement_id === hidden.id))
  for (const changed of [{ ...definition, columns: ['custom:unknown'] }, { ...definition, filters: [{ field: customKey(number), operator: 'contains', value: '2' }] }, { ...definition, filters: [{ field: customKey(date), operator: 'eq', value: '2027-02-30' }] }, { ...definition, filters: [{ field: customKey(ids.yes), operator: 'eq', value: 'maybe' }] }]) assert.equal((await viewer.request('/api/locket/repository?' + new URLSearchParams({ definition: JSON.stringify(changed) }))).status, 400)
  const unfiltered = await get(viewer, { definition: JSON.stringify({ query: '', filters: [], sort: { field: customKey(number), direction: 'desc' }, columns: ['title', customKey(number)] }) })
  assert.deepEqual(unfiltered.rows.map(r => r.id), [visible.id, missing.id])
  const own = (await viewer.state()).actor.id
  const report = await viewer.command('report.create', { name: 'Custom metadata report', viewId: view.id, groupField: customKey(ids.cost), frequency: 'weekly', format: 'csv', firstAt: '2027-01-01T09:00', recipients: [own] })
  const output = await (await viewer.request('/api/locket/reports/' + report.id)).json()
  assert.deepEqual(output.groups, [{ group: 'Operations', count: 1, value: 0, missing: 1 }])
  const reportCsv = await (await viewer.request('/api/locket/reports/' + report.id + '?format=csv')).text()
  assert.match(reportCsv, /Cost center/); assert.match(reportCsv, /Visible processing/); assert.ok(!reportCsv.includes('Hidden processing'))
  const pdf = await viewer.request('/api/locket/reports/' + report.id + '?format=pdf')
  assert.equal(pdf.status, 200); assert.equal(pdf.headers.get('content-type'), 'application/pdf')
  const { extractText } = await import('unpdf')
  const pdfText = (await extractText(new Uint8Array(await pdf.arrayBuffer()), { mergePages: true })).text
  assert.match(pdfText, /Cost center/); assert.match(pdfText, /Visible processing/); assert.ok(!pdfText.includes('Hidden processing'))
  await h.owner.command('access.set', { agreementId: hidden.id, operatorId: own, grant: 'grant' })
  assert.deepEqual((await get(viewer, { viewId: view.id })).rows.map(r => r.id), [hidden.id, visible.id])
  await h.owner.command('access.set', { agreementId: hidden.id, operatorId: own, grant: 'revoke' })
  assert.deepEqual((await get(viewer, { viewId: view.id })).rows.map(r => r.id), [visible.id])
}

async function citedMetadataProposals(t) {
  const h = await installation(); t.after(() => h.close())
  const agent = await h.invite('custom-proposals-agent@example.test', 'agent')
  const viewer = await h.invite('custom-family-viewer@example.test', 'viewer')
  const ids = await metadataFields(h.owner)
  const root = await metadataAgreement(h.owner, { title: 'Master processing' })
  const child = await metadataAgreement(h.owner, { title: 'Amended processing', parentId: root.id, restricted: true })
  const payload = { agreementId: child.id, versionId: child.versionId, values: { [ids.yes]: true, [ids.cost]: 'Finance' }, citation: { quote: 'Cost center: Operations.', start: metadataText.indexOf('Cost center'), end: metadataText.indexOf('Cost center') + 'Cost center: Operations.'.length } }
  await agent.command('proposal.prepare', { kind: 'custom_fields', payload, evidence: ['Document passage'] }, { error: 'NOT_FOUND' })
  await h.owner.command('access.set', { agreementId: child.id, operatorId: agent.id, grant: 'grant' })
  const proposal = await agent.command('proposal.prepare', { kind: 'custom_fields', payload, evidence: ['Document passage'] })
  assert.ok(!(await h.owner.state()).customValues.some(v => v.agreement_id === child.id))
  await agent.command('proposal.decide', { proposalId: proposal.id, decision: 'approve' }, { error: 'FORBIDDEN' })
  await viewer.command('proposal.decide', { proposalId: proposal.id, decision: 'approve' }, { error: 'NOT_FOUND' })
  await h.owner.command('proposal.decide', { proposalId: proposal.id, decision: 'approve', values: { [ids.yes]: true, [ids.cost]: 'Operations' } })
  let state = await h.owner.state()
  assert.equal(JSON.parse(state.customValues.find(v => v.agreement_id === child.id && v.field_id === ids.cost).value), 'Operations')
  const source = state.terms.find(t => t.agreement_id === child.id && t.key === customKey(ids.cost))
  assert.equal(JSON.parse(source.value), 'Operations'); assert.equal(JSON.parse(source.citation).quote, payload.citation.quote)
  await h.owner.command('family.term', { agreementId: root.id, version: state.agreements.find(a => a.id === root.id).version, termId: source.id })
  const family = await (await h.owner.request('/api/locket/families/' + root.id)).json()
  assert.equal(family.governing[0].stale, false); assert.equal(family.governing[0].source.id, child.id)
  assert.equal((await (await viewer.request('/api/locket/families/' + root.id)).json()).governing.length, 0)
  state = await h.owner.state()
  await h.owner.command('field.values.set', { agreementId: child.id, expectedVersion: state.agreements.find(a => a.id === child.id).version, values: { [ids.cost]: 'Finance' } })
  assert.equal((await (await h.owner.request('/api/locket/families/' + root.id)).json()).governing[0].stale, true)
  const stale = await agent.command('proposal.prepare', { kind: 'custom_fields', payload, evidence: ['Document passage'] })
  state = await h.owner.state()
  await h.owner.command('field.values.set', { agreementId: child.id, expectedVersion: state.agreements.find(a => a.id === child.id).version, values: { [ids.yes]: false } })
  await h.owner.command('proposal.decide', { proposalId: stale.id, decision: 'approve' }, { error: 'STALE' })
  await agent.command('proposal.prepare', { kind: 'custom_fields', payload: { ...payload, citation: { ...payload.citation, quote: 'Invented passage' } }, evidence: ['No matching source'] }, { error: 'CITATION' })
}

async function requiredMetadata(t) {
  const h = await installation(); t.after(() => h.close())
  const review = (await h.owner.command('field.save', fieldSpec('Review owner note', 'text', { requiredStages: ['in_review'] }))).id
  const signature = (await h.owner.command('field.save', fieldSpec('Signing code', 'text', { requiredStages: ['out_for_signature'] }))).id
  const execution = (await h.owner.command('field.save', fieldSpec('Filing code', 'text', { requiredStages: ['executed'] }))).id
  const a = await metadataAgreement(h.owner)
  const row = async () => (await h.owner.state()).agreements.find(x => x.id === a.id)
  const set = async values => h.owner.command('field.values.set', { agreementId: a.id, expectedVersion: (await row()).version, values })
  await h.owner.command('agreement.submit', { agreementId: a.id, version: (await row()).version }, { error: 'FIELDS' })
  await set({ [review]: 'Reviewed' })
  await h.owner.command('agreement.submit', { agreementId: a.id, version: (await row()).version })
  const approve = async () => h.owner.command('approval.decide', { agreementId: a.id, version: (await row()).version, versionId: a.versionId, kind: 'commercial', decision: 'approved' })
  await approve()
  const prepare = async () => h.owner.command('package.prepare', { agreementId: a.id, version: (await row()).version, provider: 'docusign', recipients: [{ name: 'Olive Owner', email: 'owner@example.test', action: 'sign' }] })
  let pkg = await prepare()
  const send = async error => h.owner.command('package.sent', { agreementId: a.id, version: (await row()).version, packageId: pkg.packageId, envelopeId: 'synthetic-locket-1' }, error ? { error } : {})
  await send('FIELDS')
  assert.equal((await h.owner.state()).packages.find(p => p.id === pkg.packageId).status, 'prepared')
  await set({ [signature]: 'Approved signing' })
  await approve(); pkg = await prepare(); await send()
  const bytes = Buffer.from(await (await h.owner.request('/api/locket/files/' + pkg.pdfArtifactId)).arrayBuffer())
  const execute = async error => h.owner.command('execution.record', { agreementId: a.id, version: (await row()).version, envelopeId: 'synthetic-locket-1', executedOn: '2026-10-17', documentConfirmed: true, signers: [{ name: 'Olive Owner', email: 'owner@example.test' }], signed: file('signed.pdf', bytes), certificate: file('certificate.pdf', pdf('Completion certificate')) }, error ? { error } : {})
  await execute('FIELDS')
  assert.equal((await h.owner.state()).executions.length, 0)
  await set({ [execution]: 'Archived' })
  assert.equal((await execute()).status, 'reconciled')
  assert.equal((await row()).status, 'executed')
}


test('REPO-009 current group and department grants intersect restricted access and hide fields before all repository projections',async t=>{
 const clock=Date.parse('2026-10-25T12:00:00Z')
 const h=await installation({bindings:{TEST_NOW:String(clock)}});t.after(()=>h.close())
 const sales=await h.invite('synthetic-locket-sales@example.test','viewer'),outside=await h.invite('synthetic-locket-outside@example.test','viewer')
 const counsel=await h.invite('synthetic-locket-counsel@example.test','counsel')
 const group=await h.owner.command('audience.save',{name:'Sales',kind:'group',memberIds:[sales.id]})
 const dept=await h.owner.command('audience.save',{name:'Sales department',kind:'department',memberIds:[]})
 const hr=await h.owner.command('audience.save',{name:'HR department',kind:'department',memberIds:[]})
 const budget=await h.owner.command('field.save',fieldSpec('Pricing budget','money',{agreementTypes:['customer']}))
 const ids=[]
 for(const [i,type,department]of [[1,'customer',dept.id],[2,'supplier',dept.id],[3,'customer',hr.id]]){
  const made=await h.owner.command('request.create',{title:'synthetic-locket-'+i,type,restricted:i===1,value:'748392.56',...(type==='customer'?{customValues:{[budget.id]:'12345.67'}}:{}),party:{name:'synthetic-locket-party-'+i,kind:type},file:file('pricing-schedule-'+i+'.pdf',pdf('Confidential pricing 748392.56 '+i)),text:'Confidential pricing 748392.56 '+i})
  const a=(await h.owner.state()).agreements.find(a=>a.id===made.id)
  await h.owner.command('agreement.department',{agreementId:a.id,version:a.version,departmentId:department});ids.push(a.id)
 }
 await h.owner.command('access.set',{agreementId:ids[0],operatorId:sales.id,grant:'grant'})
 const state=await h.owner.state(),source=state.artifacts.find(f=>f.agreement_id===ids[0]),bytes=Buffer.from(await(await h.owner.request('/api/locket/files/'+source.id)).arrayBuffer())
 const definition={query:'',filters:[],sort:{field:'title',direction:'asc'},columns:['title','value','custom:'+budget.id,'owner']}
 const shared=await h.owner.command('view.save',{name:'Sales agreements',definition,sharedRoles:[],sharedGroups:[group.id]})
 assert.ok((await sales.state()).savedViews.some(v=>v.id===shared.id))
 assert.ok(!(await outside.state()).savedViews.some(v=>v.id===shared.id))
 await sales.command('notification.preferences',{inApp:true,email:true,digest:true,timezone:'America/New_York'})
 const a=state.agreements.find(a=>a.id===ids[0])
 await h.owner.command('comment.add',{agreementId:a.id,versionId:a.current_version_id,body:'Confidential pricing 748392.56',mentionIds:[sales.id]})
 const policy={version:0,enabled:true,grants:[{audienceId:group.id,types:['customer'],departmentIds:[dept.id]}],hiddenFields:[{role:'viewer',fields:['value','pricing_schedules','custom:'+budget.id]}]}
 const report=await sales.command('report.create',{name:'Sales private report',viewId:shared.id,groupField:'type',frequency:'weekly',format:'csv',firstAt:'2026-11-01T09:00',recipients:[sales.id]})
 const privateDefinition={...definition,columns:['title','owner']}
 await outside.command('view.save',{name:'Unowned group',definition:privateDefinition,sharedRoles:[],sharedGroups:[group.id]},{error:'FORBIDDEN'})
 assert.ok(!(await outside.state()).savedViews.some(v=>v.name==='Unowned group'),'refused sharing saves no definition')
 const ownShare=await sales.command('view.save',{name:'Own group',definition:privateDefinition,sharedRoles:[],sharedGroups:[group.id]})
 assert.ok((await sales.state()).savedViews.some(v=>v.id===ownShare.id))
 await sales.command('view.delete',{id:ownShare.id,version:ownShare.version})
 await outside.command('repository.access',policy,{error:'FORBIDDEN'})
 await counsel.command('repository.access',policy,{error:'FORBIDDEN'})
 await h.owner.command('repository.access',policy)
 await h.owner.command('repository.access',policy,{error:'STALE'})
 for(const reader of [h.owner,counsel]){
  const full=await reader.state()
  assert.deepEqual(full.agreements.map(a=>a.id).sort(),[...ids].sort())
  assert.equal(full.agreements.find(a=>a.id===ids[0]).value_cents,74839256)
  assert.equal(JSON.parse(full.customValues.find(v=>v.agreement_id===ids[0]&&v.field_id===budget.id).value),1234567)
  assert.deepEqual(Buffer.from(await(await reader.request('/api/locket/files/'+source.id)).arrayBuffer()),bytes)
 }
 const policyAudit=(await h.owner.state()).audit.filter(a=>a.action==='repository.access')
 assert.equal(policyAudit.length,1,'refused policy changes create no successful change event')
 assert.equal(policyAudit[0].actor_id,state.actor.id)
 assert.equal(policyAudit[0].actor_role,'owner')
 const policyDiff=JSON.parse(policyAudit[0].summary)
 assert.deepEqual(policyDiff.before,{enabled:false,grants:[],hiddenFields:[]})
 assert.deepEqual(policyDiff.after,{enabled:policy.enabled,grants:policy.grants,hiddenFields:policy.hiddenFields})
 const auditCsv=await(await counsel.request('/api/locket/audit?format=csv&action=repository.access')).text()
 const policyRows=csvRecords(auditCsv)
 assert.deepEqual(JSON.parse(policyRows[1][7]),policyDiff)
 const departmentAudit=(await h.owner.state()).audit.find(e=>e.action==='agreement.department'&&e.agreement_id===ids[0])
 assert.deepEqual(JSON.parse(departmentAudit.summary),{before:{departmentId:null},after:{departmentId:dept.id}})
 assert.ok(!(await outside.state()).audit.some(e=>['repository.access','agreement.department'].includes(e.action)))
 let s=await sales.state()
 const restrictedRead=(await h.owner.state()).audit.find(a=>a.action==='agreement.view'&&a.agreement_id===ids[0]&&a.actor_id===sales.id)
 assert.ok(restrictedRead,'structured restricted reads retain an attributed audit')
 assert.equal(restrictedRead.actor_role,'viewer')
 assert.deepEqual(s.agreements.map(a=>a.id),[ids[0]])
 assert.deepEqual((await outside.state()).agreements,[])
 for(const key of ['value_cents','original_cents','usd_rate','currency'])assert.ok(!(key in s.agreements[0]),key+' must be absent')
 assert.deepEqual(s.customValues,[]);
 assert.deepEqual(s.artifacts,[]);assert.deepEqual(s.comments,[]);assert.deepEqual(s.requestForms,[]);assert.deepEqual(s.audit,[])
 assert.ok(s.versions.every(v=>v.text===null&&v.fields===null))
 const result=await get(sales,{viewId:shared.id})
 assert.deepEqual(result.columns.map(c=>c.id),['title','owner'])
 assert.deepEqual(result.rows.map(r=>r.id),[ids[0]])
 assert.ok(!('value' in result.rows[0].values))
 const departmentDefinition={...definition,query:'Sales department',filters:[{field:'department',operator:'eq',value:'sales DEPARTMENT'}],sort:{field:'department',direction:'asc'},columns:['title','department','value']}
 const departmentView=await h.owner.command('view.save',{name:'Department customer records',definition:departmentDefinition,sharedRoles:[],sharedGroups:[group.id]})
 const departmentRows=await get(sales,{viewId:departmentView.id})
 assert.deepEqual(departmentRows.rows.map(r=>r.id),[ids[0]])
 assert.deepEqual(departmentRows.rows[0].values,{title:'synthetic-locket-1',department:'Sales department'})
 const departmentCsv=await(await sales.request('/api/locket/repository?viewId='+departmentView.id+'&format=csv')).text()
 assert.ok(departmentCsv.includes('"Department"'));assert.ok(departmentCsv.includes('"Sales department"'));assert.ok(!departmentCsv.includes('748392'))
 assert.deepEqual((await(await sales.request('/api/locket/search?definition='+encodeURIComponent(JSON.stringify(departmentDefinition)))).json()).results.map(r=>r.id),[ids[0]])
 assert.equal((await sales.state()).agreements[0].department,'Sales department')

 const csv=await(await sales.request('/api/locket/repository?viewId='+shared.id+'&format=csv')).text()
 assert.ok(csv.includes('synthetic-locket-1'));assert.ok(!csv.includes('748392'));assert.ok(!csv.includes('Value (USD)'))
 for(const q of ['748392','12345','Confidential pricing'])assert.deepEqual((await(await sales.request('/api/locket/search?q='+encodeURIComponent(q))).json()).results,[])
 assert.equal((await(await sales.request('/api/locket/search?q=synthetic-locket-1')).json()).results.length,1)
 for(const def of [{...definition,filters:[{field:'value',operator:'gte',value:'1'}]},{...definition,sort:{field:'value',direction:'desc'}}]){
  const r=await sales.request('/api/locket/repository?definition='+encodeURIComponent(JSON.stringify(def)));assert.equal(r.status,403);assert.equal((await r.json()).error.code,'FIELD_ACCESS')
 }
 for(const suffix of ['', '?format=csv', '?format=pdf'])assert.equal((await sales.request('/api/locket/reports/'+report.id+suffix)).status,403)
 assert.equal((await sales.request('/api/locket/files/'+source.id)).status,403)
 assert.equal((await sales.request('/api/locket/compare?from='+a.current_version_id+'&to='+a.current_version_id)).status,403)
 await sales.command('request.update',{agreementId:a.id,version:a.version,value:'1'},{error:'FIELD_ACCESS'})
 await h.owner.command('access.set',{agreementId:ids[1],operatorId:sales.id,grant:'grant'})
 assert.ok(!(await sales.state()).agreements.some(a=>a.id===ids[1]),'an explicit grant cannot bypass the group type rule')
 assert.deepEqual(Buffer.from(await(await h.owner.request('/api/locket/files/'+source.id)).arrayBuffer()),bytes)
 assert.ok((await sales.state()).notifications.items.some(n=>n.agreement_id===ids[0]&&n.kind==='mention'))
 const item=s.notifications.items.find(n=>n.kind==='mention')
 await h.owner.command('repository.access',{...policy,version:1,grants:[]})
 assert.deepEqual((await sales.state()).agreements,[],'policy changes apply to the next open-session request')
 await h.owner.command('repository.access',{...policy,version:2})
 assert.deepEqual((await sales.state()).agreements.map(a=>a.id),[ids[0]])
 await h.owner.command('audience.save',{id:group.id,version:group.version,name:'Sales',kind:'group',memberIds:[]})
 await sales.command('view.save',{name:'Revoked group',definition:privateDefinition,sharedRoles:[],sharedGroups:[group.id]},{error:'FORBIDDEN'})
 s=await sales.state();assert.deepEqual(s.agreements,[]);assert.deepEqual(s.savedViews,[]);assert.deepEqual(s.notifications.items,[])
 const guessed=await sales.request('/api/locket/repository?viewId='+shared.id);assert.equal(guessed.status,404)
 await sales.command('view.pin',{viewId:shared.id,pinned:true},{error:'NOT_FOUND'})
 await sales.command('notification.read',{id:item.id},{error:'NOT_FOUND'})
 const calls=h.mails.length;await h.scheduled(clock+86400000);assert.equal(h.mails.length,calls)
 const archive=await(await h.owner.request('/api/locket/export')).json()
 assert.equal(archive.records.lk_repository_policy.length,1);assert.equal(archive.records.lk_view_groups.length,2)
 assert.equal(archive.records.lk_agreement_departments.length,3)
 assert.equal(archive.records.lk_notifications.find(n=>n.id===item.id).email_status,'cancelled')
 const classified=(await h.owner.state()).agreements.find(a=>a.id===ids[0])
 await h.owner.command('request.update',{agreementId:classified.id,version:classified.version,restricted:false})
 const classificationRows=csvRecords(await(await counsel.request('/api/locket/audit?format=csv&action=agreement.classification')).text())
 assert.deepEqual(JSON.parse(classificationRows[1][7]),{before:{restricted:true},after:{restricted:false}})
 await repositoryPolicyJourney(h)
 await repositoryExceptionsJourney(h)
})

test('REPO-011 reviewed bulk changes preserve custody, reassign open work, round-trip exact CSV differences and revert with history', async t => {
 const h=await installation();t.after(()=>h.close())
 const {ids,originals}=await repositoryBulkFixture(h.owner)
 const colleague=await h.invite('synthetic-locket-901@example.test','approver'),viewer=await h.invite('synthetic-locket-902@example.test','viewer')
 const own=(await h.owner.state()).actor.id
 const sales=await h.owner.command('audience.save',{name:'Sales',kind:'department',memberIds:[]})
 const finance=await h.owner.command('audience.save',{name:'Finance',kind:'group',memberIds:[colleague.id]})
 const obligations=[]
 for(const id of ids.slice(0,3)){
  const o=await h.owner.command('obligation.add',{agreementId:id,description:'Deliver synthetic evidence',ownerId:own,dueDate:'2027-05-01',recurrence:'none',citation:{quote:'Agreed terms.'}})
  await h.owner.command('obligation.update',{agreementId:id,obligationId:o.id,action:'confirm'});obligations.push(o.id)
 }
 const terms={effective_date:'2026-01-01',end_date:'2027-12-31',auto_renew:'no',notice_days:'30',governing_law:'New York',payment_terms:'Net 30'}
 const termProposal=await h.owner.command('proposal.prepare',{kind:'terms',payload:{agreementId:ids[0],terms:Object.entries(terms).map(([key,value])=>({key,value,citation:{quote:'Agreed terms.'}}))},evidence:['Synthetic original, page 1']})
 await h.owner.command('proposal.decide',{proposalId:termProposal.id,decision:'approve'})
 const reminders=await h.owner.command('renewal.bulk.preview',{agreementIds:[ids[0]],ownerId:own,offsets:[7]})
 assert.equal(reminders.tracked.length,1,'the fixture must have a live confirmed reminder before reassignment')
 await h.owner.command('renewal.bulk.apply',{previewId:reminders.id})
 const definition={query:'synthetic-locket-',filters:[{field:'status',operator:'eq',value:'imported'}],sort:{field:'title',direction:'asc'},columns:['title','type','owner']}
 const saved=await h.owner.command('view.save',{name:'Synthetic imported repository',definition,sharedRoles:[]})
 const department=await prepareBulk(h.owner,{viewId:saved.id},{changes:{department:sales.id}})
 assert.equal(department.changed,8);assert.ok((await h.owner.state()).agreementDepartments.length===0)
 await applyBulk(h.owner,department.operationId)
 assert.equal((await h.owner.state()).agreementDepartments.filter(d=>d.department_id===sales.id).length,8)
 const reassign=await prepareBulk(h.owner,ids.slice(0,3),{changes:{owner:colleague.id}})
 await applyBulk(h.owner,reassign.operationId)
 let state=await h.owner.state()
 assert.ok(ids.slice(0,3).every(id=>state.agreements.find(a=>a.id===id).owner_id===colleague.id))
 assert.ok(obligations.every(id=>state.obligations.find(o=>o.id===id).owner_id===colleague.id))
 assert.equal(state.reminderSchedules.find(r=>r.agreement_id===ids[0]).owner_id,colleague.id)
 assert.equal(state.reminderSchedules.find(r=>r.agreement_id===ids[0]).schedule_status,'scheduled')
 const group=await prepareBulk(h.owner,ids.slice(0,2),{changes:{groups:[finance.id]}})
 await applyBulk(h.owner,group.operationId)
 assert.ok(!(await viewer.state()).agreements.some(a=>ids.slice(0,2).includes(a.id)))
 assert.ok((await colleague.state()).agreements.some(a=>a.id===ids[0]))
 const selection=await h.owner.command('repository.bulk.select',{agreementIds:ids.slice(0,3)})
 const zipResponse=await h.owner.request(`/api/locket/repository/bulk?operationId=${selection.operationId}&format=zip`)
 assert.equal(zipResponse.status,200)
 const zip=unzipStored(await zipResponse.arrayBuffer()),manifest=JSON.parse(zip.get('manifest.json').toString())
 assert.equal(manifest.agreements.length,3);assert.equal(manifest.files.length,3)
 for(const f of manifest.files){assert.equal(digest(zip.get(f.path)),f.sha256);assert.deepEqual(zip.get(f.path),originals.get(f.agreement_id))}
 const csvResponse=await h.owner.request(`/api/locket/repository/bulk?operationId=${selection.operationId}&format=csv`)
 assert.equal(csvResponse.status,200)
 const records=csvRecords(await csvResponse.text()),type=records[0].indexOf('type')
 records[1][type]='nda';records[2][type]='nda'
 await h.owner.command('repository.bulk.preview',{operationId:selection.operationId,csv:writeCsv(records)})
 const csvReview=await reviewBulk(h.owner,selection.operationId)
 assert.equal(csvReview.changed,2);assert.equal(csvReview.skipped,0)
 assert.ok(csvReview.rows.filter(r=>Object.keys(r.diff).length).every(r=>Object.keys(r.diff).join(',')==='type'))
 assert.equal((await h.owner.state()).agreements.filter(a=>a.type==='nda').length,0)
 await applyBulk(h.owner,selection.operationId)
 assert.equal((await h.owner.state()).agreements.filter(a=>a.type==='nda').length,2)
 await h.owner.command('repository.bulk.revert',{operationId:department.operationId})
 const reverted=await applyBulk(h.owner,department.operationId)
 assert.equal(reverted.reverted,8);assert.equal(reverted.skipped,0)
 state=await h.owner.state();assert.equal(state.agreementDepartments.length,0)
 assert.ok(state.agreements.filter(a=>ids.slice(0,3).includes(a.id)).every(a=>a.owner_id===colleague.id))
 for(const id of ids){assert.ok(state.audit.some(a=>a.agreement_id===id&&a.action==='repository.bulk.apply'&&a.summary.includes(department.operationId)));assert.ok(state.audit.some(a=>a.agreement_id===id&&a.action==='repository.bulk.revert'))}
 const archive=await(await h.owner.request('/api/locket/export')).json()
 assert.ok(archive.records.lk_repository_bulk.some(o=>o.id===department.operationId))
 assert.equal(archive.records.lk_repository_bulk_items.filter(i=>i.operation_id===department.operationId).length,8)
})

test('REPO-011 SEC-001 rejects viewers and direct agent writes, skips stale records, enforces field roles and requires human review of proposals', async t => {
 const h=await installation();t.after(()=>h.close())
 const {ids}=await repositoryBulkFixture(h.owner,3)
 const viewer=await h.invite('synthetic-locket-903@example.test','viewer'),agent=await h.invite('synthetic-locket-904@example.test','agent'),requester=await h.invite('synthetic-locket-905@example.test','requester')
 for(const client of [viewer,agent])for(const type of ['repository.bulk.select','repository.bulk.preview','repository.bulk.review','repository.bulk.next','repository.bulk.revert'])await client.command(type,{agreementIds:ids,operationId:'not-owned',changes:{type:'nda'}},{error:'FORBIDDEN'})
 const selected=await h.owner.command('repository.bulk.select',{agreementIds:ids})
 const current=(await h.owner.state()).agreements.find(a=>a.id===ids[0])
 await h.owner.command('agreement.entity',{agreementId:ids[0],version:current.version,entityId:'unknown'},{error:'INVALID'})
 await h.owner.command('term.propose',{agreementId:ids[0],key:'governing_law',value:'New York',citation:{quote:'Agreed terms.'}})
 await h.owner.command('repository.bulk.preview',{operationId:selected.operationId,changes:{type:'nda'}})
 await reviewBulk(h.owner,selected.operationId)
 const applied=await applyBulk(h.owner,selected.operationId)
 assert.equal(applied.applied,2);assert.equal(applied.skipped,1)
 assert.equal((await h.owner.state()).agreements.find(a=>a.id===ids[0]).type,'supplier')
 assert.match(applied.rows.find(r=>r.agreementId===ids[0]).reason,/changed after selection/)
 const custom=await h.owner.command('field.save',{name:'Synthetic cost',kind:'money',agreementTypes:['supplier','nda'],helpText:'Synthetic metadata',requiredStages:[],editRoles:['owner'],options:[]})
 const ownerChange=await prepareBulk(h.owner,ids,{changes:{['custom:'+custom.id]:'10.01'}})
 await applyBulk(h.owner,ownerChange.operationId)
 assert.ok((await h.owner.state()).customValues.every(v=>JSON.parse(v.value)===1001))
 const denied=await prepareBulk(requester,ids,{changes:{['custom:'+custom.id]:'20.02'}})
 assert.equal(denied.changed,0);assert.equal(denied.skipped,3)
 assert.equal((await h.owner.state()).customValues.length,3)
 const proposed=await agent.command('repository.bulk.propose',{agreementIds:ids,changes:{['custom:'+custom.id]:'30.03'},evidence:['Synthetic original budget correction'],assumptions:'Human checks the corrected budget.'})
 assert.equal(proposed.status,'proposed');assert.ok((await h.owner.state()).customValues.every(v=>JSON.parse(v.value)===1001))
 for(const action of ['repository.bulk.next','repository.bulk.revert','repository.bulk.proposal.decide'])await agent.command(action,{operationId:proposed.operationId,decision:'review'},{error:'FORBIDDEN'})
 assert.equal((await agent.request(`/api/locket/repository/bulk?operationId=${proposed.operationId}&format=zip`)).status,403)
 const pending=await(await h.owner.request('/api/locket/repository/bulk')).json()
 assert.ok(pending.operations.some(o=>o.id===proposed.operationId))
 await h.owner.command('repository.bulk.proposal.decide',{operationId:proposed.operationId,decision:'review'})
 const review=await reviewBulk(h.owner,proposed.operationId);assert.equal(review.changed,3)
 await applyBulk(h.owner,proposed.operationId)
 assert.ok((await h.owner.state()).customValues.every(v=>JSON.parse(v.value)===3003))
 const rejecting=await agent.command('repository.bulk.propose',{agreementIds:ids,changes:{type:'other'},evidence:['Synthetic repository classification review']})
 await h.owner.command('repository.bulk.proposal.decide',{operationId:rejecting.operationId,decision:'reject'})
 assert.equal((await bulkView(h.owner,rejecting.operationId)).status,'rejected')
 await h.owner.command('repository.bulk.next',{operationId:rejecting.operationId},{error:'STATUS'})
 const entity=await h.owner.command('entity.save',{legalName:'synthetic-locket-906',entityType:'Corporation',formation:'Delaware',registeredAddress:'1 Synthetic Street',noticeAddress:'1 Synthetic Street',currency:'USD',timezone:'America/New_York',signatories:[]})
 const entities=await prepareBulk(h.owner,ids,{changes:{entity:entity.id}})
 await applyBulk(h.owner,entities.operationId)
 assert.ok((await h.owner.state()).agreements.every(a=>a.entity_id===entity.id))
 const clearing=await prepareBulk(h.owner,ids,{changes:{entity:null}})
 assert.equal(clearing.skipped,3);assert.equal(clearing.changed,0)
 const envelope='synthetic-locket-907',signed=pdf('Synthetic signed document'),certificate=pdf('Synthetic imported certificate evidence')
 const imported=await h.owner.command('import.preview',{kit:'docusign-archive',entityId:entity.id,label:'Synthetic file custody',dateFormat:'iso',manifest:file('synthetic-locket-907.csv',Buffer.from('Envelope ID,Subject,Status,Completed On,Counterparty,Agreement Type,Recipient Name,Recipient Email\r\n'+envelope+',synthetic-locket-907,Completed,2026-01-01,synthetic-locket-908,Supplier,Synthetic Person,synthetic-locket-908@example.test\r\n')),files:[{path:envelope+'/Agreement.pdf',base64:signed.toString('base64')},{path:envelope+'/Summary.pdf',base64:certificate.toString('base64')}]})
 const batch=(await h.owner.state()).imports.find(b=>b.id===imported.batchId)
 await h.owner.command('import.apply',{batchId:batch.id,version:batch.version,fingerprint:batch.fingerprint})
 const importedId=(await h.owner.state()).agreements.find(a=>a.title==='synthetic-locket-907').id
 const custody=await h.owner.command('repository.bulk.select',{agreementIds:[ids[0],importedId]})
 const filesResponse=await h.owner.request(`/api/locket/repository/bulk?operationId=${custody.operationId}&format=zip`)
 assert.equal(filesResponse.status,200)
 const files=unzipStored(await filesResponse.arrayBuffer()),manifest=JSON.parse(files.get('manifest.json').toString())
 assert.deepEqual(manifest.files.map(f=>f.role).sort(),['certificate','original','signed'])
 for(const f of manifest.files)assert.equal(digest(files.get(f.path)),f.sha256)
 assert.deepEqual(files.get(manifest.files.find(f=>f.role==='signed').path),signed)
 assert.deepEqual(files.get(manifest.files.find(f=>f.role==='certificate').path),certificate)
 assert.equal((await h.request('/api/locket/repository/bulk')).status,401)
})

test('Counsel-approved renditions preserve originals and scope every read to the current policy and version',async t=>{
 const h=await installation();t.after(()=>h.close())
 const sales=await h.invite('synthetic-locket-redacted@example.test','viewer')
 const counsel=await h.invite('synthetic-locket-reviewer@example.test','counsel')
 const unnamed=await h.invite('synthetic-locket-unnamed@example.test','requester')
 const made=await h.owner.command('request.create',{title:'synthetic-locket-redaction',type:'customer',value:'748392',party:{name:'synthetic-locket-redaction-party',kind:'customer'},file:file('original.pdf',pdf('Secret 748392')),text:'Secret 748392'})
 const read=async()=>{const s=await h.owner.state();return {s,a:s.agreements.find(a=>a.id===made.id)}}
 let {s,a}=await read()
 const source=s.artifacts.find(f=>f.version_id===a.current_version_id),original=Buffer.from(await(await h.owner.request('/api/locket/files/'+source.id)).arrayBuffer())
 const policy={version:0,enabled:false,grants:[],hiddenFields:[{role:'viewer',fields:['value']},{role:'requester',fields:['value']}]}
 await h.owner.command('repository.access',policy)
 const payload={agreementId:a.id,version:a.version,versionId:a.current_version_id,originalId:source.id,file:file('redacted.pdf',pdf('Approved public terms')),text:'Approved public terms'}
 await sales.command('rendition.upload',payload,{error:'FIELD_ACCESS'})
 const rendition=await h.owner.command('rendition.upload',payload)
 assert.notEqual(rendition.originalSha256,rendition.renditionSha256)
 assert.equal((await sales.request('/api/locket/files/'+rendition.artifactId)).status,403)
 await h.owner.command('rendition.approve',{agreementId:a.id,version:a.version,id:rendition.id,revision:1,roles:['viewer']},{error:'FORBIDDEN'})
 await counsel.command('rendition.approve',{agreementId:a.id,version:a.version,id:rendition.id,revision:1,roles:['viewer']})
 assert.equal((await unnamed.request('/api/locket/files/'+rendition.artifactId)).status,403,'approval names only the viewer role')
 assert.ok((await unnamed.state()).versions.every(v=>v.text===null))
 const downloaded=await sales.request('/api/locket/files/'+rendition.artifactId)
 assert.equal(downloaded.status,200);assert.equal(downloaded.headers.get('x-locket-sha256'),rendition.renditionSha256)
 assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),pdf('Approved public terms'))
 assert.equal((await sales.request('/api/locket/files/'+source.id)).status,403)
 let projected=await sales.state()
 assert.deepEqual(projected.artifacts.map(f=>f.id),[rendition.artifactId])
 assert.equal(projected.versions.find(v=>v.id===a.current_version_id).text,'Approved public terms')
 assert.deepEqual((await(await sales.request('/api/locket/search?q=748392')).json()).results,[])
 assert.equal((await(await sales.request('/api/locket/search?q=public')).json()).results.length,1)
 assert.deepEqual(Buffer.from(await(await h.owner.request('/api/locket/files/'+source.id)).arrayBuffer()),original)
 const firstVersion=a.current_version_id
 await h.owner.command('version.upload',{agreementId:a.id,version:a.version,kind:'upload',file:file('second.pdf',pdf('New secret 748392')),text:'New secret 748392'})
 ;({s,a}=await read())
 assert.equal((await sales.request('/api/locket/files/'+rendition.artifactId)).status,403,'new version withholds old renditions too')
 assert.deepEqual((await sales.state()).artifacts,[])
 const secondSource=s.artifacts.find(f=>f.version_id===a.current_version_id&&f.role==='original')
 const next=await counsel.command('rendition.upload',{...payload,version:a.version,versionId:a.current_version_id,originalId:secondSource.id,file:file('second-redacted.pdf',pdf('Approved revised public terms')),text:'Approved revised public terms'})
 await counsel.command('rendition.approve',{agreementId:a.id,version:a.version,id:next.id,revision:1,roles:['viewer']})
 const comparison=await sales.request('/api/locket/compare?from='+firstVersion+'&to='+a.current_version_id)
 assert.equal(comparison.status,200)
 const diff=await comparison.json();assert.ok(JSON.stringify(diff).includes('revised public'));assert.ok(!JSON.stringify(diff).includes('748392'))
 await h.owner.command('repository.access',{...policy,version:1,hiddenFields:[{role:'viewer',fields:['value','pricing_schedules']}]})
 assert.equal((await sales.request('/api/locket/files/'+next.artifactId)).status,403,'policy change invalidates prior approvals')
 await counsel.command('rendition.approve',{agreementId:a.id,version:a.version,id:next.id,revision:2,roles:['viewer']})
 assert.equal((await sales.request('/api/locket/files/'+next.artifactId)).status,200)
 await h.owner.command('repository.access',{...policy,version:2,enabled:true})
 assert.equal((await sales.request('/api/locket/files/'+next.artifactId)).status,403)
 projected=await sales.state();assert.equal(projected.agreements.length,0)
 const archive=await(await h.owner.request('/api/locket/export')).json()
 assert.equal(archive.records.lk_redacted_renditions.length,2)
 assert.equal(archive.files.find(f=>f.id===source.id).sha256,rendition.originalSha256)
})
