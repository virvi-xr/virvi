import { API_URL } from './config'

export type WelcomeBackCardStyle = 'vip_pass' | 'note_card'
export type WelcomeBackCardFormat = 'landscape' | 'square'
export type WelcomeBackInviteKind = 'welcome_back' | 'vip_invite'
export type WelcomeBackStatus = 'active' | 'redeemed' | 'revoked' | 'expired'
export type WelcomeBackRsvpStatus = 'in_person' | 'online' | 'declined'

export interface PublicWelcomeBackInvite {
  code: string
  inviteKind?: WelcomeBackInviteKind
  recipientName: string
  recipientOrg: string | null
  personalNote: string | null
  tier: string
  tierLabel: string
  durationMonths: number
  summitVip: boolean
  travelReimbursementUsd: number
  status: WelcomeBackStatus
  redeemedByMe: boolean
  redeemedAt: string | null
  summitRsvpStatus: WelcomeBackRsvpStatus | null
  summitPartySize: number | null
  travelReimbursementRequested: boolean
  hasStripeSubscription?: boolean
}

export interface AdminWelcomeBackInvite {
  id: string
  code: string
  inviteKind?: WelcomeBackInviteKind
  redeemUrl: string
  recipientName: string
  recipientOrg: string | null
  recipientEmail: string | null
  personalNote: string | null
  tier: string
  tierLabel: string
  durationMonths: number
  summitVip: boolean
  travelReimbursementUsd: number
  cardStyle: WelcomeBackCardStyle
  status: WelcomeBackStatus
  redeemedByUserId: string | null
  redeemedByEmail: string | null
  redeemedByName: string | null
  redeemedAt: string | null
  summitRsvpStatus: WelcomeBackRsvpStatus | null
  summitPartySize: number | null
  summitRsvpAt: string | null
  travelReimbursementRequested: boolean
  rsvpContactEmail: string | null
  expiresAt: string | null
  revokedAt: string | null
  createdAt: string
}

export interface AdminWelcomeBackTotals {
  total: number
  active: number
  redeemed: number
  revoked: number
  expired: number
  summitInPerson: number
  summitInPersonPeople: number
  summitOnline: number
  travelRequested: number
  travelCommittedUsd: number
}

export interface AdminWelcomeBackList {
  invites: AdminWelcomeBackInvite[]
  totals: AdminWelcomeBackTotals
}

export interface BulkInviteRow {
  recipientName: string
  recipientOrg?: string
  personalNote?: string
  recipientEmail?: string
  code?: string
}

export const WELCOME_BACK_DETAILS = {
  founderName: 'Steven Williams',
  founderAlias: 'Also Known As Unknower',
  founderRole: 'Founder, Virvi',
  contactEmail: 'steven@livication.com',
  summitDates: 'Wed May 5 – Thu May 6, 2027',
  summitLocation: 'Livication Studios · Melbourne, FL',
  defaultTravelUsd: 500,
  defaultDurationMonths: 24,
} as const

export function formatDurationLabel(months: number): string {
  if (months % 12 === 0) {
    const years = months / 12
    return `${years} ${years === 1 ? 'Year' : 'Years'}`
  }
  return `${months} Months`
}

export function normalizeCodeInput(raw: string): string {
  return raw.trim().toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 48)
}

export function codeFromSearch(search: string): string {
  const raw = new URLSearchParams(search).get('code') ?? ''
  return normalizeCodeInput(raw)
}

export function welcomeBackErrorMessage(code?: string, status?: number | null): string {
  switch (code) {
    case 'not_found':
      return 'We couldn’t find that invite code. Double-check the spelling or reach out to steven@livication.com.'
    case 'already_redeemed':
      return 'This code has already been redeemed by another account. If you think that’s a mistake, email steven@livication.com.'
    case 'revoked':
      return 'This invite code is no longer active. Please reach out to steven@livication.com for a fresh code.'
    case 'expired':
      return 'This invite code has expired. Email steven@livication.com and we’ll issue you a new one.'
    case 'redeem_first':
      return 'Redeem your code first, then submit your VIP Summit RSVP.'
    case 'invalid_party_size':
      return 'Party size must be between 1 and 4.'
    case 'invalid_email':
      return 'Please enter a valid email address.'
    case 'account_required':
      return 'Please create a Virvi account or sign in first to redeem your code.'
    default:
      if (status === 429) return 'Too many requests — please wait a moment and try again.'
      if (status === null) return 'Couldn’t reach Virvi. Please check your connection and try again.'
      return 'Something went wrong. Please try again or email steven@livication.com.'
  }
}

