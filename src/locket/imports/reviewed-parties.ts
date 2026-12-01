import type { TargetEffect } from '../../modules/import-kit/src/d1/index'
import type { Ctx } from '../commands'
import { fail, json, sql, unconfirmedEmailPartyId } from '../model'

interface Party {
  id: string
  name: string
  version: number
  merged_into: string | null
}

export async function importParties(c: Ctx) {
  const rows = (await c.db.prepare('SELECT id,name,version,merged_into FROM lk_parties').all<Party>()).results
  // Match the unique index on lower(name). SQLite folds ASCII letters only.
  const nameKey = (name: string) => name.replace(/[A-Z]/g, letter => letter.toLowerCase())
  const byName = new Map(rows.map(row => [nameKey(row.name), row]))
  const byId = new Map(rows.map(row => [row.id, row]))
  const reused = new Map<string, Party>()
  const planned = new Map<string, { id: string; name: string }>()

  function resolve(name: string, effects: TargetEffect[]) {
    const key = nameKey(name)
    let party = byName.get(key)
    if (party) {
      const visited = new Set<string>()
      for (;;) {
        if (visited.has(party.id) || party.id === unconfirmedEmailPartyId) {
          fail('IMPORT_PARTY', 'Choose a confirmed counterparty with a resolved merge history.', 409)
        }
        visited.add(party.id)
        reused.set(party.id, party)
        if (!party.merged_into) return party.id
        party = byId.get(party.merged_into)
        if (!party) fail('IMPORT_PARTY', 'The retained counterparty is unavailable. Review the merge before importing.', 409)
      }
    }
    const prior = planned.get(key)
    if (prior) return prior.id
    const id = crypto.randomUUID()
    planned.set(key, { id, name })
    effects.push({ targetKind: 'party', targetId: id, value: {
      id, name, kind: 'other', tax_id: null, tax_id_kind: null, email: null,
      created_by: c.actor.id, created_at: c.now, version: 1,
    } })
    return id
  }

  // On resume, a planned party may already exist at its reviewed identity.
  function checks() {
    return [
      sql(`NOT EXISTS(SELECT 1 FROM json_each(?) expected LEFT JOIN lk_parties p ON p.id=json_extract(expected.value,'$.id')
        WHERE p.version IS NOT json_extract(expected.value,'$.version') OR p.merged_into IS NOT json_extract(expected.value,'$.merged_into'))`, json([...reused.values()])),
      sql(`NOT EXISTS(SELECT 1 FROM json_each(?) expected JOIN lk_parties p ON lower(p.name)=lower(json_extract(expected.value,'$.name'))
        WHERE p.id<>json_extract(expected.value,'$.id') OR p.version<>1 OR p.merged_into IS NOT NULL)`, json([...planned.values()])),
    ]
  }
  return { resolve, checks }
}
