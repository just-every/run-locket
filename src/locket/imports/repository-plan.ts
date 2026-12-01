import { canonicalJson, sha256 as kitSha256, type SourceBundle, type TargetEffect } from '../../modules/import-kit/src/d1/index'
import { encodeBase64, fileInput, MAX_FILE_BYTES } from '../artifacts'
import type { Ctx } from '../commands'
import { entityForNewAgreement } from '../entities'
import { installationSettings } from '../installation'
import { agreementReference, bool, fail, json, sha256, sql, text, type Sql } from '../model'
import { versionDigest } from '../records'
import { MAX_METADATA_BYTES, MAX_REPOSITORY_FILES, readRepositoryDocument, repositoryMetadata, REPOSITORY_ZIP, reviewedMetadata, type RepositoryZipReport, type RepositoryZipRow } from './repository-zip'
import { unzip } from './zip'

const hasOriginal = "f.role IN ('original','signed')"

export function repositoryDigestGuard(report: RepositoryZipReport, batchId: string): Sql {
  const selected = report.rows.filter(row => row.outcome === 'import').map(row => row.sha256)
  return sql(`NOT EXISTS(SELECT 1 FROM json_each(?) reviewed JOIN lk_artifacts f ON f.sha256=reviewed.value
    WHERE ${hasOriginal} AND COALESCE(json_extract(f.provenance,'$.batch'),'')<>?)`, json(selected), batchId)
}

