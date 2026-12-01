import type { PdfRendition } from './pdf-renditions'
import type { PdfTextAnchor, PdfTextPage } from './pdf-text-geometry'

export const maxOcrLineLength = 2000
export type OcrLine = Omit<PdfTextAnchor, 'start' | 'end'> & { text: string }
export interface OcrCorrection {
 line: number
 text: string
 reason: string
 by: string
 at: number
 revision: number
}
export interface PdfOcrReading {
 revision: number
 by: string
 at: number
 confidence: number
 lines: OcrLine[]
 corrections: OcrCorrection[]
}
export interface PdfRenditionPage extends PdfTextPage { ocr?: PdfOcrReading }

export const noEmbeddedPdfText = 'No embedded text is available.'
export const isOcrCandidate = (page: PdfRenditionPage) =>
 !page.ocr && page.status === 'unavailable' && page.width !== null && page.height !== null &&
 page.reason?.startsWith(noEmbeddedPdfText) === true

export function ocrLines(reading: PdfOcrReading) {
 const lines = reading.lines.map(line => ({ ...line }))
 for (const correction of reading.corrections) lines[correction.line].text = correction.text
 return lines
}

/** Rebuild offsets from the same page readings used when a passage was linked. */
export function pdfReadingAt(rendition: PdfRendition, revision: number): PdfRendition {
 let start = 0
 const pages = rendition.pages.map((page): PdfRenditionPage => {
  const { ocr, ...base } = page
  let text = base.text
  let anchors = base.anchors.map(anchor => ({ ...anchor, start: anchor.start - base.start, end: anchor.end - base.start }))
  let status = base.status
  let reason = base.reason
  let reading: PdfOcrReading | undefined
  if (ocr) {
   text = ''
   anchors = []
   status = 'unavailable'
   reason = noEmbeddedPdfText
   if (ocr.revision <= revision) {
    reading = { ...ocr, corrections: ocr.corrections.filter(correction => correction.revision <= revision) }
    for (const { text: line, ...box } of ocrLines(reading)) {
     if (text) text += '\n'
     anchors.push({ ...box, start: text.length, end: text.length + line.length })
     text += line
    }
    if (text) {
     status = 'available'
     reason = undefined
    } else reason = 'On-device OCR found no text.'
   }
  }
  const projected = {
   ...base, ocr: reading, text, status, reason, start, end: start + text.length,
   anchors: anchors.map(anchor => ({ ...anchor, start: start + anchor.start, end: start + anchor.end })),
  }
  start = projected.end + 1
  return projected
 })
 return {
  ...rendition, pages, text: pages.map(page => page.text).join('\n'),
  status: pages.every(page => page.status === 'available') ? 'ready' : 'partial',
 }
}
