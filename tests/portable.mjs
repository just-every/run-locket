// Full public-command portability proof. Runs sequential fresh installations;
// every child and directory is owned by this script and closed in finally.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { appendFile, mkdtemp, cp, rm, readFile, writeFile } from "node:fs/promises";
import { compareArchives } from "../scripts/installer/archive-inventory.mjs";
import { escapeHtml } from "../src/modules/operator-auth/http.mjs";
import { pdf, docx, file, zip } from "./api/files.mjs";
import { endClause, renewalPdf } from "./api/renewal-pdf-fixture.mjs";
import { nativePdfImport, scannedPdf } from "./api/pdf-rendition-fixture.mjs";
import { familyConflictFixture } from "./api/family-conflict-fixture.mjs";
import { structuralWordReviewFixture, uploadedWordReview } from "./api/word-review-fixture.mjs";
import { agreement as packetAgreement, approvePacket, configurePacket, preparePacket, pricedOrderForm } from "./api/signature-packet-fixture.mjs";
import { sentOrderPacket } from "./api/signature-packet-fixture.mjs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { randomBytes, randomUUID } from "node:crypto";
import { fileRecords } from "@runeditrun/rer/modules/portability/files";
import { counterparty, entity, supplierDocx } from "./api/intake-draft-fixture.mjs";
import { setTimeout as delay } from "node:timers/promises";
import { PDFDocument } from "pdf-lib";
import { createServer as createHttpServer } from "node:http";
const workspace = resolve("."),
  parent = await mkdtemp(join(tmpdir(), "locket-portable-")),
  children = new Set();
