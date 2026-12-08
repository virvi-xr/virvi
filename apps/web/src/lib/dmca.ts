/**
 * IP & DMCA takedown types and pure form validation/helpers (LIV-35).
 */

export interface DmcaPolicyInfo {
  agentName: string
  organization: string
  email: string
  phone: string | null
  address: string
  registrationNumber: string | null
  strikeThreshold: number
  counterRestoreDays: number
}

export interface MyDmcaNotice {
  id: string
  caseNumber: string
  status: 'open' | 'upheld' | 'dismissed' | 'counter_noticed' | 'restored' | string
  strikeActive: boolean
  targetType: string | null
  targetId: string | null
  infringingUrls: string[]
  reviewedAt: string | null
  restoreEligibleAt: string | null
  counterNotice: { id: string; status: string; createdAt: string; forwardedAt: string | null } | null
}

export interface AdminDmcaNotice {
  id: string
  caseNumber: string
  status: string
  claimantName: string
  claimantOrganization: string | null
  claimantEmail: string
  claimantPhone: string | null
  claimantAddress: string
  workDescription: string
  workUrl: string | null
  infringingUrls: string[]
  signature: string
  targetType: string | null
  targetId: string | null
  targetUser: {
    id: string
    displayName: string | null
    email: string | null
    suspended: boolean
    activeStrikes: number
  } | null
  strikeActive: boolean
  adminNotes: string | null
  reviewedAt: string | null
  restoreEligibleAt: string | null
  createdAt: string
}

export interface AdminDmcaCounterNotice {
  id: string
  noticeId: string
  caseNumber: string | null
  status: string
  respondentName: string
  respondentEmail: string
  respondentPhone: string | null
  respondentAddress: string
  removedMaterialDescription: string
  goodFaithStatement: string
  signature: string
  adminNotes: string | null
  forwardedAt: string | null
  resolvedAt: string | null
  createdAt: string
}

export interface AdminDmcaQueue {
  policy: DmcaPolicyInfo
  notices: AdminDmcaNotice[]
  counterNotices: AdminDmcaCounterNotice[]
}

export const DEFAULT_DMCA_POLICY: DmcaPolicyInfo = {
  agentName: 'Designated Copyright Agent',
  organization: 'Livication LLC',
  email: 'dmca@virvi.io',
  phone: null,
  address: '255 East Drive, Suite L, Melbourne, FL 32904, USA',
  registrationNumber: null,
  strikeThreshold: 3,
  counterRestoreDays: 14,
}

/** Splits a newline-separated list of allegedly infringing URLs into trimmed non-empty strings. */
export function parseInfringingUrls(raw: string): string[] {
  return [...new Set(raw.split(/\r?\n/).map((s) => s.trim()).filter(Boolean))]
}

/** Human-readable status label for a DMCA notice or counter-notice. */
export function dmcaStatusLabel(status: string): string {
  switch (status) {
    case 'open': return 'Open review'
    case 'upheld': return 'Upheld (removed)'
    case 'dismissed': return 'Dismissed'
    case 'counter_noticed': return 'Counter-notice filed'
    case 'restored': return 'Restored (strike cleared)'
    case 'pending': return 'Pending review'
    case 'forwarded': return 'Forwarded to claimant'
    case 'rejected': return 'Rejected'
    default: return status
  }
}

/** Plain-English summary of an account's active DMCA strike count against the repeat-infringer policy. */
export function strikeSummary(activeStrikes: number, threshold = 3): string {
  if (activeStrikes <= 0) return 'No active copyright strikes on your account.'
  if (activeStrikes >= threshold) return `${activeStrikes} of ${threshold} active strikes — repeat-infringer suspension threshold reached.`
  return `${activeStrikes} of ${threshold} active copyright ${activeStrikes === 1 ? 'strike' : 'strikes'} on your account.`
}
