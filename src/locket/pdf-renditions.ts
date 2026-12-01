import { getDocumentProxy } from 'unpdf'
import type { Bindings } from '../auth.server'
import { readArtifactBytes } from './artifacts'
import { guardSql, type Handler } from './commands'
import { may, requireRole } from './access'
import { agreementGuards, visibleAgreement } from './records'
import { isOcrCandidate, maxOcrLineLength, ocrLines, pdfReadingAt, type OcrLine, type PdfRenditionPage } from './pdf-ocr-reading'
import { pdfTextPage, type PdfTextPage } from './pdf-text-geometry'
import { fail, integer, json, object, sha256, sql, text, type Sql } from './model'

export interface PdfRendition {
 id:string; agreement_id:string; version_id:string; artifact_id:string; source_sha256:string; version_digest:string
 status:string; processed_pages:number; total_pages:number|null; text:string; pages:PdfRenditionPage[]; error:string|null; revision:number
}
type Stored = Omit<PdfRendition,'pages'> & {pages:string}
const source = `EXISTS(SELECT 1 FROM lk_artifacts f JOIN lk_versions v ON v.id=f.version_id
 WHERE f.id=r.artifact_id AND f.agreement_id=r.agreement_id AND v.agreement_id=r.agreement_id
 AND f.version_id=r.version_id AND f.sha256=r.source_sha256 AND v.digest=r.version_digest)`
export function queuePdfRendition(agreementId:string,versionId:string,artifactId:string,digest:string,versionDigest:string,at:number):Sql {
 return sql('INSERT INTO lk_pdf_renditions(id,agreement_id,version_id,artifact_id,source_sha256,version_digest,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)',crypto.randomUUID(),agreementId,versionId,artifactId,digest,versionDigest,at,at)
}
function project(row: Stored & { source_current: number }): PdfRendition {
 const { source_current, ...stored } = row
 // Preserve terminal erasure even if removing personal metadata changed the version digest.
 if (stored.status === 'erased') return { ...stored, text: '', pages: [] }
 return source_current
  ? { ...stored, pages: JSON.parse(stored.pages) }
  : { ...stored, status: 'stale', text: '', pages: [], error: 'The source changed; this rendition is unavailable.' }
}
export async function pdfRenditions(db:D1Database,ids:Set<string>):Promise<PdfRendition[]> {
 const rows=(await db.prepare(`SELECT r.*,CASE WHEN ${source} THEN 1 ELSE 0 END AS source_current FROM lk_pdf_renditions r`).all<Stored & {source_current:number}>()).results
 return rows.filter(r=>ids.has(r.agreement_id)).map(project)
}
export const usablePdfText=(r:PdfRendition)=>['ready','partial'].includes(r.status)

export function pdfRenditionGuard(rendition: PdfRendition): Sql {
 return sql(`EXISTS(SELECT 1 FROM lk_pdf_renditions r WHERE r.id=? AND r.revision=?
  AND r.status IN ('ready','partial') AND ${source})`, rendition.id, rendition.revision)
}

