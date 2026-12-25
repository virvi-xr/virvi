import type { ManagedProofIdentity } from './proof'

export type IdentityTabId = 'overview' | 'accounts' | 'devices' | 'recovery' | 'safety'

export interface HardeningMilestone {
  id: 'accounts' | 'recovery_phrase' | 'independent_factor' | 'post_quantum' | 'vault_pro'
  stage: number
  title: string
  whyItMatters: string
  protectsAgainst: string
  completed: boolean
  targetTab: IdentityTabId
  ctaLabel: string
}

export interface IdentityHardeningSummary {
  stage: 1 | 2 | 3 | 4 | 5
  stageLabel: 'Getting Started' | 'Anchored' | 'Backed Up' | 'Multi-Factor' | 'Hardened Vault'
  tierTone: 'amber' | 'blue' | 'indigo' | 'emerald'
  completedCoreCount: number
  totalCoreCount: 4
  progressPct: number
  activeAccountCount: number
  activeDeviceCount: number
  activePqCount: number
  activeRecoveryCount: number
  independentFactorCount: number
  milestones: HardeningMilestone[]
  nextStep: HardeningMilestone | null
}

/**
 * Pure, live hardening posture evaluator for a Virvi Proof identity.
 * Guides users step-by-step from a starter passkey to a quantum-ready, device-loss-proof vault.
 */
export function evaluateIdentityHardening(identity: ManagedProofIdentity): IdentityHardeningSummary {
  const activeAccountCount = (identity.bindings ?? []).filter((b) => b.status === 'active').length
  const activeCreds = (identity.credentials ?? []).filter((c) => c.status === 'active')
  const activeDeviceCount = activeCreds.filter((c) => c.kind !== 'pq_mldsa').length
  const activePqCount = activeCreds.filter((c) => c.kind === 'pq_mldsa').length
  const activeRecoveryCount = (identity.recoveryMethods ?? []).filter((m) => m.status === 'active').length
  const independentFactorCount = identity.factorIndependence?.independentFactorCount ?? Math.min(1, activeDeviceCount)

  const hasAccounts = activeAccountCount >= 1
  const hasRecovery = activeRecoveryCount >= 1
  const hasIndependentFactor = independentFactorCount >= 2
  const hasPostQuantum = activePqCount >= 1

  const milestones: HardeningMilestone[] = [
    {
      id: 'accounts',
      stage: 1,
      title: 'Anchor your public accounts',
      whyItMatters:
        'Linking your wallet, Discord, GitHub, or custom domain lets anyone confirm @' +
        identity.handle +
        ' really belongs to the accounts they already know you by.',
      protectsAgainst: 'Impersonators pretending to own your social accounts or wallets',
      completed: hasAccounts,
      targetTab: 'accounts',
      ctaLabel: 'Link an account →',
    },
    {
      id: 'recovery_phrase',
      stage: 2,
      title: 'Save a 24-word recovery phrase',
      whyItMatters:
        'If your phone or laptop is ever lost, stolen, or broken, your paper recovery phrase restores access via /proof/recover without breaking your identity history.',
      protectsAgainst: 'Permanent lockout if you lose every passkey device',
      completed: hasRecovery,
      targetTab: 'recovery',
      ctaLabel: 'Create 24-word phrase →',
    },
    {
      id: 'independent_factor',
      stage: 3,
      title: 'Add a second independent device or hardware key',
      whyItMatters:
        'Two devices synced to the same iCloud or Google vault share one failure point. Adding a YubiKey, a different ecosystem device, or an offline phrase removes single-point lockout risk.',
      protectsAgainst: 'Cloud account lockouts and single-device theft or failure',
      completed: hasIndependentFactor,
      targetTab: 'devices',
      ctaLabel: 'Add backup device →',
    },
    {
      id: 'post_quantum',
      stage: 4,
      title: 'Enable Post-Quantum (ML-DSA) signing',
      whyItMatters:
        'Adds NIST FIPS 204 quantum-resistant co-signatures so proofs signed today stay verifiable for decades — and unlocks Trusted Guardians and Delegated AI Agents.',
      protectsAgainst: 'Future quantum signature forgery; unlocks social recovery & AI delegation',
      completed: hasPostQuantum,
      targetTab: 'devices',
      ctaLabel: 'Enable Post-Quantum →',
    },
    {
      id: 'vault_pro',
      stage: 5,
      title: 'Optional pro hardening (Guardians, Duress Alarm & AI Agents)',
      whyItMatters:
        'Add M-of-N Trusted Guardians for social recovery, arm a Silent Duress Alarm for physical safety, or delegate scoped AI agents on your behalf.',
      protectsAgainst: 'Loss of both devices and paper backups, coercion, and unverified AI bots',
      completed: hasAccounts && hasRecovery && hasIndependentFactor && hasPostQuantum,
      targetTab: 'safety',
      ctaLabel: 'Explore Safety & AI →',
    },
  ]

  const coreMilestones = milestones.slice(0, 4)
  const completedCoreCount = coreMilestones.filter((m) => m.completed).length
  const nextStep = coreMilestones.find((m) => !m.completed) ?? null

  const stage = (completedCoreCount + 1) as 1 | 2 | 3 | 4 | 5
  const stageLabel: IdentityHardeningSummary['stageLabel'] =
    completedCoreCount === 0
      ? 'Getting Started'
      : completedCoreCount === 1
        ? 'Anchored'
        : completedCoreCount === 2
          ? 'Backed Up'
          : completedCoreCount === 3
            ? 'Multi-Factor'
            : 'Hardened Vault'

  const tierTone: IdentityHardeningSummary['tierTone'] =
    completedCoreCount <= 1
      ? 'amber'
      : completedCoreCount === 2
        ? 'blue'
        : completedCoreCount === 3
          ? 'indigo'
          : 'emerald'

  return {
    stage,
    stageLabel,
    tierTone,
    completedCoreCount,
    totalCoreCount: 4,
    progressPct: Math.round((completedCoreCount / 4) * 100),
    activeAccountCount,
    activeDeviceCount,
    activePqCount,
    activeRecoveryCount,
    independentFactorCount,
    milestones,
    nextStep,
  }
}
