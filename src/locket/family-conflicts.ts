// A read-only comparison of recorded confirmed values, never legal precedence.
// The caller supplies the current viewer's already-scoped family and workspace.
import { noticeDeadlineFor } from './business-days'
import { lifecycle } from './lifecycle'
import { parse } from './model'
type Row = { id: string; [key: string]: any }
type Workspace = { now: number; terms: Row[]; renewals: Row[]; notices: Row[]; settings: { rollNoticeDeadlines: boolean } }

export function familyTermGroups(terms: Row[], members: Row[]) {
  const sources = new Map(members.filter(a => ['executed', 'imported'].includes(a.status)).map(a => [a.id, a]))
  const byId = new Map(terms.filter(t => t.key === 'notice_days').map(t => [t.id, t]))
  const groups = new Map<string, { term: Row; source: Row }[]>()
  for (const confirmed of terms) {
    const source = sources.get(confirmed.agreement_id)
    if (confirmed.status !== 'confirmed' || !source) continue
    let term: Row | undefined = confirmed
    if (confirmed.key === 'notice_days') {
      // The operational value may come from a different agreement. Follow its
      // history to the last recorded notice period on this document.
      const seen = new Set<string>()
      while (term && parse<any>(term.citation).source === 'family-governing') {
        if (seen.has(term.id)) { term = undefined; break }
        seen.add(term.id)
        term = byId.get(term.supersedes_id)
      }
      if (!term || term.agreement_id !== source.id) continue
    }
    const group = groups.get(term.key) ?? []
    group.push({ term, source })
    groups.set(term.key, group)
  }
  return groups
}

export function familyConflicts(workspace: Workspace, root: Row, members: Row[]) {
  const current = lifecycle(root, workspace.terms, workspace.renewals, workspace.notices, workspace.now, workspace.settings.rollNoticeDeadlines)
  return [...familyTermGroups(workspace.terms, members)].sort(([a], [b]) => a.localeCompare(b)).flatMap(([key, entries]) => {
    if (new Set(entries.map(({ term }) => term.value)).size < 2) return []
    return [{ key, candidates: entries.map(({ term, source }) => ({
      term, source,
      noticeDeadline: key === 'notice_days' && current.end && current.deadline ? {
        ...noticeDeadlineFor(current.end, Number(term.value), root.timezone, workspace.settings.rollNoticeDeadlines),
        endDate: current.end, timezone: root.timezone, baselineAgreementId: root.id,
      } : null,
    })) }]
  })
}
