import { PDFDocument, StandardFonts } from 'pdf-lib'
import { docx } from './files.mjs'

export const entity = {
  legalName: 'Alder Labs Limited', entityType: 'Private limited company', formation: 'England and Wales',
  registeredAddress: '1 Sample Lane, London', noticeAddress: '1 Sample Lane, London',
  currency: 'GBP', timezone: 'Europe/London', signatories: [],
}
export const counterparty = 'Beacon Services LLC'
export const preamble = `This Master Services Agreement is entered into by and between ${entity.legalName} ("Customer") and ${counterparty} ("Supplier").`
export const term = 'The initial term of this agreement shall be 24 months.'
export const law = 'This agreement is governed by and construed in accordance with the laws of Delaware.'
export const pdfLaw = 'This agreement is governed by and construed in accordance with the laws of\nDelaware.'
export const wrappedParty = `This agreement is made between ${entity.legalName} and Beacon\nServices LLC ("Supplier").`
export const wrappedTerm = 'The initial term of this agreement shall be 2.5\nyears.'
export const wrappedLaw = 'This agreement is governed by the laws of the State of\nNew York.'
export const supplierDocx = () => docx(['MASTER SERVICES AGREEMENT', preamble, term, law])

export async function supplierPdf({ imageOnly = false, wrapped = false, labelled = false } = {}) {
  const document = await PDFDocument.create()
  const first = document.addPage()
  if (imageOnly) {
    const image = await document.embedPng(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6XR8AAAAASUVORK5CYII=', 'base64'))
    first.drawImage(image, { x: 50, y: 50, width: 500, height: 680 })
  } else {
    const font = await document.embedFont(StandardFonts.Helvetica)
    first.drawText('MASTER SERVICES AGREEMENT', { x: 50, y: 740, font, size: 12 })
    const parties = labelled
      ? 'Supplier:\nBeacon Services LLC\nSigning entity: Alder\nLabs Limited.'
      : wrapped ? wrappedParty : `This agreement is made between ${entity.legalName} and\n${counterparty} ("Supplier").`
    first.drawText(parties, { x: 50, y: 710, font, size: 12, lineHeight: 14 })
    const second = document.addPage()
    second.drawText(labelled ? 'Term: 2.5\nyears' : wrapped ? wrappedTerm : term, { x: 50, y: 740, font, size: 12, lineHeight: 14 })
    second.drawText(labelled ? 'Governing law: the State of\nNew York.' : wrapped ? wrappedLaw : pdfLaw, { x: 50, y: 710, font, size: 12, lineHeight: 14 })
  }
  return Buffer.from(await document.save({ useObjectStreams: true }))
}
