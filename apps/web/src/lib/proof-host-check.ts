import type { ProofSecurityLevel } from '@virvixr/proof-verify'

export interface HostVerificationSummary {
  handle: string
  urn: string
  displayName: string
  overallStatus: string
  securityLevel: ProofSecurityLevel | null | undefined
  verifiedAt: string
}

/**
 * Strips leading `@` or a full Virvi Proof profile URL so organizers can paste either
 * `@alice`, `alice`, `urn:virvi:identity:...`, or `https://virvi.io/proof/alice/`.
 */
export function normalizeProofTargetInput(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('@')) return trimmed.slice(1).trim()
  try {
    if (/^https?:\/\//i.test(trimmed)) {
      const u = new URL(trimmed)
      const match = /^\/proof\/([^/?#]+)/i.exec(u.pathname)
      if (match?.[1]) return decodeURIComponent(match[1]).replace(/^@/, '').trim()
    }
  } catch {
    // Fall through to trimmed input
  }
  return trimmed
}

/** Human-readable security tier label for live console / roles audit logs. */
export function securityLevelShortLabel(level: ProofSecurityLevel | null | undefined): string {
  if (level === 'hybrid_pq') return 'Hybrid Post-Quantum v2'
  if (level === 'pq_only') return 'Post-Quantum v2'
  if (level === 'classical') return 'Classical WebAuthn v1'
  return 'Virvi Proof'
}

/** Concise one-line audit entry for Event Live Console / Space Roles verification notices. */
export function formatHostVerificationLine(summary: HostVerificationSummary): string {
  const tier = securityLevelShortLabel(summary.securityLevel)
  const label = summary.displayName ? `${summary.displayName} (@${summary.handle})` : `@${summary.handle}`
  return `Verified ${label} via ${tier} (${summary.urn})`
}
