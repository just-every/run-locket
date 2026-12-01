import { AnnotationMode, getDocument, GlobalWorkerOptions } from 'pdfjs-dist'
import { createWorker, OEM, PSM } from 'tesseract.js'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import ocrWorkerUrl from 'tesseract.js/dist/worker.min.js?url'
import ocrCoreUrl from 'tesseract.js-core/tesseract-core-lstm.wasm.js?url'
import englishUrl from '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url'
import type { OcrLine } from '../locket/pdf-ocr-reading'
import type { PdfRendition } from '../locket/pdf-renditions'

GlobalWorkerOptions.workerSrc = pdfWorkerUrl

async function sourceBytes(url: string, signal: AbortSignal) {
 const response = await fetch(url, { signal, mode: 'same-origin' })
 if (!response.ok) throw new Error('Could not load a file for OCR. Reload and try again.')
 return response.arrayBuffer()
}

async function withAbort<T>(signal: AbortSignal, operation: Promise<T>): Promise<T> {
 let stop!: () => void
 const aborted = new Promise<never>((_, reject) => {
  stop = () => reject(signal.reason)
  if (signal.aborted) stop()
  else signal.addEventListener('abort', stop, { once: true })
 })
 try {
  return await Promise.race([aborted, operation])
 } finally {
  signal.removeEventListener('abort', stop)
 }
}

async function startOcrWorker(signal: AbortSignal) {
 const deadline = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
 deadline.throwIfAborted()
 let fail!: (reason: unknown) => void
 const failure = new Promise<never>((_, reject) => { fail = reject })
 const langPath = new URL('.', new URL(englishUrl, window.location.origin)).href
 const startup = createWorker('eng', OEM.LSTM_ONLY, {
  workerPath: ocrWorkerUrl, corePath: ocrCoreUrl, langPath, workerBlobURL: false, cacheMethod: 'none',
  errorHandler: error => fail(new Error(String(error))),
 })
 try {
  return await withAbort(deadline, Promise.race([startup, failure]))
 } catch (error) {
  void startup.then(worker => worker.terminate(), () => {})
  throw error
 }
}

/** Rasterize and recognize one page at a time. All worker code and English
 * recognition data are static assets of this installation. */
export async function recognizePdfPages(
 rendition: PdfRendition,
 pages: number[],
 signal: AbortSignal,
 onPage: (page: number, state: { confidence: number; lines: OcrLine[] }) => Promise<boolean>,
 onProgress: (page: number) => void,
) {
 const bytes = await sourceBytes('/api/locket/files/' + rendition.artifact_id, signal)
 const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
 if (Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('') !== rendition.source_sha256) {
  throw new Error('The original PDF no longer matches this reading.')
 }
 const task = getDocument({
  data: bytes, useSystemFonts: false, useWasm: false, stopAtErrors: true,
  maxImageSize: 32_000_000, enableXfa: false,
 })
 let worker: Awaited<ReturnType<typeof createWorker>> | undefined
 try {
  const pdf = await withAbort(signal, task.promise)
  signal.throwIfAborted()
  worker = await startOcrWorker(signal)
  await withAbort(signal, worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO, user_defined_dpi: '216' }))
  for (const number of pages) {
   signal.throwIfAborted()
   onProgress(number)
   const page = await withAbort(signal, pdf.getPage(number))
   const canvas = document.createElement('canvas')
   try {
    const size = page.getViewport({ scale: 1 })
    const scale = Math.min(3, 2600 / Math.max(size.width, size.height))
    const viewport = page.getViewport({ scale })
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    const render = page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE })
    try {
     await withAbort(signal, render.promise)
    } finally {
     if (signal.aborted) render.cancel()
    }
    signal.throwIfAborted()
    const { data } = await withAbort(signal, worker.recognize(canvas, {}, { blocks: true }))
    signal.throwIfAborted()
    const lines = (data.blocks ?? []).flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines)).flatMap(line => {
     const text = line.text.trim()
     const x = Math.max(0, line.bbox.x0 / scale), y = Math.max(0, line.bbox.y0 / scale)
     const right = Math.min(size.width, line.bbox.x1 / scale), bottom = Math.min(size.height, line.bbox.y1 / scale)
     return text && right > x && bottom > y ? [{ text, x, y, width: right - x, height: bottom - y }] : []
    })
    if (!await onPage(number, { lines, confidence: Math.max(0, Math.min(100, Math.round(data.confidence))) })) return
   } finally {
    canvas.width = canvas.height = 0
    page.cleanup()
   }
  }
 } finally {
  try { await worker?.terminate() } finally { await task.destroy() }
 }
}
