import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { productPage } from './product-harness.mjs'

test.use({ ignoreHTTPSErrors: true })

test('an owner can move in using only an Icertis Search Results CSV', async ({ page }) => {
  test.setTimeout(120_000)
  const runtime = await productPage(page, { width: 1440 })
  try {
    await page.goto(runtime.origin + '/app#imports')
    const form = page.locator('form').filter({ has: page.getByLabel('Source system', { exact: true }) })
    await form.getByLabel('Read from').selectOption({ label: 'Search Results CSV only' })
    await form.getByLabel('Enterprise batch name').fill('Icertis customer archive')
    await form.getByLabel('Search Results CSV', { exact: true }).setInputFiles({
      name: 'Agreements.csv',
      mimeType: 'text/csv',
      buffer: await readFile(new URL('../fixtures/icertis-search-results/Agreements.csv', import.meta.url)),
    })
    await expect(form.getByLabel('Documents folder', { exact: true })).toHaveCount(0)
    await form.getByRole('button', { name: 'Review source' }).click()
    await expect(page.getByText('16 source records · 12 to import · 3 need correction · 1 duplicate')).toBeVisible()
    const apply = page.getByRole('button', { name: 'Apply this dry run (12 agreements)' })
    await expect(apply).toBeDisabled()
    await page.getByLabel('Map Business Unit', { exact: true }).selectOption('skip')
    await page.getByRole('button', { name: 'Review revised mapping' }).click()
    await expect(apply).toBeEnabled()
    await expect(page.getByText('Columns kept only in the original CSV: Business Unit.')).toBeVisible()
    await apply.click()
    await expect(page.getByRole('button', { name: 'Undo batch', exact: true })).toBeVisible({ timeout: 60_000 })
    const state = await runtime.state()
    expect(state.agreements).toHaveLength(12)
    expect(state.executions).toHaveLength(0)
    expect(state.renewals).toHaveLength(0)
    const hosting = state.agreements.find(a => a.title === 'Cloud hosting, "North America"')
    await page.goto(runtime.origin + `/app#agreement/${hosting.id}/terms`)
    await expect(page.getByText('This Icertis CSV import has no original document. Its terms are proposals.')).toBeVisible()
    await expect(page.getByText('Confirm with citation')).toHaveCount(0)
  } finally {
    await runtime.close()
  }
})
