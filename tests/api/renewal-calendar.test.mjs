import test from 'node:test'
import assert from 'node:assert/strict'
import { installation } from './harness.mjs'
import { renewalScenario } from './portfolio-fixture.mjs'

const subscription = '/api/locket/calendar/subscription'
async function subscriptionURL(client) {
  const response = await client.request(subscription)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  return new URL((await response.json()).url)
}

test('RENEW-003 personal calendar follows confirmed deadlines and current access on every fetch', async t => {
  const clock = Date.parse('2026-10-17T12:00:00Z')
  const h = await installation({ bindings: { TEST_NOW: String(clock) } })
  t.after(() => h.close())
  const viewer = await h.invite('calendar@example.test', 'viewer')
  assert.equal((await h.request(subscription)).status, 401)
  assert.equal((await viewer.request(subscription)).status, 404)
  await viewer.command('preferences.calendar.enable', {})
  const url = await subscriptionURL(viewer)
  assert.equal(url.origin, h.origin)
  assert.equal(url.pathname, '/api/locket/calendar/deadlines.ics')
  assert.equal((await h.owner.request(subscription)).status, 404)
  const key = url.searchParams.get('key')
  const state = await viewer.state()
  assert.equal(state.personalCalendarEnabled, true)
  assert.ok(!JSON.stringify(state).includes(key))
  await viewer.command('preferences.calendar.enable', {})
  assert.ok((await subscriptionURL(viewer)).href === url.href)
  const path = url.pathname + url.search
  assert.equal((await h.request(url.pathname)).status, 404)
  const altered = new URL(url)
  altered.searchParams.set('key', key.slice(0, -1) + (key.endsWith('0') ? '1' : '0'))
  assert.equal((await h.request(altered.pathname + altered.search)).status, 404)

  const calendar = async () => {
    const response = await h.request(path)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'text/calendar; charset=utf-8')
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const text = await response.text()
    assert.ok(!text.includes(key))
    assert.match(text, /^BEGIN:VCALENDAR\r\nVERSION:2\.0\r\n/)
    assert.ok(text.endsWith('END:VCALENDAR\r\n'))
    assert.ok(text.split('\r\n').every(line => Buffer.byteLength(line) <= 75))
    return [...text.replaceAll('\r\n ', '').matchAll(/BEGIN:VEVENT\r\n([\s\S]*?)END:VEVENT/g)].map(([, event]) =>
      Object.fromEntries(event.trimEnd().split('\r\n').map(line => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 1)])))
  }
  const fixed = { effective_date: '2026-03-01', end_date: '2027-02-28', renewal_type: 'fixed', auto_renew: 'no' }
  const a = await renewalScenario(h.owner, fixed, 'restricted-calendar', { restricted: true, title: 'Private contract title' })
  assert.deepEqual(await calendar(), [])
  const access = grant => h.owner.command('access.set', { agreementId: a.id, operatorId: viewer.id, grant })
  await access('grant')
  const add = async (description, dueDate, confirmed) => {
    const { id } = await h.owner.command('obligation.add', { agreementId: a.id, description, dueDate,
      ownerId: (await h.owner.state()).actor.id, recurrence: 'none', citation: { quote: a.quote } })
    if (confirmed) await h.owner.command('obligation.update', { agreementId: a.id, obligationId: id, action: 'confirm' })
    return id
  }
  const obligationId = await add('Private obligation description', '2026-11-05', true)
  await add('Unconfirmed obligation', '2026-11-06', false)
  let events = await calendar()
  assert.deepEqual(events.map(e => [e.SUMMARY, e.DTSTART]), [
    ['Obligation due', '20261106T045959Z'], ['Notice deadline', '20261231T045959Z'], ['Agreement end', '20270301T045959Z'],
  ])
  assert.ok(events.every(e => e.URL === h.origin + '/app#agreement/' + a.id + '/terms'))
  assert.doesNotMatch(JSON.stringify(events), /Private contract title|Private obligation description/)
  const byKind = kind => events.find(e => e.SUMMARY === kind)
  const notice = byKind('Notice deadline'), end = byKind('Agreement end')
  const correction = await h.owner.command('term.propose', { agreementId: a.id, key: 'end_date', value: '2027-03-31', citation: { quote: a.quote } })
  events = await calendar()
  assert.deepEqual(byKind('Notice deadline'), notice)
  await h.owner.command('term.decide', { agreementId: a.id, termId: correction.id, decision: 'confirm' })
  events = await calendar()
  assert.deepEqual([byKind('Notice deadline').UID, byKind('Notice deadline').DTSTART], [notice.UID, '20270131T045959Z'])
  assert.deepEqual([byKind('Agreement end').UID, byKind('Agreement end').DTSTART], [end.UID, '20270401T035959Z'])
  await h.owner.command('obligation.update', { agreementId: a.id, obligationId, action: 'done' })
  events = await calendar()
  assert.equal(byKind('Obligation due'), undefined)
  const renewal = (await h.owner.state()).renewals.find(r => r.agreement_id === a.id)
  await h.owner.command('renewal.decide', { renewalId: renewal.id, decision: 'renew' })
  events = await calendar()
  assert.deepEqual(events.map(e => e.SUMMARY), ['Agreement end'])
  await access('revoke')
  assert.deepEqual(await calendar(), [])

  await access('grant')
  assert.deepEqual((await calendar()).map(e => e.SUMMARY), ['Agreement end'])
  await h.owner.command('repository.access', { version: 0, enabled: false, grants: [], hiddenFields: [{ role: 'viewer', fields: ['value'] }] })
  assert.equal((await h.request(path)).status, 404)
  assert.equal((await viewer.request(subscription)).status, 403)
  await viewer.command('preferences.calendar.revoke', {})
  assert.equal((await h.request(path)).status, 404)
  assert.equal((await viewer.state()).personalCalendarEnabled, false)
  await h.owner.command('repository.access', { version: 1, enabled: false, grants: [], hiddenFields: [] })
  assert.equal((await h.request(path)).status, 404)
  await viewer.command('preferences.calendar.enable', {})
  assert.ok((await subscriptionURL(viewer)).href !== url.href)
  assert.equal((await h.request(path)).status, 404)
})
