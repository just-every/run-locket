import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { productPage } from './product-harness.mjs'
import { familyConflictFixture } from '../api/family-conflict-fixture.mjs'

test.use({ ignoreHTTPSErrors: true, locale: 'en-US', timezoneId: 'America/New_York' })

async function connection(page: any, width: number) {
  if (!process.env.LOCKET_FAMILY_LIVE) return productPage(page, { width })
  const origin = process.env.LOCKET_BASE_URL, entry = process.env.LOCKET_OPEN
  if (!origin || !entry) throw Error('Live family journey requires the private owner entry and installation origin.')
  await page.setViewportSize({ width, height: 1000 })
  await page.goto(entry)
  await page.waitForURL((url: URL) => !url.hash.includes('rer-dev') && ['/app', '/setup'].includes(url.pathname))
  if (new URL(page.url()).pathname === '/setup') {
    await page.getByRole('checkbox').check()
    await page.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await page.waitForURL((url: URL) => url.pathname === '/app')
  }
  return {
    origin,
    state: async () => (await page.request.get(origin + '/api/locket/state')).json(),
    command: async (type: string, payload: object) => {
      const response = await page.request.post(origin + '/api/locket/commands', { headers: { origin }, data: { commandId: randomUUID(), type, payload } })
      const body = await response.json()
      expect(body.ok, JSON.stringify(body.error)).toBe(true)
      return body.result
    },
    close: async () => {},
  }
}

test(`AGENT-005 family notice differences retain three citations and alternative deadlines at 1440px and 390px`, async ({ page }) => {
  test.setTimeout(240_000)
  for (const width of [1440, 390]) {
  const p = await connection(page, width)
  try {
    if ('h' in p) await p.h.setTime(Date.parse('2026-10-17T16:00:00Z'))
    const f = await familyConflictFixture(p)
    await page.goto(`${p.origin}/app#agreement/${f.master.id}/family`)
    await page.reload()
    const panel = page.getByRole('region', { name: 'Confirmed-term differences', exact: true })
    await expect(panel).toContainText('Counsel must review their scope and precedence.')
    for (const a of [f.master, f.amendment, f.order]) {
      await expect(panel.getByRole('link', { name: new RegExp(a === f.master ? 'Northwind MSA' : a === f.amendment ? 'Northwind notice amendment' : 'Northwind hosting order') })).toBeVisible()
      await expect(panel).toContainText(a.quote)
    }
    await expect(panel).toContainText('60 days')
    await expect(panel).toContainText('90 days')
    await expect(panel).toContainText('30 days')
    await expect(panel.locator('time')).toHaveCount(3)
    await expect(panel.locator('time').filter({ hasText: 'Nov 30, 2026' })).toBeVisible()
    await expect(panel.locator('time').filter({ hasText: 'Dec 30, 2026' })).toBeVisible()
    await expect(panel.locator('time').filter({ hasText: 'Jan 29, 2027' })).toBeVisible()
    await expect(panel).toContainText('This is an alternative for review, not a scheduled deadline.')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
    if (process.env.LOCKET_SCREENSHOTS) {
      await mkdir(process.env.LOCKET_SCREENSHOTS, { recursive: true })
      await page.screenshot({ path: join(process.env.LOCKET_SCREENSHOTS, `${width}-agent-005-family-differences.png`), fullPage: true })
    }
    await panel.getByRole('link', { name: /Northwind notice amendment/ }).click()
    await expect(page.getByRole('heading', { name: 'Terms', exact: true })).toBeVisible()
    await expect(page.locator('main')).toContainText(f.amendment.quote)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  } finally { await p.close() }

  }
})

test(`AGENT-005 keeps model analysis blocked until a live provider evaluation at 1440px and 390px`,async({page})=>{
  test.setTimeout(240_000)
  for (const width of [1440, 390]) {
 const {familyModelBindings,familyModelFake,familyAnalysisFixture}=await import('../api/family-analysis-fixture.mjs')
 const calls:any[]=[],p=await productPage(page,{width,bindings:familyModelBindings,outboundResponse:familyModelFake(calls)})
 try{
  await p.h.setTime(Date.parse('2026-10-17T16:00:00Z'))
  const f=await familyAnalysisFixture(p)
  await page.goto(`${p.origin}/app#agreement/${f.master.id}/family`)
  const panel=page.getByRole('region',{name:'Governing family analysis',exact:true})
  await expect(panel).toContainText('REVIEW-006 live evaluation')
  await panel.getByRole('button',{name:'Prepare executed-family analysis',exact:true}).click()
  await expect(panel).toContainText('Derived actions blocked.')
  await expect(panel).toContainText('Live family evaluation required.')
  await expect(panel.getByRole('button',{name:'Analyze approved snapshot',exact:true})).toHaveCount(0)
  await panel.getByText('Exact source snapshot',{exact:true}).click()
  for(const source of [f.master,f.amendment,f.order])await expect(panel).toContainText(source.quote)
  await expect(page.locator('main')).toContainText('Nov 30, 2026')
  await expect(page.locator('main')).toContainText('Dec 30, 2026')
  await expect(page.locator('main')).toContainText('Jan 29, 2027')
  expect(calls).toHaveLength(0)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true)
  if(process.env.LOCKET_SCREENSHOTS){await mkdir(process.env.LOCKET_SCREENSHOTS,{recursive:true});await page.screenshot({path:join(process.env.LOCKET_SCREENSHOTS,`${width}-agent-005-evaluation-required.png`),fullPage:true})}
 }finally{await p.close()}

  }
})

