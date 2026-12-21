/**
 * Safe CSV serializer with formula-injection neutralization and descriptive filenames
 * for Decentraland Item Holders & Buyers Lookup (LIV-330).
 */

import type { DclHistoryEventDto, DclHolderRowDto } from '@virvixr/shared'

export const MAX_CSV_EXPORT_ROWS = 50_000

const FORMULA_TRIGGER_RE = /^[\s]*[=+\-@\t\r]/

/**
 * RFC 4180 CSV cell encoding with spreadsheet formula-injection defense:
 * Any cell beginning with `=`, `+`, `-`, `@`, `\t`, or `\r` (including after leading whitespace)
 * is prefixed with a single quote (`'`) so Excel / Google Sheets / LibreOffice never execute it.
 */
export function encodeCsvCell(raw: string | number | boolean | null | undefined): string {
  if (raw === null || raw === undefined) return ''
  let s = String(raw).replace(/\u0000/g, '')
  if (typeof raw === 'string' && FORMULA_TRIGGER_RE.test(s)) {
    s = `'${s}`
  }
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`
  }
  return s
}

function csvLine(cells: ReadonlyArray<string | number | boolean | null | undefined>): string {
  return cells.map(encodeCsvCell).join(',')
}

export function serializeHoldersCsv(rows: ReadonlyArray<DclHolderRowDto>): { csv: string; rowCount: number } {
  const slice = rows.slice(0, MAX_CSV_EXPORT_ROWS)
  const lines: string[] = [
    csvLine([
      'wallet',
      'dcl_name',
      'has_claimed_name',
      'virvi_proof_handle',
      'quantity',
      'issued_ids',
      'first_acquired_utc',
    ]),
  ]
  for (const r of slice) {
    lines.push(
      csvLine([
        r.wallet,
        r.dclName ?? '',
        r.hasClaimedName,
        r.proofHandle ?? '',
        r.quantity,
        r.issuedIds.join(';'),
        r.firstAcquiredAt ?? '',
      ]),
    )
  }
  return {
    csv: `\uFEFF${lines.join('\r\n')}\r\n`,
    rowCount: slice.length,
  }
}

export function serializeHistoryCsv(rows: ReadonlyArray<DclHistoryEventDto>): { csv: string; rowCount: number } {
  const slice = rows.slice(0, MAX_CSV_EXPORT_ROWS)
  const lines: string[] = [
    csvLine([
      'rank',
      'wallet',
      'dcl_name',
      'has_claimed_name',
      'virvi_proof_handle',
      'event_type',
      'price_mana',
      'occurred_at_utc',
      'issued_id',
      'token_id',
      'still_holding_token',
      'still_holding_any',
      'tx_hash',
    ]),
  ]
  for (const r of slice) {
    lines.push(
      csvLine([
        r.rank,
        r.buyer,
        r.dclName ?? '',
        r.hasClaimedName,
        r.proofHandle ?? '',
        r.eventType,
        r.priceMana ?? '',
        r.occurredAt,
        r.issuedId,
        r.tokenId,
        r.stillHoldingToken,
        r.stillHoldingAny,
        r.txHash ?? '',
      ]),
    )
  }
  return {
    csv: `\uFEFF${lines.join('\r\n')}\r\n`,
    rowCount: slice.length,
  }
}

export function buildExportFilename(opts: {
  itemName: string | null
  contractAddress: string
  itemId: string
  view: 'holders' | 'history'
  firstN?: number | null
  now?: Date
}): string {
  const fallbackBase =
    opts.itemId === 'all'
      ? `${opts.contractAddress.slice(0, 10)}-collection`
      : `${opts.contractAddress.slice(0, 10)}-item-${opts.itemId}`
  const rawSlug = (opts.itemName || fallbackBase)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  const slug = rawSlug || (opts.itemId === 'all' ? 'nft-collection' : `dcl-item-${opts.itemId}`)
  const dateStr = (opts.now ?? new Date()).toISOString().slice(0, 10)
  const suffix =
    opts.view === 'holders'
      ? 'holders'
      : opts.firstN && opts.firstN > 0
        ? `first-${opts.firstN}-buyers`
        : 'history'
  return `${slug}-${suffix}-${dateStr}.csv`
}
