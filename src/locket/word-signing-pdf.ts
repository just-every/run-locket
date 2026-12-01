import type { Bindings } from '../auth.server'
import { currentActor, may, requireRole } from './access'
import { DOCX, isPdf, MAX_FILE_BYTES, PDF } from './artifacts'
import type { Ctx } from './commands'
import { fail, object, sha256, type Actor } from './model'
import { expectVersion, requireStatus, visibleAgreement } from './records'
import { requireFullFields } from './repository-access'
import { download } from './views'
import { readWord } from './word-template-document'
import { assertSafeWordParts } from './word-xml'

export function wordPdfAvailable(env: Bindings) {
  const port = env.LOCKET_WORD_PDF_PORT ?? 0
  return Number.isInteger(port) && port > 0 && port <= 65535 && Boolean(env.LOCKET_WORD_PDF_KEY)
}

async function currentTarget(env: Bindings, actor: Actor, payload: Record<string, unknown>) {
  requireRole(actor, may.intake, 'generate a signing PDF')
  await requireFullFields(env.DB, actor)
  const context: Ctx = { env, db: env.DB, actor, now: Date.now(), commandId: crypto.randomUUID() }
  const agreement = await visibleAgreement(context, payload.agreementId)
  expectVersion(agreement, payload)
  requireStatus(agreement, ['draft', 'in_review', 'approved'], 'take a signing PDF')
  if (!agreement.current_version_id || agreement.current_version_id !== payload.versionId) {
    fail('NOT_CURRENT', 'Generate a signing PDF for the current version.', 409)
  }
  return { agreementId: agreement.id, versionId: agreement.current_version_id }
}

/** Render the retained Word original. Attaching the returned bytes remains a separate command. */
export async function wordSigningPdf(request: Request, env: Bindings, actor: Actor) {
  const payload = object(await request.json().catch(() => null), 'preview')
  const { agreementId, versionId } = await currentTarget(env, actor, payload)
  if (!wordPdfAvailable(env)) {
    fail('WORD_PDF_UNAVAILABLE', 'Generate PDF requires a local Locket installation with LibreOffice. You can upload an exported PDF.', 503)
  }

  const files = (await env.DB.prepare("SELECT id, role, media_type, size, sha256, provenance FROM lk_artifacts WHERE agreement_id=? AND version_id=? AND role IN ('original','rendition')")
    .bind(agreementId, versionId).all<{ id: string; role: string; media_type: string; size: number; sha256: string; provenance: string }>()).results
  if (files.some(file => file.role === 'rendition')) fail('RENDITION_EXISTS', 'This version already has a signing PDF.', 409)
  const source = files.find(file => file.role === 'original' && file.media_type === DOCX && JSON.parse(file.provenance).kind === 'populated_word_template')
  if (!source) fail('WORD_PDF_SOURCE', 'Generate PDF requires a DOCX generated from an approved Word template.', 409)
  if (source.size > MAX_FILE_BYTES) fail('FILE_SIZE', 'The Word original exceeds the 5 MB file limit.', 413)
  const docx = await (await download(env, actor, source.id)).arrayBuffer()
  if (docx.byteLength !== source.size || await sha256(new Uint8Array(docx)) !== source.sha256) {
    fail('WORD_PDF_SOURCE', 'The retained Word original could not be verified.', 409)
  }
  assertSafeWordParts(await readWord(new Uint8Array(docx)))

  const rendered = await fetch(`http://127.0.0.1:${env.LOCKET_WORD_PDF_PORT}/render`, {
    method: 'POST', redirect: 'manual', body: docx,
    headers: { 'content-type': DOCX, authorization: `Bearer ${env.LOCKET_WORD_PDF_KEY}` },
    signal: AbortSignal.timeout(50_000),
  }).catch(() => null)
  if (rendered?.status === 429) fail('WORD_PDF_BUSY', 'Another PDF is being generated. Try again in a moment.', 429)
  if (rendered?.status === 413) fail('FILE_SIZE', 'The generated PDF exceeds the 5 MB file limit.', 413)
  if (rendered?.status === 422) fail('WORD_PDF_FAILED', 'LibreOffice could not render this Word document. You can upload an exported PDF.', 422)
  if (rendered?.status === 503) fail('WORD_PDF_UNAVAILABLE', 'LibreOffice is unavailable. Install it with soffice on PATH or upload an exported PDF.', 503)
  if (!rendered?.ok) fail('WORD_PDF_UNAVAILABLE', 'The local PDF renderer could not be reached. Restart Locket or upload an exported PDF.', 503)
  const pdf = await rendered.arrayBuffer()
  if (pdf.byteLength > MAX_FILE_BYTES || !isPdf({ bytes: new Uint8Array(pdf) })) {
    fail('WORD_PDF_FAILED', 'LibreOffice did not return a usable signing PDF.', 422)
  }

  // Conversion can outlive the session, document revision or access grant.
  await currentTarget(env, await currentActor(request, env), payload)
  return new Response(pdf, { headers: { 'content-type': PDF, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } })
}
