import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { productPage } from './product-harness.mjs'
import { counterparty, entity, law, supplierDocx, supplierPdf, wrappedLaw } from '../api/intake-draft-fixture.mjs'

test.use({ ignoreHTTPSErrors: true })

for (const [width, format] of [[1440, 'docx'], [390, 'pdf']] as const) {
  test(`INTAKE-007 reviews and corrects a cited ${format.toUpperCase()} draft at ${width}px`, async ({ page }) => {
    const p = await productPage(page, { width })
    try {
      await p.command('entity.save', { ...entity, legalName: 'Aardvark Holdings Inc.' })
      const { id: entityId } = await p.command('entity.save', entity)
      const bytes = format === 'docx' ? supplierDocx() : await supplierPdf({ wrapped: true })
      const sha256 = createHash('sha256').update(bytes).digest('hex')
      await page.goto(p.origin + '/app#new')
      await page.getByLabel('Agreement title *', { exact: true }).fill('Beacon supplier MSA')
      await page.getByLabel('Request type *', { exact: true }).selectOption('supplier')
      await page.getByRole('radio', { name: 'Attach draft' }).check()
      await page.getByLabel('Draft (PDF or DOCX)', { exact: true }).setInputFiles({
        name: `Beacon MSA.${format}`, mimeType: format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: bytes,
      })
      await page.getByRole('button', { name: 'Read draft', exact: true }).click()
      const suggestions = page.getByRole('group', { name: 'Draft suggestions' })
      await expect(suggestions).toContainText(counterparty)
      await expect(suggestions).toContainText(format === 'pdf' ? wrappedLaw : law)
      await expect(suggestions).toContainText(format === 'pdf' ? 'Page 2' : 'Line 4 of document text')
      await expect(page.getByLabel('Name', { exact: true })).toHaveValue(counterparty)
      await expect(page.getByLabel('Our contracting entity *', { exact: true })).toHaveValue(entityId)
      await expect(suggestions.getByLabel('Term', { exact: true })).toHaveValue(format === 'pdf' ? '2.5 years' : '24 months')
      const governingLaw = suggestions.getByLabel('Governing law', { exact: true })
      const suggestedLaw = format === 'pdf' ? 'the State of New York' : 'Delaware'
      await expect(governingLaw).toHaveValue(suggestedLaw)
      await governingLaw.fill('Illinois')
      const create = page.getByRole('button', { name: 'Create request', exact: true })
      await create.click()
      await expect(page).toHaveURL(/#new$/)
      expect((await p.state()).agreements).toHaveLength(0)
      await suggestions.getByLabel('Confirm reviewed draft details').check()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
      await create.click()
      await expect(page.getByRole('heading', { name: `Beacon MSA.${format}`, exact: true })).toBeVisible()

      const original = page.getByRole('link', { name: 'Original', exact: true })
      await expect(original).toHaveAttribute('title', new RegExp(sha256))
      const downloaded = await page.request.get(p.origin + await original.getAttribute('href'))
      expect(downloaded.ok()).toBe(true)
      expect(await downloaded.body()).toEqual(bytes)
      await page.getByRole('link', { name: 'Details and access' }).click()
      await page.reload()
      const confirmation = page.getByRole('region', { name: 'Intake draft confirmation' })
      await expect(confirmation).toContainText('Governing law · Illinois')
      await expect(confirmation).toContainText(`Suggested ${suggestedLaw}`)
      await expect(confirmation).toContainText('Confirmed by Olive Owner')
      await expect(page.getByText('Confirmed the reviewed details from the locally read original draft.')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
    } finally {
      await p.close()
    }
  })
}
