// Run outside push Verify. The local app invokes LibreOffice through its real
// Generate PDF action, then attaches and approves those same preview bytes.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium, expect } from '@playwright/test'
import { extractText, extractTextItems, getDocumentProxy } from 'unpdf'
import { approvedWordFixture } from '../api/word-template-fixture.mjs'
import { file, pdf } from '../api/files.mjs'
import { command, freePort, freshCopy, redact, startDev, stopDev } from './runtime.mjs'

const workspace = process.cwd()
const root = await mkdtemp(join(process.env.LOCKET_WORK_DIR || tmpdir(), 'locket-word-open-'))
const installation = join(root, 'installation')
let runtime, browser

try {
  await freshCopy(workspace, installation)
  const port = await freePort()
  await command(join(installation, 'node_modules/.bin/rer'), ['setup', '--owner-email', 'owner@example.test', '--non-interactive', '--port', String(port), '--no-queue'], installation)
  runtime = await startDev(installation, port)
  const { origin, entry } = runtime
  browser = await chromium.launch({ executablePath: process.env.LOCKET_CHROMIUM, args: ['--no-sandbox', '--password-store=basic'] })
  const ownerPage = await browser.newPage()
  const appReady = page => page.waitForURL(url => !url.hash.includes('rer-dev') && ['/app', '/setup'].includes(url.pathname))
  await ownerPage.goto(entry)
  await appReady(ownerPage)
  if (new URL(ownerPage.url()).pathname === '/setup') {
    await ownerPage.getByRole('checkbox').check()
    await ownerPage.getByRole('button', { name: 'Finish setup', exact: true }).click()
    await ownerPage.waitForURL(url => url.pathname === '/app')
  }

  const client = page => ({
    async command(type, payload, error) {
      const response = await page.request.post(origin + '/api/locket/commands', {
        headers: { origin }, data: { commandId: randomUUID(), type, payload },
      })
      const body = await response.json()
      if (error) assert.equal(body.error?.code, error)
      else assert.equal(body.ok, true, JSON.stringify(body.error))
      return body.result
    },
    async state() {
      const response = await page.request.get(origin + '/api/locket/state')
      assert.equal(response.status(), 200)
      return response.json()
    },
    async artifact(id) {
      const response = await page.request.get(origin + '/api/locket/files/' + id)
      assert.equal(response.status(), 200)
      return response.body()
    },
    preview: target => page.request.post(origin + '/api/locket/word-signing-pdf', { headers: { origin }, data: target }),
  })
  const owner = client(ownerPage)
  const requesterPage = await browser.newPage()
  const memberEntry = new URL(entry)
  const memberFragment = new URLSearchParams(memberEntry.hash.slice(1))
  memberFragment.set('next', '/auth/dev/enter?as=member')
  memberEntry.hash = memberFragment.toString()
  await requesterPage.goto(memberEntry.href)
  await appReady(requesterPage)
  const requester = client(requesterPage)
  const fixture = await approvedWordFixture({ owner }, { type: 'supplier', pricing: true })
  const draft = {
    title: 'Supplier MSA format proof', type: 'supplier', party: { name: 'Ridgeway Services', kind: 'supplier' },
    templateVersionId: fixture.versionId, fields: fixture.fields, clauseChoices: { processing: 'include' }, lineItems: fixture.lineItems,
  }
  const denied = async (target, status, code) => {
    const response = await requester.preview(target)
    assert.equal(response.status(), status)
    assert.equal((await response.json()).error.code, code)
  }
  const privateDraft = await owner.command('request.create', { ...draft, party: { name: 'Private Supplier', kind: 'supplier' }, restricted: true })
  const agreement = async id => (await owner.state()).agreements.find(row => row.id === id)
  const privateTarget = { agreementId: privateDraft.id, versionId: privateDraft.versionId, version: (await agreement(privateDraft.id)).version }
  await denied(privateTarget, 403, 'FORBIDDEN')
  await owner.command('role.set', { operatorId: (await requester.state()).actor.id, role: 'requester' })
  await denied(privateTarget, 404, 'NOT_FOUND')

  const created = await requester.command('request.create', draft)
  const state = await requester.state()
  const original = state.artifacts.find(row => row.version_id === created.versionId && row.role === 'original')
  const docx = await requester.artifact(original.id)
  const docxPath = join(root, 'generated.docx')
  await writeFile(docxPath, docx)
  execFileSync('unzip', ['-t', docxPath], { stdio: 'pipe' })
  for (const requirement of state.requirements.filter(row => row.agreement_id === created.id)) {
    await requester.command('requirement.attach', { agreementId: created.id, requirementId: requirement.id, file: file('required.pdf', pdf(requirement.label)) })
  }
  const target = async () => ({ agreementId: created.id, versionId: created.versionId, version: (await agreement(created.id)).version })
  const routing = async () => ({ ...(await target()), provider: 'paper', recipients: [{ name: 'Recipient', email: 'synthetic-locket-signer@example.test', action: 'sign' }] })
  const approve = async () => owner.command('approval.decide', { ...(await target()), kind: 'commercial', decision: 'approved' })
  await requester.command('agreement.submit', await target())
  await approve()
  await owner.command('package.prepare', await routing(), 'NEEDS_PDF')
  const current = await target()
  await denied({ ...current, version: current.version - 1 }, 409, 'STALE')
  await denied({ ...current, versionId: privateDraft.versionId }, 409, 'NOT_CURRENT')

  await requesterPage.goto(origin + '/app#agreement/' + created.id)
  await requesterPage.reload()
  const generated = requesterPage.waitForResponse(response => new URL(response.url()).pathname === '/api/locket/word-signing-pdf')
  await requesterPage.getByRole('button', { name: 'Generate PDF', exact: true }).click()
  const response = await generated
  assert.equal(response.status(), 200, response.ok() ? undefined : await response.text())
  assert.equal(response.headers()['cache-control'], 'no-store')
  assert.equal(response.headers()['content-type'], 'application/pdf')
  const preview = requesterPage.getByRole('link', { name: 'Open PDF preview' })
  await expect(preview).toBeVisible()
  assert.equal(await requesterPage.getByTitle('Generated signing PDF preview').getAttribute('src'), await preview.getAttribute('href'))
  const previewData = await preview.evaluate(async link => {
    const pdf = await (await fetch(link.href, { signal: AbortSignal.timeout(10_000) })).blob()
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(pdf)
    })
  })
  const rendered = Buffer.from(previewData.split(',')[1], 'base64')
  assert.equal(rendered.subarray(0, 5).toString(), '%PDF-')
  const renderedDigest = createHash('sha256').update(rendered).digest('hex')
  assert.deepEqual(await target(), current)
  assert.ok(!(await requester.state()).artifacts.some(row => row.version_id === created.versionId && row.role === 'rendition'))

  const document = await getDocumentProxy(new Uint8Array(rendered))
  const { text } = await extractText(document, { mergePages: true })
  for (const phrase of ['MASTER SERVICES AGREEMENT', 'North & South LLP', 'Ridgeway Services', 'February 2, 2027', 'Joint evaluation',
    'Data processing requires written instructions.', 'Firm legal department', 'Confidential template', 'Service', 'Price USD']) {
    assert.ok(text.includes(phrase), phrase)
  }
  assert.match(text, /\b1\.\s+Confidentiality survives for three years\./)
  assert.match(text, /Support \(1 x \$125\.50\)\s+125\.50\s+Training \(2 x \$200\.25\)\s+400\.50\s+Migration \(3 x \$300\.00\)\s+900\.00\s+Total\s+1426\.00/)

  // Text extraction alone would also pass for a flattened list of cells.
  const { items } = await extractTextItems(document)
  await document.loadingTask.destroy()
  assert.equal(items.length, 1, 'The fixture fits on one page')
  const position = prefix => {
    const item = items[0].find(item => item.str.trim().startsWith(prefix))
    assert.ok(item, `Missing PDF text position for ${prefix}`)
    return item
  }
  const title = position('MASTER SERVICES AGREEMENT')
  assert.ok(position('Firm legal department').y > title.y)
  assert.ok(title.fontSize > position('Data processing requires').fontSize, 'Title style is preserved')
  const heading = position('Price USD')
  let previousY = position('Service').y
  for (const [label, price] of [['Support', '125.50'], ['Training', '400.50'], ['Migration', '900.00'], ['Total', '1426.00']]) {
    const left = position(label), right = position(price)
    assert.ok(left.y < previousY, `${label} starts a new table row`)
    assert.ok(Math.abs(left.y - right.y) < 2, `${price} sits on the same row as ${label}`)
    assert.ok(right.x > left.x + left.width && Math.abs(right.x - heading.x) < 2, `${price} sits in the price column`)
    previousY = left.y
  }
  assert.ok(position('Confidential template').y < previousY)

  await requesterPage.getByRole('button', { name: 'Attach generated PDF', exact: true }).click()
  await expect(requesterPage.getByRole('link', { name: 'Signing PDF', exact: true })).toBeVisible()
  const attachedState = await owner.state()
  const attachment = attachedState.artifacts.find(row => row.version_id === created.versionId && row.role === 'rendition')
  assert.equal(attachment.sha256, renderedDigest)
  assert.ok((await requester.artifact(attachment.id)).equals(rendered), 'Attached PDF bytes equal the preview')
  assert.ok((await requester.artifact(original.id)).equals(docx), 'The retained DOCX is byte-identical')
  assert.ok(attachedState.approvals.some(row => row.agreement_id === created.id && row.invalidated_at))
  await owner.command('package.prepare', await routing(), 'STATUS')
  await denied(await target(), 409, 'RENDITION_EXISTS')
  await approve()
  const approvedState = await owner.state()
  const attachedVersion = approvedState.versions.find(row => row.id === created.versionId)
  assert.ok(approvedState.approvals.some(row => row.agreement_id === created.id && row.invalidated_at === null && row.version_digest === attachedVersion.digest))
  const packet = await owner.command('package.prepare', await routing())
  assert.ok((await owner.artifact(packet.pdfArtifactId)).equals(rendered), 'Signing package PDF bytes equal the preview')

  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
  const id = `sx-locket-c24-word-open-${sha}`
  if (process.env.LOCKET_BROWSER_OUTPUT) {
    const output = resolve(process.env.LOCKET_BROWSER_OUTPUT)
    if (output === workspace || output.startsWith(workspace + '/')) throw new Error('Evidence stays outside checkout.')
    await mkdir(output, { recursive: true })
    await writeFile(join(output, 'word-open-receipt.json'), JSON.stringify({
      id, head: sha, converter: execFileSync('soffice', ['--version'], { encoding: 'utf8' }).trim(),
      checks: ['ZIP opens', 'headers and footers', 'numbered paragraph', 'conditional clause and fields', 'three pricing rows and USD total', 'preview, attached and approved signing PDFs byte-identical'],
    }, null, 2) + '\n')
  }
  console.log(`PASS ${id}: requester generated, previewed and attached the formatted LibreOffice PDF. Signing used those exact approved bytes.`)
} catch (error) {
  console.error(redact(error.stack ?? error.message))
  process.exitCode = 1
} finally {
  await browser?.close()
  if (runtime) await stopDev(installation, runtime)
  await rm(root, { recursive: true, force: true })
}
