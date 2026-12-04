import { operatorAuth, type Bindings } from '../auth.server'
import { fontHead } from '../base/font-head'
import { rejectedResponse } from '../base/rejected-response'
import { admitted } from '../base/setup-state'
import { themeFrame } from '../base/theme-frame'
import { framedDocument } from '../frame'
import { identity } from '../identity'
import { companyContent } from './first-run'

const escape = (value: string) => value.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`)

export async function companyLanding(request: Request, env: Bindings, company = companyContent) {
  if (!company || env.RER_DEMO === '1' || new URL(request.url).pathname !== '/') return null
  const headers = {
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
    'x-robots-tag': 'noindex',
  }
  if (!admitted(request, env.AUTH_ORIGIN)) {
    return rejectedResponse(request, new Response('Not found', { status: 404, headers }))
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return rejectedResponse(request, new Response(null, { status: 405, headers: { ...headers, allow: 'GET, HEAD' } }))
  }

  const frame = await themeFrame({ href: identity.theme, productName: identity.product, accentColor: identity.accentColor })
  const signedIn = request.headers.has('cookie') && !!await operatorAuth(env).getSession(request)
  const about = typeof company.about === 'string' ? `<p>${escape(company.about)}</p>` : ''
  const email = typeof company.email === 'string' && /^[\w.!+%\-]+@[\w.-]+$/.test(company.email) ? company.email : undefined
  const phone = typeof company.phone === 'string' ? company.phone : ''
  const number = phone.replace(/[^+\d]/g, '')
  const website = typeof company.website === 'string' && /^https?:\/\//i.test(company.website) && URL.canParse(company.website)
    ? company.website : ''
  const contact = [
    email && `<li><a href="mailto:${encodeURIComponent(email).replace('%40', '@')}?subject=Agreement%20request">${escape(email)}</a></li>`,
    /^\+?\d+$/.test(number) && `<li><a href="tel:${number}">${escape(phone)}</a></li>`,
    website && `<li><a href="${escape(website)}">Company website</a></li>`,
  ].filter(Boolean).join('')
  const body = `<!doctype html><html lang="en"${frame.htmlClass}><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>Agreements · ${escape(identity.product)}</title>
    ${fontHead}${frame.head}</head><body><main>${frame.brand}<h1>Agreements</h1>${about}
    <p>Use the secure link in your invitation to review or return an agreement.</p>
    ${contact ? `<h2>Start an agreement request</h2><ul>${contact}</ul>` : ''}
    <p class="secondary-link"><a href="${signedIn ? '/app' : '/signin?returnTo=%2Fapp'}">${signedIn ? 'Open workspace' : 'Staff sign in'}</a></p>
    </main></body></html>`
  return framedDocument(new Response(request.method === 'HEAD' ? null : body, {
    headers: {
      ...headers, 'content-type': 'text/html; charset=utf-8',
      'content-security-policy': `default-src 'none'; ${frame.policy}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    },
  }))
}
