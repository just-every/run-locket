import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { approvedWordFixture } from '../api/word-template-fixture.mjs'
import { productPage } from './product-harness.mjs'

test.use({ ignoreHTTPSErrors: true })

for (const width of [1440, 390]) {
  test(`INTAKE-004 reviews and prices an Orbit order form at ${width}px`, async ({ page }) => {
    let deal = {
      id: 'opp_browser', title: 'Northwind order', value_cents: 142600,
      expected_close_at: '2026-12-18T00:00:00Z', products: ['Support', 'Training', 'Migration'],
    }
    const product = await productPage(page, {
      width,
      bindings: { ORBIT_ORIGIN: 'https://orbit.example.test', ORBIT_TOKEN: randomUUID() },
      outboundResponse(request: Request) {
        const path = new URL(request.url).pathname
        if (path === '/api/rest/v1/deals') return Response.json({ deals: [{ id: deal.id, title: deal.title }] })
        if (path === `/api/rest/v1/deals/${deal.id}`) return Response.json({ deal })
        return new Response(null, { status: 404 })
      },
    })
    try {
      await product.command('request.create', { title: 'Northwind master agreement', type: 'customer', party: { name: 'Northwind', kind: 'customer' } })
      const template = await approvedWordFixture(product.h, { type: 'order_form', pricing: true })
      await page.goto(product.origin + '/app#new')
      await page.getByLabel('Request type *', { exact: true }).selectOption('order_form')
      await page.getByLabel('Template version', { exact: true }).selectOption(template.versionId)
      await page.getByRole('button', { name: 'Load Orbit deals' }).click()
      await page.getByLabel('Orbit deal', { exact: true }).selectOption(deal.id)
      const submit = page.getByRole('button', { name: 'Create request', exact: true })
      await expect(submit).toBeDisabled()
      await page.getByRole('button', { name: 'Review deal', exact: true }).click()
      await expect(page.getByLabel('Agreement title *', { exact: true })).toHaveValue(deal.title)
      await expect(page.getByLabel('Agreement value (USD)', { exact: true })).toHaveValue('1426.00')
      await expect(page.getByLabel('Needed by', { exact: true })).toHaveValue('2026-12-18')
      const labels = { firm: 'Our firm *', customer: 'Other party *', effective: 'Effective date *', purpose: 'Purpose *' }
      for (const [key, label] of Object.entries(labels)) {
        await page.getByLabel(label, { exact: true }).fill(template.fields[key])
      }
      for (const [index, line] of template.lineItems.entries()) {
        await expect(page.getByLabel(`Item ${index + 1} description`, { exact: true })).toHaveValue(deal.products[index])
        await page.getByLabel(`Item ${index + 1} quantity`, { exact: true }).fill(line.quantity)
        await page.getByLabel(`Item ${index + 1} unit price (USD)`, { exact: true }).fill(line.unitPrice)
      }
      await expect(page.getByText('Calculated USD total: $1426.00')).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
      deal = { ...deal, title: 'Updated Northwind order' }
      await submit.click()
      await expect(page.getByRole('alert')).toContainText('Review the current Orbit deal again before creating a request.')
      expect((await product.state()).agreements).toHaveLength(1)
      await page.getByRole('button', { name: 'Review current deal' }).click()
      await expect(page.getByLabel('Agreement title *', { exact: true })).toHaveValue(deal.title)
      await expect(page.getByText('Calculated USD total: $1426.00')).toBeVisible()
      await submit.click()
      await expect(page.getByRole('banner')).toContainText(deal.title)
      await expect(page.getByText(deal.id, { exact: true })).toBeVisible()
      const state = await product.state()
      const agreement = state.agreements.find((row: { title: string }) => row.title === deal.title)
      expect(agreement).toMatchObject({ status: 'draft', value_cents: 142600, needed_by: '2026-12-18' })
      const version = state.versions.find((row: { id: string }) => row.id === agreement.current_version_id)
      expect(JSON.parse(version.fields).pricing.totalCents).toBe(142600)
    } finally {
      await product.close()
    }
  })
}
