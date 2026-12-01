import { copiesOf, documentNumber, encodeBase64, providerRequest, signerIndex, signersOf, type ProviderPacket, type SignatureConnection, SignatureProviderFailure } from './signature-provider'

export const inkwellEnvelopes = '/api/v1/envelopes'

export async function dispatchInkwell(connection: SignatureConnection, token: string, packet: ProviderPacket, mode: 'send' | 'prepare') {
  const prepare = mode === 'prepare'
  const result = await providerRequest(connection.base_url, prepare ? inkwellEnvelopes : inkwellEnvelopes + '/send', token, {
    commandId: packet.id,
    ...(prepare ? { status: 'draft' } : {}),
    title: packet.title,
    filename: 'packet.pdf',
    documents: packet.documents.map(document => ({
      filename: document.filename,
      pdfBase64: encodeBase64(document.bytes),
      mode: document.purpose === 'reference' ? 'view' : 'sign',
    })),
    signers: signersOf(packet).map(recipient => ({ name: recipient.name, email: recipient.email, order: recipient.order })),
    copies: copiesOf(packet).map(recipient => ({ name: recipient.name, email: recipient.email })),
    fields: packet.fields.map(field => {
      const document = documentNumber(packet, field.documentId)
      return {
        id: `d${document}_${field.id}`, label: field.kind, type: field.kind === 'name' ? 'text' : field.kind,
        signer: signerIndex(packet, field), document: document - 1, documentPage: field.page - 1, page: field.page - 1,
        x: field.x / field.pageWidth, y: field.y / field.pageHeight,
        width: field.width / field.pageWidth, height: field.height / field.pageHeight, required: true,
      }
    }),
  })
  const receipt = result?.result
  if (typeof receipt?.id !== 'string' || !receipt.id.trim() || receipt.id.length > 200 || /^\.{1,2}$/.test(receipt.id)) {
    throw new SignatureProviderFailure('uncertain', 'provider_receipt_missing')
  }
  if (!prepare && receipt.status !== 'sent') throw new SignatureProviderFailure('uncertain', 'provider_send_unconfirmed')
  return { envelopeId: receipt.id, status: prepare ? 'provider_prepared' as const : 'sent' as const }
}
