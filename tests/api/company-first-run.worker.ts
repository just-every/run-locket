import type { Bindings } from '../../src/auth.server'
import { companyLanding } from '../../src/locket/company-landing'
import { withCompany } from '../../src/locket/first-run'
import worker from './worker'

const company = {
  about: 'Harborlight <Facilities> maintains commercial buildings.',
  email: 'agreements+requests@harborlight.example',
  timeZone: 'America/Los_Angeles',
  offers: [{ name: 'Preventive maintenance', description: 'Private offer notes' }, { name: 'Emergency callouts' }],
}
const revised = { ...company, timeZone: 'America/Denver', offers: [{ name: 'Roof inspections' }] }

function companyWorker(content: typeof company | typeof revised) {
  return withCompany({
    async fetch(request: Request, env: Bindings) {
      return await companyLanding(request, env, content) ?? await worker.fetch(request, env)
    },
  }, content)
}

const first = companyWorker(company)
const second = companyWorker(revised)

export default {
  fetch(request, env, execution) {
    const app = request.headers.get('x-test-company') === 'revised' ? second : first
    return app.fetch(request, env, execution)
  },
} satisfies ExportedHandler<Bindings>
