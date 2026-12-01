import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { productPage } from './product-harness.mjs'
import { docx, zip } from '../api/files.mjs'

test.use({ ignoreHTTPSErrors: true, locale: 'en-US', timezoneId: 'America/New_York' })

test('REPO-003 owner uses Imports to review a ZIP and confirms its renewal terms on the agreement', async ({ page }) => {
  test.setTimeout(30_000)
  const product = await productPage(page, { width: 390, bindings: { TEST_NOW: String(Date.parse('2026-10-01T12:00:00Z')) } })
  try {
    const quote = 'This agreement ends on 31 January 2028. Give 30 days notice.'
    const contents = docx([quote])
    const archive = zip([['Agreement.docx', contents], ['Copy.docx', contents], ['Broken.pdf', Buffer.from('Invalid PDF')]])
    const metadata = Buffer.from('path,title,counterparty,end_date,notice_days,department\nAgreement.docx,Supply agreement,Fixture supplier,2028-01-31,30,Procurement\n')
    await page.goto(product.origin + '/app#imports')
    await page.getByLabel('Move-in kit', { exact: true }).selectOption('repository-zip')
    await page.getByLabel('Batch name', { exact: true }).fill('ZIP review')
    await page.getByLabel('PDF and Word archive (ZIP)', { exact: true }).setInputFiles({ name: 'contracts.zip', mimeType: 'application/zip', buffer: archive })
    await page.getByLabel('Metadata (CSV, optional)', { exact: true }).setInputFiles({ name: 'metadata.csv', mimeType: 'text/csv', buffer: metadata })
    await page.getByRole('button', { name: 'Run dry run', exact: true }).click()
    await expect(page.getByText('CSV columns retained in the journal but skipped during import: department', { exact: true })).toBeVisible()
    const duplicate = page.getByRole('row').filter({ hasText: 'Copy.docx' })
    await expect(duplicate).toContainText('Duplicate')
    await duplicate.getByText('SHA-256', { exact: true }).click()
    await expect(duplicate.getByText(createHash('sha256').update(contents).digest('hex'))).toBeVisible()
    await expect(page.getByRole('row').filter({ hasText: 'Broken.pdf' })).toContainText('Unreadable')
    expect((await product.state()).agreements).toHaveLength(0)
    await page.getByRole('button', { name: 'Apply this dry run (1 agreement)', exact: true }).click()
    await expect.poll(async () => (await product.state()).agreements.length).toBe(1)

    const agreement = (await product.state()).agreements[0]
    await page.goto(product.origin + `/app#agreement/${agreement.id}/terms`)
    await expect(page.getByRole('heading', { name: 'Terms', exact: true })).toBeVisible()
    await expect(page.getByText(/^Notice deadline/)).toHaveCount(0)
    for (const label of ['End date', 'Notice period']) {
      const term = page.getByRole('row').filter({ has: page.getByRole('cell', { name: new RegExp(`^(Term )?${label}$`) }) })
      await term.getByText('Confirm with citation', { exact: true }).click()
      await term.getByLabel('Words from the original document').fill(quote)
      await term.getByRole('button', { name: 'Confirm imported term' }).click()
      await expect(term.getByText('Confirmed', { exact: true })).toBeVisible()
      if (label === 'End date') await expect(page.getByText(/^Notice deadline/)).toHaveCount(0)
    }
    await expect(page.getByText(/^Notice deadline/)).toBeVisible()

    await page.goto(product.origin + '/app#imports')
    await page.getByLabel('Move-in kit', { exact: true }).selectOption('repository-zip')
    await page.getByLabel('Batch name', { exact: true }).fill('Unused preview')
    await page.getByLabel('PDF and Word archive (ZIP)', { exact: true }).setInputFiles({ name: 'contracts.zip', mimeType: 'application/zip', buffer: archive })
    await page.getByRole('button', { name: 'Run dry run', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Unused preview', exact: true })).toBeVisible()
    page.once('dialog', dialog => dialog.accept('Discard the unused test preview'))
    await page.getByRole('button', { name: 'Discard dry run', exact: true }).click()
    await expect(page.getByText(/The journal and original files remain/)).toBeVisible()
    expect((await product.state()).agreements).toHaveLength(1)
  } finally {
    await product.close()
  }
})
