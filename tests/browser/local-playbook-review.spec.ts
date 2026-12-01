import { expect, test } from '@playwright/test'
import { docx, file } from '../api/files.mjs'
import { clauseSession } from './clause-session.mjs'
import { clickCommand } from './product-harness.mjs'

test.use({ ignoreHTTPSErrors: true })

for (const width of [1440, 390]) {
  test(`Configure and review exact playbook wording at ${width}px`, async ({ page }) => {
    const session = await clauseSession(page, width)
    const prohibited = 'Liability is uncapped.'
    const otherPassage = 'The governing-law schedule is missing.'
    const alternate = 'Liability is capped at fees paid.'
    try {
      await page.goto(`${session.origin}/app#library`)
      await page.getByText('Draft a playbook version', { exact: true }).click()
      await page.getByLabel('Rules', { exact: true }).fill([
        'liability | Liability | counsel',
        'Preferred: Liability is capped.',
        `Prohibited: ${prohibited}`,
        '',
        'law | Governing law | counsel',
        'Preferred: Delaware law governs.',
        '',
        'term | Duration | counsel',
        'Preferred: The agreement runs for one year.',
      ].join('\n'))
      await clickCommand(page, page.getByRole('button', { name: 'Save playbook draft', exact: true }), 'playbook.draft')
      await clickCommand(page, page.getByRole('button', { name: 'Activate v1', exact: true }), 'playbook.activate')
      await expect(page.getByText(`Prohibited wording: ${prohibited}`, { exact: true })).toBeVisible()

      const draft = await session.owner.command('request.create', { title: 'Reviewable supplier draft', type: 'nda',
        party: { name: 'Reviewable supplier', kind: 'supplier' }, file: file('review.docx', docx([prohibited, otherPassage])) })
      const reviewUrl = `${session.origin}/app#agreement/${draft.id}/review`
      await page.goto(reviewUrl)
      await page.reload()
      const panel = page.getByRole('region', { name: 'Local playbook review', exact: true })
      await clickCommand(page, panel.getByRole('button', { name: 'Run review', exact: true }), 'review.run')
      const liability = panel.getByRole('listitem').filter({ hasText: 'Liability' })
      await expect(liability).toContainText('Rule breached')
      await liability.getByRole('link', { name: 'See cited passage' }).click()
      await expect(page.locator('[data-search-hit]')).toHaveText(prohibited)
      await page.goto(reviewUrl)

      await liability.getByText('Review finding', { exact: true }).click()
      await liability.getByLabel('Proposed wording (optional)').fill(alternate)
      await liability.getByLabel('Decision note (optional)').fill('Reviewed the fee cap.')
      await liability.getByRole('radio', { name: 'Accept', exact: true }).check()
      await clickCommand(page, liability.getByRole('button', { name: 'Record finding decision' }), 'review.decide')
      await expect(liability).toHaveCount(0)
      await expect(page.getByText('Reviewed the fee cap.', { exact: false })).toBeVisible()

      const law = panel.getByRole('listitem').filter({ hasText: 'Governing law' })
      await law.getByText('Review finding', { exact: true }).click()
      await law.getByLabel('Exact passage (optional)').fill('\n' + otherPassage)
      await law.getByLabel('Explanation', { exact: true }).fill('Counsel needs the missing schedule.')
      await law.getByRole('radio', { name: 'Mark reviewed', exact: true }).check()
      await clickCommand(page, law.getByRole('button', { name: 'Record finding decision' }), 'review.decide')
      await expect(law).toContainText('Counsel needs the missing schedule.')
      await expect(law.getByRole('link', { name: 'See cited passage' })).toBeVisible()

      const duration = panel.getByRole('listitem').filter({ hasText: 'Duration' })
      await duration.getByText('Review finding', { exact: true }).click()
      await duration.getByRole('radio', { name: 'Reject', exact: true }).check()
      await clickCommand(page, duration.getByRole('button', { name: 'Record finding decision' }), 'review.decide')
      await expect(duration.getByText('Rejected', { exact: true })).toBeVisible()
      const state = await session.owner.state()
      const exceptions = state.routes[draft.id].filter((step: { kind: string }) => step.kind === 'exception')
      expect(exceptions).toHaveLength(1)
      const breach = state.deviations.find((row: { id: string }) => row.id === exceptions[0].deviationId)
      expect(breach.proposed_wording).toBe(alternate)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)
    } finally {
      await session.close()
    }
  })
}
