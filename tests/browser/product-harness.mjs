// Test-only static host for the actual product component, compiled afresh from
// source. API/auth requests go to the real Worker+D1 installation; only the mail
// provider network edge is faked by that installation. No application API is
// intercepted or replaced. This host does not exercise Start's document shell.
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'
import { basename, extname, resolve } from 'node:path'
import { installation } from '../api/harness.mjs'

// The product uses Vite URL imports for its same-origin worker and model assets.
const urlAssets = {
  name: 'vite-url-assets',
  setup(build) {
    build.onResolve({ filter: /\?url$/ }, args => ({
      path: resolve('node_modules', args.path.slice(0, -4)), namespace: 'vite-url-asset',
    }))
    build.onLoad({ filter: /.*/, namespace: 'vite-url-asset' }, async args => ({
      contents: await readFile(args.path), loader: 'file',
    }))
  },
}

let product
async function assets() {
  product ??= build({ stdin: { contents: "import React from 'react'; import {createRoot} from 'react-dom/client'; import {LocketApp} from './src/ui/app'; createRoot(document.getElementById('root')).render(React.createElement(LocketApp));", resolveDir: process.cwd(), loader: 'tsx' }, bundle: true, write: false, format: 'esm', platform: 'browser', target: 'es2022', outdir: '/test-app', entryNames: 'product', assetNames: '[name]', publicPath: '/test-assets', plugins: [urlAssets], define: { 'import.meta.env.SSR': 'false', 'process.env.NODE_ENV': '"production"' }, loader: { '.svg': 'dataurl' }, logLevel: 'silent' })
  return product
}

export async function clickCommand(page, button, type) {
  const [response] = await Promise.all([
    page.waitForResponse(response =>
      new URL(response.url()).pathname === '/api/locket/commands' &&
      response.request().method() === 'POST' &&
      response.request().postDataJSON()?.type === type),
    button.click(),
  ])
  const receipt = await response.json()
  assert.equal(receipt.ok, true, `${type} returned ${receipt.error?.code ?? response.status()}`)
  await page.locator('main[aria-busy="false"]').waitFor()
  return receipt.result
}

export async function productPage(page, { width = 1440, bindings = {}, outboundResponse } = {}) {
  const built = await assets()
  const script = built.outputFiles.find(f => basename(f.path) === 'product.js').text
  const css = built.outputFiles.find(f => basename(f.path) === 'product.css')?.text ?? ''
  const workerAssets = new Map(built.outputFiles.map(file => ['/test-assets/' + basename(file.path), file.contents]))
  const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' }
  // Requests from inside a dedicated worker do not go through the page router.
  const workerAsset = request => {
    const path = new URL(request.url).pathname
    const bytes = workerAssets.get(path)
    return bytes ? new Response(bytes, { headers: { 'content-type': mime[extname(path)] ?? 'application/octet-stream' } })
      : new Response('Not found', { status: 404 })
  }
  const h = await installation({ bindings, outboundResponse, serviceBindings: { TEST_BROWSER_ASSETS: workerAsset } })
  try {
    await page.setViewportSize({ width, height: 1000 })
    await page.context().addCookies(h.owner.cookie.split('; ').map(pair => {
      const separator = pair.indexOf('=')
      return { name: pair.slice(0, separator), value: pair.slice(separator + 1), url: h.origin, secure: true, httpOnly: true, sameSite: 'Lax' }
    }))
    const publicRoot = resolve('public')
    const matcher = url => url.origin === h.origin && (['/app', '/test-app.js', '/test-app.css', '/rer-theme.css'].includes(url.pathname) || /^\/(fonts|brand)\//.test(url.pathname))
    const host = async route => {
      const path = new URL(route.request().url()).pathname
      if (path === '/app') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/rer-theme.css"><link rel="stylesheet" href="/fonts/fonts.css"><link rel="stylesheet" href="/test-app.css"></head><body><div id="root"></div><script type="module" src="/test-app.js"></script></body></html>' })
      if (path === '/test-app.js') return route.fulfill({ contentType: 'text/javascript', body: script })
      if (path === '/test-app.css') return route.fulfill({ contentType: 'text/css', body: css })
      const file = resolve(publicRoot, '.' + path)
      if (!file.startsWith(publicRoot + '/')) return route.fulfill({ status: 404 })
      return route.fulfill({ contentType: mime[extname(file)] ?? 'application/octet-stream', body: await readFile(file) })
    }
    await page.route(matcher, host)
    return { h, origin: h.origin, owner: h.owner, command: h.owner.command, state: h.owner.state, async close() { try { if (!page.isClosed()) await page.unroute(matcher, host) } finally { await h.close() } } }
  } catch (error) {
    await h.close()
    throw error
  }
}
