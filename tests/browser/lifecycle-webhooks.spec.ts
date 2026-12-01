import { test, expect } from '@playwright/test'
import { productPage } from './product-harness.mjs'

test.use({ ignoreHTTPSErrors: true })

test('INT-002 owner configures the signed webhook and sees a failed attempt in Connections', async ({ page }) => {
  const p = await productPage(page, { width: 390, outboundResponse: () => new Response(null, { status: 503 }) })
  try {
    await page.goto(p.origin + '/app#connections')
    const panel = page.getByRole('region', { name: 'Signed lifecycle webhooks' })
    await expect(panel).toContainText('Disabled')
    await panel.getByLabel('Webhook endpoint').fill('https://synthetic-locket.invalid/lifecycle')
    await panel.getByRole('checkbox', { name: 'I authorize lifecycle event delivery to this endpoint.' }).check()
    await panel.getByRole('button', { name: 'Save webhook and generate key' }).click()
    await expect(panel).toContainText('Enabled')
    await expect(panel.getByLabel('Webhook signing key', { exact: true })).toBeVisible()
    await panel.getByRole('button', { name: 'Hide signing key' }).click()
    await expect(panel.getByLabel('Webhook signing key', { exact: true })).toHaveCount(0)

    await p.command('request.create', {
      title: 'Webhook browser agreement', type: 'nda', party: { name: 'Test Company', kind: 'customer' },
    })
    await p.h.scheduled(Date.now(), '* * * * *')
    await panel.getByRole('button', { name: 'Refresh delivery log' }).click()
    await expect(panel).toContainText('request.created')
    await expect(panel).toContainText('Retrying')
    await expect(panel).toContainText('HTTP 503')
    await expect(panel).toContainText('Failing')
    await panel.getByRole('link', { name: 'View agreement' }).click()
    await page.getByRole('link', { name: 'Details and access' }).click()
    await expect(page.getByText('Lifecycle webhook request.created failed. The endpoint returned HTTP 503.')).toBeVisible()
    await page.goto(p.origin + '/app#connections')
    await panel.getByRole('button', { name: 'Disable webhook' }).click()
    await expect(panel).toContainText('Disabled')
    await expect(panel).toContainText('Webhook configuration changed.')
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
  } finally {
    await p.close()
  }
})
