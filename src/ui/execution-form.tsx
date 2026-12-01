import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import { MAX_FILE_BYTES, PDF } from '../locket/artifacts'
import { fileToPayload, type Row } from './api'
import type { Locket } from './app'
import { Field, Form, value } from './controls'
import type { PacketDocument, PacketRecipient } from '../locket/signature-packets'
import './style/execution-scan.css'

type ScannedPage = { id: string; image: Blob }

async function readPhoto(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file)
  try {
    const photo = new Image()
    photo.src = url
    await photo.decode()

    // Bound the resolution for phone memory and PDF size, preserving the photo's aspect ratio.
    const scale = Math.min(1, 2200 / Math.max(photo.naturalWidth, photo.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(photo.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(photo.naturalHeight * scale))
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) throw new Error('Canvas unavailable')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(photo, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(image => image ? resolve(image) : reject(new Error('Photo encoding failed')), 'image/jpeg', 0.9)
    })
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function scanPdf(pages: ScannedPage[]): Promise<File> {
  const sizeError = `The scan exceeds the ${MAX_FILE_BYTES / (1024 * 1024)} MB PDF limit. Remove a page or use a smaller PDF.`
  if (pages.reduce((total, page) => total + page.image.size, 0) > MAX_FILE_BYTES) throw new Error(sizeError)

  const { PDFDocument, PageSizes } = await import('pdf-lib')
  const document = await PDFDocument.create()
  for (const { image } of pages) {
    const photo = await document.embedJpg(await image.arrayBuffer())
    const [width, height] = photo.width > photo.height ? [...PageSizes.Letter].reverse() : PageSizes.Letter
    const page = document.addPage([width, height])
    const size = photo.scaleToFit(width, height)
    page.drawImage(photo, { ...size, x: (width - size.width) / 2, y: (height - size.height) / 2 })
  }
  const bytes = await document.save()
  if (bytes.byteLength > MAX_FILE_BYTES) throw new Error(sizeError)
  return new File([new Uint8Array(bytes)], 'scanned-signed-agreement.pdf', { type: PDF })
}

function PagePreview({ image, position }: { image: Blob; position: number }) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    const preview = URL.createObjectURL(image)
    setUrl(preview)
    return () => URL.revokeObjectURL(preview)
  }, [image])
  return <img src={url || undefined} alt={`Preview of page ${position}`} />
}

