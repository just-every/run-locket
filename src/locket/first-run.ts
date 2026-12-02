import { withFirstRun, type FirstRunContent } from '@runeditrun/rer/modules/first-run'
import type { Bindings } from '../auth.server'
import declaration from '../first-run.json'
import { may } from './access'
import { usZones } from './business-days'

export const companyContent = (declaration as typeof declaration & { content?: FirstRunContent }).content

type Worker = ExportedHandler<Bindings> & Required<Pick<ExportedHandler<Bindings>, 'fetch'>>
const installer = 'installer'
const serviceField = 'company-first-run-offering'

async function applyCompany(env: Bindings, company: FirstRunContent, ownerId: string) {
  const { DB: db } = env
  const now = Date.now()
  const statements: D1PreparedStatement[] = []
  function record(write: D1PreparedStatement, summary: string) {
    statements.push(write, db.prepare(`INSERT INTO lk_audit
      (id, at, actor_id, actor_name, actor_role, action, summary)
      SELECT ?, ?, ?, 'Locket installer', 'system', 'installation.first_run', ?
      WHERE changes() = 1`).bind(crypto.randomUUID(), now, installer, summary))
  }

  // Setup answers authorize opening this installation after the native owner claim.
  record(db.prepare(`INSERT INTO oa_first_run (singleton, completed_by, completed_at)
    SELECT 1, id, ? FROM oa_operators WHERE id=? AND role='owner' AND status='active'
    ON CONFLICT(singleton) DO NOTHING`).bind(now, ownerId), 'Opened the workspace after the native owner claim.')

  const zone = usZones.find(zone => zone === company.timeZone)
  if (zone) {
    record(db.prepare(`INSERT INTO lk_installation_settings
      (id, timezone, roll_notice_deadlines, updated_by, updated_at, version)
      VALUES ('installation', ?, 0, ?, ?, 1) ON CONFLICT(id) DO NOTHING`).bind(zone, installer, now),
    `Set the default time zone for new agreements to ${zone} from setup answers.`)
  }

  const offers: unknown[] = Array.isArray(company.offers) ? company.offers : []
  const names = [...new Set(offers.flatMap(offer => {
    const name = (offer as { name?: unknown } | null)?.name
    return typeof name === 'string' && name.trim() ? [name.trim()] : []
  }))]
  if (names.length) {
    // A customer metadata definition already in use belongs to the owner.
    record(db.prepare(`INSERT INTO lk_custom_fields
      (id, name, kind, agreement_types, help_text, required_stages, edit_roles, options, version, created_by, created_at, updated_at)
      SELECT ?, 'Service or product', 'pick_list', '["customer"]',
        'Choose the offering covered by this agreement.', '[]', ?, ?, 1, ?, ?, ?
      WHERE NOT EXISTS (
        SELECT 1 FROM lk_custom_fields f, json_each(f.agreement_types) t WHERE t.value='customer'
      )
      ON CONFLICT(id) DO NOTHING`).bind(serviceField, JSON.stringify(may.intake), JSON.stringify(names), installer, now, now),
    'Added an optional Service or product field to customer requests from setup answers.')
  }
  await db.batch(statements)
}

export function withCompany(worker: Worker, content = companyContent): Worker {
  if (!content) return worker
  const prepared = new WeakMap<D1Database, Worker>()
  return {
    ...worker,
    async fetch(request, env, execution) {
      if (env.RER_DEMO === '1' || env.TSS_PRERENDERING === 'true') return worker.fetch(request, env, execution)
      let next = prepared.get(env.DB)
      if (!next) {
        // The setup server is initially used to claim the owner. Do not let that
        // start consume the shared first-run marker before the claim exists.
        const owner = await env.DB.prepare(`SELECT o.id FROM oa_bootstrap b JOIN oa_operators o ON o.id=b.claim_id
          WHERE b.singleton=1 AND o.role='owner' AND o.status='active'`).first<{ id: string }>()
        if (!owner) return worker.fetch(request, env, execution)
        next = prepared.get(env.DB) ?? withFirstRun<Bindings, Worker>(worker, {
          content, apply: (env, answers) => applyCompany(env, answers, owner.id),
        })
        prepared.set(env.DB, next)
      }
      return next.fetch(request, env, execution)
    },
  }
}
