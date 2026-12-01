import { test, expect } from '@playwright/test'
import { randomBytes } from 'node:crypto'
import { docx, file, pdf } from '../api/files.mjs'
import { productPage } from './product-harness.mjs'

test.use({ ignoreHTTPSErrors: true })

for (const width of [1440, 390]) {
  test(`INTAKE-003 shows the email address, draft review and held queue at ${width}px`, async ({ page }) => {
    const recipient = 'requests@company.example.test'
    const secret = randomBytes(32).toString('hex')
    const product = await productPage(page, { width, bindings: { LOCKET_EMAIL_INTAKE_ADDRESS: recipient, LOCKET_EMAIL_INTAKE_SECRET: secret } })
    try {
      const deliver = async (body: Record<string, unknown>) => {
        const response = await product.h.request('/api/locket/email-intake/inbound', {
          method: 'POST', body: { recipient, senderVerified: true, ...body }, headers: { authorization: `Bearer ${secret}` },
        })
        expect(response.status, await response.text()).toBe(200)
      }
      await deliver({
        from: 'owner@example.test', messageId: '<forwarded@company.example.test>', subject: 'Fwd: Brightline MSA',
        text: 'Please review the attached agreement.', attachments: [
          file('Master agreement.docx', docx(['Brightline Master Services Agreement'])),
          file('Rate schedule.pdf', pdf('Schedule of rates')),
        ],
      })
      await deliver({
        from: 'unknown@outside.example.test', messageId: '<held@outside.example.test>', subject: 'Outside request',
        text: 'Here is our draft.', attachments: [file('Outside draft.pdf', pdf('Outside draft'))],
      })

      await page.goto(product.origin + '/app#new')
      await expect(page.getByRole('link', { name: recipient })).toHaveAttribute('href', 'mailto:' + recipient)

      const draft = (await product.state()).agreements[0]
      await page.goto(product.origin + '/app#agreement/' + draft.id)
      const email = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Intake email', exact: true }) })
      await expect(email.getByLabel('Agreement title')).toHaveValue('Fwd: Brightline MSA')
      await expect(page.getByRole('button', { name: 'Submit for review' })).toHaveCount(0)
      await email.getByText('Fwd: Brightline MSA', { exact: true }).click()
      await expect(email.getByText('Please review the attached agreement.')).toBeVisible()
      await expect(email.getByRole('link', { name: 'Rate schedule.pdf' })).toHaveAttribute('title', /^SHA-256 [0-9a-f]{64}$/)
      await email.getByLabel('Agreement title').fill('Brightline MSA')
      await email.getByLabel('Name', { exact: true }).fill('Brightline')
      await email.getByRole('button', { name: 'Confirm request details' }).click()
      await expect(page.getByRole('button', { name: 'Submit for review' })).toBeVisible()
      await expect(page.locator('.lk-doc-meta').getByRole('link', { name: 'Brightline', exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Submit for review' }).click()
      await expect.poll(async () => (await product.state()).agreements.find(a => a.id === draft.id)?.status).toBe('in_review')

      await page.goto(product.origin + '/app#queue')
      const held = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Held intake email', exact: true }) })
      await held.getByText('Outside request', { exact: true }).click()
      await expect(held.getByText('unknown@outside.example.test', { exact: false })).toBeVisible()
      await expect(held.getByRole('link', { name: 'Outside draft.pdf' })).toBeVisible()
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1)
      await held.getByRole('button', { name: 'Dismiss and remove email' }).click()
      await expect(held.getByText('No emails are waiting for review.')).toBeVisible()
    } finally {
      await product.close()
    }
  })
}
