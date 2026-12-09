'use client'
/**
 * Shared prompt pool panel for a Design Studio design (LIV-159 phase 2).
 * Shows remaining pooled prompts, who contributed what, who used prompts from the pool,
 * and lets owners and collaborators contribute gifted/bought prompts or take back unspent ones.
 */
import { useCallback, useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { ConfirmAction, PrimaryButton, SelectField } from '@/components/ui'
import type { StudioDetail } from '@/lib/studio'
import {
  poolKindLabel,
  poolLedgerLine,
  poolPersonName,
  poolRefusal,
  type PoolKind,
  type StudioPoolState,
} from '@/lib/studio-pool'
import { useI18n } from '@/lib/i18n/context'

type Props = {
  designId: string
  detail: StudioDetail
  meId: string | null
  refreshKey?: number
  onChanged: () => Promise<void>
  onClose: () => void
}

const small = 'rounded-md bg-gray-800 px-3 py-1.5 text-xs hover:bg-gray-700 disabled:opacity-50'

export default function Pool({ designId, detail, meId, refreshKey = 0, onChanged, onClose }: Props) {
  const { t, locale } = useI18n()
  const api = useApi()
  const canWork = detail.role === 'owner' || detail.role === 'collaborator'
  const archived = !!detail.design.archivedAt

  const [pool, setPool] = useState<StudioPoolState | null>(null)
  const [kind, setKind] = useState<PoolKind>('gift')
  const [amount, setAmount] = useState('5')
  const [showLedger, setShowLedger] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const state = await api.getStudioPool(designId)
      setPool(state)
      // Default selector to whichever balance the user actually has
      setKind((prev) => {
        if (prev === 'gift' && state.myCredits.gifted === 0 && state.myCredits.balance > 0) return 'credit'
        if (prev === 'credit' && state.myCredits.balance === 0 && state.myCredits.gifted > 0) return 'gift'
        return prev
      })
    } catch (err) {
      setError(poolRefusal(err as never))
    }
  }, [designId]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { void load() }, [load, refreshKey])

  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    const n = Number.parseInt(amount, 10)
    if (!Number.isInteger(n) || n < 1) {
      setError(t('studioTools.poolWholeNumberError'))
      return
    }
    setBusy(true)
    setError(null)
    setStatus(null)
    try {
      const next = await api.addStudioPool(designId, kind, n)
      setPool(next)
      setStatus(
        kind === 'gift'
          ? (n === 1 ? t('studioTools.poolAddedGiftedOne') : t('studioTools.poolAddedGiftedMany', { count: n }))
          : (n === 1 ? t('studioTools.poolAddedBoughtOne') : t('studioTools.poolAddedBoughtMany', { count: n })),
      )
      await onChanged()
    } catch (err) {
      setError(poolRefusal(err as never))
    } finally {
      setBusy(false)
    }
  }

  const takeBack = async (contributionId?: string) => {
    setBusy(true)
    setError(null)
    setStatus(null)
    try {
      const next = await api.takeBackStudioPool(designId, contributionId ? { contributionId } : {})
      setPool(next)
      setStatus(next.returned === 1 ? t('studioTools.poolReturnedOne') : t('studioTools.poolReturnedMany', { count: next.returned }))
      await onChanged()
    } catch (err) {
      setError(poolRefusal(err as never))
    } finally {
      setBusy(false)
    }
  }

  const openContribs = (pool?.contributions ?? []).filter((c) => !c.closedAt && c.remaining > 0)
  const myOpenCount = openContribs
    .filter((c) => c.userId === meId)
    .reduce((sum, c) => sum + c.remaining, 0)
  const availableForKind = pool ? (kind === 'gift' ? pool.myCredits.gifted : pool.myCredits.balance) : 0

  return (
    <section aria-labelledby="pool-heading" className="mb-6 rounded-lg border border-gray-800 bg-gray-900">
      <div className="flex items-center justify-between gap-3 border-b border-gray-800 px-4 py-3">
        <div>
          <h2 id="pool-heading" className="font-semibold">{t('studioTools.poolTitle')}</h2>
          <p className="mt-0.5 text-xs text-gray-400">
            {t('studioTools.poolSubtitle')}
          </p>
        </div>
        <button type="button" onClick={onClose} className="text-sm text-gray-400 hover:text-white">{t('studio.close')}</button>
      </div>

      {pool && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-800 px-4 py-3 text-sm">
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <span className="font-medium text-white">
              {pool.totalRemaining === 1 ? t('studioTools.poolLeftOne') : t('studioTools.poolLeftMany', { count: pool.totalRemaining })}
            </span>
            {pool.totalRemaining > 0 && (
              <span className="text-xs text-gray-400">
                {t('studioTools.poolBreakdown', { gifted: pool.giftedRemaining, bought: pool.creditRemaining })}
              </span>
            )}
          </div>
          {canWork && myOpenCount > 0 && (
            <ConfirmAction
              prompt={t('studioTools.poolTakeBackAllPrompt', { count: myOpenCount })}
              confirmLabel={t('studioTools.poolTakeBack')}
              disabled={busy}
              className={small}
              onConfirm={() => void takeBack()}
            >
              {t('studioTools.poolTakeBackAll', { count: myOpenCount })}
            </ConfirmAction>
          )}
        </div>
      )}

      {canWork && !archived && pool && (
        <form onSubmit={add} className="flex flex-wrap items-end gap-2 border-b border-gray-800 px-4 py-3">
          <SelectField
            label={t('studioTools.poolPromptType')}
            value={kind}
            onChange={(v) => setKind(v as PoolKind)}
            className="w-52"
          >
            <option value="gift">{t('studioTools.poolGiftedOption', { count: pool.myCredits.gifted })}</option>
            <option value="credit">{t('studioTools.poolBoughtOption', { count: pool.myCredits.balance })}</option>
          </SelectField>
          <label className="w-28">
            <span className="mb-1 block text-xs text-gray-400">{t('studioTools.poolPromptsLabel')}</span>
            <input
              type="number"
              min={1}
              max={Math.max(1, availableForKind)}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400"
            />
          </label>
          <PrimaryButton type="submit" disabled={busy || availableForKind < 1}>
            {t('studioTools.poolAddBtn')}
          </PrimaryButton>
          {pool.myCredits.gifted === 0 && pool.myCredits.balance === 0 && (
            <p className="w-full text-xs text-gray-400">
              {t('studioTools.poolOnlyGiftedBought')}
            </p>
          )}
        </form>
      )}

      {status && <p className="px-4 pt-3 text-sm text-emerald-300" role="status">{status}</p>}
      {error && <p className="px-4 pt-3 text-sm text-amber-300" role="alert">{error}</p>}

      {pool && (
        <div className="divide-y divide-gray-800 text-sm">
          <div className="px-4 py-3">
            <h3 className="text-xs font-medium uppercase tracking-wide text-gray-400">{t('studioTools.poolInPool')}</h3>
            {openContribs.length === 0 ? (
              <p className="mt-2 text-gray-400">{t('studioTools.poolEmpty')}</p>
            ) : (
              <ul className="mt-2 divide-y divide-gray-800/80">
                {openContribs.map((c) => (
                  <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <div className="min-w-0">
                      <p className="font-medium text-gray-100">
                        {poolPersonName(c.displayName)}
                        {c.userId === meId && <span className="ml-2 text-xs text-gray-500">{t('studioTools.youBadge')}</span>}
                      </p>
                      <p className="text-xs text-gray-400">
                        {t('studioTools.poolContribLeft', { remaining: c.remaining, total: c.amount, kind: poolKindLabel(c.kind) })}
                      </p>
                    </div>
                    {canWork && c.userId === meId && (
                      <ConfirmAction
                        prompt={c.remaining === 1 ? t('studioTools.poolTakeBackOnePrompt') : t('studioTools.poolTakeBackManyPrompt', { count: c.remaining })}
                        confirmLabel={t('studioTools.poolTakeBack')}
                        disabled={busy}
                        className={small}
                        onConfirm={() => void takeBack(c.id)}
                      >
                        {t('studioTools.poolTakeBack')}
                      </ConfirmAction>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {pool.usageByMember.length > 0 && (
            <div className="px-4 py-3">
              <h3 className="text-xs font-medium uppercase tracking-wide text-gray-400">{t('studioTools.poolUsedFromPool')}</h3>
              <ul className="mt-2 space-y-1 text-gray-300">
                {pool.usageByMember.map((u, idx) => (
                  <li key={u.userId ?? idx} className="flex items-center justify-between text-xs">
                    <span>{poolPersonName(u.displayName)}{u.userId === meId ? t('studioTools.poolYouParen') : ''}</span>
                    <span className="text-gray-400">{u.used === 1 ? t('studioTools.poolUsedOne') : t('studioTools.poolUsedMany', { count: u.used })}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {pool.ledger.length > 0 && (
            <div className="px-4 py-3">
              <button
                type="button"
                onClick={() => setShowLedger((v) => !v)}
                className="text-xs font-medium text-gray-400 hover:text-gray-200"
              >
                {showLedger ? t('studioTools.poolHideHistory') : t('studioTools.poolShowHistory', { count: pool.ledger.length })}
              </button>
              {showLedger && (
                <ol className="mt-2 space-y-1.5 text-xs text-gray-300">
                  {pool.ledger.map((row) => (
                    <li key={row.id} className="flex flex-wrap justify-between gap-2">
                      <span>{poolLedgerLine(row)}</span>
                      <time className="text-gray-500" dateTime={row.createdAt}>
                        {new Date(row.createdAt).toLocaleString(locale)}
                      </time>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
