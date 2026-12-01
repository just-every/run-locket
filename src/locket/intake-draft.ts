import { getDocumentProxy } from 'unpdf'
import { MAX_FILE_BYTES, fileInput, isDocx, isPdf, type FileInput } from './artifacts'
import { canonical, fail, object, sha256, sql } from './model'
import { readWord } from './word-template-document'
import { inspectWordReview } from './word-review-document'

export type DraftField = 'counterparty' | 'entity' | 'term' | 'governingLaw'
export interface DraftSuggestion {
  value: string
  quote: string
  page?: number
  line?: number
}
export interface DraftPreview {
  fingerprint: string
  sourceSha256: string
  suggestions: Partial<Record<DraftField, DraftSuggestion>>
  entityId?: string
  incomplete: boolean
}
export interface DraftReview {
  source: 'local_text'
  sourceSha256: string
  suggestions: DraftPreview['suggestions']
  confirmed: Record<DraftField, string | null>
  confirmedBy: string
  confirmedAt: number
}

type Passage = Omit<DraftSuggestion, 'value'>
type Entity = [id: string, legalName: string]
const normalize = (value: string) => value.replace(/\s+/gu, ' ').trim()
const comparable = (value: string) => normalize(value).replace(/[.]+$/, '').toLowerCase()
const maxPassage = 500
const maxValue = 200
const maxPdfPages = 50
const maxText = 200_000
const entityDirectory = `SELECT json_group_array(json_array(id,legal_name)) AS directory FROM (SELECT id,legal_name FROM lk_entities ORDER BY id)`

/** The preview has no storage side effect. Limit the JSON envelope before decoding it. */
export async function draftPreviewFile(request: Request) {
  const limit = Math.ceil(MAX_FILE_BYTES / 3) * 4 + 4096
  if (Number(request.headers.get('content-length')) > limit) fail('FILE_SIZE', 'Choose a file of at most 5 MB.', 413)
  const reader = request.body?.getReader()
  const decoder = new TextDecoder()
  let body = '', size = 0
  while (reader) {
    const chunk = await reader.read()
    if (chunk.done) break
    size += chunk.value.byteLength
    if (size > limit) {
      await reader.cancel()
      fail('FILE_SIZE', 'Choose a file of at most 5 MB.', 413)
    }
    body += decoder.decode(chunk.value, { stream: true })
  }
  let payload: unknown
  try { payload = JSON.parse(body + decoder.decode()) } catch { fail('INVALID', 'The request body is not JSON.') }
  return fileInput(object(payload).file)
}

function sourceLines(text: string, page?: number): Passage[] {
  return text.split('\n').flatMap((raw, index) => {
    const quote = raw.trim()
    return quote ? [{ quote, ...(page ? { page } : { line: index + 1 }) }] : []
  })
}

async function readPassages(file: FileInput, wordText?: string): Promise<{ passages: Passage[]; incomplete: boolean }> {
  if (isDocx(file)) {
    const text = wordText ?? inspectWordReview(await readWord(file.bytes, 'review')).text
    const truncated = text.length > maxText
    const end = truncated ? text.lastIndexOf('\n', maxText) : text.length
    return { passages: end > 0 ? sourceLines(text.slice(0, end)) : [], incomplete: truncated || !text.trim() }
  }
  if (!isPdf(file)) fail('FILE_TYPE', 'Choose a PDF or DOCX draft.', 415)
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | undefined
  const passages: Passage[] = []
  let size = 0, incomplete = false
  try {
    pdf = await getDocumentProxy(file.bytes.slice(), { useWasm: false, useSystemFonts: false, disableFontFace: true, stopAtErrors: true, verbosity: 0 })
    incomplete = pdf.numPages > maxPdfPages
    for (let n = 1; n <= Math.min(pdf.numPages, maxPdfPages); n++) {
      const content = await (await pdf.getPage(n)).getTextContent()
      const text = content.items.map(item => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '').join('')
      size += text.length
      if (size > maxText) return { passages, incomplete: true }
      if (!text.trim()) incomplete = true
      passages.push(...sourceLines(text, n))
    }
  } catch {
    incomplete = true
  } finally {
    await pdf?.loadingTask.destroy()
  }
  return { passages, incomplete }
}

const sectionNumber = /^(?:\d+(?:\.\d+)*[.)]?\s+)?/
function labelled(line: string, labels: RegExp): string | undefined {
  const match = line.replace(sectionNumber, '').match(labels)
  return match?.[1]?.trim()
}
const partyLabels = /^(?:counterparty(?: legal name)?|supplier(?: legal name)?|vendor)\s*[:–—]\s*(.+)$/i
const entityLabels = /^(?:our (?:contracting |signing )?entity|contracting entity|signing entity|customer|buyer|client)\s*[:–—]\s*(.+)$/i
const termLabels = /^(?:(?:initial|agreement|contract)\s+)?term\s*[:–—]\s*(.+)$/i
const termClause = /\b(?:the (?:initial term(?: of (?:this|the) agreement)?|term of (?:this|the) agreement) (?:shall be|is|will be|lasts)|this agreement (?:shall|will) (?:remain in (?:effect|force)|continue) for)\s+(.+)/i
const lawLabels = /^(?:governing law|applicable law)\s*[:–—]\s*(.+)$/i
const lawClause = /\b(?:governed by(?: and construed in accordance with)?|construed in accordance with)\s+(?:the laws? of\s+)?(?!(?:and construed|the laws? of)\b)(.+)/i
const lawQualifier = /,?\s+(?:without regard to|regardless of|excluding|without giving effect to|and (?:the |any )?courts?\b).*$/i
const termCue = /\b(?:term|remain in|continue for)\b/i
const lawCue = /\b(?:governed by|construed in accordance|governing law|applicable law)\b/i
const clauseEnd = /[;!?]|(?<!\b[A-Z]|\b(?:Inc|Co|Corp|Ltd))\.(?=\s+[A-Z]|$)/i
const newClause = /^(?:\d+(?:\.\d+)*[.)]\s+|(?:this agreement|the (?:initial )?term)\b|(?:governing law|applicable law|counterparty|supplier|vendor|customer|signing entity)\s*[:–—])/i
const firstClause = (value: string) => value.split(clauseEnd, 1)[0].trim()

