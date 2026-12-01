import { expect, test } from '@playwright/test'
import { productPage } from './product-harness.mjs'
import { file, pdf } from '../api/setup.mjs'

test.use({ ignoreHTTPSErrors: true })

test('REVIEW-007 saves recorded summaries in Review and opens the cited passage at 390px', async ({ page }) => {
 const p = await productPage(page, { width: 390, bindings: { AI_ENABLED: 'false' } })
 try {
  const quote = 'Nonrenewal requires 60 days notice.'
  const text = 'SUPPLY AGREEMENT\n' + quote
  const agreement = await p.command('legacy.import', {
   title: 'Recorded supply terms', type: 'supplier', party: { name: 'Sample Supplier', kind: 'supplier' },
   sourceSystem: 'Shared drive', sourceId: 'review-summary-browser', signed: true,
   text, file: file('terms.pdf', pdf(text)),
  })
  const recordNotice = async (value: string) => {
   const term = await p.command('term.propose', { agreementId: agreement.id, key: 'notice_days', value, citation: { quote } })
   await p.command('term.decide', { agreementId: agreement.id, termId: term.id, decision: 'confirm' })
  }
  await recordNotice('60')
  const review = p.origin + `/app#agreement/${agreement.id}/review`
  await page.goto(review)
  const panel = page.getByRole('region', { name: 'Agreement summaries' })
  await panel.getByRole('button', { name: 'Save summary from records' }).click()
  await expect(panel.getByRole('heading', { name: 'Summary of v1 · Current · From records' })).toBeVisible()
  await expect(panel).toContainText('Notice period · confirmed 60 days')
  await expect(panel).toContainText('Notice deadline · missing')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  const citation = panel.getByRole('link', { name: quote })
  await citation.scrollIntoViewIfNeeded()
  await citation.click()
  await expect(page).toHaveURL(/versions\/1\/17\/52$/)
  await expect(page.locator('mark[data-search-hit]')).toHaveText(quote)
  await recordNotice('30')
  await page.goto(review)
  await page.reload()
  const old = panel.getByRole('article').filter({ hasText: 'Summary of v1 · Stale · From records' })
  await expect(old).toContainText('Notice period · confirmed 60 days')
  await panel.getByRole('button', { name: 'Save summary from records' }).click()
  const fresh = panel.getByRole('article').filter({ hasText: 'Summary of v1 · Current · From records' })
  await expect(fresh).toContainText('Notice period · confirmed 30 days')
 } finally {
  await p.close()
 }
})
