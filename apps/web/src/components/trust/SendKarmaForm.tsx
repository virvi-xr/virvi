'use client'

import { useState, type FormEvent } from 'react'
import {
  pairwiseEffectivenessClient,
  sendKarmaGift,
  TRUST_CATEGORY_OPTIONS,
  type TrustGiftCategory,
} from '@/lib/trust'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

interface Props {
  token: string
  idPrefix: string
  fromIdentityId?: string
  recipient: { id: string; handle: string; displayName: string }
  availableDharma: number
  eligibleToGift: boolean
  priorPairGifts30d?: number
  onSuccess: (msg: string) => void
  onCancel?: () => void
}

const PRESET_AMOUNTS = [0.5, 1, 2, 5]

export function SendKarmaForm({
  token,
  idPrefix,
  fromIdentityId,
  recipient,
  availableDharma,
  eligibleToGift,
  priorPairGifts30d = 0,
  onSuccess,
  onCancel,
}: Props) {
  const { t } = useI18n()
  const maxGiftable = Math.max(0, Math.min(10, Math.floor(availableDharma * 100) / 100))
  const [amount, setAmount] = useState<string>(maxGiftable >= 1 ? '1' : maxGiftable >= 0.1 ? String(maxGiftable) : '0.5')
  const [category, setCategory] = useState<TrustGiftCategory>('community_helper')
  const [reason, setReason] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const numericAmount = Number(amount)
  const effectiveness = pairwiseEffectivenessClient(priorPairGifts30d)
  const projectedKarma =
    Number.isFinite(numericAmount) && numericAmount > 0
      ? Math.round(numericAmount * effectiveness * 100) / 100
      : 0

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (!eligibleToGift) {
      setError(t('karmaForm.errIneligible'))
      return
    }
    if (!Number.isFinite(numericAmount) || numericAmount < 0.1) {
      setError(t('karmaForm.errMinAmount'))
      return
    }
    if (numericAmount > maxGiftable) {
      setError(t('karmaForm.errMaxAmount', { max: maxGiftable.toFixed(2) }))
      return
    }
    setSubmitting(true)
    setError(null)
    try {
      const res = await sendKarmaGift(token, {
        ...(fromIdentityId ? { fromIdentityId } : {}),
        toIdentity: recipient.handle,
        amount: numericAmount,
        category,
        reason: reason.trim(),
      })
      onSuccess(
        t('karmaForm.success', {
          amount: numericAmount.toFixed(2),
          handle: recipient.handle,
          karma: res.karmaAwarded.toFixed(2),
          pct: Math.round(res.effectiveness * 100),
        }),
      )
      setReason('')
    } catch (err) {
      setError(err instanceof Error ? err.message : t('karmaForm.errGeneric'))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-3 rounded-xl border border-blue-900/70 bg-gray-950/90 p-4 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="font-semibold text-white">
          {t('karmaForm.title', { name: recipient.displayName })}{' '}
          <span className="font-mono text-blue-300">@{recipient.handle}</span>
        </p>
        <span className="text-gray-400">
          {t('karmaForm.yourDharma')} <strong className="text-white">{availableDharma.toFixed(2)}</strong>
        </span>
      </div>

      {!eligibleToGift && (
        <p role="alert" className="rounded-lg border border-amber-800/80 bg-amber-950/40 p-2.5 text-amber-200">
          {t('karmaForm.ineligibleBanner')}
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={`${idPrefix}-amount`} className="block text-gray-300">
            {t('karmaForm.amountLabel', { max: maxGiftable.toFixed(2) })}
          </label>
          <div className="mt-1 flex items-center gap-1.5">
            <input
              id={`${idPrefix}-amount`}
              type="number"
              min={0.1}
              max={Math.max(0.1, maxGiftable)}
              step={0.1}
              required
              disabled={submitting || !eligibleToGift || maxGiftable < 0.1}
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              className="w-24 rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 font-mono text-xs text-white"
            />
            <div className="flex flex-wrap gap-1">
              {PRESET_AMOUNTS.filter((p) => p <= maxGiftable).map((p) => (
                <button
                  key={p}
                  type="button"
                  disabled={submitting || !eligibleToGift}
                  onClick={() => setAmount(String(p))}
                  className="rounded border border-gray-700 bg-gray-800 px-2 py-1 text-[11px] text-gray-200 hover:bg-gray-700"
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div>
          <label htmlFor={`${idPrefix}-category`} className="block text-gray-300">
            {t('karmaForm.categoryLabel')}
          </label>
          <select
            id={`${idPrefix}-category`}
            value={category}
            disabled={submitting || !eligibleToGift}
            onChange={(e) => setCategory(e.target.value as TrustGiftCategory)}
            className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-xs text-white"
          >
            {TRUST_CATEGORY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {t(`trust.cat.${opt.value}` as MessageKey)}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <label htmlFor={`${idPrefix}-reason`} className="block text-gray-300">
          {t('karmaForm.reasonLabel')}
        </label>
        <textarea
          id={`${idPrefix}-reason`}
          rows={2}
          maxLength={500}
          disabled={submitting || !eligibleToGift}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder={t('karmaForm.reasonPlaceholder')}
          className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-xs text-white placeholder-gray-500"
        />
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-400">
          <span>
            {t('karmaForm.convertsBefore')}
            <strong className="text-emerald-300">{t('karmaForm.convertsKarma', { karma: projectedKarma.toFixed(2) })}</strong>
            {priorPairGifts30d > 0
              ? t('karmaForm.effectivenessNth', { pct: Math.round(effectiveness * 100), n: priorPairGifts30d + 1, handle: recipient.handle })
              : t('karmaForm.effectivenessFirst', { pct: Math.round(effectiveness * 100) })}
          </span>
          <span>{reason.length}/500</span>
        </div>
      </div>

      {error && (
        <p role="alert" className="text-xs text-red-400">
          {error}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={submitting || !eligibleToGift || maxGiftable < 0.1}
          className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-40"
        >
          {submitting ? t('karmaForm.submitting') : t('karmaForm.submit')}
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg bg-gray-800 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-700"
          >
            {t('karmaForm.cancel')}
          </button>
        )}
      </div>
    </form>
  )
}