export function ExecutionForm({ agreement, sent, signers, corrected, attachments, mainFilename, locket, onScanRecorded }: {
  agreement: Row; sent: Row; signers: PacketRecipient[]; corrected: boolean; attachments: PacketDocument[]; mainFilename: string; locket: Locket; onScanRecorded: (executionId: string) => void
}) {
  const { busy, run, setError } = locket
  const [scan, setScan] = useState(false)
  const [pages, setPages] = useState<ScannedPage[]>([])
  const [working, setWorking] = useState(false)
  const [photoError, setPhotoError] = useState('')
  const camera = useRef<HTMLInputElement>(null)
  const retake = useRef<string | null>(null)
  // Keep the exact PDF for retries, so the existing command can reuse its identity.
  const prepared = useRef<File | null>(null)
  const locked = busy || working

  function changePages(next: ScannedPage[]) {
    prepared.current = null
    setPhotoError('')
    setPages(next)
  }

  function openCamera(id: string | null) {
    retake.current = id
    camera.current?.click()
  }

  async function capture(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0]
    event.currentTarget.value = ''
    if (!file || locked) return
    const id = retake.current
    setWorking(true)
    setPhotoError('')
    try {
      const image = await readPhoto(file)
      changePages(id ? pages.map(page => page.id === id ? { id, image } : page) : [...pages, { id: crypto.randomUUID(), image }])
    } catch {
      setPhotoError('This photo could not be opened. Retake the page or choose a JPEG or PNG image.')
    } finally {
      setWorking(false)
    }
  }

  function movePage(index: number, step: -1 | 1) {
    const next = [...pages]
    const target = index + step
    next[index] = pages[target]
    next[target] = pages[index]
    changePages(next)
  }

  async function submit(data: FormData) {
    if (locked) return
    if (scan && !pages.length) return setPhotoError('Capture at least one page of the signed agreement.')
    setWorking(true)
    setError('')
    try {
      const signed = scan ? (prepared.current ??= await scanPdf(pages)) : data.get('signed') as File | null
      if (!signed?.size) return setError('Choose the signed PDF returned by the signing service.')
      const certificate = data.get('certificate') as File | null
      const names = value(data, 'signers').split('\n').map(s => s.trim()).filter(Boolean).map(s => {
        const match = s.match(/^(.*?)\s*<([^>]+)>$/)
        return match ? { name: match[1], email: match[2] } : { name: s, email: s }
      })
      const returnedDocuments = []
      for (const doc of attachments) {
        const returned = data.get(doc.id) as File | null
        if (returned?.size) returnedDocuments.push({ documentId: doc.id, file: await fileToPayload(returned) })
      }
      const recorded = await run('execution.record', {
        agreementId: agreement.id, version: agreement.version, envelopeId: value(data, 'envelopeId'),
        executedOn: value(data, 'executedOn'), signers: names, documentConfirmed: data.get('documentConfirmed') === 'on',
        signed: await fileToPayload(signed), ...(attachments.length ? { returnedDocuments } : {}), certificate: certificate?.size ? await fileToPayload(certificate) : undefined,
      })
      if (recorded && scan) {
        changePages([])
        onScanRecorded(recorded.executionId)
      }
    } catch (cause) {
      setError((cause as Error).message)
    } finally {
      setWorking(false)
    }
  }

  return <Form busy={locked} submit="Record execution" onSubmit={submit}>
    <fieldset className="lk-fieldset lk-execution-source" disabled={locked}>
      <legend>Signed agreement</legend>
      <div className="lk-segmented">
        <label><input type="radio" name="signedSource" checked={!scan} onChange={() => setScan(false)} /> Upload PDF</label>
        <label><input type="radio" name="signedSource" checked={scan} onChange={() => setScan(true)} /> Scan paper copy</label>
      </div>
      <div hidden={scan}>
        <Field label={attachments.length ? `Signed PDF for ${mainFilename}` : 'Signed PDF'}><input type="file" name="signed" accept=".pdf" required={!scan} disabled={scan} /></Field>
      </div>
      {scan && <>
        <p className="lk-muted">Photograph one page at a time. Check the previews and page order before recording execution.</p>
        <input ref={camera} type="file" accept="image/*" capture="environment" hidden onChange={capture} />
        <div className="lk-actions"><button type="button" onClick={() => openCamera(null)}>Capture page</button></div>
        {photoError && <p role="alert">{photoError}</p>}
        {pages.length > 0 && <ol className="lk-scan-pages" aria-label="Scanned pages">
          {pages.map((page, index) => <li className="lk-card" key={page.id}>
            <PagePreview image={page.image} position={index + 1} />
            <div className="lk-actions">
              <button type="button" aria-label={`Move earlier, page ${index + 1}`} disabled={index === 0} onClick={() => movePage(index, -1)}>Move earlier</button>
              <button type="button" aria-label={`Move later, page ${index + 1}`} disabled={index === pages.length - 1} onClick={() => movePage(index, 1)}>Move later</button>
              <button type="button" aria-label={`Retake page ${index + 1}`} onClick={() => openCamera(page.id)}>Retake</button>
              <button type="button" aria-label={`Remove page ${index + 1}`} onClick={() => changePages(pages.filter(item => item.id !== page.id))}>Remove</button>
            </div>
          </li>)}
        </ol>}
      </>}
    </fieldset>
    {attachments.length > 0 && <p className="lk-muted">Upload each returned attachment separately. A missing attachment sends the packet for review.</p>}
    {attachments.map(doc => <Field key={doc.id} label={`Signed PDF for ${doc.filename}`}><input type="file" name={doc.id} accept=".pdf" /></Field>)}
    <Field label="Certificate of completion (as issued by the provider)"><input type="file" name="certificate" accept=".pdf" /></Field>
    <Field label="Envelope ID"><input name="envelopeId" defaultValue={sent.envelope_id} required /></Field>
    <Field label="Signed by (Name <email>, one per line)"><textarea name="signers" rows={3} defaultValue={signers.map(s => `${s.name} <${s.email}>`).join('\n')} /></Field>
    {corrected && <p className="lk-muted">Check the prefilled names and emails against the signer details returned by the signing service. Enter the actual signers if they differ.</p>}
    <Field label="Executed on"><input type="date" name="executedOn" required /></Field>
    <label className="lk-check"><input type="checkbox" name="documentConfirmed" /> {attachments.length ? 'I checked that each uploaded PDF is assigned to its packaged document.' : 'I checked that this signed file is the packaged document.'}</label>
  </Form>
}
