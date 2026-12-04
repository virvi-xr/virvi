'use client'

import { useState, type FormEvent } from 'react'
import {
  pairwiseEffectivenessClient,
  sendKarmaGift,
  TRUST_CATEGORY_OPTIONS,
  type TrustGiftCategory,
} from '@/lib/trust'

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
      setError('Add at least one verified signal (e.g. a bound account, 2nd key, deployed Space, or BEAT) to unlock sending Karma.')
      return
    }
    if (!Number.isFinite(numericAmount) || numericAmount < 0.1) {
      setError('Enter at least 0.10 Dharma to send.')
      return
    }
    if (numericAmount > maxGiftable) {
      setError(`You currently have ${maxGiftable.toFixed(2)} Dharma available to send.`)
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
        `Sent ${numericAmount.toFixed(2)} Dharma to @${recipient.handle} (+${res.karmaAwarded.toFixed(2)} Karma at ${Math.round(res.effectiveness * 100)}% effectiveness).`,
      )
      setReason('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to send Karma')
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
          Send Karma to {recipient.displayName}{' '}
          <span className="font-mono text-blue-300">@{recipient.handle}</span>
        </p>
        <span className="text-gray-400">
          Your Dharma: <strong className="text-white">{availableDharma.toFixed(2)}</strong>
        </span>
      </div>

      {!eligibleToGift && (
        <p role="alert" className="rounded-lg border border-amber-800/80 bg-amber-950/40 p-2.5 text-amber-200">
          Your identity needs at least one verified signal (external binding, 2nd key, deployed Space, hosted Event, or
          BEAT attendance) before sending Karma.
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={`${idPrefix}-amount`} className="block text-gray-300">
            Dharma to Spend (0.10 – {maxGiftable.toFixed(2)})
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
            Recognition Category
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
                {opt.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      <div>
        <label htmlFor={`${idPrefix}-reason`} className="block text-gray-300">
          Public Recognition Note (optional, max 500 chars)
        </label>
        <textarea
          id={`${idPrefix}-reason`}
          rows={2}
          maxLength={500}
          disabled={submitting || !eligibleToGift}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="e.g. Hosted an awesome live event in their Space, helped debug our scene, or built great wearables"
          className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-xs text-white placeholder-gray-500"
        />
        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-gray-400">
          <span>
            Converts to <strong className="text-emerald-300">+{projectedKarma.toFixed(2)} Karma</strong> (
            {Math.round(effectiveness * 100)}% effectiveness
            {priorPairGifts30d > 0 ? ` — #${priorPairGifts30d + 1} to @${recipient.handle} in 30 days` : ' — 1st in 30 days'})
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
          {submitting ? 'Sending Karma…' : 'Send Karma'}
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg bg-gray-800 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-700"
          >
            Cancel
          </button>
        )}
      </div>
    </form>
  )
}
