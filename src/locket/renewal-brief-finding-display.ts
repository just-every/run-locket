export type FindingKind = 'invoice' | 'uptime' | 'performance'
export type BriefFinding = {
 id: string
 agreementId: string
 kind: FindingKind
 amountCents: number
 status: string
 dispatchStatus: string | null
 citation: { quote: string; page?: number | null; versionId: string }
 sourceAgreementId: string
 evidence: string
 deadlineAt: number | null
}

export const briefFindingLabels: Record<FindingKind, string> = {
 invoice: 'Potential invoice overcharge',
 uptime: 'Uptime service credit claim',
 performance: 'Supplier performance credit claim',
}
export const briefFindingPath = (finding: BriefFinding) => `/app#agreement/${finding.agreementId}/terms/${finding.id}`
export const briefFindingAmount = (cents: number) =>
 (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD' }) + ' USD'
export const briefFindingStatus = (finding: BriefFinding) => {
 const status = finding.status.replaceAll('_', ' ')
 const mail = finding.dispatchStatus?.replaceAll('_', ' ')
 return `Review status: ${status}.${mail ? ` Supplier email: ${mail}.` : ''} Credit recovery unconfirmed.`
}
