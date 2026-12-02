import { authConfig, authResponse, type Bindings } from '../../src/auth.server'
import { publicDevEntry } from '../../src/dev-entry.mjs'
import { locketResponse } from '../../src/locket/api'
import { companyLanding } from '../../src/locket/company-landing'
import { withCompany } from '../../src/locket/first-run'
import { withDevIdentity } from '../../src/modules/operator-auth/dev/index.mjs'

const company = {
  about: 'Harborlight <Facilities> maintains commercial buildings.',
  email: 'agreements+requests@harborlight.example',
  timeZone: 'America/Los_Angeles',
  offers: [{ name: 'Preventive maintenance', description: 'Private offer notes' }, { name: 'Emergency callouts' }],
}
const changed = { ...company, timeZone: 'America/Denver', offers: [{ name: 'Roof inspections' }] }
const worker: Parameters<typeof withCompany>[0] = {
  async fetch(request: Request, env: Bindings) {
    return await authResponse(request, env) ?? await locketResponse(request, env)
      ?? await companyLanding(request, env, company) ?? new Response('Not found', { status: 404 })
  },
}
const first = withCompany(worker, company)
const second = withCompany(worker, changed)

const entry: Parameters<typeof withCompany>[0] = {
  fetch(request, env, execution) {
    const variant = request.headers.get('x-test-company')
    const entry = variant === 'changed' ? second : variant === 'none' ? worker : first
    return entry.fetch(request, env, execution)
  },
}

const local = withDevIdentity<Bindings, typeof entry>(entry, { config: authConfig })
export default {
  async fetch(request, env, execution) {
    return await publicDevEntry(request, env, authConfig) ?? local.fetch(request, env, execution)
  },
} satisfies ExportedHandler<Bindings>
