'use client'

import { Suspense } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { PageHeader, Skeleton } from '@/components/ui'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'
import ProofManageWorkspace from '@/components/proof/ProofManageWorkspace'
import PersonalReputationWorkspace from '@/components/trust/PersonalReputationWorkspace'

type IdentityTab = 'proof' | 'reputation'

const TABS: Array<{ key: IdentityTab; label: string }> = [
  { key: 'proof', label: 'Virvi Proof' },
  { key: 'reputation', label: 'Reputation' },
]

function IdentityHub() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const tab: IdentityTab = searchParams.get('tab') === 'reputation' ? 'reputation' : 'proof'

  const switchTab = (next: IdentityTab) => {
    router.replace(next === 'reputation' ? '/identity?tab=reputation' : '/identity')
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        crumbs={['Workspace', 'Identity']}
        title="Identity"
        subtitle="Manage your free Virvi Proof cryptographic identities, signing keys, external proofs, and cross-world Dharma & Karma reputation."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/proof/verify/"
              className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 hover:text-white"
            >
              Verify a Proof
            </Link>
            <Link
              href={tab === 'reputation' ? '/trust/reputation/' : '/proof/'}
              className="rounded-lg border border-gray-800 bg-gray-900 px-3 py-1.5 text-xs font-medium text-gray-300 hover:border-gray-700 hover:text-white"
            >
              {tab === 'reputation' ? 'Public Leaderboard' : 'Public Directory'}
            </Link>
          </div>
        }
      />

      <div
        className="inline-flex rounded-md border border-gray-800 p-0.5 text-sm"
        role="tablist"
        aria-label="Identity sections"
        onKeyDown={rovingKeys}
      >
        {TABS.map((t, i) => (
          <button
            key={t.key}
            id={`identity-tab-${t.key}`}
            type="button"
            role="tab"
            aria-selected={tab === t.key}
            tabIndex={rovingTabIndex(tab === t.key, i, true)}
            onClick={() => switchTab(t.key)}
            className={`rounded px-3.5 py-1.5 transition-colors ${
              tab === t.key ? 'bg-white/[0.08] text-white' : 'text-gray-400 hover:text-white'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'proof' ? (
        <ProofManageWorkspace embedded />
      ) : (
        <PersonalReputationWorkspace onOpenProofTab={() => switchTab('proof')} />
      )}
    </div>
  )
}

export default function IdentityPage() {
  return (
    <Suspense fallback={<Skeleton />}>
      <IdentityHub />
    </Suspense>
  )
}