function ocrText(input: Record<string, unknown>, key: string) {
 const line = text(input, key, maxOcrLineLength)
 if (/[\r\n\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(line)) fail('INVALID', 'Enter a single line of readable text.')
 return line
}

function machineLines(input: unknown, width: number, height: number): OcrLine[] {
 if (!Array.isArray(input) || input.length > 300) fail('INVALID', 'Supply up to 300 recognized lines per page.')
 return input.map(value => {
  const line = object(value, 'recognized line')
  const { x, y, width: w, height: h } = line
  if (typeof x !== 'number' || typeof y !== 'number' || typeof w !== 'number' || typeof h !== 'number' ||
      ![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 || x + w > width + .01 || y + h > height + .01) {
   fail('INVALID', 'A recognized line must have coordinates inside its PDF page.')
  }
  return { text: ocrText(line, 'text'), x, y, width: w, height: h }
 })
}

// Browser readings are derived evidence. Only an authorized document editor
// can record one, and each write is fenced by both the original and the reading.
function editPdfOcr(action: 'pdf.ocr.record' | 'pdf.ocr.correct'): Handler {
 return async (c, p) => {
  requireRole(c.actor, may.review, 'record or correct PDF readings')
  const agreement = await visibleAgreement(c, p.agreementId)
  const row = await c.db.prepare(`SELECT r.*,CASE WHEN ${source} THEN 1 ELSE 0 END AS source_current
   FROM lk_pdf_renditions r WHERE r.id=? AND r.agreement_id=?`)
   .bind(text(p, 'renditionId', 80), agreement.id).first<Stored & { source_current: number }>()
  if (!row) fail('NOT_FOUND', 'No PDF rendition you can access has that identity.', 404)
  const rendition = project(row)
  if (!usablePdfText(rendition) || integer(p, 'revision', 1) !== rendition.revision ||
      p.sourceSha256 !== rendition.source_sha256 || p.versionDigest !== rendition.version_digest) {
   fail('STALE', 'The PDF source or reading changed. Reload and review it before continuing.', 409)
  }
  const pageNumber = integer(p, 'page', 1, 5000)
  const page = rendition.pages.find(page => page.page === pageNumber)
  if (!page) fail('INVALID', 'Select a page in this PDF.')
  const revision = rendition.revision + 1
  if (action === 'pdf.ocr.record') {
   if (!isOcrCandidate(page) || page.width === null || page.height === null) fail('INVALID', 'This page is not awaiting OCR.')
   const lines = machineLines(p.lines, page.width, page.height)
   page.ocr = { lines, confidence: integer(p, 'confidence', 0, 100), by: c.actor.id, at: c.now, revision, corrections: [] }
  } else {
   if (!page.ocr?.lines.length) fail('INVALID', 'This page has no machine reading to correct.')
   const line = integer(p, 'line', 0, page.ocr.lines.length - 1)
   const replacement = ocrText(p, 'text')
   const current = ocrLines(page.ocr)[line].text
   if (p.previous !== current) fail('STALE', 'The selected OCR line changed. Reload before correcting it.', 409)
   if (replacement === current) fail('INVALID', 'Enter a correction that changes the selected line.')
   page.ocr.corrections.push({ line, text: replacement, reason: text(p, 'reason', 1000), by: c.actor.id, at: c.now, revision })
  }

  const projected = pdfReadingAt(rendition, revision)
  const pages = json(projected.pages)
  if (new TextEncoder().encode(pages + projected.text).length > 1_800_000) {
   fail('PDF_TEXT_LIMIT', 'This PDF has reached the stored reading limit.', 413)
  }
  return {
   allowed: may.review, result: { revision }, checks: [...agreementGuards(c, agreement), pdfRenditionGuard(rendition)],
   writes: [sql('UPDATE lk_pdf_renditions SET status=?, text=?, pages=?, revision=?, updated_at=? WHERE id=?',
    projected.status, projected.text, pages, revision, c.now, rendition.id)],
   audit: [{ action, agreementId: agreement.id, summary: action === 'pdf.ocr.record'
    ? `Recorded on-device OCR for PDF page ${pageNumber}` : `Corrected OCR on PDF page ${pageNumber}` }],
  }
 }
}

export const pdfOcrCommands = {
 'pdf.ocr.record': editPdfOcr('pdf.ocr.record'),
 'pdf.ocr.correct': editPdfOcr('pdf.ocr.correct'),
}

/** Bounded durable work. Each page is saved behind its original source and revision.
 * An interrupted job resumes on the next minute trigger; concurrent ticks cannot
 * overwrite an erasure, source change or another worker's progress. */
export async function runPdfRenditions(env:Bindings,now:number) {
 const db=env.DB
 const jobs=(await db.prepare("SELECT * FROM lk_pdf_renditions WHERE status IN ('queued','processing') ORDER BY created_at LIMIT 3").all<Stored>()).results
 for(const job of jobs){
  let revision=job.revision
  const save=async(set:string,...values:unknown[])=>{
   const guard=crypto.randomUUID()
   try{
    await db.batch([
     guardSql(guard,[sql(`EXISTS(SELECT 1 FROM lk_pdf_renditions r WHERE r.id=? AND r.revision=? AND r.status IN ('queued','processing') AND ${source})`,job.id,revision)]),
     sql(`UPDATE lk_pdf_renditions SET ${set},revision=revision+1,updated_at=? WHERE id=?`,...values,now,job.id),sql('DELETE FROM lk_guard WHERE id=?',guard),
    ].map(s=>db.prepare(s.sql).bind(...s.params)))
    revision++;return true
   }catch(error){if(String(error).includes('LOCKET_GUARD')||String(error).includes('CHECK constraint'))return false;throw error}
  }
  const current=await db.prepare(`SELECT 1 FROM lk_pdf_renditions r WHERE r.id=? AND ${source}`).bind(job.id).first()
  if(!current){await db.prepare("UPDATE lk_pdf_renditions SET status='stale',text='',pages='[]',error='The source changed; this rendition is unavailable.',revision=revision+1 WHERE id=? AND revision=?").bind(job.id,revision).run();continue}
  let pdf:Awaited<ReturnType<typeof getDocumentProxy>>|undefined
  try{
   const bytes=await readArtifactBytes(db,job.artifact_id)
   if(await sha256(bytes)!==job.source_sha256){await save("status='failed',text='',pages='[]',error='The stored file digest does not match the source.'");continue}
   pdf=await getDocumentProxy(bytes.slice(),{useWasm:false,useSystemFonts:false,disableFontFace:true,stopAtErrors:true,verbosity:0})
   if(!await save("status='processing',total_pages=?,error=NULL",pdf.numPages))continue
   const pages:PdfTextPage[]=JSON.parse(job.pages)
   for(let n=job.processed_pages+1;n<=Math.min(pdf.numPages,job.processed_pages+20);n++){
    let page:PdfTextPage
    try{page=await pdfTextPage(await pdf.getPage(n),n)}
    catch{page={page:n,width:null,height:null,start:0,end:0,text:'',anchors:[],status:'unavailable',reason:'This page could not be read.'}}
    const start=pages.reduce((sum,p)=>sum+p.text.length+1,0)
    page={...page,start,end:start+page.text.length,anchors:page.anchors.map(a=>({...a,start:a.start+start,end:a.end+start}))}
    pages.push(page)
    const done=n===pdf.numPages,status=done?(pages.every(p=>p.status==='available')?'ready':'partial'):'processing'
    if(!await save('status=?,processed_pages=?,text=?,pages=?',status,n,pages.map(p=>p.text).join('\n'),json(pages)))break
   }
  }catch{await save("status='failed',text='',pages='[]',error='This PDF could not be read. Original bytes are retained.'")}
  finally{await pdf?.loadingTask.destroy()}
 }
}
