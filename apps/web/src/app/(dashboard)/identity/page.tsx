'use client'

import { Suspense } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { PageHeader, Skeleton } from '@/components/ui'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'
import ProofManageWorkspace from '@/components/proof/ProofManageWorkspace'
import PersonalReputationWorkspace from '@/components/trust/PersonalReputationWorkspace'

type IdentityTab = 'proof' | 'reputation'

const TABS: Array<{ key: IdentityTab; labelKey: MessageKey }> = [
  { key: 'proof', labelKey: 'identity.tabProof' },
  { key: 'reputation', labelKey: 'identity.tabReputation' },
]

function IdentityHub() {
  const { t } = useI18n()
  const router = useRouter()
  const searchParams = useSearchParams()
  const tab: IdentityTab = searchParams.get('tab') === 'reputation' ? 'reputation' : 'proof'

  const switchTab = (next: IdentityTab) => {
    router.replace(next === 'reputation' ? '/identity?tab=reputation' : '/identity')
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader
        crumbs={[t('identity.crumbWorkspace'), t('identity.crumbIdentity')]}
        title={t('identity.title')}
        subtitle={t('identity.subtitle')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/proof/verify/"
              className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 hover:text-white"
            >
              {t('identity.verifyProof')}
            </Link>
            <Link
              href={tab === 'reputation' ? '/trust/reputation/' : '/proof/'}
              className="rounded-lg border border-gray-800 bg-gray-900 px-3 py-1.5 text-xs font-medium text-gray-300 hover:border-gray-700 hover:text-white"
            >
              {tab === 'reputation' ? t('identity.publicLeaderboard') : t('identity.publicDirectory')}
            </Link>
          </div>
        }
      />

      <div
        className="inline-flex rounded-md border border-gray-800 p-0.5 text-sm"
        role="tablist"
        aria-label={t('identity.sectionsAria')}
        onKeyDown={rovingKeys}
      >
        {TABS.map((item, i) => (
          <button
            key={item.key}
            id={`identity-tab-${item.key}`}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            tabIndex={rovingTabIndex(tab === item.key, i, true)}
            onClick={() => switchTab(item.key)}
            className={`rounded px-3.5 py-1.5 transition-colors ${
              tab === item.key ? 'bg-white/[0.08] text-white' : 'text-gray-400 hover:text-white'
            }`}
          >
            {t(item.labelKey)}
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
