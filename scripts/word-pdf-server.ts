import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { DOCX, isPdf, MAX_FILE_BYTES, PDF } from '../src/locket/artifacts'

const run = promisify(execFile)

async function render(docx: Buffer): Promise<Buffer | null> {
  const work = await mkdtemp(join(tmpdir(), 'locket-word-pdf-'))
  try {
    const input = join(work, 'source.docx')
    await writeFile(input, docx)
    await run('soffice', [
      `-env:UserInstallation=${pathToFileURL(join(work, 'profile')).href}`,
      '--headless', '--convert-to', 'pdf:writer_pdf_Export', '--outdir', work, input,
    ], {
      cwd: work, timeout: 45_000, killSignal: 'SIGKILL', maxBuffer: 64 * 1024,
      env: { PATH: process.env.PATH, HOME: work, TMPDIR: work, LANG: process.env.LANG, SystemRoot: process.env.SystemRoot },
    })
    const output = join(work, 'source.pdf')
    return (await stat(output)).size <= MAX_FILE_BYTES ? await readFile(output) : null
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

/** A private native adapter for the local Worker, which cannot launch processes. */
export async function startWordPdfServer() {
  const key = randomUUID()
  let converting = false
  const server = createServer(async (request, response) => {
    const finish = (status: number) => { response.writeHead(status).end() }
    if (request.method !== 'POST' || request.url !== '/render' || request.headers.authorization !== `Bearer ${key}`) return finish(404)
    if (request.headers['content-type'] !== DOCX) return finish(415)
    if (converting) return finish(429)

    converting = true
    try {
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of request) {
        size += chunk.length
        if (size > MAX_FILE_BYTES) return finish(413)
        chunks.push(chunk)
      }
      const pdf = await render(Buffer.concat(chunks, size))
      if (!pdf) return finish(413)
      if (!isPdf({ bytes: pdf })) return finish(422)
      response.writeHead(200, { 'content-type': PDF, 'content-length': pdf.length }).end(pdf)
    } catch (error) {
      const failure = error as NodeJS.ErrnoException
      finish(failure.code === 'ENOENT' && failure.path === 'soffice' ? 503 : 422)
    } finally {
      converting = false
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() })
  })
  server.unref()
  const address = server.address() as import('node:net').AddressInfo
  return {
    plugin: {
      name: 'locket-local-word-pdf',
      configureServer(vite: import('vite').ViteDevServer) {
        vite.httpServer?.once('close', () => server.close())
      },
    },
    vars: { LOCKET_WORD_PDF_ORIGIN: `http://127.0.0.1:${address.port}`, LOCKET_WORD_PDF_KEY: key },
  }
}
