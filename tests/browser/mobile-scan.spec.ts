import { test, expect, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { PDFDict, PDFDocument, PDFName, PDFRawStream } from 'pdf-lib'
import { productPage } from './product-harness.mjs'
import { file, pdf } from '../api/files.mjs'

test.use({ ignoreHTTPSErrors: true, locale: 'en-US', timezoneId: 'America/New_York' })

async function photo(page: Page, name: string, width: number, height: number, color: string) {
  const base64 = await page.evaluate(({ width, height, color }) => {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')!
    context.fillStyle = color
    context.fillRect(0, 0, width, height)
    return canvas.toDataURL('image/png').split(',')[1]
  }, { width, height, color })
  return { name, mimeType: 'image/png', buffer: Buffer.from(base64, 'base64') }
}

test('MOBILE-001 / MOBILE-002 scans, reorders and retakes signed pages with stale execution refused at 390px', async ({ page }) => {
  const { h, origin, command, state, close } = await productPage(page, { width: 390 })
  try {
    const viewer = await h.invite('scan-viewer@example.test', 'viewer')
    const text = 'Both parties agree to keep their shared information confidential.'
    const original = pdf(text)
    const { id } = await command('request.create', {
      title: 'Paper confidentiality agreement', type: 'nda', restricted: true,
      party: { name: 'Scan customer', kind: 'customer' }, file: file('approved.pdf', original), text,
    })
    const agreement = async () => (await state()).agreements.find((row: { id: string }) => row.id === id)
    let a = await agreement()
    await command('agreement.submit', { agreementId: id, version: a.version })
    a = await agreement()
    await command('approval.decide', { agreementId: id, version: a.version, versionId: a.current_version_id, kind: 'commercial', decision: 'approved' })
    a = await agreement()
    const pkg = await command('package.prepare', {
      agreementId: id, version: a.version, provider: 'paper',
      recipients: [{ name: 'Alex', email: 'alex@example.test', action: 'sign' }],
    })
    a = await agreement()
    await command('package.sent', { agreementId: id, version: a.version, packageId: pkg.packageId, envelopeId: 'Paper-001' })
    a = await agreement()

    await page.goto(origin + `/app#agreement/${id}/execution`)
    await expect(page.getByLabel('Signed PDF', { exact: true })).toBeVisible()
    await page.getByRole('radio', { name: 'Scan paper copy' }).check()
    await expect(page.locator('input[type=file][capture]')).toHaveAttribute('capture', 'environment')
    const capture = async (button: string, image: Awaited<ReturnType<typeof photo>>) => {
      const chooser = page.waitForEvent('filechooser')
      await page.getByRole('button', { name: button, exact: true }).click()
      await (await chooser).setFiles(image)
    }
    await capture('Capture page', await photo(page, 'first.png', 900, 1200, '#92400e'))
    await capture('Capture page', await photo(page, 'second.png', 3000, 2000, '#0f766e'))

    const previews = page.getByRole('list', { name: 'Scanned pages' }).getByRole('img')
    const widths = () => previews.evaluateAll(images => images.map(image => (image as HTMLImageElement).naturalWidth))
    await expect.poll(widths).toEqual([900, 2200])
    await page.getByRole('button', { name: 'Move earlier, page 2', exact: true }).click()
    await expect.poll(widths).toEqual([2200, 900])
    await capture('Retake page 2', { name: 'invalid.png', mimeType: 'image/png', buffer: Buffer.from('Not a photo') })
    await expect(page.getByRole('alert')).toContainText('This photo could not be opened')
    await expect.poll(widths).toEqual([2200, 900])
    await capture('Retake page 2', await photo(page, 'retaken.png', 1000, 1400, '#1d4ed8'))
    await expect.poll(widths).toEqual([2200, 1000])
    await expect(page.getByRole('alert')).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true)

    const expectedImages = await previews.evaluateAll(async images => Promise.all(images.map(async image =>
      Array.from(new Uint8Array(await (await fetch((image as HTMLImageElement).src)).arrayBuffer())),
    )))

    await page.getByLabel('Executed on', { exact: true }).fill('2026-11-30')
    await page.getByRole('checkbox', { name: 'I checked that this signed file is the packaged document.' }).check()

    // An independent API request changes the record while the phone shows the earlier revision.
    await command('agreement.legal-note', { agreementId: id, version: a.version, body: 'Paper original held by Legal.' })
    expect((await agreement()).version).toBe(a.version + 1)
    const record = async () => {
      const response = page.waitForResponse(r => r.url() === origin + '/api/locket/commands' && r.request().method() === 'POST')
      await page.getByRole('button', { name: 'Record execution', exact: true }).click()
      return response
    }
    const stale = await record()
    expect(stale.status()).toBe(409)
    expect((await stale.json()).error.code).toBe('STALE')
    await expect(page.getByRole('alert')).toContainText('changed since you loaded it')
    const rejected = await state()
    expect(rejected.executions.filter((row: any) => row.agreement_id === id)).toHaveLength(0)
    expect(rejected.artifacts.filter((row: any) => row.agreement_id === id && row.role === 'signed')).toHaveLength(0)
    await expect.poll(widths).toEqual([2200, 1000])

    const refresh = page.waitForResponse(r => r.url() === origin + '/api/locket/state' && r.ok())
    await page.getByRole('button', { name: 'Reload records' }).click()
    await refresh
    const recorded = await record()
    const body = await recorded.json()
    expect(body.ok, JSON.stringify(body.error)).toBe(true)
    expect(body.result.status).toBe('needs_review')
    expect(body.result.checks.find((check: any) => check.check === 'text').comparison.signedPages).toBe(2)
    expect((await agreement()).status).toBe('out_for_signature')

    const evidence = page.getByRole('article').filter({ has: page.getByRole('link', { name: 'Signed PDF', exact: true }) })
    await expect(evidence).toBeFocused()
    await expect(evidence).toBeInViewport()
    const link = evidence.getByRole('link', { name: 'Signed PDF', exact: true })
    const downloadEvent = page.waitForEvent('download')
    await link.click()
    const download = await downloadEvent
    expect(download.suggestedFilename()).toBe('scanned-signed-agreement.pdf')
    const bytes = await readFile(await download.path())
    const submitted = recorded.request().postDataJSON().payload.signed
    expect(submitted).toEqual(stale.request().postDataJSON().payload.signed)
    expect(bytes).toEqual(Buffer.from(submitted.base64, 'base64'))
    const downloaded = await PDFDocument.load(bytes)
    expect(downloaded.getPageCount()).toBe(2)
    const embeddedImages = downloaded.getPages().map(pdfPage => {
      const images = pdfPage.node.Resources()!.lookup(PDFName.of('XObject'), PDFDict)
      const [imageName] = images.keys()
      expect(images.keys()).toHaveLength(1)
      return Array.from(images.lookup(imageName, PDFRawStream).getContents())
    })
    expect(embeddedImages).toEqual(expectedImages)

    const saved = await state()
    const execution = saved.executions.find((row: any) => row.id === body.result.executionId)
    const artifact = saved.artifacts.find((row: any) => row.id === execution.signed_artifact_id)
    expect(artifact.sha256).toBe(createHash('sha256').update(bytes).digest('hex'))
    expect(saved.audit.some((row: any) => row.agreement_id === id && row.action === 'execution.record')).toBe(true)
    const reason = 'Reviewed both photographed pages against the signed paper original.'
    page.once('dialog', dialog => dialog.accept(reason))
    await page.getByRole('button', { name: 'Accept with reason', exact: true }).click()
    await expect(page.getByText(reason, { exact: false })).toBeVisible()
    expect((await agreement()).status).toBe('executed')
    const originalLink = await h.owner.request('/api/locket/files/' + pkg.pdfArtifactId)
    expect(Buffer.from(await originalLink.arrayBuffer())).toEqual(original)
    expect((await viewer.request('/api/locket/files/' + artifact.id)).status).toBe(404)
  } finally {
    await close()
  }
})
