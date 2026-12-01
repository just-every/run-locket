import { useEffect, useRef, useState } from 'react'
import { isOcrCandidate, maxOcrLineLength, ocrLines, type PdfRenditionPage } from '../locket/pdf-ocr-reading'
import type { PdfRendition } from '../locket/pdf-renditions'
import type { LocketState } from './api'
import type { Locket } from './app'
import { Field, Form, When, value } from './controls'
import { can, personName } from './format'

export const originalPdfPage = (artifactId: string, page: number) => `/api/locket/files/${artifactId}?inline=1#page=${page}`

function readingBinding(rendition: PdfRendition) {
 return {
  agreementId: rendition.agreement_id, renditionId: rendition.id, revision: rendition.revision,
  sourceSha256: rendition.source_sha256, versionDigest: rendition.version_digest,
 }
}

export function PdfOcrPanel({ rendition, state, locket, currentReadingHref, onCorrection }: {
 rendition: PdfRendition; state: LocketState; locket: Locket; currentReadingHref?: string; onCorrection: () => void
}) {
 const [progress, setProgress] = useState('')
 const [error, setError] = useState('')
 const controller = useRef<AbortController | null>(null)
 useEffect(() => () => controller.current?.abort(), [])
 const editable = can(state, 'owner', 'counsel', 'approver', 'requester')
 const candidates = rendition.pages.filter(isOcrCandidate)
 const read = rendition.pages.filter(page => page.ocr)
 if ((!editable || !candidates.length) && !read.length && !progress && !error) return null

 const start = async () => {
  if (import.meta.env.SSR || controller.current) return
  const active = new AbortController()
  controller.current = active
  let revision = rendition.revision
  setError('')
  setProgress('Loading on-device OCR…')
  try {
   const { recognizePdfPages } = await import('./pdf-ocr-browser')
   await recognizePdfPages(rendition, candidates.map(page => page.page), active.signal, async (page, reading) => {
    if (active.signal.aborted) return false
    const result = await locket.run('pdf.ocr.record', { ...readingBinding(rendition), revision, page, ...reading })
    if (result) revision = result.revision
    else if (!active.signal.aborted) await locket.refresh()
    return !!result
   }, page => setProgress(`Recognizing page ${page} of ${rendition.total_pages}…`))
  } catch (cause) {
   if (!active.signal.aborted) setError(cause instanceof Error ? cause.message : 'OCR could not finish. Try the remaining pages again.')
  } finally {
   controller.current = null
   setProgress('')
  }
 }

 return <section className="lk-panel" aria-label="On-device PDF OCR">
  {editable && candidates.length > 0 && <p>Recognize English text on {candidates.length} scanned {candidates.length === 1 ? 'page' : 'pages'} in this browser.</p>}
  {editable && candidates.length > 0 && !progress && (currentReadingHref
   ? <a href={currentReadingHref}>Open current reading to run OCR</a>
   : <button className="lk-small" type="button" disabled={locket.busy} onClick={() => void start()}>Run on-device OCR</button>)}
  {progress && <p role="status">{progress} <button className="lk-small" type="button" onClick={() => controller.current?.abort()}>Stop OCR</button></p>}
  {error && <p role="alert">{error}</p>}
  {read.map(page => <OcrPage key={page.page} page={page} rendition={rendition} state={state} locket={locket}
   editable={editable && !progress} onCorrection={onCorrection} />)}
 </section>
}

function OcrPage({ page, rendition, state, locket, editable, onCorrection }: {
 page: PdfRenditionPage; rendition: PdfRendition; state: LocketState; locket: Locket; editable: boolean; onCorrection: () => void
}) {
 const [line, setLine] = useState(0)
 const reading = page.ocr!
 const lines = ocrLines(reading)
 return <details className="lk-disclosure">
  <summary>Page {page.page} OCR · {reading.confidence}% machine confidence{reading.corrections.length > 0 && ' · corrected'}</summary>
  <p><a href={originalPdfPage(rendition.artifact_id, page.page)} target="_blank" rel="noreferrer">View original page {page.page}</a></p>
  {lines.length ? <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{page.text}</div> : <p>No text recognized.</p>}
  {editable && lines.length > 0 && <Form key={`${line}-${rendition.revision}`} busy={locket.busy} submit="Save OCR correction" onSubmit={async data => {
   if (await locket.run('pdf.ocr.correct', {
    ...readingBinding(rendition), page: page.page, line,
    previous: lines[line].text, text: value(data, 'text'), reason: value(data, 'reason'),
   })) onCorrection()
  }}>
   <Field label="Line to correct"><select value={line} onChange={event => setLine(Number(event.target.value))}>
    {lines.map(({ text }, index) => <option key={index} value={index}>{text}</option>)}
   </select></Field>
   <Field label="Corrected text"><input name="text" maxLength={maxOcrLineLength} defaultValue={lines[line].text} required /></Field>
   <Field label="Reason for correction"><input name="reason" maxLength={1000} required /></Field>
  </Form>}
  <details className="lk-disclosure">
   <summary>Machine reading and correction history</summary>
   <p>Machine reading recorded by {personName(state, reading.by)} <When at={reading.at} /></p>
   <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{reading.lines.map(line => line.text).join('\n')}</div>
   {reading.corrections.length > 0 && <ol>{reading.corrections.map(correction => <li key={correction.revision}>
    Line {correction.line + 1} changed to “{correction.text}” by {personName(state, correction.by)} <When at={correction.at} />. {correction.reason}
   </li>)}</ol>}
  </details>
 </details>
}
