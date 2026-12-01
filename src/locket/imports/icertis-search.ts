import { date, json, sql } from '../model'

// ICI search columns are configurable. These labels are used in the vendor's
// search, agreement attributes and reports. The owner can remap tenant labels.
export const icertisSearchColumns = new Map([
  ['agreement name', 'title'],
  ['contract name', 'title'],
  ['contract type name', 'type'],
  ['agreement status', 'status'],
  ['counterparty', 'counterparty'],
  ['contract value', 'value'],
  ['parent agreement code', 'parent'],
  ['sysid', 'id'],
])

export function icertisSearchDate(value: string, format: 'iso' | 'mdy' | 'dmy'): string {
  const local = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value)
  if (!local || format === 'iso') return date({ value }, 'value')
  const [, first, second, year] = local
  const [month, day] = format === 'mdy' ? [first, second] : [second, first]
  return date({ value: `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}` }, 'value')
}

export function icertisSearchAmount(value: string): string {
  return /^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(value) ? value.replaceAll(',', '') : value
}

// The first version retains source identity even when the CSV has no files or
// Locket later adds a new current version. Both Icertis paths share this check.
interface IcertisIdentity {
  sourceId: string
  code?: string | null
}

function identityPairs(records: IcertisIdentity[]) {
  return json(records.map(({ sourceId, code }) => ({ sourceId, code: code || null })))
}

export function freshIcertisIdentities(records: IcertisIdentity[], batchId: string) {
  return sql(`NOT EXISTS(
    SELECT 1 FROM lk_versions v JOIN json_each(?) source
      ON json_extract(v.fields, '$.enterpriseImport.sourceId') IN (json_extract(source.value, '$.sourceId'), json_extract(source.value, '$.code'))
      OR json_extract(v.fields, '$.enterpriseImport.code') IN (json_extract(source.value, '$.sourceId'), json_extract(source.value, '$.code'))
    WHERE v.number=1 AND v.kind='imported' AND json_extract(v.fields, '$.enterpriseImport.kit')='icertis'
      AND json_extract(v.fields, '$.enterpriseImport.batch') IS NOT ?
  )`, identityPairs(records), batchId)
}

// The first committed chunk reserves the identities in the reviewed plan
// until apply finishes. Otherwise another batch can take the remaining rows.
export function availableIcertisIdentities(records: IcertisIdentity[], batchId: string) {
  return sql(`NOT EXISTS(
    SELECT 1 FROM lk_import_batches b JOIN ik_jobs j ON j.id=b.job_id
    JOIN json_each(b.preview, '$.rows') held
    JOIN json_each(?) source
      ON json_extract(held.value, '$.sourceId') IN (json_extract(source.value, '$.sourceId'), json_extract(source.value, '$.code'))
      OR json_extract(held.value, '$.code') IN (json_extract(source.value, '$.sourceId'), json_extract(source.value, '$.code'))
    WHERE b.kit='icertis' AND b.status='previewed' AND b.id<>? AND j.checkpoint>0
      AND json_extract(held.value, '$.outcome')='import'
  )`, identityPairs(records), batchId)
}
