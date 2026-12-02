import { createHash, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const digest = value => createHash('sha256').update(value).digest('hex')
const stepId = (id, step) => digest(id + ':' + step).slice(0, 32).replace(/^(........)(....)(....)(....)/, '$1-$2-$3-$4-')

export async function reviewMove(command, { records, people }) {
  // Validate the roster before preparing a repository batch.
  const roster = people && await command('import.ironclad.people.preview', { manifest: people })
  const archive = records && await command('import.preview', { restricted: true, ...records, kit: 'ironclad-records' })
  return { id: randomUUID(), roster, archive }
}

export async function applyMove(command, input, review, report = () => {}) {
  if (Boolean(input.records) !== Boolean(review.archive) || Boolean(input.people) !== Boolean(review.roster)) {
    throw Error('The review must cover every supplied file. Preview these inputs again.')
  }
  if (review.archive) {
    let version = 1, result
    const { batchId, fingerprint } = review.archive
    for (;;) {
      result = await command('import.apply', { batchId, version, fingerprint }, stepId(review.id, 'archive:' + version))
      if (result.status === 'applied') break
      if (result.status !== 'applying' || result.version !== version + 1) throw Error('Import did not advance the reviewed batch.')
      version = result.version
    }
    const { records, files, ...exceptions } = result.receipt
    const carried = ({ planned, ...counts }) => ({ ...counts, carried: planned })
    report({ stage: 'repository', batchId, records: carried(records), files: carried(files), ...exceptions })
  }
  if (review.roster) {
    const result = await command('import.ironclad.people.apply', {
      manifest: input.people, fingerprint: review.roster.fingerprint, consent: true,
    }, stepId(review.id, 'people'))
    report({ stage: 'people', ...result })
  }
}

async function load(configPath) {
  const config = JSON.parse(await readFile(configPath, 'utf8'))
  const file = async name => ({
    filename: name.split('/').at(-1),
    base64: (await readFile(resolve(dirname(configPath), name))).toString('base64'),
  })
  const { metadata, attachments, ...options } = config.records ?? {}
  if ((!metadata && !attachments) && !config.people) throw Error('Choose repository metadata, attachments, or a people export.')
  return {
    records: config.records && { ...options, ...(metadata ? { manifest: await file(metadata) } : {}), ...(attachments ? { archive: await file(attachments) } : {}) },
    people: config.people && await file(config.people),
  }
}

async function main() {
  const [mode, base, cookieFile, configFile, reviewFile, ...extra] = process.argv.slice(2)
  if (!['preview', 'apply'].includes(mode) || !reviewFile || extra.length) {
    throw Error('Usage: node scripts/move-in-ironclad.mjs preview|apply ORIGIN COOKIE_FILE INPUT_JSON REVIEW_JSON')
  }
  const url = new URL(base)
  if (url.username || url.password || url.href !== url.origin + '/'
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
    throw Error('Supply the installation origin (HTTPS or loopback HTTP).')
  }
  const input = await load(configFile)
  const cookie = (await readFile(cookieFile, 'utf8')).trim()
  const command = async (type, payload, commandId = randomUUID()) => {
    const res = await fetch(url.origin + '/api/locket/commands', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(120_000),
      headers: { origin: url.origin, cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ commandId, type, payload }),
    })
    const body = await res.json()
    if (!res.ok || !body.ok) throw Error(`${type} failed: HTTP ${res.status} ${body.error?.code ?? ''}`)
    return body.result
  }
  const fingerprint = digest(JSON.stringify(input))
  if (mode === 'preview') {
    const review = await reviewMove(command, input)
    await writeFile(reviewFile, JSON.stringify({ ...review, origin: url.origin, fingerprint }, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    console.log(JSON.stringify({ stage: 'preview', archive: review.archive?.receipt, roster: review.roster }))
    return
  }
  const review = JSON.parse(await readFile(reviewFile, 'utf8'))
  if (review.origin !== url.origin) throw Error('Review the files at this installation origin before applying.')
  if (review.fingerprint !== fingerprint) throw Error('The input files or mapping changed after review.')
  await applyMove(command, input, review, result => console.log(JSON.stringify(result)))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
