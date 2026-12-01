import type { PacketRecipient } from './signature-packets'

export interface SignerCorrection {
  order: number
  before: SignerIdentity
  after: SignerIdentity
  reason: string
  evidenceArtifactId: string
  recordedBy: string
  recordedAt: number
}

type SignerIdentity = Pick<PacketRecipient, 'name' | 'email'>

export function effectiveRecipients(recipients: PacketRecipient[], corrections: SignerCorrection[]) {
  const replacements = new Map(corrections.map(change => [change.order, change.after]))
  return recipients.map(recipient => ({ ...recipient, ...replacements.get(recipient.order) }))
}
