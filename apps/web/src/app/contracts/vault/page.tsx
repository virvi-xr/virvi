'use client'

import { Suspense, useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { shortAddr, type CreatorVaultView, type VaultOnChainState } from '@/lib/contracts'
import { ArrowUpRightIcon, ShieldIcon } from '@/components/icons'
import { BrandMark } from '@/components/BrandMark'

const KIND_LABEL_KEYS: Record<CreatorVaultView['kind'], MessageKey> = {
  vesting: 'contracts.vaultVestingTitle',
  auto_swap: 'contracts.vaultSwapTitle',
  prize_pool: 'contracts.vaultPrizeTitle',
  milestone_escrow: 'contracts.vaultEscrowPublicTitle',
}

function PublicVaultContent() {
  const { t } = useI18n()
  const api = useApi()
  const searchParams = useSearchParams()
  const token = searchParams.get('t') ?? ''

  const [vault, setVault] = useState<CreatorVaultView | null>(null)
  const [chainState, setChainState] = useState<VaultOnChainState | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    if (!token.trim()) {
      setError(t('contracts.pubVaultMissingToken'))
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const res = await api.getPublicCreatorVault(token)
      setVault(res.vault)
      setChainState(res.chainState)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.pubVaultLoadErr'))
    } finally {
      setLoading(false)
    }
  }, [api, token, t])

  useEffect(() => {
    void load()
  }, [load])

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100">
      <header className="border-b border-gray-800/80 bg-gray-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-4xl items-center justify-between px-5 py-4">
          <div className="flex items-center gap-2.5 text-white">
            <BrandMark href="/" />
            <span className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
              {t('contracts.pubVaultHeaderBadge')}
            </span>
          </div>
          <Link
            href="/contracts"
            className="rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs font-semibold text-gray-200 hover:bg-gray-800"
          >
            {t('contracts.pubVaultOpenVirvi')}
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-4xl px-5 py-8 space-y-6">
        {loading ? (
          <div className="rounded-2xl border border-gray-800 bg-gray-900/60 p-10 text-center text-sm text-gray-400">
            {t('contracts.pubVaultVerifying')}
          </div>
        ) : error || !vault ? (
          <div className="rounded-2xl border border-red-900/70 bg-red-950/30 p-8 text-center space-y-2">
            <p className="text-base font-semibold text-red-200">{t('contracts.pubVaultUnavailable')}</p>
            <p className="text-sm text-red-300/80">{error}</p>
          </div>
        ) : (
          <>
            <section className="rounded-2xl border border-emerald-900/70 bg-gray-900/70 p-6 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1 rounded-full border border-emerald-800 bg-emerald-950/70 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-300">
                      <ShieldIcon size={12} /> {t('contracts.pubVaultVerifiedBadge')}
                    </span>
                    <span className="rounded-full border border-cyan-800 bg-cyan-950/60 px-2.5 py-0.5 text-[11px] text-cyan-200">
                      {t(KIND_LABEL_KEYS[vault.kind])}
                    </span>
                    <span className="rounded-full border border-gray-700 bg-gray-800 px-2.5 py-0.5 text-[11px] text-gray-200">
                      {vault.chainLabel} · {vault.tokenSymbol}
                    </span>
                  </div>
                  <h1 className="mt-2.5 text-2xl font-bold text-white">{vault.name}</h1>
                  {vault.description && <p className="mt-1 text-sm text-gray-400">{vault.description}</p>}
                </div>
                {vault.qrCodeDataUrl && (
                  <img
                    src={vault.qrCodeDataUrl}
                    alt={t('contracts.qrAlt')}
                    className="h-24 w-24 rounded-xl border border-gray-700 bg-white p-1"
                  />
                )}
              </div>

              {vault.contractAddress && (
                <div className="flex flex-wrap items-center gap-3 rounded-xl border border-gray-800 bg-gray-950/70 px-4 py-3 text-xs">
                  <span className="font-semibold text-gray-400">{t('contracts.pubVaultContractLabel')}</span>
                  <code className="break-all font-mono text-cyan-300">{vault.contractAddress}</code>
                  {vault.explorerAddressUrl && (
                    <a
                      href={vault.explorerAddressUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-cyan-300 hover:underline"
                    >
                      {t('contracts.pubVaultVerifyExplorer')} <ArrowUpRightIcon size={12} />
                    </a>
                  )}
                </div>
              )}
            </section>

            {chainState?.prizePool && (
              <section className="rounded-2xl border border-purple-900/70 bg-gray-900/70 p-6 space-y-3">
                <h2 className="text-base font-semibold text-white">{t('contracts.pubVaultPrizeBalanceTitle')}</h2>
                <dl className="grid gap-3 sm:grid-cols-3 text-xs">
                  <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-4">
                    <dt className="text-gray-400">{t('contracts.pubVaultCurrentlyLocked')}</dt>
                    <dd className="mt-1 font-mono text-lg font-bold text-emerald-300">
                      {chainState.prizePool.formattedPrizeBalance} {vault.tokenSymbol}
                    </dd>
                  </div>
                  <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-4">
                    <dt className="text-gray-400">{t('contracts.pubVaultAlreadyAwarded')}</dt>
                    <dd className="mt-1 font-mono text-lg font-bold text-white">
                      {chainState.prizePool.formattedTotalAwarded} {vault.tokenSymbol}
                    </dd>
                  </div>
                  <div className="rounded-xl border border-gray-800 bg-gray-950/70 p-4">
                    <dt className="text-gray-400">{t('contracts.pubVaultLockUntil')}</dt>
                    <dd className="mt-1 font-mono text-sm font-semibold text-purple-200">
                      {new Date(chainState.prizePool.refundAfter * 1000).toLocaleDateString()}
                    </dd>
                  </div>
                </dl>
              </section>
            )}

            {chainState?.milestoneEscrow && (
              <section className="rounded-2xl border border-amber-900/70 bg-gray-900/70 p-6 space-y-3">
                <h2 className="text-base font-semibold text-white">{t('contracts.vaultMilestonesTitle')}</h2>
                <p className="text-xs text-gray-400">
                  {t('contracts.vaultMilestonesLocked')}{' '}
                  <strong className="text-white">{chainState.milestoneEscrow.formattedEscrowBalance}</strong>{' '}
                  {t('contracts.vaultMilestonesBudget')}{' '}
                  <strong className="text-white">{chainState.milestoneEscrow.formattedTotalBudget}</strong> {vault.tokenSymbol}
                </p>
                <div className="divide-y divide-gray-800 rounded-xl border border-gray-800 bg-gray-950/60 text-xs">
                  {chainState.milestoneEscrow.milestones.map((m) => (
                    <div key={m.index} className="flex items-center justify-between px-4 py-3">
                      <span className="text-white">
                        #{m.index + 1} · {m.title}
                      </span>
                      <span className="font-mono text-gray-200">
                        {m.amountDisplay} {vault.tokenSymbol} ·{' '}
                        {m.released ? t('contracts.vaultReleasedCheck') : t('contracts.pubVaultLocked')}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {chainState?.vesting && (
              <section className="rounded-2xl border border-cyan-900/70 bg-gray-900/70 p-6 space-y-3">
                <h2 className="text-base font-semibold text-white">{t('contracts.pubVaultScheduleTitle')}</h2>
                <p className="text-xs text-gray-400">
                  {t('contracts.pubVaultBeneficiary')}{' '}
                  <code className="font-mono text-cyan-300">{shortAddr(String(vault.config.beneficiary ?? ''))}</code> ·{' '}
                  {t('contracts.vaultVestedPct', { pct: chainState.vesting.progressPercent.toFixed(1) })} (
                  {chainState.vesting.formattedVested} / {chainState.vesting.formattedTotalDeposited} {vault.tokenSymbol})
                </p>
              </section>
            )}

            {chainState?.autoSwap && (
              <section className="rounded-2xl border border-emerald-900/70 bg-gray-900/70 p-6 space-y-3">
                <h2 className="text-base font-semibold text-white">{t('contracts.pubVaultSwapTitle')}</h2>
                <p className="text-xs text-gray-400">
                  {t('contracts.pubVaultSwapDesc1')}{' '}
                  <strong className="text-emerald-300">{vault.tokenSymbol}</strong> {t('contracts.pubVaultSwapDesc2')}{' '}
                  <code className="font-mono text-cyan-300">{String(vault.config.recipient ?? '')}</code>.
                </p>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  )
}

function PublicVaultFallback() {
  const { t } = useI18n()
  return (
    <div className="min-h-screen bg-gray-950 p-10 text-center text-sm text-gray-400">
      {t('contracts.pubVaultLoadingFallback')}
    </div>
  )
}

export default function PublicVaultVerificationPage() {
  return (
    <Suspense fallback={<PublicVaultFallback />}>
      <PublicVaultContent />
    </Suspense>
  )
}
