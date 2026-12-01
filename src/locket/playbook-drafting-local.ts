import { fail, parse } from './model'
import { draftedRules } from './playbook-drafting-rules'
import type { DraftingSource } from './playbook-drafting-sources'

type Passage = { source: DraftingSource; page: number | null; start: number; quote: string; wording: string }
type Topic = { key: string; title: string; passage: Passage; entityId?: string | null }
type TemplateClause = { key: string; ruleKey?: string; title: string; variants: { id: string; text: string; entityId?: string | null }[] }

const topicKey = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
const comparable = (wording: string) => wording.replace(/\s+/gu, ' ').trim()
const passageLimit = 4000
const headingPattern = /^[ \t]*(?:(?:\d+(?:\.\d+)*[.)]?[ \t]+)?([\p{L}][\p{L}\d &/(),'’\-]{0,119}):|\d+(?:\.\d+)*[.)]?[ \t]+([\p{L}][\p{L}\d &/(),'’\-]{0,119})(?:\.|(?=\r?$)))/gmu
const headingTitle = (match: RegExpMatchArray) => (match[1] ?? match[2]).trim()

function headings(source: DraftingSource, page: number | null, text: string) {
 // Recognize explicit headings and keep wrapped lines on the same page with their heading.
 const sections = [...text.matchAll(headingPattern)]
 return sections.flatMap((section, i) => {
  const title = headingTitle(section), start = section.index + section[0].search(/\S/)
  const rest = text.slice(section.index + section[0].length, sections[i + 1]?.index)
  const firstContent = rest.search(/\S/u)
  if (firstContent < 0) return []
  const paragraph = rest.slice(firstContent).split(/\r?\n[ \t]*\r?\n/, 1)[0]
  const wording = comparable(paragraph), quote = text.slice(start, section.index + section[0].length + firstContent + paragraph.length).trimEnd()
  const key = topicKey(title)
  return key && key.length <= 40 && quote.length <= passageLimit ? [{ key, title, passage: { source, page, start, quote, wording } }] : []
 })
}

function templateTopics(source: DraftingSource, entityId: string | null) {
 const body = String(source.facts.body), clauses = parse<TemplateClause[]>(source.facts.clauses)
 let start = body.length + 1
 const structured = clauses.flatMap(clause => {
  const key = clause.ruleKey ?? clause.key
  const variants = clause.variants.flatMap(variant => {
   const offset = start
   start += variant.text.length + 1
   if (variant.text.length > passageLimit || variant.entityId && variant.entityId !== entityId) return []
   const heading = variant.text.matchAll(headingPattern).next().value
   const headingKey = heading?.index === 0 ? topicKey(headingTitle(heading)) : null
   const wording = comparable(heading && (headingKey === topicKey(clause.title) || headingKey === key)
    ? variant.text.slice(heading[0].length) : variant.text)
   return [{ ...variant, passage: { source, page: null, start: offset, quote: variant.text, wording } }]
  })
  const preferred = variants.find(v => v.id === 'preferred') ?? variants.find(v => v.id === 'standard') ?? variants[0]
  return preferred && /^[a-z0-9_-]{1,40}$/.test(key)
   ? [{ key, title: clause.title, passage: preferred.passage, entityId: preferred.entityId }] : []
 })
 return { structured, body: headings(source, null, body).filter(topic => !/\[\[clause:[a-z0-9_-]+\]\]/.test(topic.passage.quote)) }
}

function citation(passage: Passage, position: 'preferred' | 'fallback', alternativeIndex: number | null) {
 const { source, page, start, quote } = passage
 return { kind: source.kind, id: source.id, page, start, end: start + quote.length, quote, position, alternativeIndex }
}

export function localDraftedRules(sources: DraftingSource[], entityIds: string[]) {
 const entityId = entityIds.length === 1 ? entityIds[0] : null
 // An authored entity restriction must also hold for future use of its wording.
 const templates = sources.filter(s => s.kind === 'template' && (!s.entityId || s.entityId === entityId)).map(s => templateTopics(s, entityId))
 const history = sources.filter(s => s.kind === 'agreement').flatMap(source => source.pages.flatMap(page => headings(source, page.page, page.text)))
 const topics: Topic[] = [...templates.flatMap(t => t.structured), ...templates.flatMap(t => t.body)]
 const rules = new Map<string, unknown>(), usedTitles = new Set<string>()
 for (const { key, title, passage, entityId } of topics) {
  const heading = topicKey(title)
  if (rules.has(key) || usedTitles.has(heading)) continue
  const alternatives: string[] = [], citations = [citation(passage, 'preferred', null)]
  // Compare wording without its heading and PDF line wrapping. Citations keep the original text.
  const seen = new Set([passage.wording, comparable(passage.quote)])
  for (const h of history) {
   const signed = h.passage.source, template = passage.source
   if ((h.key !== heading && h.key !== key) || signed.type !== template.type ||
       (template.entityId && signed.entityId !== template.entityId) || (entityId && signed.entityId !== entityId) ||
       seen.has(h.passage.wording) || seen.has(comparable(h.passage.quote))) continue
   seen.add(h.passage.wording)
   citations.push(citation(h.passage, 'fallback', alternatives.length))
   alternatives.push(h.passage.quote)
   if (alternatives.length === 3) break
  }
  if (!alternatives.length) continue
  rules.set(key, { key, title, preferred: passage.quote, alternatives, citations, authority: 'counsel', guidance: 'Counsel is the suggested exception authority. Review the exact wording and its suitability for future use.' })
  usedTitles.add(heading)
  if (rules.size === 30) break
 }
 if (!rules.size) fail('SOURCES', 'No distinct signed wording matched eligible template clauses. Choose sources with matching headings and different wording. For entity-specific template wording, choose only that entity.', 409)
 return draftedRules({ rules: [...rules.values()] }, sources)
}
