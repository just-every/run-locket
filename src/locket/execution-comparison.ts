// AGENT-006: compare the actual packaged and returned PDF text, never a
// recorder's assertion. This is text evidence, not signature validation or OCR.
import { getDocumentProxy } from 'unpdf'
import { executionFieldsCheck, inspectExecutionFields } from './execution-fields'

export interface PdfComparison {
  status: 'matched' | 'changed' | 'unreadable'
  approvedPages: number | null
  signedPages: number | null
  differences: { page: number; approved: string; signed: string }[]
  reason?: string
}

async function pages(bytes: Uint8Array, requestedPage?: number, allowUnreadable = false): Promise<string[]> {
  const pdf = await getDocumentProxy(bytes.slice(), {
    useWasm: false, useSystemFonts: false,
    disableFontFace: true, stopAtErrors: true, verbosity: 0,
  })
  try {
    const result: string[] = []
    const lastPage = Math.min(requestedPage ?? pdf.numPages, pdf.numPages)
    for (let page = requestedPage ?? 1; page <= lastPage; page++) {
      try {
        const content = await (await pdf.getPage(page)).getTextContent({ disableNormalization: true })
        result.push(content.items.flatMap(item => 'str' in item ? [item.str + (item.hasEOL ? '\n' : '')] : []).join(''))
      } catch (error) {
        if (!allowUnreadable) throw error
        result.push('')
      }
    }
    return result
  } finally { await pdf.loadingTask.destroy() }
}

export const pdfPageTexts = (bytes: Uint8Array): Promise<string[]> => pages(bytes)

const normalized = (text: string) => text.replace(/\s+/gu, ' ').trim()

export async function compareExecutionPdf(approved: Uint8Array, signed: Uint8Array): Promise<PdfComparison> {
  const out: PdfComparison = { status: 'unreadable', approvedPages: null, signedPages: null, differences: [] }
  let before: string[], after: string[]
  try { before = await pdfPageTexts(approved); out.approvedPages = before.length }
  catch { return { ...out, reason: 'The approved PDF could not be read. Review the original files; no text match is claimed.' } }
  try { after = await pdfPageTexts(signed); out.signedPages = after.length }
  catch { return { ...out, reason: 'The returned PDF could not be read. Review the original files; no text match is claimed.' } }
  for (let index = 0; index < Math.max(before.length, after.length); index++) {
    if (normalized(before[index] ?? '') !== normalized(after[index] ?? '') || index >= before.length || index >= after.length)
      out.differences.push({ page: index + 1, approved: before[index] ?? '', signed: after[index] ?? '' })
  }
  if (before.some(page => !normalized(page)) || after.some(page => !normalized(page)))
    return { ...out, reason: 'At least one PDF page has no readable text. OCR and visual signature/initial checks are not available; review the files.' }
  return { ...out, status: out.differences.length ? 'changed' : 'matched' }
}

/** Preserve page numbers when a caller can use readable pages alongside blank ones. */
export async function readablePages(bytes: Uint8Array, { allowBlankPages = false } = {}): Promise<string[] | null> {
  try {
    const result = await pages(bytes)
    const readable = allowBlankPages ? result.some(page => normalized(page)) : result.length && result.every(page => normalized(page))
    return readable ? result : null
  }
  catch { return null }
}

/** A mixed PDF still exposes the pages whose text can be read. */
export async function originalPdfTextPages(bytes: Uint8Array, page?: number): Promise<string[] | null> {
  try { return await pages(bytes, page, true) }
  catch { return null }
}

/** The 1-based page holding the quote (whitespace collapsed; case, punctuation and numbers significant), or null. */
export function quotedPage(texts: string[], quote: string, page: number | null): number | null {
  const wanted = normalized(quote)
  if (page !== null) return wanted && normalized(texts[page - 1] ?? '').includes(wanted) ? page : null
  const index = texts.findIndex(text => normalized(text).includes(wanted))
  return wanted && index >= 0 ? index + 1 : null
}

export function comparisonCheck(comparison: PdfComparison) {
  return {
    check: 'text', ok: comparison.status === 'matched', comparison,
    detail: comparison.status === 'matched'
      ? 'PDF text matches the approved package on every page (whitespace ignored). This does not verify signatures, initials or visual content.'
      : comparison.status === 'unreadable' ? comparison.reason!
        : `Returned PDF text or page count differs from the approved package on page${comparison.differences.length === 1 ? '' : 's'} ${comparison.differences.map(d => d.page).join(', ')}. Review the passages below.`,
  }
}

export async function compareReturnedDocument(approved: Uint8Array, returned: Uint8Array) {
  const text = comparisonCheck(await compareExecutionPdf(approved, returned))
  const fields = executionFieldsCheck(await inspectExecutionFields(approved, returned))
  return { ok: text.ok && fields.ok, text, fields }
}

export interface ExecutionDocumentEvidence {
  documentId: string
  filename: string
  approvedArtifactId: string
  returnedArtifactId: string | null
  comparison: Awaited<ReturnType<typeof compareReturnedDocument>> | null
}
