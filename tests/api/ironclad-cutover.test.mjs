import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import test from 'node:test'
import { applyMove, reviewMove } from '../../scripts/move-in-ironclad.mjs'
import { file, pdf } from './files.mjs'
import { installation } from './harness.mjs'

const fixture = name => readFile(new URL('../fixtures/ironclad-cutover/' + name, import.meta.url))
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const id = n => (BigInt('0xf21a00000000000000000000') + BigInt(n)).toString(16)
const counterparties = ['Société L’Érable', '三日月物流', 'Açaí & Filhos, Ltda.', 'Müller „Nord“ GmbH', 'Åsheim Studio']
const material = s => ({
  agreements: s.agreements, artifacts: s.artifacts, versions: s.versions,
  executions: s.executions, terms: s.terms, customValues: s.customValues,
  operators: s.operators, notifications: s.notifications, imports: s.imports,
})

test('Ironclad cutover accounts for every file and row, provisions members silently and safely replays', async t => {
  const h = await installation({ bindings: { OWNER_EMAIL: 'cutover-owner@example.com' } })
  t.after(() => h.close())
  const before = await h.owner.state()
  const field = await h.owner.command('field.save', {
    name: 'Migration Notes', kind: 'text', agreementTypes: ['nda', 'amendment', 'supplier'],
    requiredStages: [], editRoles: ['owner', 'counsel'], options: [],
  })
  const entity = await h.owner.command('entity.save', {
    legalName: 'Harbor Alder LLC', entityType: 'LLC', formation: 'Washington, United States',
    registeredAddress: '1 Example Road, Seattle, WA', noticeAddress: '1 Example Road, Seattle, WA',
    currency: 'USD', timezone: 'America/Los_Angeles', signatories: [],
  })
  const users = await fixture('users.json')
  const sourceUsers = JSON.parse(users).Resources
  const input = {
    records: {
      label: 'Harbor Alder rehearsal', entityId: entity.id,
      manifest: file('repository.csv', await fixture('repository.csv')),
      archive: file('attachments.zip', await fixture('attachments.zip')),
      mapping: {
        types: { 'Master Services Agreement': 'supplier' },
        properties: { 'Migration Notes': 'custom:' + field.id },
      },
    },
    people: file('users.json', users),
  }
  const command = (type, payload, commandId) => h.owner.command(type, payload, { commandId })
  await h.owner.command('import.ironclad.people.preview', {
    manifest: file('partial.json', JSON.stringify({ ...JSON.parse(users), totalResults: 100 })),
  }, { error: 'IRONCLAD_USERS' })
  await h.owner.command('import.inspect', {
    label: 'Incomplete page', manifest: file('records.json', JSON.stringify({ count: 2, list: [] })),
  }, { error: 'IRONCLAD_RECORDS' })

  const plan = await reviewMove(command, input)
  const { receipt } = plan.archive
  assert.deepEqual(receipt.records, { in: 77, planned: 72, reportedNotCarried: 5 })
  assert.deepEqual(receipt.files, { in: 77, planned: 74, reportedNotCarried: 3 })
  assert.deepEqual(receipt.recordsNotCarried.map(r => [r.recordId || r.workflowId, r.outcome]), [
    [id(1), 'duplicate'], [id(74), 'missing'], [id(75), 'missing'],
    [id(1076), 'skip'], [id(77), 'skip'],
  ])
  assert.ok(receipt.recordsNotCarried.every(r => r.reasons[0]))
  assert.deepEqual(receipt.filesNotCarried.map(r => r.path).sort(), [id(75) + '/image.tiff', id(77) + '/Unfinished.pdf', 'unmatched/Unlinked.pdf'])
  assert.match(receipt.filesNotCarried.find(r => r.path.endsWith('/image.tiff')).reason, /Unsupported or unreadable/)
  assert.deepEqual(receipt.missingAttachments.map(r => [r.recordId, r.path]), [[id(74), 'Missing original.pdf']])
  assert.ok(receipt.journalOnlyFields.find(r => r.recordId === id(3)).fields.includes('related record ids'))
  assert.deepEqual(plan.roster.counts, { in: 87, planned: 84, carried: 0, reportedNotCarried: 3 })
  assert.deepEqual(plan.roster.rows.slice(-3).map(r => r.outcome), ['duplicate_row', 'source_conflict', 'source_conflict'])
  assert.deepEqual(plan.roster.rows[2].unmappedFields, ['timezone'])
  assert.deepEqual(plan.roster.rows[3].unmappedFields, ['groups'])
  const dry = await h.owner.state()
  assert.equal(dry.agreements.length, 0)
  assert.deepEqual(dry.operators, before.operators)
  await h.owner.command('import.ironclad.people.apply', { manifest: input.people, fingerprint: plan.roster.fingerprint }, { error: 'CONSENT' })
  await h.owner.command('import.ironclad.people.apply', { manifest: input.people, fingerprint: 'wrong', consent: true }, { error: 'STALE' })

  const report = []
  await applyMove(command, input, plan, entry => report.push(entry))
  assert.deepEqual(report[0].records, { in: 77, carried: 72, reportedNotCarried: 5 })
  assert.deepEqual(report[0].files, { in: 77, carried: 74, reportedNotCarried: 3 })
  assert.deepEqual(report[1].counts, { in: 87, planned: 0, carried: 84, reportedNotCarried: 3 })
  const s = await h.owner.state()
  assert.equal(s.agreements.length, 72)
  assert.equal(s.artifacts.filter(f => f.agreement_id).length, 74)
  assert.equal(s.versions.length, 72)
  assert.equal(s.executions.length, 72)
  assert.equal(s.terms.length, 144)
  assert.equal(s.customValues.length, 72)
  assert.equal(s.renewals.length, 0)
  assert.ok(s.executions.every(e => e.imported === 1 && e.status === 'needs_review'))
  for (const source of sourceUsers.slice(0, 84)) {
    const localId = report[1].rows.find(r => r.sourceId === source.id)?.operatorId
    const local = s.operators.find(o => o.id === localId)
    assert.deepEqual([local.name, local.email, local.status, local.role], [
      source.displayName, source.userName, source.active ? 'active' : 'inactive', 'viewer',
    ])
  }
  assert.deepEqual(h.mails, [])
  assert.equal((await h.db.prepare('SELECT count(*) n FROM oa_tokens').first()).n, 0)
  const replay = []
  await applyMove(command, input, plan, entry => replay.push(entry))
  assert.deepEqual(replay, report)
  assert.deepEqual(material(await h.owner.state()), material(s))
  assert.deepEqual(h.mails, [])

  const newReview = await h.owner.command('import.ironclad.people.preview', { manifest: input.people }, { commandId: randomUUID() })
  assert.equal(newReview.counts.carried, 84)
  assert.equal(newReview.counts.planned, 0)

  // A normal sign-in initiated by the user is separate from import. The test
  // harness intercepts its only message at the synthetic mail edge.
  const customer = await h.signIn(sourceUsers[0].userName)
  const customerId = (await customer.state()).actor.id
  await customer.command('import.ironclad.people.preview', { manifest: input.people }, { error: 'FORBIDDEN' })
  await customer.command('import.ironclad.people.apply', { manifest: input.people, fingerprint: plan.roster.fingerprint, consent: true }, { error: 'FORBIDDEN' })
  assert.equal((await customer.state()).agreements.length, 0)
  assert.equal((await customer.state()).operators.find(o => o.id === customerId).email, undefined)

  const sample = []
  for (const n of [1, 2, 3, 4, 5]) {
    const original = s.artifacts.find(f => f.source_id === id(n) && f.role === 'signed')
    await h.owner.command('access.set', { agreementId: original.agreement_id, operatorId: customerId, grant: 'grant' })
    sample.push(original)
  }
  const customerState = await customer.state()
  assert.equal(customerState.agreements.length, sample.length)
  assert.equal(customerState.imports.length, 0)
  for (const [i, f] of sample.entries()) {
    const n = i + 1
    const party = counterparties[i]
    const sourceType = n === 1 ? 'Master Services Agreement' : n === 2 ? 'Amendment' : 'Mutual NDA'
    for (const [state, viewer] of [[s, h.owner], [customerState, customer]]) {
      const a = state.agreements.find(a => a.id === f.agreement_id)
      assert.equal(a.title, sourceType + ' — ' + party + ' #' + n)
      assert.equal(a.type, n === 1 ? 'supplier' : n === 2 ? 'amendment' : 'nda')
      assert.equal(state.parties.find(p => p.id === a.party_id).name, party)
      assert.equal(a.status, 'imported')
      assert.equal(a.timezone, 'America/Los_Angeles')
      assert.equal(a.parent_id, n === 2 ? sample[0].agreement_id : null)
      assert.equal(a.relation, n === 2 ? 'amends' : null)
      const v = state.versions.find(v => v.id === a.current_version_id)
      assert.deepEqual(JSON.parse(v.fields).ironclad, { recordId: id(n), workflowId: id(1000 + n) })
      assert.deepEqual(state.terms.filter(t => t.agreement_id === a.id).map(t => [t.key, t.value, t.status]).sort(), [
        ['effective_date', '2024-03-01', 'proposed'], ['end_date', '2027-02-28', 'proposed'],
      ])
      const notes = state.customValues.find(v => v.agreement_id === a.id && v.field_id === field.id)
      assert.equal(JSON.parse(notes.value), n === 3
        ? ('Risk note, «revue».\n' + 'Prior email approved wording, pending local verification. '.repeat(45)).trimEnd()
        : 'Harbor Alder / notes for ' + party)
      assert.equal(f.filename, n === 5 ? 'Accord signé.pdf' : 'Agreement ' + n + '.pdf')
      const downloaded = await viewer.request('/api/locket/files/' + f.id)
      assert.equal(downloaded.status, 200)
      assert.equal(hash(Buffer.from(await downloaded.arrayBuffer())), hash(pdf('Harbor Alder agreement ' + n + '. Original repository document.')))
    }
  }
  assert.equal((await h.request('/api/locket/state')).status, 401)
})
