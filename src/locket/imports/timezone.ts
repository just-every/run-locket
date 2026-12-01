import type { EntityRow } from '../entities'
import { installationSettings } from '../installation'
import { sql } from '../model'

export async function importTimezone(db: D1Database, entity: EntityRow | null) {
  if (entity) return {
    timezone: entity.timezone,
    checks: [sql('(SELECT version FROM lk_entities WHERE id=?)=?', entity.id, entity.version)],
  }
  const settings = await installationSettings(db)
  return {
    timezone: settings.timezone,
    checks: [
      sql('NOT EXISTS(SELECT 1 FROM lk_entities)'),
      sql("COALESCE((SELECT version FROM lk_installation_settings WHERE id='installation'),0)=?", settings.version),
    ],
  }
}
