import { may, requireRole } from '../access'
import { DOCX, PDF, encodeBase64, fileInput, isDocx, isPdf, readArtifactBytes, storeArtifact } from '../artifacts'
import type { Ctx, Handler } from '../commands'
import { docxText } from '../docx'
import { guardRecordedAddresses } from '../erasure-addresses'
import { pdfPageTexts, quotedPage } from '../execution-comparison'
import { fail, integer, object, sha256, sql, text } from '../model'
import { queuePdfRendition } from '../pdf-renditions'
import { agreementGuards, bump, versionDigest, visibleAgreement, type AgreementRow } from '../records'

export const SPOTDRAFT = 'spotdraft-report'

export const attachSpotDraftDocument: Handler = async (c, p) => {
  requireRole(c.actor, may.imports, 'attach the original SpotDraft agreement')
  const a = await visibleAgreement(c, p.agreementId)
  const source = await c.db.prepare(`SELECT id, json_extract(fields,'$.spotdraft.sourceId') AS sourceId
    FROM lk_versions WHERE agreement_id=? AND number=1 AND json_type(fields,'$.spotdraft')='object'`)
    .bind(a.id).first<{ id: string; sourceId: string }>()
  if (a.status !== 'imported' || !source || a.current_version_id !== source.id) {
    fail('STATUS', 'Attach the original to an imported SpotDraft agreement still on its report version.', 409)
  }
  const applied = sql(`EXISTS(SELECT 1 FROM ik_provenance p JOIN lk_import_batches b ON b.job_id=p.job_id
    WHERE p.target_kind='agreement' AND p.target_id=? AND p.reversed=0 AND b.kit=? AND b.status='applied'
      AND json_extract(b.preview,'$.undoing') IS NOT 1)`, a.id, SPOTDRAFT)
  if (!(await c.db.prepare(`SELECT 1 WHERE ${applied.sql}`).bind(...applied.params).first())) {
    fail('IMPORT_EVIDENCE', 'Finish applying the SpotDraft report before attaching an original.', 409)
  }
  if (p.executed !== true) fail('IMPORT_EVIDENCE', 'Confirm that this is the executed agreement before attaching it as evidence.', 409)
  const file = fileInput(p.file)
  const pdf = isPdf(file)
  if (!pdf && !isDocx(file)) fail('FILE_TYPE', 'The original agreement must be a PDF or DOCX file.', 415)
  file.mediaType = pdf ? PDF : DOCX
  const pages = pdf ? await pdfPageTexts(file.bytes).catch(() => []) : null
  if (pages?.length === 0) fail('FILE_TYPE', 'The original PDF could not be read.', 415)
  const body = pdf ? null : await docxText(file.bytes)
  const privacy = await guardRecordedAddresses(c, { filename: file.filename, base64: encodeBase64(file.bytes), text: pages ?? body })
  const hash = await sha256(file.bytes)
  const available = sql(`NOT EXISTS(SELECT 1 FROM lk_artifacts
    WHERE (sha256=? AND role IN ('original','signed')) OR (source_system=? AND source_id=?))`, hash, SPOTDRAFT, source.sourceId)
  if (!(await c.db.prepare(`SELECT 1 WHERE ${available.sql}`).bind(...available.params).first())) {
    fail('DUPLICATE_FILE', 'This original or its SpotDraft source is already held in Locket.', 409)
  }
  const id = crypto.randomUUID(), number = 2
  const artifact = await storeArtifact(file, {
    agreementId: a.id, versionId: id, role: 'original', sourceSystem: SPOTDRAFT, sourceId: source.sourceId,
    provenance: { reportVersionId: source.id, statedExecutedBy: c.actor.id }, imported: true, actorId: c.actor.id, at: c.now,
  })
  const digest = await versionDigest({ agreementId: a.id, number, files: [{ role: 'original', sha256: hash }], text: body, fields: null })
  return {
    allowed: may.imports,
    result: { versionId: id, artifactId: artifact.id, sha256: hash },
    checks: [...agreementGuards(c, a, p), applied, available, ...privacy],
    writes: [
      ...artifact.writes,
      sql('INSERT INTO lk_versions VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
        id, a.id, number, 'legacy', 'Original SpotDraft agreement', null, null, body, pdf ? 'none' : 'docx', digest, c.actor.id, c.now),
      ...(pdf ? [queuePdfRendition(a.id, id, artifact.id, hash, digest, c.now)] : []),
      bump(c, a, 'current_version_id=?', id),
    ],
    audit: [{ action: 'import.spotdraft.document', agreementId: a.id, summary: 'Attached the original SpotDraft agreement for term review' }],
  }
}

export async function spotDraftCitation(c: Ctx, a: AgreementRow, input: unknown) {
  if (a.status !== 'imported') return null
  const original = await c.db.prepare(`SELECT v.id, v.digest, v.text, f.id AS artifactId, f.sha256, f.media_type
    FROM lk_versions report LEFT JOIN lk_versions v ON v.agreement_id=report.agreement_id AND v.id=?
    LEFT JOIN lk_artifacts f ON f.version_id=v.id AND f.agreement_id=v.agreement_id AND f.role='original' AND f.source_system=?
    WHERE report.agreement_id=? AND report.number=1 AND json_type(report.fields,'$.spotdraft')='object'`)
    .bind(a.current_version_id, SPOTDRAFT, a.id)
    .first<{ id: string; digest: string; text: string | null; artifactId: string | null; sha256: string | null; media_type: string | null }>()
  if (!original) return null
  if (!original.artifactId) fail('IMPORT_EVIDENCE', 'This SpotDraft agreement has no original document on file to cite.', 409)
  const cite = object(input, 'citation')
  const quote = text(cite, 'quote', 4000)
  const page = cite.page === undefined || cite.page === null ? null : integer(cite, 'page', 1, 5000)
  let citedPage: number | null = null
  let source = 'version-text'
  if (original.media_type === PDF) {
    const pages = await pdfPageTexts(await readArtifactBytes(c.db, original.artifactId))
    citedPage = quotedPage(pages, quote, page)
    if (citedPage === null) {
      if (page === null || page > pages.length || pages[page - 1].trim()) {
        fail('CITATION', 'Cite matching words on the original PDF or specify a page without readable text.')
      }
      citedPage = page
      source = 'spotdraft-pdf-page'
    } else source = 'spotdraft-pdf-text'
  } else if (quotedPage([original.text ?? ''], quote, null) === null) {
    fail('CITATION', 'The quoted words are absent from the original DOCX.')
  }
  c.renditionChecks ??= []
  c.renditionChecks.push(sql(`EXISTS(SELECT 1 FROM lk_versions v JOIN lk_artifacts f ON f.version_id=v.id
    WHERE v.id=? AND v.digest=? AND f.id=? AND f.sha256=? AND f.role='original' AND f.source_system=?)`,
  original.id, original.digest, original.artifactId, original.sha256, SPOTDRAFT))
  return { source, versionId: original.id, artifactId: original.artifactId, sourceSha256: original.sha256, quote, page: citedPage }
}