export async function fetchWelcomeBackPreview(
  code: string,
  token?: string | null,
  fetchImpl: typeof fetch = fetch,
): Promise<PublicWelcomeBackInvite> {
  const normalized = normalizeCodeInput(code)
  if (!normalized) throw new Error(welcomeBackErrorMessage('not_found', 404))
  let res: Response
  try {
    res = await fetchImpl(`${API_URL}/api/welcome-back/${encodeURIComponent(normalized)}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    })
  } catch {
    throw new Error(welcomeBackErrorMessage(undefined, null))
  }
  const body = await res.json().catch(() => null)
  if (!res.ok || !body?.invite) {
    throw new Error(welcomeBackErrorMessage(body?.error, res.status))
  }
  return body.invite as PublicWelcomeBackInvite
}

/** Parse one CSV line supporting quoted cells and escaped double-quotes. */
function parseCsvLine(line: string): string[] {
  const cells: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        cur += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',' || ch === '\t' || ch === '|') {
      cells.push(cur.trim())
      cur = ''
    } else {
      cur += ch
    }
  }
  cells.push(cur.trim())
  return cells
}

/**
 * Parse pasted names or CSV lines into bulk invite rows.
 * Supported column order: Name [, Org/Handle [, Personal Note [, Email [, Custom Code]]]]
 * Automatically skips a header row when column 1 is "name" or "recipient".
 */
export function parseBulkWelcomeBackInput(raw: string): BulkInviteRow[] {
  const lines = raw
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)

  const rows: BulkInviteRow[] = []
  for (let i = 0; i < lines.length; i++) {
    const cols = parseCsvLine(lines[i])
    const first = cols[0] ?? ''
    if (!first) continue
    if (i === 0 && /^(name|recipient|recipient[_\s]?name|client)$/i.test(first)) continue

    const row: BulkInviteRow = { recipientName: first }
    if (cols[1]) row.recipientOrg = cols[1]
    if (cols[2]) row.personalNote = cols[2]
    if (cols[3]) row.recipientEmail = cols[3]
    if (cols[4]) row.code = normalizeCodeInput(cols[4])
    rows.push(row)
  }
  return rows
}

function csvCell(value: string | number | boolean | null | undefined): string {
  let s = value === null || value === undefined ? '' : String(value)
  if (/^[=+\-@]/.test(s)) s = `'${s}`
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export function welcomeBackCsv(invites: AdminWelcomeBackInvite[]): string {
  const header = [
    'Recipient',
    'Org',
    'Code',
    'Redeem URL',
    'Status',
    'Plan',
    'Months',
    'Redeemed By',
    'Redeemed At',
    'Summit RSVP',
    'Party Size',
    'Travel Reimbursement Requested',
    'Travel USD',
    'Contact Email',
    'Personal Note',
  ]
  const lines = invites.map((inv) =>
    [
      inv.recipientName,
      inv.recipientOrg,
      inv.code,
      inv.redeemUrl,
      inv.status,
      inv.tierLabel,
      inv.durationMonths,
      inv.redeemedByEmail ?? inv.redeemedByName ?? '',
      inv.redeemedAt ?? '',
      inv.summitRsvpStatus ?? 'pending',
      inv.summitPartySize ?? '',
      inv.travelReimbursementRequested ? 'Yes' : 'No',
      inv.travelReimbursementUsd,
      inv.rsvpContactEmail ?? inv.recipientEmail ?? '',
      inv.personalNote ?? '',
    ]
      .map(csvCell)
      .join(','),
  )
  return [header.join(','), ...lines].join('\r\n') + '\r\n'
}
