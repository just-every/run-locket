import type { SearchPassage } from '../locket/search-passages'
export function PassageLinks({ agreementId, matches }: { agreementId: string; matches: SearchPassage[] }) {
  return <ul className="lk-list" aria-label="Matching passages">{matches.map(hit => <li key={`${hit.versionId}-${hit.start}`}><a style={{ position: 'relative', zIndex: 1 }} href={`#agreement/${agreementId}/versions/${hit.version}/${hit.start}/${hit.end}${hit.renditionId?`/${hit.renditionId}`:''}${hit.readingRevision?`/${hit.readingRevision}`:''}`}>v{hit.version}{hit.page?` · page ${hit.page}`:''}: …{hit.excerpt}…</a></li>)}</ul>
}
