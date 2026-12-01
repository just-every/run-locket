import { expect, test } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { productPage } from './product-harness.mjs'

test.use({ ignoreHTTPSErrors: true })
test('an owner can review and apply a SpotDraft report from Imports', async ({ page }) => {
  const runtime = await productPage(page)
  try {
    await page.goto(runtime.origin + '/app#imports')
    await page.getByLabel('Move-in kit').selectOption('spotdraft-report')
    await page.getByLabel('Batch name', { exact: true }).fill('SpotDraft migration')
    await page.getByLabel('SpotDraft Repository report (CSV)').setInputFiles(
      fileURLToPath(new URL('../fixtures/spotdraft-report/repository-report.csv', import.meta.url)),
    )
    await page.getByRole('button', { name: 'Run dry run', exact: true }).click()
    await expect(page.getByText('17 contracts · 12 to import · 1 duplicate · 4 need correction')).toBeVisible()
    await expect(page.getByText('Effective Date is not a calendar date in the selected format.')).toBeVisible()
    await page.getByText('Executed · 4 proposed values').first().click()
    await expect(page.getByText('Counterparty Signatory · Léa Müller')).toBeVisible()

    await page.setViewportSize({ width: 390, height: 844 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
    await page.getByRole('button', { name: 'Apply this dry run (12 agreements)' }).click()
    await expect(page.getByRole('button', { name: 'Undo batch' })).toBeVisible({ timeout: 30_000 })
    const state = await runtime.state()
    const agreement = state.agreements.find((a: { title: string }) => a.title === 'Managed hosting, "EU Primary"')
    expect(agreement.restricted).toBe(1)
    await page.goto(runtime.origin + `/app#agreement/${agreement.id}/terms`)
    await expect(page.getByText('SpotDraft report terms need the original agreement on file before confirmation.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Confirm', exact: true })).toHaveCount(0)
  } finally {
    await runtime.close()
  }
})
