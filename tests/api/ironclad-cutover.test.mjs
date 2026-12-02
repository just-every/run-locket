import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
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
      [source.name.givenName, source.name.familyName].join(' '), source.userName, source.active ? 'active' : 'inactive', 'viewer',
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

test('Ironclad cutover review boundaries', async t => {
  const h = await installation()
  t.after(() => h.close())
  const command = (type, payload, commandId) => h.owner.command(type, payload, { commandId })
  const person = JSON.parse(await fixture('users.json')).Resources[0]
  const rosterFile = (rows, pageSize = rows.length) => file('users.json', JSON.stringify({
    schemas: ['urn:ietf:params:scim:api:messages:2.0:ListResponse'],
    totalResults: rows.length, Resources: rows, startIndex: 1, itemsPerPage: pageSize,
  }))
  const provision = async manifest => {
    const review = await command('import.ironclad.people.preview', { manifest })
    return command('import.ironclad.people.apply', { manifest, fingerprint: review.fingerprint, consent: true })
  }
  const records = (rows, files = []) => ({
    kit: 'ironclad-records', label: 'Review boundaries', manifest: file('records.json', JSON.stringify({ list: rows })), files,
  })
  const record = (id, attachments) => ({ id, type: 'NDA', name: id, attachments })
  const original = (path, content) => ({ path, base64: pdf(content).toString('base64') })
  const carry = async input => {
    const review = await reviewMove(command, { records: input })
    const reports = []
    await applyMove(command, { records: input }, review, report => reports.push(report))
    return { batch: review.archive.batchId, report: reports[0] }
  }
  await t.test('accepts a complete roster smaller than the requested page size', async () => {
    const plan = await command('import.ironclad.people.preview', { manifest: rosterFile([person], 25) })
    assert.equal(plan.counts.planned, 1)
  })
  await t.test('provisions the published SCIM name shape and retains explicit inactive status', async () => {
    const result = await provision(rosterFile([{ ...person, name: { givenName: 'Renée', familyName: '王' }, active: false }]))
    assert.equal(result.created, 1)
    const member = (await h.owner.state()).operators.find(o => o.id === result.rows[0].operatorId)
    assert.deepEqual([member.name, member.status, member.role], ['Renée 王', 'inactive', 'viewer'])
    assert.deepEqual(result.rows[0].unmappedFields, [])
    assert.deepEqual(h.mails, [])
  })
  await t.test('only counts addresses accepted by native sign-in', async () => {
    const manifest = rosterFile([{ ...person, id: 'invalid-email', userName: 'person<>@example.test' },
      { ...person, id: 'normalized-email', userName: '  MEMBER@EXAMPLE.TEST ' }])
    const result = await provision(manifest)
    assert.deepEqual(result.rows.map(r => r.outcome), ['invalid', 'already_carried'])
    assert.ok((await h.owner.state()).operators.some(o => o.email === 'member@example.test'))
  })
  await t.test('only SCIM User resources provision sign-in accounts', async () => {
    const manifest = rosterFile([{ ...person, schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'], id: 'group', userName: 'group@example.test' }])
    const result = await provision(manifest)
    assert.equal(result.created, 0)
    assert.equal(result.rows[0].outcome, 'invalid')
  })
  await t.test('a reviewed roster belongs to the installation that reviewed it', async t => {
    const other = await installation()
    t.after(() => other.close())
    const manifest = rosterFile([{ ...person, id: 'other-company', userName: 'other@example.test' }])
    const review = await command('import.ironclad.people.preview', { manifest })
    await other.owner.command('import.ironclad.people.apply', { manifest, fingerprint: review.fingerprint, consent: true }, { error: 'STALE' })
    assert.equal((await other.owner.state()).operators.length, 1)
  })
  await t.test('exports the source identity of each carried person in the owner archive', async () => {
    const result = await provision(rosterFile([{ ...person, id: 'export-person', userName: 'archived@example.test', displayName: 'Archivist' }]))
    assert.equal((await h.owner.state()).operators.find(o => o.id === result.rows[0].operatorId).name, 'Archivist')
    const archive = await (await h.owner.request('/api/locket/export')).json()
    assert.ok(archive.records.lk_ironclad_people?.some(link => link.source_id === 'export-person' && link.operator_id === result.rows[0].operatorId))
  })
  await t.test('a concurrent deactivation invalidates the carried count before the roster commits', async () => {
    const existing = { ...person, id: 'racing-user', userName: 'racing@example.test' }
    await provision(rosterFile([existing]))
    const manifest = rosterFile([existing, { ...person, id: 'new-user', userName: 'new@example.test' }])
    const review = await command('import.ironclad.people.preview', { manifest })
    assert.deepEqual(review.counts, { in: 2, carried: 1, planned: 1, reportedNotCarried: 0 })
    // Place the state change precisely between the handler's read and its guarded writes.
    await h.db.prepare(`CREATE TRIGGER roster_race AFTER INSERT ON lk_guard BEGIN
      UPDATE oa_operators SET status='inactive',version=version+1 WHERE email='racing@example.test' AND status='active';
    END`).run()
    try {
      await h.owner.command('import.ironclad.people.apply', { manifest, fingerprint: review.fingerprint, consent: true }, { error: 'STALE' })
      assert.equal(await h.db.prepare("SELECT id FROM oa_operators WHERE email='new@example.test'").first(), null)
    } finally {
      await h.db.prepare('DROP TRIGGER roster_race').run()
    }
  })
  await t.test('a supporting digest does not suppress a distinct primary document', async () => {
    const first = record('parent-paper', ['Primary.pdf', 'Addendum.pdf'])
    const second = record('standalone-addendum', ['Executed.pdf'])
    const { report } = await carry(records([first, second], [
      original('parent-paper/Primary.pdf', 'First agreement'), original('parent-paper/Addendum.pdf', 'Addendum'),
      original('standalone-addendum/Executed.pdf', 'Addendum'),
    ]))
    assert.deepEqual(report.records, { in: 2, reportedNotCarried: 0, carried: 2 })
    assert.equal((await h.owner.state()).artifacts.filter(f => f.role === 'signed' && f.sha256 === hash(pdf('Addendum'))).length, 1)
  })
  await t.test('selects the signed copy independent of keyed attachment order', async () => {
    await carry(records([record('signed-contract', { schedule: { filename: 'Schedule.pdf' }, signedCopy: { filename: 'Signed.pdf' } })],
      [original('signed-contract/Schedule.pdf', 'Supporting paper'), original('signed-contract/Signed.pdf', 'Signed paper')]))
    const main = (await h.owner.state()).artifacts.find(f => f.source_id === 'signed-contract' && f.role === 'signed')
    assert.equal(main.sha256, hash(pdf('Signed paper')))
  })
  await t.test('reports supplied files that disagree with the Records API digest', async () => {
    const row = record('hash-check', { signedCopy: { filename: 'Agreement.pdf', hashAlgorithm: 'sha256', fileHash: hash(pdf('Original')) } })
    const review = await command('import.preview', records([row], [original('hash-check/Agreement.pdf', 'Different edition')]))
    assert.equal(review.receipt.files.reportedNotCarried, 1)
    assert.equal(review.receipt.records.planned, 0)
    assert.match(review.receipt.filesNotCarried[0].reason, /digest|hash/i)
  })
  await t.test('a basename cannot select another record folder from a larger ZIP', async () => {
    const review = await command('import.preview', records([record('selected', ['Agreement.pdf'])],
      [original('another-record/Agreement.pdf', 'Unselected agreement')]))
    assert.equal(review.receipt.records.planned, 0)
    assert.deepEqual(review.receipt.missingAttachments.map(r => r.path), ['Agreement.pdf'])
    assert.equal(review.receipt.files.reportedNotCarried, 1)
  })
  await t.test('does not select an executed version by ZIP order when no primary is identified', async () => {
    const review = await command('import.preview', records([record('uncertain', [])], [
      original('uncertain/One.pdf', 'First edition'), original('uncertain/Two.pdf', 'Second edition'),
    ]))
    assert.equal(review.counts.missing, 1)
    assert.equal(review.receipt.files.reportedNotCarried, 2)
  })
  await t.test('the documented workflow stage index prevents importing unfinished contracts', async () => {
    const input = { ...records([]), manifest: file('repository.csv', 'Record Id,Record Type,Stage Index,Attachment Filenames\nr3,NDA,3,Unsigned.pdf'),
      files: [original('r3/Unsigned.pdf', 'Awaiting archive approval')] }
    const review = await command('import.preview', input)
    assert.equal(review.counts.skip, 1)
    assert.equal(review.receipt.files.planned, 0)
  })
  await t.test('a separate non-USD currency column cannot turn a foreign amount into a USD proposal', async () => {
    const manifest = file('repository.csv', 'Record Id,Record Type,Contract Value,Currency,Attachment Filenames\nr2,NDA,125.10,EUR,EUR.pdf')
    const input = { ...records([]), manifest, files: [original('r2/EUR.pdf', 'EUR 125.10')], mapping: { properties: { Currency: 'skip' } } }
    await h.owner.command('import.preview', input, { error: 'IRONCLAD_VALUE' })
  })
  await t.test('an empty visibility setting requires a new decision before importing', async () => {
    await h.owner.command('import.preview', { ...records([record('visibility', ['Private.pdf'])],
      [original('visibility/Private.pdf', 'Private contract')]), restricted: null }, { error: 'INVALID' })
  })
  await t.test('serializes quoted multiline custom text with its source whitespace intact', async () => {
    const notes = '  Deferred obligation.\r\n  Payment due within 30 days.  '
    const field = await command('field.save', { name: 'Source wording', kind: 'text', agreementTypes: ['nda'], editRoles: ['owner'], requiredStages: [], options: [] })
    const manifest = file('repository.csv', `Record Id,Record Type,Attachment Filenames,Notes\r\nverbatim,NDA,Words.pdf,"${notes}"`)
    await carry({ ...records([]), manifest, files: [original('verbatim/Words.pdf', 'Original wording')],
      mapping: { properties: { Notes: 'custom:' + field.id } } })
    const stored = (await h.owner.state()).customValues.find(v => v.field_id === field.id)
    assert.equal(JSON.parse(stored.value), notes)
  })
  await t.test('conflicting source filenames must be resolved before journal custody', async () => {
    const input = records([record('collision', ['records.json'])], [original('records.json', 'Different original')])
    await h.owner.command('import.preview', input, { error: 'IMPORT_PATH' })
  })
  await t.test('rejects malformed text encoding before a damaged title can enter a review', async () => {
    const manifest = file('repository.csv', Buffer.concat([Buffer.from('Record Id,Record Type,Record Name\nr1,NDA,'), Buffer.from([0xc3])]))
    await h.owner.command('import.inspect', { label: 'Damaged text', manifest }, { error: 'IRONCLAD_RECORDS' })
  })
  await t.test('a duplicate CSV header cannot silently overwrite a contract value', async () => {
    const manifest = file('repository.csv', 'Record Id,Record Type,Contract Value,Contract Value\nr1,NDA,125.10,100.05')
    await h.owner.command('import.inspect', { label: 'Duplicate columns', manifest }, { error: 'CSV' })
  })
  await t.test('reuses an existing counterparty whose name starts with an accented capital', async () => {
    const { id } = await command('party.save', { name: 'Érable SA', kind: 'other' })
    const row = { ...record('existing-party', ['Terms.pdf']), properties: { Counterparty: 'Érable SA' } }
    await carry(records([row], [original('existing-party/Terms.pdf', 'Existing party')]))
    assert.equal((await h.owner.state()).agreements.find(a => a.title === row.name)?.party_id, id)
  })
  await t.test('an incomplete review cannot silently omit a supplied roster', async () => {
    const input = { people: rosterFile([person]) }
    const review = await reviewMove(command, input)
    delete review.roster
    await assert.rejects(applyMove(command, input, review))
  })
  await t.test('the agent reports the applied server batch even if the local counts change', async () => {
    const input = { records: records([record('committed', ['Original.pdf'])], [original('committed/Original.pdf', 'Reviewed batch')]) }
    const review = await reviewMove(command, input)
    review.archive.counts.import = 0
    review.archive.receipt.records.planned = 94
    const reports = []
    await applyMove(command, input, review, report => reports.push(report))
    assert.equal(reports[0].records.carried, 1)
    assert.equal((await h.owner.state()).artifacts.filter(f => f.source_id === 'committed').length, 1)
  })
  await t.test('applying a review with only exceptions finalizes its journal', async () => {
    const { batch, report } = await carry(records([record('absent', ['Missing.pdf'])]))
    assert.equal(report.records.reportedNotCarried, 1)
    assert.equal((await h.owner.state()).imports.find(b => b.id === batch).status, 'applied')
  })
})

test('Ironclad file runner checks the reviewed destination before transmitting the roster', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'locket-cutover-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  let calls = 0
  const serve = async () => {
    const server = createServer((request, response) => {
      calls++
      request.resume()
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true, result: { fingerprint: 'test-review' } }))
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    t.after(() => new Promise(resolve => server.close(resolve)))
    return 'http://127.0.0.1:' + server.address().port
  }
  const source = await serve(), other = await serve()
  const cookie = join(directory, 'cookie'), config = join(directory, 'config'), review = join(directory, 'review')
  await writeFile(cookie, '')
  await writeFile(config, JSON.stringify({ people: 'people.json' }))
  await writeFile(join(directory, 'people.json'), await fixture('users.json'))
  const cli = (mode, origin) => promisify(execFile)(process.execPath, ['scripts/move-in-ironclad.mjs', mode, origin, cookie, config, review])
  await cli('preview', source)
  await assert.rejects(cli('apply', other))
  assert.equal(calls, 1)
})