export async function planRepositoryZip(c: Ctx, p: Record<string, unknown>, batchId: string) {
  const label = text(p, 'label', 200)
  const restricted = bool(p, 'restricted') ? 1 : 0
  const archive = fileInput(p.archive, 'archive')
  if (!/\.zip$/i.test(archive.filename)) fail('IMPORT_ZIP', 'Choose a ZIP archive containing PDF and DOCX files.')
  const manifest = p.manifest === undefined ? null : fileInput(p.manifest, 'manifest')
  if (manifest && (!/\.csv$/i.test(manifest.filename) || manifest.bytes.length > MAX_METADATA_BYTES)) {
    fail('CSV', 'Choose a metadata CSV of up to 256 KiB.')
  }
  const files = await unzip(archive.bytes)
  if (!files.size || files.size > MAX_REPOSITORY_FILES) {
    fail('IMPORT_SIZE', `Choose an archive with 1 to ${MAX_REPOSITORY_FILES} files. Split larger archives into separate batches.`)
  }
  const { byPath: metadata, unmappedColumns } = manifest ? repositoryMetadata(manifest.bytes)
    : { byPath: new Map<string, Record<string, string>>(), unmappedColumns: [] }
  const entity = await entityForNewAgreement(c, p)
  const settings = entity ? null : await installationSettings(c.db)
  const zone = entity?.timezone ?? settings!.timezone
  const checks = [entity
    ? sql('(SELECT version FROM lk_entities WHERE id=?)=?', entity.id, entity.version)
    : sql('NOT EXISTS(SELECT 1 FROM lk_entities)')]
  if (settings) checks.push(sql("COALESCE((SELECT version FROM lk_installation_settings WHERE id='installation'),0)=?", settings.version))
  const originals = await Promise.all((manifest ? [archive, manifest] : [archive]).map(async file => ({
    name: file.filename, sha256: await sha256(file.bytes), size: file.bytes.length,
    original: { status: 'available' as const, base64: encodeBase64(file.bytes) },
  })))
  const source: SourceBundle = { records: [], diagnostics: [], artifacts: originals }
  const { name: filename, sha256: archiveDigest } = originals[0]
  const report: RepositoryZipReport = {
    source: { filename, sha256: archiveDigest },
    manifest: manifest ? { filename: manifest.filename, sha256: originals[1].sha256 } : null,
    restricted: !!restricted,
    counts: { files: files.size, import: 0, duplicate: 0, unreadable: 0, needsReview: 0 },
    rows: [],
    unmatchedPaths: [...metadata.keys()].filter(path => !files.has(path)),
    unmappedColumns,
  }
  const documents = await Promise.all([...files].map(async ([path, bytes]) => ({ path, bytes, digest: await sha256(bytes) })))
  const held = new Set((await c.db.prepare(`SELECT DISTINCT f.sha256 FROM json_each(?) source
    JOIN lk_artifacts f ON f.sha256=source.value WHERE ${hasOriginal}`)
    .bind(json(documents.map(file => file.digest))).all<{ sha256: string }>()).results.map(row => row.sha256))
  const seen = new Set<string>()
  const retained = new Set(originals.map(original => json([original.name, original.sha256])))
  const parties = new Map((await c.db.prepare('SELECT id,name,version FROM lk_parties').all<{ id: string; name: string; version: number }>()).results.map(row => [row.name.toLowerCase(), row]))
  const reviewedParties = new Map<string, number>()
  const planned = new Map<string, TargetEffect[]>()
  for (const { path, bytes, digest } of documents) {
    const member = json([path, digest])
    if (!retained.has(member)) {
      retained.add(member)
      source.artifacts.push({ name: path, sha256: digest, size: bytes.length,
        original: { status: 'available', base64: encodeBase64(bytes) } })
    }
    const filename = path.split('/').pop()!
    const row: RepositoryZipRow = { path, sha256: digest, outcome: 'unreadable', notes: [] }
    let effects: TargetEffect[] | undefined
    if (path.length > 400 || filename.length > 255) {
      row.notes.push('The ZIP path or filename is too long.')
    } else if (bytes.length > MAX_FILE_BYTES) {
      row.notes.push('The document exceeds the 5 MiB file limit.')
    } else if (!/\.(pdf|docx)$/i.test(filename)) {
      row.notes.push('Use a PDF or DOCX document.')
    } else if (held.has(digest) || seen.has(digest)) {
      row.outcome = 'duplicate'
      row.notes.push(held.has(digest) ? 'These exact bytes are already in Locket.' : 'These exact bytes appear earlier in this ZIP.')
    } else {
      const document = await readRepositoryDocument(filename, bytes).catch(() => null)
      if (!document) {
        row.notes.push('Locket could not open this document. Check whether the source is damaged or encrypted.')
      } else {
        seen.add(digest)
        const info = reviewedMetadata(filename, metadata.get(path) ?? {})
        row.outcome = 'import'
        row.title = info.title
        row.type = info.type
        row.counterparty = info.counterparty ?? 'Unknown counterparty'
        row.terms = info.terms
        row.notes = info.notes
        effects = []
        const name = info.counterparty ?? `Unknown counterparty (${batchId})`
        const partyKey = name.toLowerCase()
        let party = parties.get(partyKey)
        if (!party) {
          party = { id: crypto.randomUUID(), name, version: 0 }
          parties.set(partyKey, party)
          effects.push({ targetKind: 'party', targetId: party.id, value: {
            id: party.id, name: party.name, kind: 'other', tax_id: null, tax_id_kind: null, email: null,
            created_by: c.actor.id, created_at: c.now, version: 1,
          } })
        } else if (party.version) {
          reviewedParties.set(party.id, party.version)
        }
        const agreementId = crypto.randomUUID(), versionId = crypto.randomUUID(), artifactId = crypto.randomUUID()
        const vdigest = await versionDigest({ agreementId, number: 1, files: [{ role: 'original', sha256: digest }], text: document.body, fields: null })
        const provenance = { kit: REPOSITORY_ZIP, batch: batchId, path, imported: true }
        effects.push(
          { targetKind: 'agreement', targetId: agreementId, value: {
            agreement: {
              id: agreementId, reference: agreementReference(agreementId), title: info.title, type: info.type,
              party_id: party.id, currency: 'USD', owner_id: c.actor.id, requester_id: c.actor.id, status: 'imported',
              restricted, timezone: zone, entity_id: entity?.id ?? null, origin: 'legacy', current_version_id: versionId,
              value_cents: null, needed_by: null, start_date: null, parent_id: null, relation: null,
              created_at: c.now, updated_at: c.now, version: 1,
            },
            version: {
              id: versionId, agreement_id: agreementId, number: 1, kind: 'imported', label: 'Imported from a repository ZIP',
              template_version_id: null, fields: null, text: document.body, text_source: document.body ? 'docx' : 'none',
              digest: vdigest, created_by: c.actor.id, created_at: c.now,
            },
            execution: null,
            terms: info.terms.map(term => ({
              id: crypto.randomUUID(), agreement_id: agreementId, ...term,
              citation: json({ ...provenance, source: 'import-manifest', manifest: manifest?.filename, artifactId, sourceSha256: digest }),
              status: 'proposed', proposed_by: c.actor.id, proposal_id: null, confirmed_by: null, confirmed_at: null, supersedes_id: null,
              reason: 'Imported CSV value. Confirm against the original.', created_at: c.now,
            })).sort((left, right) => left.id.localeCompare(right.id)),
          } },
          { targetKind: 'artifact', targetId: artifactId, value: {
            id: artifactId, agreement_id: agreementId, version_id: versionId, role: 'original', filename,
            media_type: document.mediaType, size: bytes.length, sha256: digest, source_system: REPOSITORY_ZIP, source_id: digest,
            provenance: json({ ...provenance, versionDigest: vdigest }), imported: 1, uploaded_by: c.actor.id, uploaded_at: c.now,
          }, attachment: { base64: encodeBase64(bytes), sha256: digest, mediaType: document.mediaType } },
        )
      }
    }
    if (row.outcome !== 'import' && metadata.has(path)) row.notes.push('The CSV row is retained in the journal. No agreement metadata will be applied for this file.')
    report.rows.push(row)
    report.counts[row.outcome]++
    if (row.outcome === 'import') report.counts.needsReview++
    const sourceId = `${batchId}:${report.rows.length}`
    source.records.push({
      namespace: REPOSITORY_ZIP, kind: 'document', sourceId, payload: { ...row },
      payloadHash: kitSha256(canonicalJson(row)), artifactHash: archiveDigest, location: { artifact: archive.filename, pointer: path },
    })
    if (effects) planned.set(sourceId, effects)
  }
  checks.push(sql(`NOT EXISTS(SELECT 1 FROM json_each(?) reviewed LEFT JOIN lk_parties p ON p.id=json_extract(reviewed.value,'$[0]')
    WHERE p.version IS NOT json_extract(reviewed.value,'$[1]'))`, json([...reviewedParties])))
  return { label, report, source, planned, checks, files }
}
