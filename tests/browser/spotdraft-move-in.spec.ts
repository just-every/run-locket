import { expect, test } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { pdf } from '../api/files.mjs'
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
    await page.getByText('Fields kept in the report history').click()
    await expect(page.getByText('Additional columns kept only in the original CSV: Department.')).toBeVisible()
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
    await page.getByLabel('Original SpotDraft agreement (PDF or DOCX)').setInputFiles({
      name: 'original.pdf', mimeType: 'application/pdf', buffer: pdf('Contract ends 13 March 2027.'),
    })
    await page.getByLabel('I reviewed this file as the executed agreement').check()
    await page.getByRole('button', { name: 'Attach original agreement' }).click()
    await expect(page.getByRole('link', { name: 'Download original SpotDraft agreement' })).toBeVisible()
    const expiration = page.getByRole('row').filter({ hasText: 'Mar 13, 2027' })
    await expiration.getByText('Confirm with citation').click()
    await expiration.getByLabel('Words from the original document').fill('Contract ends 13 March 2027.')
    await expiration.getByRole('button', { name: 'Confirm imported term' }).click()
    await expect(expiration.getByText('Original PDF page 1')).toBeVisible()
  } finally {
    await runtime.close()
  }
})
