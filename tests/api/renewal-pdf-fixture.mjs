import { PDFDocument, StandardFonts } from 'pdf-lib'

export const effectiveClause = 'This Agreement is effective on January 1, 2026.'
export const endClause = 'The initial term expires on 31 December 2031.'
export const autoClause = "This Agreement automatically renews for successive 12-month terms unless either party gives at least 60 days' written notice before the end of the then-current term."

export async function renewalPdf(...pages) {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  for (const lines of pages) {
    const page = doc.addPage()
    for (const [index, line] of lines.entries()) {
      page.drawText(line, { x: 50, y: 770 - 60 * index, size: 11, font, maxWidth: 490, lineHeight: 14 })
    }
  }
  return Buffer.from(await doc.save())
}