const excluded = new Set([
  ".git",
  "node_modules",
  ".wrangler",
  ".rer",
  ".seed",
  ".cache",
  ".tanstack",
  "dist",
  "exports",
  "test-results",
]);
const saltmarshExample = 'examples/saltmarsh-outdoor'
const saltmarshBranding = JSON.parse(await readFile(join(workspace, saltmarshExample, 'branding.json'), 'utf8'))
const saltmarsh = JSON.parse(await readFile(join(workspace, saltmarshExample, 'settings.json'), 'utf8'))
const ownerEmail = 'owner@example.test'
const clean = (s) =>
  s
    .replace(/RER_OPEN[^\n]*/g, "RER_OPEN [private]")
    .replace(/token=[^\s"&<>]+/g, "token=[private]")
    .replace(/rer-dev=[^\s"&<>]+/g, "rer-dev=[private]");
const intakeAddress = 'requests@portable.example.test'
async function relayFor(root, port) {
  const secret = randomBytes(32).toString('hex')
  await appendFile(join(root, '.dev.vars'),
    `\nLOCKET_EMAIL_INTAKE_ADDRESS=${intakeAddress}\nLOCKET_EMAIL_INTAKE_SECRET=${secret}\n`, { mode: 0o600 })
  return async envelope => {
    const response = await fetch(`http://127.0.0.1:${port}/api/locket/email-intake/inbound`, {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify({ recipient: intakeAddress, ...envelope }),
    })
    assert.equal(response.status, 200, await response.text())
  }
}
async function copy(name) {
  const root = join(parent, name);
  await cp(workspace, root, {
    recursive: true,
    filter: (path) => {
      const rel = path.slice(workspace.length + 1);
      return (
        !excluded.has(rel.split("/")[0]) &&
        !rel.startsWith(".dev.vars") &&
        !rel.startsWith(".env")
      );
    },
  });
  // Setup may relink dependencies. Each installation must own its node_modules
  // so the public setup command cannot mutate the source checkout or its peer.
  await command(
    root,
    ["pnpm", "install", "--frozen-lockfile"],
    "corepack",
  );
  return root;
}
function child(root, args, executable = join(root, "node_modules/.bin/rer")) {
  const environment = { ...process.env };
  // Each scratch installation owns a new operation; the outer verification
  // token belongs to the source checkout and is invalid at another root.
  delete environment.RER_LOCAL_OPERATION;
  delete environment.RER_ONBOARDING_PROCESS_OWNER;
  const proc = spawn(executable, args, {
    cwd: root,
    env: {
      ...environment,
      CI: "true",
      RER_SERVER_JOURNEY: "1",
      WRANGLER_SEND_METRICS: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(proc);
  let output = "";
  for (const pipe of [proc.stdout, proc.stderr])
    pipe.on("data", (chunk) => (output += chunk));
  const done = new Promise((resolve, reject) => {
    proc.once("error", reject);
    proc.once("close", (code) => {
      children.delete(proc);
      resolve(code);
    });
  });
  return { proc, done, output: () => output };
}
async function command(root, args, executable) {
  const p = child(root, args, executable),
    code = await p.done;
  assert.equal(code, 0, clean(p.output()).slice(-5000));
}
async function setup(root, options, port) {
  const args = ['setup', ...options, '--port', String(port), '--non-interactive', '--no-queue', '--json'];
  try {
    await command(root, args);
  } catch (error) {
    // Resume the same installation if the first owner was claimed before teardown failed.
    if (!error.message.includes('Your application is running locally failed (Error).')) throw error;
    await command(root, args);
  }
}
async function setupSaltmarsh(root, p) {
  const answers = '.env.setup-answers.json'
  await writeFile(join(root, answers), JSON.stringify({ ...saltmarshBranding, OWNER_EMAIL: ownerEmail }), { mode: 0o600 })
  await setup(root, ['--answers', answers], p)
}
async function port() {
  const server = createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const p = server.address().port;
  await new Promise((r) => server.close(r));
  return p;
}
async function start(root, p) {
  const runtime = child(root, [
    "dev",
    "--foreground",
    "--port",
    String(p),
    "--no-queue",
  ]);
  try {
    const deadline = Date.now() + 10 * 60 * 1000;
    while (!runtime.output().includes("RER_READY") && Date.now() < deadline) {
      if (runtime.proc.exitCode !== null)
        throw Error(clean(runtime.output()).slice(-3000));
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(
      runtime.output().includes("RER_READY"),
      `The owned dev runtime did not report readiness within ten minutes.\n${clean(runtime.output()).slice(-3000)}`,
    );
    const origin = `http://127.0.0.1:${p}`;
    let cookie = "";
    const request = (path, method = "GET", body, as = cookie) =>
      fetch(origin + path, {
        method,
        redirect: "manual",
        headers: { origin, "content-type": "application/json", cookie: as },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    // Outside a browser, this test presents its installation's private dev
    // key and enters as the owner, as RER_OPEN does; local mail is suppressed.
    const key = (await readFile(join(root, '.rer/local/dev-key.env'), 'utf8'))
      .match(/^RER_DEV_KEY=([A-Za-z0-9_-]+)/m)?.[1];
    assert.ok(key, "Setup created this installation's private dev key");
    const signIn = async (persona) => {
      const entered = await fetch(`${origin}/auth/dev/enter?as=${persona}`, {
        redirect: "manual",
        headers: { "x-rer-dev-key": key },
      });
      assert.equal(entered.status, 303, await entered.text());
      return entered.headers.getSetCookie().map((x) => x.split(";")[0]).join("; ");
    };
    cookie = await signIn("owner");
    const setup = await request('/setup');
    if (setup.status === 200) {
      const completed = await fetch(origin + '/setup', {
        method: 'POST', redirect: 'manual', headers: { origin, cookie },
        body: new URLSearchParams({ confirm: 'yes' }),
      });
      assert.equal(completed.headers.get('location'), '/app', 'The owner can complete first-run setup');
    } else {
      assert.equal(setup.headers.get('location'), '/app', 'Completed setup opens the workspace');
    }
    return {
      request,
      signIn,
      sessionCookie: () => cookie,
      async cmd(type, payload, expectedError, as = cookie) {
        const response = await request("/api/locket/commands", "POST", {
          commandId: randomUUID(),
          type,
          payload,
        }, as);
        const result = await response.json();
        if (expectedError) {
          assert.ok(!response.ok, `${type} must refuse the request`);
          assert.equal(result.error?.code, expectedError);
          return result.error;
        }
        assert.equal(response.status, 200, JSON.stringify(result));
        return result.result;
      },
      async close() {
        if (runtime.proc.exitCode === null) runtime.proc.kill("SIGTERM");
        await runtime.done;
      },
    };
  } catch (error) {
    if (runtime.proc.exitCode === null) runtime.proc.kill("SIGTERM");
    await runtime.done;
    throw error;
  }
}
async function addSaltmarshRequest(runtime, { fieldId, templateVersionId, entityId }, title, value, lane) {
  return runtime.cmd('request.create', {
    title, type: 'supplier', value, templateVersionId, entityId,
    party: { name: 'Maine Gear Supply', kind: 'supplier' },
    customValues: { [fieldId]: lane },
  })
}
async function checkSaltmarsh(runtime, { ownerId, fieldId, viewId, templateVersionId, oldId, belowId, matchingId }, checkBrand = true) {
  if (checkBrand) {
    const lobby = await (await runtime.request('/', 'GET', undefined, '')).text()
    assert.ok(lobby.includes(saltmarshBranding.APP_NAME), 'The installation displays its own name')
    const workspace = await runtime.request('/app')
    assert.equal(workspace.status, 200)
    const workspaceHtml = await workspace.text()
    assert.ok(workspaceHtml.includes(`<span data-rer-name="true">${saltmarshBranding.APP_NAME}</span>`), 'The workspace header displays the installed name')
    assert.ok(workspaceHtml.includes(`<title>${saltmarshBranding.APP_NAME} — agreements Dev</title>`), 'The workspace title displays the installed name with the local Dev label')
    assert.ok(lobby.includes(`--rer-brand-accent:${saltmarshBranding.PRIMARY_COLOR}`), 'Setup passes the accent to the Lobby')
  }
  const state = await (await runtime.request('/api/locket/state')).json()
  assert.equal(state.actor.id, ownerId, 'The policy retains the installation owner identity')
  assert.equal(state.customFields.find(field => field.id === fieldId)?.name, saltmarsh.field.name)
  assert.ok(state.customValues.some(value => value.agreement_id === matchingId && value.field_id === fieldId && JSON.parse(value.value) === 'Oversize freight'))
  assert.ok(state.versions.some(version => version.agreement_id === matchingId && version.template_version_id === templateVersionId && version.text === saltmarsh.template.body.replace('{{counterparty}}', 'Maine Gear Supply')))
  for (const id of [oldId, belowId])
    assert.deepEqual(state.routes[id].map(step => step.label), ['Commercial approval'])
  assert.deepEqual(state.routes[matchingId].map(step => [step.label, step.approverId]), [[saltmarsh.approvalRule.name, ownerId]])
  const search = await (await runtime.request('/api/locket/search?q=Oversize%20freight')).json()
  assert.deepEqual(search.results.map(row => row.id), [matchingId])
  const view = await (await runtime.request(`/api/locket/repository?viewId=${viewId}`)).json()
  assert.deepEqual(view.rows.map(row => [row.id, row.values[`custom:${fieldId}`]]), [[matchingId, 'Oversize freight']])
  const csv = await (await runtime.request(`/api/locket/repository?viewId=${viewId}&format=csv`)).text()
  assert.equal(csv, '"Agreement","Receiving lane"\r\n"Paddle restock","Oversize freight"\r\n')
}

function checkAppArchive(before, after) {
  const ids = rows => [...rows].sort((x, y) => String(x.id ?? x.operator_id ?? x.agreement_id).localeCompare(String(y.id ?? y.operator_id ?? y.agreement_id)))
  for (const table of Object.keys(before.records)) assert.deepEqual(ids(after.records[table]), ids(before.records[table]), `${table} records preserved`)
  assert.deepEqual(after.files.map(f => [f.id, f.sha256, f.base64]).sort(), before.files.map(f => [f.id, f.sha256, f.base64]).sort(), 'every file preserved byte for byte')
}
// Locket's leave-and-return proof: a populated installation (library, an
// executed agreement with files, confirmed terms, a renewal and two move-ins)
// goes through `rer export` and `rer import` into an empty install.
let running, orbit
try {
  const source = await copy('source'), destination = await copy('destination'), p = await port()
  const example = join(workspace, 'examples', 'kettle-and-crumb')
  const exampleJson = async name => JSON.parse(await readFile(join(example, name), 'utf8'))
  const branding = await exampleJson('branding.json')
  const destinationBranding = await readFile(join(destination, 'src/branding.json'), 'utf8')
  await cp(join(example, 'branding.json'), join(source, 'src/branding.json'))
  await command(source, ['build', '--site', '--no-queue'])
  const publicContract = await readFile(join(source, 'dist/site/contract.html'), 'utf8')
  assert.match(publicContract, /<title>[^<]*Locket[^<]*<\/title>/)
  assert.ok(!publicContract.includes(escapeHtml(branding.name)), 'the public contract page keeps the seed identity')
  await setup(source, ['--owner-email', ownerEmail], p)
  const sourceRelay = await relayFor(source, p)
  assert.deepEqual(JSON.parse(await readFile(join(source, 'src/branding.json'), 'utf8')), branding, 'setup preserves custom branding copy')
  const orbitCredential = randomUUID()
  const deal = { id: 'opp_portable', title: 'Portable NDA', value_cents: 100000, expected_close_at: '2026-12-18', products: ['Support'] }
  orbit = createHttpServer((request, response) => {
    if (request.method !== 'GET' || request.headers.authorization !== `Bearer ${orbitCredential}` ||
        !request.url.startsWith(`/api/rest/v1/deals/${deal.id}?`)) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ deal }))
  })
  await new Promise((resolve, reject) => orbit.once('error', reject).listen(0, '127.0.0.1', resolve))
  const orbitOrigin = `http://127.0.0.1:${orbit.address().port}`
  await appendFile(join(source, '.dev.vars'), `\nORBIT_ORIGIN=${JSON.stringify(orbitOrigin)}\nORBIT_TOKEN=${JSON.stringify(orbitCredential)}\n`, { mode: 0o600 })
  running = await start(source, p)
  assert.ok((await (await running.request('/')).text()).includes(`data-rer-name>${escapeHtml(branding.name)}</span>`))
  // NOTIFY-001: personal channels, read state and honest delivery outcomes travel in the whole installation archive.
  await running.cmd('notification.preferences', { inApp: true, email: true, digest: false, timezone: 'America/Chicago' })
  const state = async () => (await running.request('/api/locket/state')).json()
  const scan = await running.cmd("legacy.import", nativePdfImport(await scannedPdf(), "Portable scanned agreement"))
  const endpoint = 'https://synthetic-locket.invalid/lifecycle'
  await running.cmd('connection.lifecycle-webhook', { endpoint, enabled: true, revision: 0, consent: true })
  const tpl = await running.cmd('template.create', { name: 'NDA', type: 'nda', body: 'NDA with {{counterparty}}.\n[[clause:term]]', fields: [], clauses: [{ key: 'term', title: 'Term', variants: [{ id: 'two', label: '2 years', text: 'Obligations last 2 years.' }] }] })
  await running.cmd('template.decide', { versionId: tpl.versionId, decision: 'approve' })
  const reviewedDeal = await running.request(`/api/locket/orbit/deals?id=${deal.id}`)
  assert.equal(reviewedDeal.status, 200, await reviewedDeal.clone().text())
  const { proof } = await reviewedDeal.json()
  const created = await running.cmd('request.create', { type: 'nda', party: { name: 'Portable Co', kind: 'partner' }, templateVersionId: tpl.versionId, orbitDeal: { id: deal.id, proof } })
  await running.cmd('notification.watch', { agreementId: created.id })
  const agreement = async () => (await state()).agreements.find(a => a.id === created.id)
  const report = 'Supplier shall submit a monthly availability report by August 31, 2027.'
  const insurance = 'Supplier must provide a certificate of insurance by 2027-08-31.'
  const pages = [['Term: NDA with Portable Co.', 'Obligations last 3 years.'], [report, insurance]]
  const rendition = await PDFDocument.create()
  for (const lines of pages) {
    const page = rendition.addPage()
    lines.forEach((line, index) => page.drawText(line, { x: 36, y: 780 - index * 20, size: 10 }))
  }
  let a = await agreement()
  const cap = 'Liability is capped at USD 25,000.'
  pages[0].push(cap)
  await running.cmd('version.upload', { agreementId: a.id, version: a.version, kind: 'counterparty', file: file('markup.docx', docx(pages.flat())) })
  a = await agreement()
  await running.cmd('agreement.submit', { agreementId: a.id, version: a.version })
  a = await agreement()
  await running.cmd('approval.decide', { agreementId: a.id, version: a.version, versionId: a.current_version_id, kind: 'commercial', decision: 'approved' })
  a = await agreement()
  await running.cmd('version.rendition', { agreementId: a.id, version: a.version, versionId: a.current_version_id, file: file('markup.pdf', await rendition.save()) })
  a = await agreement()
  await running.cmd('approval.decide', { agreementId: a.id, version: a.version, versionId: a.current_version_id, kind: 'commercial', decision: 'approved' })
  a = await agreement()
  const pkg = await running.cmd('package.prepare', { agreementId: a.id, version: a.version, provider: 'docusign', recipients: [{ name: 'Pat', email: 'pat@portable.example', action: 'sign' }] })
  a = await agreement()
  await running.cmd('package.sent', { agreementId: a.id, version: a.version, packageId: pkg.packageId, envelopeId: 'ENV-PORTABLE' })
  a = await agreement()
  const replacement = { name: 'Jordan', email: 'jordan@portable.example' }
  const changePdf = pdf('Synthetic provider confirmation of signer change')
  const change = await running.cmd('package.signer.correct', { agreementId: a.id, version: a.version, packageId: pkg.packageId,
    envelopeId: 'ENV-PORTABLE', order: 1, ...replacement, reason: 'The signer delegated in the signing service.',
    confirmed: true, evidence: file('signer-change.pdf', changePdf) })
  a = await agreement()
  const returned = Buffer.from(await (await running.request('/api/locket/files/' + pkg.pdfArtifactId)).arrayBuffer())
  const execution = await running.cmd('execution.record', { agreementId: a.id, version: a.version, envelopeId: 'ENV-PORTABLE', executedOn: '2026-08-01', documentConfirmed: true, signers: [replacement], signed: file('signed.pdf', returned), certificate: file('Summary.pdf', pdf('Certificate')) })
  assert.equal(execution.status, 'reconciled', 'AGENT-006 clean text-PDF execution precedes archive export')
  assert.equal(execution.checks.find(check => check.check === 'text').ok, true)
  const { ids: extractedIds } = await running.cmd('obligation.extract', { agreementId: a.id, version: (await agreement()).version })
  const extracted = (await state()).obligations.filter(o => extractedIds.includes(o.id))
  assert.equal(extracted.length, 2)
  const reportId = extracted.find(o => o.description === report).id
  const insuranceId = extracted.find(o => o.description === insurance).id
  const ownerId = (await state()).actor.id
  await running.cmd('obligation.update', { agreementId: a.id, obligationId: reportId, action: 'confirm', ownerId })
  const counsel = await running.signIn('member')
  const { operator } = await (await running.request('/auth/session', 'GET', undefined, counsel)).json()
  await running.cmd('role.set', { operatorId: operator.id, role: 'counsel' })
  const playbookScope = { agreementTypes: ['nda'], entityIds: [] }
  const drafted = await running.cmd('playbook.generate', { mode: 'local', templateVersionIds: [tpl.versionId], agreementIds: [a.id], scope: playbookScope }, undefined, counsel)
  assert.equal(drafted.status, 'proposed')
  const playbookReview = await running.cmd('playbook.generation.decide', { draftId: drafted.id, revision: 1, ruleKey: 'term', decision: 'accept', reason: 'Reviewed the cited sources.' }, undefined, counsel)
  const publishedPlaybook = await running.cmd('playbook.generation.approve', { draftId: drafted.id, revision: playbookReview.revision, scope: playbookScope, consent: true, reason: 'Approve for future NDAs.' }, undefined, counsel)
  for (const [key, value, quote] of [['end_date', '2028-08-01', 'Obligations last 3 years.'], ['notice_days', '45', 'NDA with Portable Co.']]) {
    const term = await running.cmd('term.propose', { agreementId: a.id, key, value, citation: { quote } })
    await running.cmd('term.decide', { agreementId: a.id, termId: term.id, decision: 'confirm' })
  }
  a = await agreement()
  await running.cmd('renewal.brief.configure', { agreementId: a.id, version: a.version, leadDays: 3650, decisionMakerId: (await state()).actor.id })
  const brief = await running.cmd('renewal.brief.prepare', { agreementId: a.id })
  const amendmentTemplate = await running.cmd('template.create', {
    name: 'Portable renewal amendment', type: 'amendment', body: 'Annual price USD {{annual_price}} for {{term_months}} months.',
    fields: [{ name: 'annual_price', label: 'Annual price' }, { name: 'term_months', label: 'Term in months' }],
  })
  await running.cmd('template.decide', { versionId: amendmentTemplate.versionId, decision: 'approve' })
  const mandate = await running.cmd('renewal.mandate.set', {
    briefId: brief.id, revision: 0, templateVersionId: amendmentTemplate.versionId,
    targetPrice: '950', maximumPrice: '980', minimumMonths: 24, maximumMonths: 24, clauseLimits: {},
  })
  const scope = { briefId: brief.id, mandateId: mandate.id }
  const offer = await running.cmd('renewal.offer.propose', { ...scope, termMonths: 24, clauseChoices: {} })
  const round = { ...scope, roundId: offer.id }
  await running.cmd('renewal.response.review', { ...round, decision: 'approve' })
  await running.cmd('renewal.response.sent', { ...round, sentReference: 'Portable opening offer sent by email.' })
  const amendment = await running.cmd('renewal.offer.accept', { ...round, offer: 'response', acceptanceReference: 'Portable email acceptance.' })
  const word = await uploadedWordReview({owner:{command:running.cmd,state}}, structuralWordReviewFixture())
  const reviewed = await running.cmd('word.review', {agreementId:word.a.id, version:word.a.version, versionId:word.uploaded.versionId, decisions:word.decisions})
  const wordVersions = [word.uploaded.versionId, reviewed.versionId]
  const readWordVersions = () => Promise.all(wordVersions.map(async id => {
    const response = await running.request('/api/locket/word-review?versionId=' + id)
    assert.equal(response.status, 200)
    return response.json()
  }))
  const wordBefore = await readWordVersions()
  assert.ok(wordBefore[0].changes.some(change => change.kind === 'tableRowDeletion'))
  assert.deepEqual(wordBefore[1].changes, [])
  assert.equal(wordBefore[1].baseVersionId, word.uploaded.versionId)
  const renewalPdfBytes = await renewalPdf([endClause], ['Renewal type: fixed term.', 'Notice period: 60 calendar days.'])
  const renewalImport = await running.cmd('legacy.import', nativePdfImport(renewalPdfBytes, 'Portable renewal'))
  assert.deepEqual(await running.cmd('term.suggest-renewal', { agreementId: renewalImport.id, version: 1 }), { status: 'proposed', count: 3 })
  const suggested = (await state()).terms.filter(t => t.agreement_id === renewalImport.id)
  const type = suggested.find(t => t.key === 'renewal_type')
  for (const term of suggested.filter(t => t.id !== type.id)) {
    await running.cmd('term.decide', { agreementId: renewalImport.id, termId: term.id, decision: 'confirm' })
  }
  assert.ok(!(await state()).renewals.some(r => r.agreement_id === renewalImport.id && r.deadline_at > 0))
  const owner = { command: running.cmd, state }
  const { template, blocks, lineItems, reviewedPdf } = await pricedOrderForm({ owner })
  const order = await running.cmd('request.create', {
    title: 'Portable order form packet', type: 'nda', party: { name: 'Order form counterparty', kind: 'customer' },
    file: file('agreement.pdf', pdf('Agreement with an order form')),
  })
  const generated = await running.cmd('package.document.generate', {
    agreementId: order.id, version: (await packetAgreement(owner, order.id)).version,
    templateVersionId: template.versionId, fields: template.fields, lineItems,
  })
  const attachment = await running.cmd('package.document.add', {
    agreementId: order.id, version: (await packetAgreement(owner, order.id)).version,
    generatedDocumentId: generated.artifactId, file: file('reviewed-order-form.pdf', reviewedPdf),
  })
  await configurePacket(owner, order.id, { documents: [{ artifactId: attachment.artifactId, purpose: 'sign' }] })
  await approvePacket(owner, order.id)
  const packet = await sentOrderPacket({ command: running.cmd, state, request: running.request }, 'Portable signing packet')
  const packetExecution = await running.cmd('execution.record', {
    ...packet.payload, returnedDocuments: [{ documentId: packet.orderId, file: file('returned-order.pdf', packet.order) }],
  })
  assert.equal(packetExecution.status, 'reconciled')
  const orderEvidence = packetExecution.checks.find(c => c.check === 'packet_documents').documents.find(d => d.documentId === packet.orderId)
  const MSA = '3F2A9C10-5B7E-4D21-9A6B-1C2D3E4F5A60'
  const dry = await running.cmd('import.preview', { kit: 'docusign-archive', label: 'Portable move-in', dateFormat: 'dmy', manifest: file('envelopes.csv', await readFile('tests/fixtures/docusign-archive/envelopes.csv')), files: [{ path: `${MSA}/MSA.pdf`, base64: pdf('Signed MSA', 2).toString('base64') }, { path: `${MSA}/Summary.pdf`, base64: pdf('MSA certificate').toString('base64') }] })
  let batch = (await state()).imports.find(b => b.id === dry.batchId)
  await running.cmd('import.apply', { batchId: batch.id, version: batch.version, fingerprint: batch.fingerprint })
  const searchCsv = Buffer.from('Agreement Code,Agreement Name,Contract Type,Second Party,Expiry Date\r\nICI-PORTABLE,Portable supplier agreement,Supplier,Portable vendor,2028-11-30\r\n')
  const search = await running.cmd('import.preview', {
    kit: 'icertis', source: 'search-export', label: 'Portable Icertis metadata',
    manifest: file('Agreements.csv', searchCsv),
  })
  assert.equal(search.counts.import, 1)
  await running.cmd('import.apply', { batchId: search.batchId, version: 1, fingerprint: search.fingerprint })
  const spotDraftCsv = Buffer.from('Contract Link,Contract Name,Counterparty Name,Expiration Date,Department\r\nhttps://app.spotdraft.com/contracts/v2/639001,Portable report agreement,Portable report party,2029-01-01,Legal\r\n')
  const spotDraft = await running.cmd('import.preview', { kit: 'spotdraft-report', label: 'Portable SpotDraft move-in', dateFormat: 'iso', manifest: file('report.csv', spotDraftCsv) })
  const spotDraftBatch = (await state()).imports.find(b => b.id === spotDraft.batchId)
  await running.cmd('import.apply', { batchId: spotDraftBatch.id, version: spotDraftBatch.version, fingerprint: spotDraftBatch.fingerprint })
  const repositoryDry = await running.cmd('import.preview', {
    kit: 'repository-zip', label: 'Portable repository',
    archive: file('repository.zip', zip([['Portable.docx', docx(['Portfolio renewal terms'])]])),
    manifest: file('repository.csv', Buffer.from('path,title,end_date\nPortable.docx,Portable repository agreement,2028-11-01\n')),
  })
  batch = (await state()).imports.find(b => b.id === repositoryDry.batchId)
  await running.cmd('import.apply', { batchId: batch.id, version: batch.version, fingerprint: batch.fingerprint })
  const reviewText = 'Liability is uncapped.'
  const book = await running.cmd('playbook.draft', { rules: [
    { key: 'liability', title: 'Liability', authority: 'counsel', preferred: 'Liability is capped.', alternatives: ['The cap is fees paid.'], prohibited: [reviewText] },
    { key: 'term', title: 'Duration', authority: 'counsel', preferred: 'This agreement runs for one year.', alternatives: [] },
  ] })
  await running.cmd('playbook.activate', { id: book.id })
  const reviewDraft = await running.cmd('request.create', { title: 'Portable review', type: 'nda',
    party: { name: 'Portable Review Co', kind: 'partner' }, file: file('review.docx', docx([reviewText])) })
  await running.cmd('review.run', { agreementId: reviewDraft.id, versionId: reviewDraft.versionId, playbookVersionId: book.id })
  const reviewFindings = (await state()).proposals.filter(p => p.agreement_id === reviewDraft.id && p.local_playbook_id === book.id)
  const reviewFinding = key => reviewFindings.find(p => JSON.parse(p.payload).findings[0].clauseKey === key)
  const accepted = await running.cmd('review.decide', { agreementId: reviewDraft.id, proposalId: reviewFinding('liability').id,
    decision: 'accept', proposedWording: 'Liability is capped at fees paid.', reason: 'Retain the reviewer’s wording.' })
  // Email can open a draft before the installation requires an entity choice.
  const forwarded = {
    from: 'owner@example.test', senderVerified: true, messageId: '<forwarded@portable.example.test>',
    subject: 'Portable contract', text: 'Retain the proposal and both original files.',
    attachments: [file('original.docx', docx(['Forwarded contract'])), file('schedule.pdf', pdf('Forwarded schedule'))],
  }
  await sourceRelay(forwarded)
  await sourceRelay({
    from: 'unknown@portable.example.test', senderVerified: true, messageId: '<unknown@portable.example.test>',
    subject: 'Portable held email', text: 'Retain the queue entry and original file.',
    attachments: [file('held.pdf', pdf('Held request'))],
  })
  const { id: entityId } = await running.cmd('entity.save', entity)
  const draftBytes = supplierDocx()
  const draftFile = file('supplier.docx', draftBytes)
  const preview = await running.request('/api/locket/intake/draft-preview', 'POST', { file: draftFile })
  assert.equal(preview.status, 200)
  const draft = await preview.json()
  const intake = await running.cmd('request.create', {
    title: 'Reviewed supplier draft', type: 'supplier', entityId, party: { name: counterparty, kind: 'supplier' },
    restricted: true, file: draftFile,
    draftReview: { fingerprint: draft.fingerprint, confirmed: true, term: '18 months', governingLaw: 'New York' },
  })
  const localQuestion = await running.cmd('question.askLocal', { question: 'What is our liability cap with Portable Co.?' })
  const localAnswer = await (await running.request('/api/locket/questions/' + localQuestion.id)).json()
  assert.equal(localAnswer.content.matches[0].citations[0].quote, cap)
  // The local runtime dispatches its minute trigger internally.
  const deadline = Date.now() + 90_000
  let ocrRendition = (await state()).pdfRenditions.find(row => row.agreement_id === scan.id)
  while (['queued', 'processing'].includes(ocrRendition.status) && Date.now() < deadline) {
    await delay(1000)
    ocrRendition = (await state()).pdfRenditions.find(row => row.agreement_id === scan.id)
  }
  assert.equal(ocrRendition.status, 'partial', 'REPO-002 local minute trigger reads the scan')
  const binding = { agreementId: scan.id, renditionId: ocrRendition.id, revision: ocrRendition.revision, page: 14,
    sourceSha256: ocrRendition.source_sha256, versionDigest: ocrRendition.version_digest }
  const machine = 'Aurora escr0w'
  const reading = await running.cmd('pdf.ocr.record', {
    ...binding, confidence: 86, lines: [{ text: machine, x: 66, y: 74, width: 370, height: 25 }],
  })
  const corrected = await running.cmd('pdf.ocr.correct', {
    ...binding, revision: reading.revision, line: 0, previous: machine, text: 'Aurora escrow', reason: 'Checked the scan.',
  })
  await running.cmd('preferences.calendar.enable', {})
  const subscriptionPath = '/api/locket/calendar/subscription'
  const subscription = await running.request(subscriptionPath)
  assert.equal(subscription.status, 200)
  const calendar = new URL((await subscription.json()).url)
  const calendarPath = calendar.pathname + calendar.search
  assert.equal((await running.request(calendarPath, 'GET', undefined, '')).status, 200)
  const family = await familyConflictFixture({ command: running.cmd, state }, { entityId })
  const review = await running.cmd('family.analysis.prepare', { agreementId: family.master.id, mode: 'recorded_notice' })
  const field = await running.cmd('field.save', await exampleJson('delivery-route.json'))
  const definition = await exampleJson('wholesale-form.json')
  definition.defaultRoute.ownerId = ownerId
  definition.defaultRoute.reviewerId = ownerId
  const bakeryForm = await running.cmd('form.save', { definition })
  await running.cmd('form.preview', { ...bakeryForm, answers: {} })
  const published = await running.cmd('form.publish', bakeryForm)
  const title = 'Kauri Street Café agreement'
  const route = 'North Shore'
  const bakery = await running.cmd('request.create', {
    title, type: 'customer', entityId, party: { name: 'Kauri Street Café', kind: 'customer' },
    formVersionId: published.versionId, customValues: { [field.id]: route },
  })
  const column = `custom:${field.id}`
  const view = await running.cmd('view.save', {
    name: 'North Shore cafés', sharedRoles: [],
    definition: { query: '', columns: ['title', column], filters: [{ field: column, operator: 'eq', value: route }], sort: { field: 'title', direction: 'asc' } },
  })
  const { id: fieldId } = await running.cmd('field.save', saltmarsh.field)
  const { versionId: templateVersionId } = await running.cmd('template.create', saltmarsh.template)
  const saltmarshRequest = { fieldId, templateVersionId, entityId }
  await running.cmd('template.decide', { versionId: templateVersionId, decision: 'approve' })
  await running.cmd('request.create', {
    title: 'Missing lane', type: 'supplier', templateVersionId, entityId,
    party: { name: 'Maine Gear Supply', kind: 'supplier' },
  }, 'FIELDS')
  const { id: oldId } = await addSaltmarshRequest(running, saltmarshRequest, 'Previous purchase', '25000', 'Standard cartons')
  const { version: policyVersion } = await running.cmd('approval.rules.save', { version: 0, rules: [{ ...saltmarsh.approvalRule, approverId: ownerId }] })
  for (const [value, matches] of [['24999.99', 0], ['25000', 1]]) {
    const { steps } = await running.cmd('approval.rules.preview', { version: policyVersion, sample: { type: 'supplier', value, risk: 'unknown', dataProcessing: false, findingKeys: [] } })
    assert.equal(steps.length, matches)
  }
  await running.cmd('approval.rules.publish', { version: policyVersion })
  const { id: belowId } = await addSaltmarshRequest(running, saltmarshRequest, 'Tent restock', '24999.99', 'Standard cartons')
  const { id: matchingId } = await addSaltmarshRequest(running, saltmarshRequest, 'Paddle restock', '25000', 'Oversize freight')
  const fieldKey = `custom:${fieldId}`
  const { id: viewId } = await running.cmd('view.save', {
    name: 'Dock appointments', sharedRoles: [],
    definition: {
      query: '', filters: [{ field: fieldKey, operator: 'eq', value: 'Oversize freight' }],
      sort: { field: 'title', direction: 'asc' }, columns: ['title', fieldKey],
    },
  })
  const adapted = { ownerId, fieldId, viewId, templateVersionId, oldId, belowId, matchingId }
  await checkSaltmarsh(running, adapted, false)
  const notification = (await state()).notifications.items.find(n => n.kind === 'watch_approval_approved' && !n.read_at)
  assert.ok(notification, 'NOTIFY-001 has a current event before export')
  await running.cmd('notification.read', { id: notification.id })
  const webhooks = (await state()).lifecycleWebhooks
  const before = await (await running.request('/api/locket/export')).json()
  const eventRows = before.records.agent_door_events
  const events = eventRows.map(row => JSON.parse(row.event))
  assert.deepEqual(events.filter(event => event.uri === `locket://agreements/${created.id}` || event.agreementId === created.id).map(event => event.type), [
    'request.created', 'version.changed', 'version.changed', 'approval.decided', 'version.changed', 'approval.decided',
  ])
  assert.ok(eventRows.every((row, index) => row.id === events[index].id))
  assert.equal(before.records.lk_repository_questions.find(row => row.id === localQuestion.id).provider, 'local')
  const [signerChange] = JSON.parse(before.records.lk_packages.find(p => p.id === pkg.packageId).signer_corrections)
  assert.deepEqual(signerChange.after, replacement, 'SIGN-002 exports the corrected signer')
  assert.equal(signerChange.evidenceArtifactId, change.evidenceArtifactId)
  assert.equal(before.files.find(f => f.id === change.evidenceArtifactId).base64, changePdf.toString('base64'))
  assert.ok(before.records.lk_audit.some(e => e.agreement_id === a.id && e.action === 'package.signer.correct' && e.actor_id === signerChange.recordedBy))
  assert.ok(!Object.hasOwn(before.records, 'lk_personal_calendars'))
  assert.ok(!JSON.stringify(before).includes(calendar.searchParams.get('key')))
  assert.deepEqual(before.records.lk_orbit_deal_sources, [{ agreement_id: created.id, origin: orbitOrigin, deal_id: deal.id, products: JSON.stringify(deal.products) }])
  assert.ok(before.records.lk_workflow_history.some(e => e.agreement_id === a.id && e.to_status === 'executed'), 'REPORT-001 observed execution is archived')
  assert.ok(before.records.lk_notifications.some(n => n.id === notification.id && n.read_at), 'NOTIFY-001 read state is archived')
  assert.ok(before.records.lk_notification_deliveries.some(n => n.status === 'suppressed'), 'NOTIFY-001 retains honest local suppression')
  const intakeReview = JSON.parse(before.records.lk_versions.find(v => v.id === intake.versionId).fields).intakeReview
  const confirmation = before.records.lk_audit.find(e => e.agreement_id === intake.id && e.action === 'request.draft.confirm')
  assert.deepEqual(intakeReview.suggestions, draft.suggestions)
  assert.deepEqual(intakeReview.confirmed, { counterparty, entity: entity.legalName, term: '18 months', governingLaw: 'New York' })
  assert.equal(intakeReview.confirmedBy, confirmation.actor_id)
  const draftOriginal = before.files.find(f => f.version_id === intake.versionId && f.role === 'original')
  assert.equal(intakeReview.sourceSha256, draftOriginal.sha256)
  assert.deepEqual(Buffer.from(draftOriginal.base64, 'base64'), draftBytes)
  const emailDraft = before.records.lk_email_intake_messages.find(message => message.subject === forwarded.subject)
  assert.equal(emailDraft.status, 'attached')
  assert.equal(emailDraft.needs_details, 1)
  assert.equal(before.records.lk_email_intake_messages.filter(message => message.status === 'held').length, 1)
  assert.equal(before.records.lk_proposals.find(p => p.id === reviewFinding('liability').id).decision_reason, 'Retain the reviewer’s wording.')
  assert.ok(before.records.lk_renewal_mandates.some(record => record.id === mandate.id))
  assert.ok(before.records.lk_renewal_rounds.some(record => record.id === offer.id && record.amendment_id === amendment.id && record.sent_reference))
  assert.deepEqual(before.records.lk_renewal_amendment_sources, [{ agreement_id: amendment.id, source_id: a.id }])
  const portableReport = before.records.lk_obligations.find(o => o.id === reportId)
  assert.deepEqual([portableReport.owner_id, portableReport.due_date, portableReport.recurrence, portableReport.status], [ownerId, '2027-08-31', 'monthly', 'confirmed'])
  assert.deepEqual([JSON.parse(portableReport.citation).page, JSON.parse(portableReport.citation).quote], [2, report])
  const portableInsurance = before.records.lk_obligations.find(o => o.id === insuranceId)
  assert.deepEqual([portableInsurance.owner_id, portableInsurance.evidence, portableInsurance.status], ['', 'file', 'proposed'])
  assert.equal(webhooks.endpoint, endpoint)
  assert.ok(webhooks.deliveries.length > 0, 'INT-002 creates deliveries in the source installation')
  assert.ok(before.records.lk_lifecycle_webhook_deliveries.some(d => ['queued', 'retrying'].includes(d.status)), 'INT-002 source has unsent deliveries')
  assert.ok(before.exclusions.lk_lifecycle_webhook)
  assert.equal(before.records.lk_lifecycle_webhook, undefined)
  assert.ok(before.records.lk_renewals.some(row => row.agreement_id === family.master.id))
  const archivedReview = before.records.lk_family_analyses.find(row => row.id === review.id)
  assert.equal(archivedReview.mode, 'recorded_notice')
  assert.deepEqual(JSON.parse(archivedReview.conflicts)[0].candidates.map(c => c.value).sort(), ['30', '60', '90'])
  assert.ok(before.records.lk_custom_fields.some(row => row.id === field.id))
  assert.ok(before.records.lk_custom_values.some(row => row.agreement_id === bakery.id && row.field_id === field.id))
  assert.ok(before.records.lk_intake_form_versions.some(row => row.id === published.versionId))
  assert.ok(before.records.lk_request_forms.some(row => row.agreement_id === bakery.id && row.form_version_id === published.versionId))
  assert.ok(before.records.lk_saved_views.some(row => row.id === view.id))
  assert.equal(before.records.lk_playbook_drafts.find(d => d.id === drafted.id).status, 'approved')
  assert.equal(before.records.lk_playbook_draft_applications.find(d => d.id === publishedPlaybook.playbookId).draft_id, drafted.id)
  const oldSession = running.sessionCookie()
  await running.close()
  running = null
  const archive = join(parent, 'installation.rer')
  await command(source, ['export', '--output', archive, '--no-queue'])
  // The minute trigger can record another webhook attempt while the source
  // stops. Compare those tables against the actual archive cutoff.
  const stoppedRecords = { lk_audit: [], lk_connection_health: [], lk_lifecycle_webhook_deliveries: [] }
  for await (const record of fileRecords(archive)) {
    if (record.kind === 'manifest') {
      assert.ok(record.excludedTables.includes('lk_personal_calendars'))
      assert.ok(!record.tables.some(table => table.name === 'lk_personal_calendars'))
    } else if (record.kind === 'part') {
      for (const item of record.items) {
        if (item.kind === 'row' && Object.hasOwn(stoppedRecords, item.table)) stoppedRecords[item.table].push(item.row)
      }
    }
  }
  await command(destination, ['import', '--input', archive, '--yes', '--no-queue'])
  // Compare portable rows before setup and sign-in update local auth settings.
  const restoredArchive = join(parent, 'restored.rer')
  await command(destination, ['export', '--output', restoredArchive, '--no-queue'])
  const comparison = await compareArchives(archive, restoredArchive, { afterRestore: true })
  console.log(`PORT-001: compared ${comparison.records} archive rows and ${comparison.files} file digests before setting up the restored owner.`)
  const p2 = await port()
  assert.equal(await readFile(join(destination, 'src/branding.json'), 'utf8'), destinationBranding, 'the archives preserve the destination checkout branding')
  await setupSaltmarsh(destination, p2)
  const restoredRelay = await relayFor(destination, p2)
  running = await start(destination, p2)
  assert.equal((await running.request('/api/locket/state', 'GET', undefined, oldSession)).status, 401, 'restored operator evidence does not restore the source session')
  const after = await (await running.request('/api/locket/export')).json()
  const restoredWebhooks = (await state()).lifecycleWebhooks
  assert.equal(restoredWebhooks.endpoint, null, 'INT-002 requires fresh webhook consent after restore')
  assert.deepEqual(restoredWebhooks.deliveries.map(d => d.id).sort(), webhooks.deliveries.map(d => d.id).sort(), 'INT-002 retains delivery history')
  assert.ok(restoredWebhooks.deliveries.every(d => !['queued', 'retrying', 'sending'].includes(d.status)), 'INT-002 restored history cannot dispatch')
  assert.equal((await running.request(subscriptionPath)).status, 404, 'restore requires a fresh subscription')
  assert.equal((await running.request(calendarPath, 'GET', undefined, '')).status, 404, 'the source link has no access to the restored installation')
  assert.deepEqual(after.records.agent_door_events, eventRows, 'BASE-AGENT-010 event IDs, payloads and cursor sequence survive restore')
  const restoredOrbit = await (await running.request('/api/locket/state')).json()
  assert.equal(restoredOrbit.orbitIntakeAvailable, false, 'Orbit credentials are private installation settings')
  assert.deepEqual(restoredOrbit.orbitDealSources, before.records.lk_orbit_deal_sources, 'INTAKE-004 restores source provenance without the private connection')
  const ids = rows => [...rows].sort((x, y) => String(x.id ?? x.operator_id ?? x.agreement_id).localeCompare(String(y.id ?? y.operator_id ?? y.agreement_id)))
  for (const [table, expected] of Object.entries({ ...before.records, ...stoppedRecords })) assert.deepEqual(ids(after.records[table]), ids(expected), `${table.startsWith('lk_notification') || table === 'lk_person_preferences' ? 'NOTIFY-001 ' : ''}${table} restored exactly`)
  assert.deepEqual(after.files.map(f => [f.id, f.sha256, f.base64]).sort(), before.files.map(f => [f.id, f.sha256, f.base64]).sort(), 'every file restored byte for byte')
  const restoredPacket = (await state()).executions.find(e => e.id === packetExecution.executionId)
  assert.deepEqual(JSON.parse(restoredPacket.checks), packetExecution.checks)
  const restoredOrder = await running.request('/api/locket/files/' + orderEvidence.returnedArtifactId)
  assert.equal(restoredOrder.status, 200)
  assert.deepEqual(Buffer.from(await restoredOrder.arrayBuffer()), packet.order)
  const orderFormFiles = archive => ids(archive.files.filter(f => [generated.artifactId, attachment.artifactId].includes(f.id)))
  assert.equal(orderFormFiles(before).length, 2)
  assert.deepEqual(orderFormFiles(after), orderFormFiles(before), 'SIGN-005 restores every file metadata field, including order form provenance')
  const restoredPdf = after.files.find(f => f.id === attachment.artifactId)
  assert.equal(JSON.parse(restoredPdf.provenance).generatedDocumentSha256, generated.sha256)
  const prepared = await preparePacket({ command: running.cmd, state }, order.id)
  assert.equal(prepared.manifest.documents.find(d => d.artifactId === attachment.artifactId).sha256, attachment.sha256)
  assert.deepEqual(prepared.manifest.fields.map(f => [f.kind, f.anchor]), blocks.map(b => [b.kind, b.anchor]))
  const restoredSearch = after.importJournal.find(j => j.batchId === search.batchId)
  assert.deepEqual(Buffer.from(restoredSearch.originals[0].original.base64, 'base64'), searchCsv)
  const reviewState = await (await running.request('/api/locket/state')).json()
  assert.deepEqual(reviewState.routes[reviewDraft.id].filter(step => step.kind === 'exception').map(step => step.deviationId), [accepted.deviationId])
  await running.cmd('review.decide', { agreementId: reviewDraft.id, proposalId: reviewFinding('term').id, decision: 'reject', reason: 'Closed after restore.' })
  const restored = await (await running.request('/api/locket/state')).json()
  assert.deepEqual(JSON.parse(restored.versions.find(v => v.id === intake.versionId).fields).intakeReview, intakeReview)
  assert.deepEqual(restored.audit.find(e => e.id === confirmation.id), confirmation)
  const download = await running.request('/api/locket/files/' + draftOriginal.id)
  assert.equal(download.status, 200)
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), draftBytes)
  const restoredQuestion = await running.request('/api/locket/questions/' + localQuestion.id)
  assert.equal(restoredQuestion.status, 200)
  assert.deepEqual((await restoredQuestion.json()).content, localAnswer.content)
  const restoredOcrSearch = await (await running.request('/api/locket/search?q=Aurora%20escrow')).json()
  const [passage] = restoredOcrSearch.results.find(row => row.id === scan.id).matches
  assert.equal(passage.page, 14, 'REPO-002 OCR remains searchable after restore')
  assert.equal(passage.readingRevision, corrected.revision)
  const restoredObligations = await state()
  assert.deepEqual(restoredObligations.ownerObligations.map(o => o.id), [reportId])
  const restoredSource = JSON.parse(restoredObligations.obligations.find(o => o.id === insuranceId).citation)
  const sourceFile = await running.request('/api/locket/files/' + restoredSource.artifactId)
  assert.equal(sourceFile.headers.get('x-locket-sha256'), restoredSource.sourceSha256)
  assert.deepEqual(Buffer.from(await sourceFile.arrayBuffer()), returned)
  assert.deepEqual(ids(after.files), ids(before.files), 'every file restored with its exact bytes, digests and metadata')
  await restoredRelay(forwarded)
  await restoredRelay({
    ...forwarded, messageId: '<reply@portable.example.test>', inReplyTo: forwarded.messageId,
    subject: 'Re: Portable contract', text: 'A reply to the restored draft.', attachments: [],
  })
  const restoredMail = (await state()).emailIntake
  assert.equal(restoredMail.messages.length, 2)
  assert.ok(restoredMail.messages.every(message => message.agreement_id === emailDraft.agreement_id))
  assert.equal(restoredMail.held.length, 1)
  await running.cmd('connection.lifecycle-webhook', { endpoint, enabled: true, revision: restoredWebhooks.revision, consent: true })
  assert.ok((await state()).lifecycleWebhooks.deliveries.every(d => !['queued', 'retrying', 'sending'].includes(d.status)), 'INT-002 fresh consent does not revive source deliveries')
  assert.deepEqual(await readWordVersions(), wordBefore, 'NEG-002 restores both review views, including the revision and relocated comment anchors')
  await running.cmd('preferences.calendar.enable', {})
  const freshCalendar = await running.request(subscriptionPath)
  assert.equal(freshCalendar.status, 200)
  const freshLink = new URL((await freshCalendar.json()).url)
  assert.equal((await running.request(freshLink.pathname + freshLink.search, 'GET', undefined, '')).status, 200)
  const restoredFamily = await state()
  assert.ok(restoredFamily.familyBlocks.includes(family.master.id))
  assert.equal(restoredFamily.familyAnalyses.find(row => row.id === review.id).stale, false)
  const byBatch = (a, b) => a.batchId.localeCompare(b.batchId)
  assert.deepEqual(after.importJournal.sort(byBatch), before.importJournal.sort(byBatch), 'import journal and source originals restored exactly')
  const csv = await running.request(`/api/locket/repository?viewId=${encodeURIComponent(view.id)}&format=csv`)
  assert.equal(csv.status, 200)
  assert.equal(await csv.text(), `"Agreement","Delivery route"\r\n"${title}","${route}"\r\n`)
  await checkSaltmarsh(running, adapted)
  // The saved-view CSV records an audit event, so snapshot again before upgrading.
  const beforeUpgrade = await (await running.request('/api/locket/export')).json()
  await running.close()
  running = null
  // Rehearse a forward-only schema change on the restored copy.
  await writeFile(join(destination, 'migrations/core/9999_portability_probe.sql'),
    'ALTER TABLE lk_custom_fields ADD COLUMN portability_probe INTEGER NOT NULL DEFAULT 1;\n')
  await command(destination, ['install', '--no-queue'])
  running = await start(destination, p2)
  const upgraded = await (await running.request('/api/locket/export')).json()
  upgraded.records.lk_custom_fields = upgraded.records.lk_custom_fields.map(({ portability_probe, ...field }) => {
    assert.equal(portability_probe, 1, 'The forward migration backfills the new column')
    return field
  })
  checkAppArchive(beforeUpgrade, upgraded)
  await checkSaltmarsh(running, adapted)
  const { id: restoredRequest } = await addSaltmarshRequest(running, saltmarshRequest, 'New purchase after restore', '25000', 'Direct to customer')
  assert.equal((await state()).routes[restoredRequest][0].label, saltmarsh.approvalRule.name, 'New requests use the restored publication')
  // The restored owner continues work: the move-in journal still undoes, and new terms still compute.
  batch = (await (await running.request('/api/locket/state')).json()).imports.find(b => b.id === dry.batchId)
  await running.cmd('import.undo', { batchId: batch.id, version: batch.version, reason: 'Undo the restored move-in through its retained journal' })
  const restoredBatch = (await state()).imports.find(b => b.id === search.batchId)
  await running.cmd('import.undo', { batchId: restoredBatch.id, version: restoredBatch.version, reason: 'Undo the restored metadata batch' })
  const spotDraftJournal = after.importJournal.find(entry => entry.batchId === spotDraft.batchId)
  assert.deepEqual(spotDraftJournal, before.importJournal.find(entry => entry.batchId === spotDraft.batchId))
  assert.deepEqual(Buffer.from(spotDraftJournal.originals.find(item => item.kind === 'artifact').original.base64, 'base64'), spotDraftCsv)
  const restoredSpotDraft = (await state()).imports.find(b => b.id === spotDraft.batchId)
  await running.cmd('import.undo', { batchId: restoredSpotDraft.id, version: restoredSpotDraft.version, reason: 'Undo the restored SpotDraft batch' })
  assert.deepEqual(after.importJournal.find(journal => journal.batchId === repositoryDry.batchId), before.importJournal.find(journal => journal.batchId === repositoryDry.batchId), 'the ZIP, CSV and member bytes and digests survive restore')
  batch = (await state()).imports.find(b => b.id === repositoryDry.batchId)
  assert.equal((await running.cmd('import.undo', { batchId: batch.id, version: batch.version, reason: 'Undo the restored repository ZIP' })).status, 'undone')
  const fix = await running.cmd('term.propose', { agreementId: a.id, key: 'end_date', value: '2028-09-01', reason: 'Correction after restore', citation: { quote: 'Obligations last 3 years.' } })
  await running.cmd('term.decide', { agreementId: a.id, termId: fix.id, decision: 'confirm' })
  assert.ok(!(await state()).renewals.some(r => r.agreement_id === renewalImport.id && r.deadline_at > 0))
  await running.cmd('term.decide', { agreementId: renewalImport.id, termId: type.id, decision: 'confirm' })
  const final = await (await running.request('/api/locket/state')).json()
  assert.deepEqual(final.agreements.map(agreement => agreement.id).sort(), [a.id, order.id, packet.id, amendment.id, reviewDraft.id, intake.id, scan.id, emailDraft.agreement_id, word.a.id, renewalImport.id, family.master.id, family.amendment.id, family.order.id, bakery.id, oldId, belowId, matchingId, restoredRequest].sort())
  assert.equal(final.proposals.find(p => p.id === reviewFinding('term').id).status, 'rejected')
  assert.deepEqual(final.watchedAgreementIds, [a.id], 'INTAKE-005 the restored owner still watches the agreement')
  assert.equal(final.renewals.find(r => r.agreement_id === a.id).deadline_date, '2028-07-18')
  assert.equal(final.renewals.find(r => r.agreement_id === renewalImport.id).deadline_date, '2031-11-01')
  await running.close()
  running = null
  console.log('PORT-001: fresh rer export/import restored Locket records and files, including bakery fields, forms and CSV results. The restored owner undid the move-in and corrected a term.')
  console.log('NOTIFY-001: fresh rer export/import restored every Locket record and file byte for byte; a new owner session undid the restored move-in and corrected a term.')
  console.log('Saltmarsh: restored and upgraded the receiving lane, search, saved view and CSV, published threshold and original request snapshots.')
} finally {
  if (running) await running.close().catch(() => {})
  if (orbit?.listening) await new Promise(resolve => orbit.close(resolve))
  for (const proc of children) {
    proc.kill('SIGTERM')
    await new Promise(r => (proc.exitCode !== null ? r() : proc.once('close', r)))
  }
  await rm(parent, { recursive: true, force: true })
}
