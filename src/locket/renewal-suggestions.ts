export interface RenewalSuggestion {
  key: 'effective_date' | 'end_date' | 'renewal_type' | 'renewal_term_months' | 'notice_days'
  value: string
  citation: { quote: string; page: number }
}

const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

function explicitDate(text: string): string | null {
  let iso = text
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) {
    const named = /^([a-z]+) (\d{1,2}),? (\d{4})$/i.exec(text)
    const dayFirst = /^(\d{1,2}) ([a-z]+) (\d{4})$/i.exec(text)
    const monthName = named?.[1] ?? dayFirst?.[2]
    const month = monthName ? months.indexOf(monthName.toLowerCase()) + 1 : 0
    if (!month) return null
    iso = `${named?.[3] ?? dayFirst?.[3]}-${String(month).padStart(2, '0')}-${(named?.[2] ?? dayFirst![1]).padStart(2, '0')}`
  }
  const date = new Date(`${iso}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : null
}

const renewalType = new Map<string, string>([
  ['fixed', 'fixed'], ['fixed term', 'fixed'], ['non-renewing', 'fixed'],
  ['automatic', 'auto_renew'], ['automatic renewal', 'auto_renew'], ['auto-renewal', 'auto_renew'],
  ['optional', 'optional'], ['optional renewal', 'optional'], ['evergreen', 'evergreen'],
])
const automatic = /^(?:(?:this|the) agreement )?(?:shall |will )?automatically renews?\b/i
const automaticTerms = /^for (?:successive )?(\d{1,3})[- ](months?|years?) (?:renewal )?terms?(?: unless (?:either party|a party) (?:gives|provides) (?:at least )?(\d{1,3}) (?:calendar )?days['’]? (?:prior )?written notice(?: of non-renewal)? (?:before|prior to) (?:the )?(?:end|expiration|expiry) of the (then-current|current|initial) term)?$/i
const nonRenewalNotice = /^(?:either party|a party) (?:may prevent renewal by giving|must give|shall give) (?:at least )?(\d{1,3}) (?:calendar )?days['’]? (?:prior )?written notice of non-renewal (?:before|prior to) (?:the )?(?:end|expiration|expiry) of the (?:then-current|current) term$/i
const labels = /\n(?=\s*(?:effective date|(?:initial )?(?:end|expiration|expiry) date|renewal type|renewal term|(?:renewal )?notice period)\s*:)/gi

/** Recognize complete, explicit clauses. Unknown values and conflicting passages
 * for a recognized field suppress the suggestion for that field. */
export function renewalSuggestions(pages: string[]): RenewalSuggestion[] {
  const candidates = new Map<RenewalSuggestion['key'], Map<string | null, RenewalSuggestion['citation']>>()
  for (const [index, page] of pages.entries()) {
    for (const passage of page.replace(labels, '\n\n').split(/(?<=[.!?])\s+|\n\s*\n/)) {
      const quote = passage.replace(/\s+/gu, ' ').trim()
      if (!quote || quote.length > 4000 || index >= 5000) continue
      const clause = quote.replace(/\.$/, '')
      const add = (key: RenewalSuggestion['key'], value: string | null) => {
        const matches = candidates.get(key) ?? new Map()
        if (!matches.has(value)) matches.set(value, { quote, page: index + 1 })
        candidates.set(key, matches)
      }
      const interval = (value: number, min: number, max: number) => value >= min && value <= max ? String(value) : null
      const effective = /^(?:effective date\s*:|(?:this|the) agreement (?:is |becomes |shall be |will be )?effective (?:as of|on)\b)\s*(.*)$/i.exec(clause)
      const end = /^(?:(?:initial )?(?:end|expiration|expiry) date\s*:|(?:this|the) (?:agreement|(?:initial )?term) (?:shall |will )?(?:ends?|expires?) on\b)\s*(.*)$/i.exec(clause)
      if (effective) add('effective_date', explicitDate(effective[1]))
      if (end) add('end_date', explicitDate(end[1]))

      const type = /^renewal type\s*:\s*(.*)$/i.exec(clause)
      if (type) add('renewal_type', renewalType.get(type[1].toLowerCase()) ?? null)
      if (/^(?:this|the) agreement (?:shall|will|does) not renew$/i.test(clause)) add('renewal_type', 'fixed')
      else if (/^(?:this|the) agreement (?:shall|will|does) not (?:automatically renew|renew)\b/i.test(clause)) {
        // Qualified or automatic-only exclusions do not establish a fixed term.
        add('renewal_type', null)
      }
      const auto = automatic.exec(clause)
      if (auto) {
        const tail = clause.slice(auto[0].length).trim()
        const terms = automaticTerms.exec(tail)
        add('renewal_type', !tail || terms ? 'auto_renew' : null)
        if (tail) add('renewal_term_months', terms ? interval(Number(terms[1]) * (/^year/i.test(terms[2]) ? 12 : 1), 1, 120) : null)
        if (terms?.[3]) add('notice_days', terms[4].toLowerCase() === 'initial' ? null : interval(Number(terms[3]), 0, 730))
        else if (/\bnotice\b/i.test(clause)) add('notice_days', null)
      }
      const renewal = /^renewal term\s*:\s*(.*)$/i.exec(clause)
      if (renewal) {
        const duration = /^(\d{1,3}) (months?|years?)$/i.exec(renewal[1])
        add('renewal_term_months', duration ? interval(Number(duration[1]) * (/^year/i.test(duration[2]) ? 12 : 1), 1, 120) : null)
      }
      const period = /^(?:renewal )?notice period\s*:\s*(.*)$/i.exec(clause)
      if (period) {
        const days = /^(\d{1,3}) (?:calendar )?days?$/i.exec(period[1])
        add('notice_days', days ? interval(Number(days[1]), 0, 730) : null)
      } else if (/\bwritten notice of non-renewal\b/i.test(clause) && !auto) {
        const notice = nonRenewalNotice.exec(clause)
        add('notice_days', notice ? interval(Number(notice[1]), 0, 730) : null)
      }
    }
  }
  const suggestions: RenewalSuggestion[] = []
  for (const [key, matches] of candidates) {
    if (matches.size !== 1) continue
    for (const [value, citation] of matches) if (value !== null) suggestions.push({ key, value, citation })
  }
  const effective = suggestions.find(term => term.key === 'effective_date')
  const end = suggestions.find(term => term.key === 'end_date')
  return effective && end && effective.value > end.value
    ? suggestions.filter(term => term !== effective && term !== end)
    : suggestions
}
