import { fail } from '../model'

export function sharedString(strings: string[], index: string, code: string) {
  if (!/^\d+$/.test(index) || Number(index) >= strings.length) {
    fail(code, 'A workbook cell references a missing shared string. Export the sheet again.')
  }
  return strings[Number(index)]
}

export function worksheetTable(rows: string[][], code: string) {
  const header = Array.from(rows.shift() ?? [], name => name?.trim() ?? '')
  if (!header.length || header.some(name => !name) || new Set(header).size !== header.length) {
    fail(code, 'Use distinct, nonempty column headings.')
  }
  const records = rows.map((row, index) => {
    if (row.slice(header.length).some(value => value.trim())) {
      fail(code, `Worksheet data row ${index + 1} contains a value beyond the last heading. Name the column before importing.`)
    }
    return Object.fromEntries(header.map((name, i) => [name, row[i] ?? '']))
  })
  return { header, rows: records }
}