test('AGENT-005 counsel confirms recorded notice periods locally and reviews changed sources at 1440px and 390px', async ({ page }) => {
  test.setTimeout(240_000)
  for (const width of [1440, 390]) {
    const p = await productPage(page, { width })
    try {
      await p.h.setTime(Date.parse('2026-10-17T16:00:00Z'))
      const f = await familyConflictFixture(p)
      const counsel = await p.h.invite('family-counsel@example.test', 'counsel')
      await page.context().clearCookies()
      await page.context().addCookies(counsel.cookie.split('; ').map((pair: string) => {
        const separator = pair.indexOf('=')
        return { name: pair.slice(0, separator), value: pair.slice(separator + 1), url: p.origin, secure: true, httpOnly: true, sameSite: 'Lax' as const }
      }))
      const familyUrl = `${p.origin}/app#agreement/${f.master.id}/family`
      await page.goto(familyUrl)
      const panel = page.getByRole('region', { name: 'Governing family analysis' })
      const deadline = panel.getByText('Parent’s current notice deadline').locator('time')
      const review = panel.getByRole('button', { name: 'Review recorded notice periods' })
      const choices = panel.getByLabel('Governing notice days', { exact: true })
      const reason = panel.getByLabel('Precedence, effective terms and reason')
      const confirm = panel.getByRole('button', { name: 'Confirm governing notice period' })
      const confirmed = () => p.state().then(s => s.renewals.find(r => r.agreement_id === f.master.id))

      expect((await p.state()).familyModel.enabled).toBe(false)
      await expect(deadline).toContainText('Dec 30, 2026')
      await review.click()
      await expect(panel).toContainText('Derived actions blocked.')
      for (const a of [f.master, f.amendment, f.order]) {
        await expect(panel).toContainText(a.quote + ' (page 1)')
      }
      for (const date of ['Nov 30, 2026', 'Dec 30, 2026', 'Jan 29, 2027']) {
        await expect(panel.getByText('Candidate notice deadline:').filter({ hasText: date })).toBeVisible()
      }

      await choices.selectOption({ label: '90 · Northwind notice amendment' })
      await reason.fill('The amendment governs the parent’s renewal notice.')
      await expect(deadline).toContainText('Dec 30, 2026')
      expect((await confirmed()).notice_days).toBe(60)
      await confirm.click()
      await expect(panel).toContainText('Governing notice days: 90 days')
      await expect(deadline).toContainText('Nov 30, 2026')
      await expect(panel.getByText('Derived actions blocked.', { exact: true })).toHaveCount(0)
      expect((await confirmed()).deadline_date).toBe('2026-11-30')
      await expect(page.getByLabel('Confirmed source term').getByRole('option', { name: /90 days.*Northwind MSA/ })).toHaveCount(0)
      await expect(page.getByLabel('Confirmed source term').getByRole('option', { name: /90 days.*Northwind notice amendment/ })).toHaveCount(1)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)

      await panel.getByRole('link', { name: 'Executed source', exact: true }).click()
      await expect(page.getByRole('heading', { name: 'Terms', exact: true })).toBeVisible()
      await expect(page.locator('main')).toContainText(f.amendment.quote)

      const amendment = (await p.state()).agreements.find(a => a.id === f.amendment.id)
      await p.command('family.link', { agreementId: f.amendment.id, version: amendment.version, parentId: f.master.id, relation: 'supersedes' })
      await page.goto(familyUrl)
      await page.reload()
      await expect(panel.getByRole('alert')).toContainText('Source family changed.')
      await expect(panel).toContainText('Derived actions blocked.')
      await expect(confirm).toHaveCount(0)
      await expect(deadline).toContainText('Nov 30, 2026')

      await review.click()
      await expect(choices).toHaveValue('')
      await expect(choices.locator('option')).toHaveCount(4)
      await expect(choices.getByRole('option', { name: '60 · Northwind MSA' })).toBeAttached()
      await expect(choices.getByRole('option', { name: '90 · Northwind notice amendment' })).toBeAttached()
      await expect(choices.getByRole('option', { name: '30 · Northwind hosting order' })).toBeAttached()
      await choices.selectOption({ label: '60 · Northwind MSA' })
      await reason.fill('On review of the amended family, the master notice applies.')
      await expect(deadline).toContainText('Nov 30, 2026')
      await confirm.click()
      await expect(deadline).toContainText('Dec 30, 2026')
      await expect(panel.getByText('Derived actions blocked.', { exact: true })).toHaveCount(0)
    } finally {
      await p.close()
    }
  }
})
