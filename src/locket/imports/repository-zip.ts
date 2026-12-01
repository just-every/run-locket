import { PDFDocument } from 'pdf-lib'
import { agreementTypes } from '../agreements'
import { DOCX, encodeBase64, isPdf, PDF } from '../artifacts'
import { docxText } from '../docx'
import { originalPdfTextPages } from '../execution-comparison'
import { fail } from '../model'
import { termValue } from '../obligations'
import { elements, isWord, parseXml, rootXml } from '../word-xml'
import { parseCsv } from './csv'
import { unzip } from './zip'

export const REPOSITORY_ZIP = 'repository-zip'
export const MAX_REPOSITORY_FILES = 100
export const MAX_METADATA_BYTES = 256 * 1024

const termColumns = ['effective_date', 'end_date', 'initial_term_months', 'auto_renew', 'renewal_type', 'renewal_term_months', 'renewals_allowed', 'notice_days'] as const
const columns = new Set<string>(['path', 'title', 'type', 'counterparty', ...termColumns])

export interface RepositoryZipRow {
  path: string
  sha256: string
  outcome: 'import' | 'duplicate' | 'unreadable'
  title?: string
  type?: string
  counterparty?: string
  terms?: { key: string; value: string }[]
  notes: string[]
}

export interface RepositoryZipReport {
  source: { filename: string; sha256: string }
  manifest: { filename: string; sha256: string } | null
  restricted: boolean
  counts: { files: number; import: number; duplicate: number; unreadable: number; needsReview: number }
  rows: RepositoryZipRow[]
  unmatchedPaths: string[]
  unmappedColumns?: string[]
  progress?: { checkpoint: number; total: number }
  undoing?: boolean
}

export function repositoryMetadata(bytes: Uint8Array) {
  let csv: string
  try {
    csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    fail('CSV', 'Save the metadata CSV as UTF-8.')
  }
  const { header, rows } = parseCsv(csv, ['path'])
  if (!header.includes('path') || header.some(key => !key || key.length > 200) || new Set(header).size !== header.length) {
    fail('MANIFEST_COLUMNS', 'Include a path column and give each column a unique name of up to 200 characters.', 400, { allowed: [...columns] })
  }
  if (rows.length > MAX_REPOSITORY_FILES) fail('CSV', `The metadata CSV can describe up to ${MAX_REPOSITORY_FILES} files.`)
  const byPath = new Map<string, Record<string, string>>()
  for (const [index, row] of rows.entries()) {
    if (!row.path || row.path.length > 400 || byPath.has(row.path)) fail('CSV', `Metadata row ${index + 2} needs a unique ZIP path of up to 400 characters.`)
    byPath.set(row.path, row)
  }
  return { byPath, unmappedColumns: header.filter(key => !columns.has(key)) }
}

export function reviewedMetadata(filename: string, row: Record<string, string>) {
  const notes: string[] = []
  const title = row.title && row.title.length <= 200 ? row.title : filename.replace(/\.[^.]+$/, '').trim().slice(0, 200) || filename.slice(0, 200)
  if (row.title && row.title.length > 200) notes.push('The CSV title exceeds 200 characters. Review the title taken from the filename.')
  const type = agreementTypes.find(type => type === row.type) ?? 'other'
  if (row.type && type !== row.type) notes.push('The CSV agreement type is unknown. Review the Other type.')
  const counterparty = row.counterparty && row.counterparty.length <= 200 ? row.counterparty : null
  if (!counterparty) notes.push(row.counterparty
    ? 'The CSV counterparty exceeds 200 characters. Locket will use a placeholder.'
    : 'Identify or confirm the counterparty.')
  const terms = []
  for (const key of termColumns) {
    const raw = row[key]
    if (!raw) continue
    try {
      if (['initial_term_months', 'renewal_term_months', 'renewals_allowed', 'notice_days'].includes(key) && !/^\d+$/.test(raw) && !(key === 'renewals_allowed' && raw === 'unlimited')) {
        fail('INVALID', 'Use a whole number.')
      }
      terms.push({ key, value: termValue(key, { value: key === 'renewals_allowed' && raw === 'unlimited' ? '' : raw }) })
    } catch {
      notes.push(`Review the invalid CSV value for ${key.replaceAll('_', ' ')}. It will be left unset.`)
    }
  }
  notes.push(terms.length ? 'Confirm the proposed terms against the original before using them.' : 'Review the original for renewal terms.')
  return { title, type, counterparty, terms, notes }
}

/** Checks that a document opens while keeping the supplied bytes for custody. */
export async function readRepositoryDocument(filename: string, bytes: Uint8Array) {
  if (/\.pdf$/i.test(filename) && isPdf({ bytes })) {
    const document = await PDFDocument.load(bytes, { updateMetadata: false, throwOnInvalidObject: true })
    if (!document.getPageCount()) fail('PDF', 'The PDF has no readable pages.')
    return { mediaType: PDF, body: null }
  }
  if (/\.docx$/i.test(filename)) {
    const parts = await unzip(bytes)
    const part = parts.get('word/document.xml')
    if (!parts.has('[Content_Types].xml') || !part) fail('DOCX', 'The Word package is missing its main document.')
    const document = rootXml(parseXml(part))
    if (!isWord(document, 'document') || !elements(document).some(child => isWord(child, 'body'))) fail('DOCX', 'The Word package has no readable document body.')
    const text = await docxText(bytes)
    return { mediaType: DOCX, body: text.slice(0, 400_000) || null, truncated: text.length > 400_000 }
  }
  fail('FILE_TYPE', 'Choose a PDF or DOCX document.')
}

/** Re-entry checks inspect ZIP members as well as the outer archive. */
export async function repositoryZipPrivacyInput(files: Map<string, Uint8Array>) {
  const content = []
  for (const [path, bytes] of files) {
    const documentText = isPdf({ bytes }) ? await originalPdfTextPages(bytes)
      : /\.docx$/i.test(path) ? await docxText(bytes).catch(() => null) : null
    content.push({ path, base64: encodeBase64(bytes), documentText })
  }
  return content
}