/** PDF line breaks can occur inside a name or duration. Never join across pages. */
function prosePassage(passages: Passage[], index: number): Passage | undefined {
  const start = passages[index]
  if (!start.page) return start
  let quote = start.quote
  for (let offset = 1; ; offset++) {
    if (clauseEnd.test(normalize(quote))) return { ...start, quote }
    const next = passages[index + offset]
    if (!next || newClause.test(next.quote)) return { ...start, quote }
    if (next.page !== start.page) return undefined
    if (offset === 3 || quote.length + next.quote.length + 1 > maxPassage) return undefined
    quote += '\n' + next.quote
  }
}

function partyName(value?: string) {
  return value?.split(/\s*\(|,\s+(?:an?|with its)\s+/i)[0].trim().replace(/;$/, '').replace(/(?<!\b(?:Inc|Co|Corp|Ltd))\.$/i, '')
}

function collect(passages: Passage[], entities: Entity[]) {
  const found: Record<DraftField, Map<string, DraftSuggestion>> = {
    counterparty: new Map(), entity: new Map(), term: new Map(), governingLaw: new Map(),
  }
  const entityMatches = (value?: string) => value ? entities.filter(([, name]) => comparable(value) === comparable(name)) : []
  const add = (field: DraftField, passage: Passage, value?: string) => {
    if (!value) return
    value = value.trim()
    if (field === 'term' || field === 'governingLaw') value = firstClause(value)
    if (value.length > maxValue || !/[\p{L}\p{N}]/u.test(value) || passage.quote.length > maxPassage) return
    const key = comparable(value)
    if (!found[field].has(key)) found[field].set(key, { ...passage, value })
  }
  for (const [index, passage] of passages.entries()) {
    const line = normalize(passage.quote)
    const counterparty = partyName(labelled(line, partyLabels))
    if (!entityMatches(counterparty).length) add('counterparty', passage, counterparty)
    const [own] = entityMatches(partyName(labelled(line, entityLabels)))
    if (own) add('entity', passage, own[1])
    const labelledTerm = labelled(line, termLabels)
    const labelledLaw = labelled(line, lawLabels)
    add('term', passage, labelledTerm)
    add('governingLaw', passage, labelledLaw?.replace(lawQualifier, ''))
    const preamble = /\bbetween\b/i.test(line)
    const term = !labelledTerm && termCue.test(line), law = !labelledLaw && lawCue.test(line)
    if (!preamble && !term && !law) continue
    const candidate = prosePassage(passages, index)
    if (!candidate) continue
    const sentence = normalize(candidate.quote)
    if (term) add('term', candidate, sentence.match(termClause)?.[1] ?? labelled(sentence, termLabels))
    if (law) add('governingLaw', candidate, (sentence.match(lawClause)?.[1] ?? labelled(sentence, lawLabels))?.replace(lawQualifier, ''))

    // A two-party preamble needs an exact match to one of this installation's own entities.
    if (!preamble) continue
    const ends = firstClause(sentence).match(/\bbetween\s+(.{1,200}?)\s+and\s+(.{1,200}?)(?=\s*\(|$)/i)
    if (!ends) continue
    const left = partyName(ends[1]), right = partyName(ends[2])
    const leftMatches = entityMatches(left), rightMatches = entityMatches(right)
    if (Boolean(leftMatches.length) === Boolean(rightMatches.length)) continue
    const other = leftMatches.length ? right : left
    if (!other || /^(?:the parties|the parties hereto|us|you)$/i.test(other)) continue
    const [matched] = leftMatches.length ? leftMatches : rightMatches
    add('entity', candidate, matched[1])
    add('counterparty', candidate, other)
  }
  const suggestions: DraftPreview['suggestions'] = {}
  for (const key of Object.keys(found) as DraftField[]) {
    if (found[key].size === 1) suggestions[key] = found[key].values().next().value
  }
  const matches = entityMatches(suggestions.entity?.value)
  if (matches.length !== 1) delete suggestions.entity
  return { suggestions, entityId: matches.length === 1 ? matches[0][0] : undefined }
}

export async function previewIntakeDraft(db: D1Database, sessionId: string, file: FileInput, wordText?: string) {
  const [source, sourceSha256, directory] = await Promise.all([
    readPassages(file, wordText), sha256(file.bytes), db.prepare(entityDirectory).first<string>('directory'),
  ])
  const { suggestions, entityId } = collect(source.passages, JSON.parse(directory ?? '[]') as Entity[])
  const fingerprint = await sha256(canonical({ sessionId, sourceSha256, suggestions, entityId: entityId ?? null, incomplete: source.incomplete }))
  const preview: DraftPreview = { fingerprint, sourceSha256, suggestions, entityId, incomplete: source.incomplete }
  return { preview, entityCheck: sql(`(${entityDirectory})=?`, directory ?? '[]') }
}
