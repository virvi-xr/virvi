'use client'

import { useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'

type WelcomeDropStatus = Awaited<ReturnType<ReturnType<typeof useApi>['getProofWelcomeDropStatus']>>

function shortAddr(addr: string | null | undefined): string {
  if (!addr) return ''
  return addr.length >= 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr
}

/**
 * Displays the Virvi Proof Welcome Drop (100 MANA × 50 early verified users) progress card
 * inside the Virvi Proof workspace. Renders nothing when the drop is disabled on the server.
 */
export default function WelcomeDropCard({ refreshSignal }: { refreshSignal?: number }) {
  const api = useApi()
  const { t } = useI18n()
  const [status, setStatus] = useState<WelcomeDropStatus | null>(null)

  useEffect(() => {
    let cancelled = false
    api
      .getProofWelcomeDropStatus()
      .then((res) => {
        if (!cancelled) setStatus(res)
      })
      .catch(() => {
        // Non-blocking: silently hide if drop endpoint is unavailable
      })
    return () => {
      cancelled = true
    }
  }, [api, refreshSignal])

  if (!status || !status.enabled) return null

  const amount = status.amountMana ?? 100
  const maxClaims = status.maxClaims ?? 50
  const remaining = status.slotsRemaining ?? 0
  const contractUrl =
    status.contractAddress && status.explorerBaseUrl
      ? `${status.explorerBaseUrl}/address/${status.contractAddress}`
      : null

  const entry = status.entry
  const checklist = status.checklist

  return (
    <section className="mt-6 rounded-xl border border-emerald-500/35 bg-emerald-950/20 p-5 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-emerald-300">
              {t('identity.welcomeDrop.badge')}
            </span>
            {status.paused ? (
              <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-200">
                {t('identity.welcomeDrop.paused')}
              </span>
            ) : (
              <span className="rounded-full border border-gray-700 bg-gray-900/70 px-2.5 py-0.5 text-[11px] font-medium text-gray-200">
                {remaining > 0
                  ? t('identity.welcomeDrop.slotsLeft', { remaining, max: maxClaims })
                  : t('identity.welcomeDrop.poolFull', { max: maxClaims })}
              </span>
            )}
          </div>
          <h2 className="mt-2 text-base font-semibold text-white">
            {t('identity.welcomeDrop.title', { amount })}
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-gray-300">
            {t('identity.welcomeDrop.subtitle', { max: maxClaims, amount })}
          </p>
        </div>
        {contractUrl && (
          <a
            href={contractUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 text-xs font-medium text-emerald-300 underline underline-offset-2 hover:text-emerald-200"
          >
            {t('identity.welcomeDrop.viewContract')}
          </a>
        )}
      </div>

      {entry ? (
        <div className="rounded-lg border border-emerald-500/30 bg-gray-950/70 px-4 py-3 text-sm">
          {entry.status === 'paid' && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-emerald-200">
              <span>{t('identity.welcomeDrop.statusPaid', { amount, wallet: shortAddr(entry.walletAddress) })}</span>
              {entry.explorerUrl && (
                <a
                  href={entry.explorerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-semibold text-emerald-300 underline underline-offset-2 hover:text-white"
                >
                  {t('identity.welcomeDrop.viewTx')}
                </a>
              )}
            </div>
          )}
          {entry.status === 'sent' && (
            <div className="flex flex-wrap items-center justify-between gap-2 text-blue-200">
              <span>{t('identity.welcomeDrop.statusSent', { amount, wallet: shortAddr(entry.walletAddress) })}</span>
              {entry.explorerUrl && (
                <a
                  href={entry.explorerUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-xs font-semibold text-blue-300 underline underline-offset-2 hover:text-white"
                >
                  {t('identity.welcomeDrop.viewTx')}
                </a>
              )}
            </div>
          )}
          {entry.status === 'queued' && (
            <p className="text-emerald-200">
              {t('identity.welcomeDrop.statusQueued', { amount, wallet: shortAddr(entry.walletAddress) })}
            </p>
          )}
          {entry.status === 'failed' && (
            <p className="text-amber-200">
              {t('identity.welcomeDrop.statusFailed', { wallet: shortAddr(entry.walletAddress) })}
            </p>
          )}
          {entry.status === 'blocked' && (
            <p className="text-gray-400">{t('identity.welcomeDrop.statusBlocked')}</p>
          )}
        </div>
      ) : status.excluded ? (
        <p className="text-xs text-gray-400">{t('identity.welcomeDrop.excluded')}</p>
      ) : status.identifierCollision ? (
        <p className="rounded-lg border border-amber-500/30 bg-amber-950/30 px-3 py-2 text-xs text-amber-200">
          {t('identity.welcomeDrop.collision')}
        </p>
      ) : checklist ? (
        <div className="space-y-2 rounded-lg border border-gray-800/90 bg-gray-950/60 p-3.5 text-xs">
          <div className="flex items-start gap-2">
            <span className={checklist.hasVerifiedWallet ? 'text-emerald-400' : 'text-gray-500'}>
              {checklist.hasVerifiedWallet ? '✓' : '○'}
            </span>
            <span className={checklist.hasVerifiedWallet ? 'text-emerald-200' : 'text-gray-200'}>
              {t('identity.welcomeDrop.step1')}
              {checklist.walletAddress ? ` (${shortAddr(checklist.walletAddress)})` : ''}
            </span>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-start gap-2">
              <span className={checklist.hasSecondProof ? 'text-emerald-400' : 'text-gray-500'}>
                {checklist.hasSecondProof ? '✓' : '○'}
              </span>
              <span className={checklist.hasSecondProof ? 'text-emerald-200' : 'text-gray-200'}>
                {t('identity.welcomeDrop.step2')}
              </span>
            </div>
            <ul className="ml-6 list-disc space-y-1 text-gray-300">
              <li className={checklist.github.qualified ? 'text-emerald-300' : checklist.github.tooNew ? 'text-amber-300' : ''}>
                {checklist.github.tooNew
                  ? t('identity.welcomeDrop.optGithubTooNew')
                  : checklist.github.retryPending
                    ? t('identity.welcomeDrop.optGithubRetry')
                    : t('identity.welcomeDrop.optGithub')}
              </li>
              <li className={checklist.discord.qualified ? 'text-emerald-300' : checklist.discord.tooNew ? 'text-amber-300' : ''}>
                {checklist.discord.tooNew
                  ? t('identity.welcomeDrop.optDiscordTooNew')
                  : t('identity.welcomeDrop.optDiscord')}
              </li>
              <li className={checklist.domain.qualified ? 'text-emerald-300' : checklist.domain.privateSuffixRejected ? 'text-amber-300' : ''}>
                {checklist.domain.privateSuffixRejected
                  ? t('identity.welcomeDrop.optDomainPrivate')
                  : t('identity.welcomeDrop.optDomain')}
              </li>
              {status.olderWalletEnabled && <li>{t('identity.welcomeDrop.optOlderWallet')}</li>}
            </ul>
          </div>

          <p className="pt-1 text-[11px] text-gray-400">{t('identity.welcomeDrop.noteNoX')}</p>
        </div>
      ) : null}
    </section>
  )
}
