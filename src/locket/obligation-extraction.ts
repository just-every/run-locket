const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const month = monthNames.map(name => name.length === 3 ? name : `${name.slice(0, 3)}(?:${name.slice(3)})?`).join('|')
const monthAbbreviation = new RegExp(`\\b(${monthNames.map(name => name.slice(0, 3)).join('|')})\\.(?=\\s+\\d{1,2}\\b)`, 'gi')
const writtenDate = new RegExp(`\\b(${month})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, 'i')
const dates = new RegExp(`\\b\\d{4}-\\d{2}-\\d{2}\\b|${writtenDate.source}`, 'gi')
const dueCue = /\b(?:due(?: on)?|by|no later than|on|starting|start(?:s|ing)? on|beginning|commencing|first(?: report)?(?: due)?)\s*:?\s*$/i
const referenceDate = /\b(?:based|dated|issued|signed|executed|published|approved|received|submitted) on\s*$/i
const recurrencePatterns = [
  ['monthly', /\b(?:monthly|each month|every month)\b/i],
  ['quarterly', /\b(?:quarterly|each quarter|every quarter|every (?:three|3) months)\b/i],
  ['annually', new RegExp(`\\b(?:annually|annual|yearly|each year|every year|every (?:${month})\\.?\\s+\\d{1,2})\\b`, 'i')],
] as const
const unsupportedRecurrence = /\b(?:daily|weekly|fortnightly|biweekly|bimonthly|semi[- ]?annual(?:ly)?|biannual(?:ly)?|twice (?:a|per|each) \w+|every (?:day|week))\b/i
const unsupportedInterval = /\bevery (?!(?:3|three) months\b)(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve) (?:days?|weeks?|months?|years?)\b/i
const customSchedule = /\b(?:business day|(?:first|last|\d{1,2}(?:st|nd|rd|th)) day of|the \d{1,2}(?:st|nd|rd|th) of)\b/i
const requirement = /\b(?:shall|must|(?:is|are) required to|due)\b/i
const conditional = /\b(?:shall not|must not|not required|not due|upon request|on request|unless|if|subject to)\b/i
const delivery = /\b(?:deliver(?:ed|ables?)?|provid(?:e|ed)|submit(?:ted)?|complet(?:e|ed)|furnish(?:ed)?|suppl(?:y|ied)|send|sent|upload(?:ed)?|produc(?:e|ed)|finish(?:ed)?|hand(?:ed)? over)\b/i
const insurance = /\b(?:certificates? of insurance|insurance certificates?|COIs?)\b/i
const report = /\breports?\b/i
const sentences = new Intl.Segmenter('en', { granularity: 'sentence' })

function explicitDueDate(quote: string): string | null {
  const matches = [...quote.matchAll(dates)]
  if (matches.length !== 1) return null
  const match = matches[0]
  const before = quote.slice(0, match.index)
  if (!dueCue.test(before) || referenceDate.test(before)) return null
  const written = writtenDate.exec(match[0])
  const candidate = written
    ? [written[3], String(monthNames.findIndex(name => name.toLowerCase().startsWith(written[1].toLowerCase())) + 1).padStart(2, '0'), written[2].padStart(2, '0')].join('-')
    : match[0]
  const instant = new Date(candidate + 'T00:00:00Z')
  return Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === candidate ? candidate : null
}

/** Read page-local positive requirements with one explicit date and a supported cadence. */
export function extractObligationCandidates(pages: string[]) {
  const candidates = pages.flatMap((text, index) => {
    const page = index + 1
    const normalized = text.replace(/\s+/gu, ' ').trim()
    // Keep abbreviated months within their sentences and recover the actual quote by offset.
    const segmented = normalized.replace(monthAbbreviation, '$1,')
    return [...sentences.segment(segmented)].flatMap(({ segment, index }) => {
      const quote = normalized.slice(index, index + segment.length).trim()
      if (quote.length > 2000 || !requirement.test(quote) || conditional.test(quote) || unsupportedRecurrence.test(quote) || unsupportedInterval.test(quote)) return []
      const dueDate = explicitDueDate(quote)
      if (!dueDate) return []
      const cadences = recurrencePatterns.filter(([, pattern]) => pattern.test(quote))
      if (cadences.length > 1) return []
      const recurrence = cadences.at(0)?.[0] ?? 'none'
      if (recurrence !== 'none' && customSchedule.test(quote)) return []
      if (insurance.test(quote)) return [{ kind: 'insurance_certificate', quote, page, dueDate, recurrence, evidence: 'file' }]
      if (report.test(quote) && recurrence !== 'none') return [{ kind: 'recurring_report', quote, page, dueDate, recurrence, evidence: 'none' }]
      if (delivery.test(quote)) return [{ kind: 'deliverable', quote, page, dueDate, recurrence, evidence: 'none' }]
      return []
    })
  })
  const byQuote = new Map<string, typeof candidates[number]>()
  for (const candidate of candidates) {
    if (!byQuote.has(candidate.quote)) byQuote.set(candidate.quote, candidate)
  }
  return [...byQuote.values()]
}
