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
interface WordTemplate { marks: string; pricing: string | null }

export function renewalTemplateClauses(template: TemplateVersion, word: WordTemplate | null, entityId: string | null): RenewalClause[] | null {
 const fields = JSON.parse(template.fields) as TemplateField[]
 if (fields.some(f => f.required && !suppliedFields.has(f.name))) return null
 if (!renewalOfferFields.every(name => fields.some(f => f.name === name))) return null
 if (word) {
  const marks = JSON.parse(word.marks) as { name: string; kind: string; start: number; end: number }[]
  if (word.pricing || !renewalOfferFields.every(name => marks.some(field => field.name === name &&
   !marks.some(clause => clause.kind === 'optional' && clause.start <= field.start && clause.end >= field.end)))) return null
 } else if (!renewalOfferFields.every(name => template.body.includes('{{' + name + '}}'))) return null
 const clauses = (JSON.parse(template.clauses) as RenewalClause[])
  .filter(clause => word || template.body.includes('[[clause:' + clause.key + ']]'))
  .map(clause => ({ ...clause, variants: clause.variants.filter(v => !v.entityId || v.entityId === entityId) }))
 return clauses.every(clause => clause.variants.length) ? clauses : null
}

export interface RenewalOffer {
 annualPriceCents: number
 termMonths: number
 clauseChoices: Record<string, string | null>
}
