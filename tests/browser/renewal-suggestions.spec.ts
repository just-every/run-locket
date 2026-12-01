import { test, expect } from '@playwright/test'
import { productPage } from './product-harness.mjs'
import { nativePdfImport } from '../api/pdf-rendition-fixture.mjs'
import { effectiveClause, endClause, renewalPdf } from '../api/renewal-pdf-fixture.mjs'

test.use({ ignoreHTTPSErrors: true })

for (const width of [1440, 390]) {
  test(`REPO-004 a person reviews signed-PDF suggestions before the deadline appears at ${width}px`, async ({ page }) => {
    const app = await productPage(page, { width, bindings: { TEST_NOW: String(Date.parse('2026-10-29T12:00:00Z')) } })
    try {
      const bytes = await renewalPdf(
        [effectiveClause, endClause],
        ['Renewal type: fixed term.', 'Notice period: 60 days.', 'Renewal term: 12 or 24 months.'],
      )
      const agreement = await app.command('legacy.import', nativePdfImport(bytes, 'Terms review'))
      await page.goto(`${app.origin}/app#agreement/${agreement.id}/terms`)
      const terms = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Terms', exact: true }) })
      const deadline = terms.getByText(/^Notice deadline/)
      await terms.getByRole('button', { name: 'Suggest renewal terms from signed PDF', exact: true }).click()
      await expect(page.getByText('4 renewal term suggestions are ready for review.')).toBeVisible()
      const rows = terms.getByRole('row')
      const row = (name: string) => rows.filter({ has: page.getByRole('cell', { name: new RegExp(`^(?:Term )?${name}$`) }) })
      await expect(row('Effective date')).toContainText('Imported PDF page 1')
      await expect(row('Notice period')).toContainText('Imported PDF page 2')
      await expect(row('Renewal term')).toHaveCount(0)
      await expect(deadline).toHaveCount(0)
      const confirm = async (name: string) => {
        const term = row(name)
        await term.getByRole('button', { name: 'Confirm', exact: true }).click()
        await expect(term.getByRole('cell', { name: /^(?:Status )?Confirmed$/ })).toBeVisible()
      }
      const required = width === 1440
        ? ['Effective date', 'End date', 'Notice period', 'Renewal type']
        : ['Renewal type', 'Effective date', 'End date', 'Notice period']
      for (const name of required.slice(0, -1)) {
        await confirm(name)
        await expect(deadline).toHaveCount(0)
      }
      await confirm(required.at(-1)!)
      await expect(deadline).toContainText('Nov 1, 2031')
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
    } finally {
      await app.close()
    }
  })
}
