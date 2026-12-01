import { fail, parse } from './model'
import { draftedRules } from './playbook-drafting-rules'
import type { DraftingSource } from './playbook-drafting-sources'

type Passage = { source: DraftingSource; page: number | null; start: number; quote: string; wording: string }
type Topic = { key: string; title: string; passage: Passage; entityId?: string | null }
type TemplateClause = { key: string; ruleKey?: string; title: string; variants: { id: string; text: string; entityId?: string | null }[] }

const topicKey = (title: string) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
const comparable = (wording: string) => wording.replace(/\s+/gu, ' ').trim()

function headings(source: DraftingSource, page: number | null, text: string) {
 // Recognize explicit headings and keep wrapped lines on the same page with their heading.
 const sections = [...text.matchAll(/^[ \t]*(?:(?:\d+(?:\.\d+)*[.)]?[ \t]+)?([\p{L}][\p{L}\d &/(),'’\-]{0,119}):|\d+(?:\.\d+)*[.)]?[ \t]+([\p{L}][\p{L}\d &/(),'’\-]{0,119})(?:\.|(?=\r?$)))/gmu)]
 return sections.flatMap((section, i) => {
  const title = (section[1] ?? section[2]).trim(), start = section.index + section[0].search(/\S/)
  const rest = text.slice(section.index + section[0].length, sections[i + 1]?.index)
  const paragraph = rest.split(/\r?\n[ \t]*\r?\n/, 1)[0]
  const wording = comparable(paragraph), quote = text.slice(start, section.index + section[0].length + paragraph.length).trimEnd()
  const key = topicKey(title)
  return wording && key && key.length <= 40 && quote.length <= 4000 ? [{ key, title, passage: { source, page, start, quote, wording } }] : []
 })
}

function templateTopics(source: DraftingSource) {
 const body = String(source.facts.body), clauses = parse<TemplateClause[]>(source.facts.clauses)
 let start = body.length + 1
 const structured = clauses.flatMap(clause => {
  const variants = clause.variants.map(variant => {
   const passage = { source, page: null, start, quote: variant.text, wording: comparable(variant.text) }
   start += variant.text.length + 1
   return { ...variant, passage }
  })
  const preferred = variants.find(v => v.id === 'preferred') ?? variants.find(v => v.id === 'standard') ?? variants[0]
  const key = clause.ruleKey ?? clause.key
  return preferred && /^[a-z0-9_-]{1,40}$/.test(key) && preferred.text.length <= 4000
   ? [{ key, title: clause.title, passage: preferred.passage, entityId: preferred.entityId }] : []
 })
 return { structured, body: headings(source, null, body) }
}

function citation(passage: Passage, position: 'preferred' | 'fallback', alternativeIndex: number | null) {
 const { source, page, start, quote } = passage
 return { kind: source.kind, id: source.id, page, start, end: start + quote.length, quote, position, alternativeIndex }
}

export function localDraftedRules(sources: DraftingSource[]) {
 const templates = sources.filter(s => s.kind === 'template').map(templateTopics)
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
 if (!rules.size) fail('SOURCES', 'No distinct signed wording matched the selected template clause headings. Choose sources with matching headings and different wording.', 409)
 return draftedRules({ rules: [...rules.values()] }, sources)
}
