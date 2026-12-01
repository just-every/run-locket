// The renewal brief fills these fields from the accepted terms and parent record.
export const renewalOfferFields = ['annual_price', 'term_months'] as const
const suppliedFields = new Set<string>([...renewalOfferFields, 'agreement_reference', 'counterparty', 'title', 'our_entity', 'our_notice_address', 'our_signatory'])

interface TemplateField { name: string; required: boolean }
export interface RenewalClause {
 key: string
 title: string
 variants: { id: string; label: string; text: string; entityId?: string | null }[]
}
interface TemplateVersion { body: string; fields: string; clauses: string }
interface WordMark { name: string; kind: string; start: number; end: number }
interface WordTemplate { marks: string; pricing: string | null }

export function renewalTemplateClauses(template: TemplateVersion, word: WordTemplate | null, entityId: string | null): RenewalClause[] | null {
 const fields = JSON.parse(template.fields) as TemplateField[]
 if (fields.some(f => f.required && !suppliedFields.has(f.name))) return null
 if (!renewalOfferFields.every(name => fields.some(f => f.name === name))) return null
 if (word) {
  const marks = JSON.parse(word.marks) as WordMark[]
  if (word.pricing || !renewalOfferFields.every(name => marks.some(field => field.name === name &&
   !marks.some(clause => clause.kind === 'optional' && clause.start <= field.start && clause.end >= field.end)))) return null
 } else if (!renewalOfferFields.every(name => template.body.includes('{{' + name + '}}'))) return null
 const clauses = (JSON.parse(template.clauses) as RenewalClause[])
  .filter(clause => word || template.body.includes('[[clause:' + clause.key + ']]'))
  .map(clause => ({ ...clause, variants: clause.variants.filter(v => !v.entityId || v.entityId === entityId) }))
 return clauses.every(clause => clause.variants.length) ? clauses : null
}

export function renewalClauseText(clause: RenewalClause, choice: string | null, values: Record<string, string>, wordMarks: string | null) {
 const variant = clause.variants.find(v => v.id === choice)
 if (!variant) return null
 if (wordMarks === null) return variant.text.replace(/\{\{([a-z0-9_]+)\}\}/gi, (_, name: string) => (values[name] ?? '').trim())
 if (variant.id === 'omit') return 'Omit this clause.'
 const marks = JSON.parse(wordMarks) as WordMark[]
 const optional = marks.find(m => m.kind === 'optional' && m.name === clause.key)!
 return marks.filter(m => m.kind === 'field' && m.start >= optional.start && m.end <= optional.end)
  .sort((a, b) => b.start - a.start)
  .reduce((wording, mark) => wording.slice(0, mark.start - optional.start) + (values[mark.name] ?? '') + wording.slice(mark.end - optional.start), variant.text)
}

export interface RenewalOffer {
 annualPriceCents: number
 termMonths: number
 clauseChoices: Record<string, string | null>
}
