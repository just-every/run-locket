// Full public-command portability proof. Runs sequential fresh installations;
// every child and directory is owned by this script and closed in finally.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, cp, rm, readFile, writeFile } from "node:fs/promises";
import { pdf, docx, file } from "./api/files.mjs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:net";
import { randomUUID } from "node:crypto";
import { compareArchives } from "../scripts/installer/archive-inventory.mjs";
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
const example = 'examples/saltmarsh-outdoor'
const branding = JSON.parse(await readFile(join(workspace, example, 'branding.json'), 'utf8'))
const saltmarsh = JSON.parse(await readFile(join(workspace, example, 'settings.json'), 'utf8'))
const ownerEmail = 'owner@example.test'
const clean = (s) =>
  s
    .replace(/RER_OPEN[^\n]*/g, "RER_OPEN [private]")
    .replace(/token=[^\s"&<>]+/g, "token=[private]")
    .replace(/rer-dev=[^\s"&<>]+/g, "rer-dev=[private]");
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
async function setupSaltmarsh(root, p) {
  const answers = '.env.setup-answers.json'
  await writeFile(join(root, answers), JSON.stringify({ ...branding, OWNER_EMAIL: ownerEmail }), { mode: 0o600 })
  await command(root, ['setup', '--answers', answers, '--port', String(p), '--non-interactive', '--no-queue'])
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
    const deadline = Date.now() + 120000;
    while (!runtime.output().includes("RER_READY") && Date.now() < deadline) {
      if (runtime.proc.exitCode !== null)
        throw Error(clean(runtime.output()).slice(-3000));
      await new Promise((r) => setTimeout(r, 200));
    }
    assert.ok(
      runtime.output().includes("RER_READY"),
      clean(runtime.output()).slice(-3000),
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
    const entered = await fetch(`${origin}/auth/dev/enter?as=owner`, {
      redirect: "manual",
      headers: { "x-rer-dev-key": key },
    });
    assert.equal(entered.status, 303, await entered.text());
    cookie = entered.headers
      .getSetCookie()
      .map((x) => x.split(";")[0])
      .join("; ");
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
      sessionCookie: () => cookie,
      async cmd(type, payload, expectedError) {
        const response = await request("/api/locket/commands", "POST", {
          commandId: randomUUID(),
          type,
          payload,
        });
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
async function addSaltmarshRequest(runtime, fieldId, templateVersionId, title, value, lane) {
  return runtime.cmd('request.create', {
    title, type: 'supplier', value, templateVersionId,
    party: { name: 'Maine Gear Supply', kind: 'supplier' },
    customValues: { [fieldId]: lane },
  })
}
async function checkSaltmarsh(runtime, { ownerId, fieldId, viewId, templateVersionId, oldId, belowId, matchingId }) {
  const lobby = await (await runtime.request('/', 'GET', undefined, '')).text()
  assert.ok(lobby.includes(branding.APP_NAME), 'The installation displays its own name')
  const workspace = await runtime.request('/app')
  assert.equal(workspace.status, 200)
  const workspaceHtml = await workspace.text()
  assert.ok(workspaceHtml.includes(`<span data-rer-name="true">${branding.APP_NAME}</span>`), 'The workspace header displays the installed name')
  assert.ok(workspaceHtml.includes(`<title>${branding.APP_NAME} — agreements Dev</title>`), 'The workspace title displays the installed name with the local Dev label')
  assert.ok(lobby.includes(`--rer-brand-accent:${branding.PRIMARY_COLOR}`), 'Setup passes the accent to the Lobby')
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
// executed agreement with files, confirmed terms, a renewal and a DocuSign
// move-in) goes through `rer export` and `rer import` into an empty install.
let running
try {
  const source = await copy('source'), destination = await copy('destination'), p = await port()
  await setupSaltmarsh(source, p)
  running = await start(source, p)
  // NOTIFY-001: personal channels, read state and honest delivery outcomes travel in the whole installation archive.
  await running.cmd('notification.preferences', { inApp: true, email: true, digest: false, timezone: 'America/Chicago' })
  const state = async () => (await running.request('/api/locket/state')).json()
  const ownerId = (await state()).actor.id
  const { id: fieldId } = await running.cmd('field.save', saltmarsh.field)
  const { versionId: templateVersionId } = await running.cmd('template.create', saltmarsh.template)
  await running.cmd('template.decide', { versionId: templateVersionId, decision: 'approve' })
  await running.cmd('request.create', {
    title: 'Missing lane', type: 'supplier', templateVersionId,
    party: { name: 'Maine Gear Supply', kind: 'supplier' },
  }, 'FIELDS')
  const { id: oldId } = await addSaltmarshRequest(running, fieldId, templateVersionId, 'Previous purchase', '25000', 'Standard cartons')
  const { version: policyVersion } = await running.cmd('approval.rules.save', { version: 0, rules: [{ ...saltmarsh.approvalRule, approverId: ownerId }] })
  for (const [value, matches] of [['24999.99', 0], ['25000', 1]]) {
    const { steps } = await running.cmd('approval.rules.preview', { version: policyVersion, sample: { type: 'supplier', value, risk: 'unknown', dataProcessing: false, findingKeys: [] } })
    assert.equal(steps.length, matches)
  }
  await running.cmd('approval.rules.publish', { version: policyVersion })
  const { id: belowId } = await addSaltmarshRequest(running, fieldId, templateVersionId, 'Tent restock', '24999.99', 'Standard cartons')
  const { id: matchingId } = await addSaltmarshRequest(running, fieldId, templateVersionId, 'Paddle restock', '25000', 'Oversize freight')
  const fieldKey = `custom:${fieldId}`
  const { id: viewId } = await running.cmd('view.save', {
    name: 'Dock appointments', sharedRoles: [],
    definition: {
      query: '', filters: [{ field: fieldKey, operator: 'eq', value: 'Oversize freight' }],
      sort: { field: 'title', direction: 'asc' }, columns: ['title', fieldKey],
    },
  })
  const adapted = { ownerId, fieldId, viewId, templateVersionId, oldId, belowId, matchingId }
  await checkSaltmarsh(running, adapted)
  const tpl = await running.cmd('template.create', { name: 'NDA', type: 'nda', body: 'NDA with {{counterparty}}.\n[[clause:term]]', fields: [], clauses: [{ key: 'term', title: 'Term', variants: [{ id: 'two', label: '2 years', text: 'Obligations last 2 years.' }] }] })
  await running.cmd('template.decide', { versionId: tpl.versionId, decision: 'approve' })
  const created = await running.cmd('request.create', { title: 'Portable NDA', type: 'nda', party: { name: 'Portable Co', kind: 'partner' }, value: '1000', templateVersionId: tpl.versionId })
  const agreement = async () => (await state()).agreements.find(a => a.id === created.id)
  let a = await agreement()
  await running.cmd('version.upload', { agreementId: a.id, version: a.version, kind: 'counterparty', file: file('markup.docx', docx(['NDA with Portable Co.', 'Obligations last 3 years.'])) })
  a = await agreement()
  await running.cmd('agreement.submit', { agreementId: a.id, version: a.version })
  a = await agreement()
  await running.cmd('approval.decide', { agreementId: a.id, version: a.version, versionId: a.current_version_id, kind: 'commercial', decision: 'approved' })
  a = await agreement()
  await running.cmd('version.rendition', { agreementId: a.id, version: a.version, versionId: a.current_version_id, file: file('markup.pdf', pdf('NDA with Portable Co. Obligations last 3 years.')) })
  a = await agreement()
  await running.cmd('approval.decide', { agreementId: a.id, version: a.version, versionId: a.current_version_id, kind: 'commercial', decision: 'approved' })
  a = await agreement()
  const pkg = await running.cmd('package.prepare', { agreementId: a.id, version: a.version, provider: 'docusign', recipients: [{ name: 'Pat', email: 'pat@portable.example', action: 'sign' }] })
  a = await agreement()
  await running.cmd('package.sent', { agreementId: a.id, version: a.version, packageId: pkg.packageId, envelopeId: 'ENV-PORTABLE' })
  a = await agreement()
  const returned = Buffer.from(await (await running.request('/api/locket/files/' + pkg.pdfArtifactId)).arrayBuffer())
  const execution = await running.cmd('execution.record', { agreementId: a.id, version: a.version, envelopeId: 'ENV-PORTABLE', executedOn: '2026-08-01', documentConfirmed: true, signers: [{ name: 'Pat', email: 'pat@portable.example' }], signed: file('signed.pdf', returned), certificate: file('Summary.pdf', pdf('Certificate')) })
  assert.equal(execution.status, 'reconciled', 'AGENT-006 clean text-PDF execution precedes archive export')
  assert.equal(execution.checks.find(check => check.check === 'text').ok, true)
  for (const [key, value, quote] of [['end_date', '2028-08-01', 'Obligations last 3 years.'], ['notice_days', '45', 'NDA with Portable Co.']]) {
    const term = await running.cmd('term.propose', { agreementId: a.id, key, value, citation: { quote } })
    await running.cmd('term.decide', { agreementId: a.id, termId: term.id, decision: 'confirm' })
  }
  const MSA = '3F2A9C10-5B7E-4D21-9A6B-1C2D3E4F5A60'
  const dry = await running.cmd('import.preview', { kit: 'docusign-archive', label: 'Portable move-in', dateFormat: 'dmy', manifest: file('envelopes.csv', await readFile('tests/fixtures/docusign-archive/envelopes.csv')), files: [{ path: `${MSA}/MSA.pdf`, base64: pdf('Signed MSA', 2).toString('base64') }, { path: `${MSA}/Summary.pdf`, base64: pdf('MSA certificate').toString('base64') }] })
  let batch = (await state()).imports.find(b => b.id === dry.batchId)
  await running.cmd('import.apply', { batchId: batch.id, version: batch.version, fingerprint: batch.fingerprint })
  const notification = (await state()).notifications.items.find(n => !n.read_at)
  assert.ok(notification, 'NOTIFY-001 has a current event before export')
  await running.cmd('notification.read', { id: notification.id })
  const before = await (await running.request('/api/locket/export')).json()
  assert.ok(before.records.lk_workflow_history.some(e => e.agreement_id === a.id && e.to_status === 'executed'), 'REPORT-001 observed execution is archived')
  assert.ok(before.records.lk_notifications.some(n => n.id === notification.id && n.read_at), 'NOTIFY-001 read state is archived')
  assert.ok(before.records.lk_notification_deliveries.some(n => n.status === 'suppressed'), 'NOTIFY-001 retains honest local suppression')
  assert.equal(before.records.lk_agreements.length, 5)
  assert.equal(before.records.lk_renewals.length, 1)
  const oldSession = running.sessionCookie()
  await running.close()
  running = null
  const archive = join(parent, 'installation.rer')
  await command(source, ['export', '--output', archive, '--no-queue'])
  await command(destination, ['import', '--input', archive, '--yes', '--no-queue'])
  // Compare portable rows before setup and sign-in update local auth settings.
  const restoredArchive = join(parent, 'restored.rer')
  await command(destination, ['export', '--output', restoredArchive, '--no-queue'])
  const restored = await compareArchives(archive, restoredArchive, { afterRestore: true })
  console.log(`PORT-001: compared ${restored.records} archive rows and ${restored.files} file digests before setting up the restored owner.`)
  const p2 = await port()
  // The source's theme and the setup answers are supplied outside the archive.
  await setupSaltmarsh(destination, p2)
  running = await start(destination, p2)
  assert.equal((await running.request('/api/locket/state', 'GET', undefined, oldSession)).status, 401, 'restored operator evidence does not restore the source session')
  const after = await (await running.request('/api/locket/export')).json()
  checkAppArchive(before, after)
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
  const { id: restoredRequest } = await addSaltmarshRequest(running, fieldId, templateVersionId, 'New purchase after restore', '25000', 'Direct to customer')
  assert.equal((await state()).routes[restoredRequest][0].label, saltmarsh.approvalRule.name, 'New requests use the restored publication')
  // The restored owner continues work: the move-in journal still undoes, and new terms still compute.
  batch = (await (await running.request('/api/locket/state')).json()).imports.find(b => b.id === dry.batchId)
  await running.cmd('import.undo', { batchId: batch.id, version: batch.version, reason: 'Undo the restored move-in through its retained journal' })
  const fix = await running.cmd('term.propose', { agreementId: a.id, key: 'end_date', value: '2028-09-01', reason: 'Correction after restore', citation: { quote: 'Obligations last 3 years.' } })
  await running.cmd('term.decide', { agreementId: a.id, termId: fix.id, decision: 'confirm' })
  const final = await (await running.request('/api/locket/state')).json()
  assert.equal(final.agreements.length, 5)
  assert.equal(final.renewals.find(r => r.agreement_id === a.id).deadline_date, '2028-07-18')
  await running.close()
  running = null
  console.log('NOTIFY-001: fresh rer export/import restored every Locket record and file byte for byte; a new owner session undid the restored move-in and corrected a term.')
  console.log('Saltmarsh: restored and upgraded the receiving lane, search, saved view and CSV, published threshold and original request snapshots.')
} finally {
  if (running) await running.close().catch(() => {})
  for (const proc of children) {
    proc.kill('SIGTERM')
    await new Promise(r => (proc.exitCode !== null ? r() : proc.once('close', r)))
  }
  await rm(parent, { recursive: true, force: true })
}
