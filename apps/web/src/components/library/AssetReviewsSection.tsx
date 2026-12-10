'use client'

import { useCallback, useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { Badge } from '@/components/ui'

export function AssetReviewsSection({
  assetId,
  isMine,
  isPublic,
  isPaid,
  purchased,
}: {
  assetId: string
  isMine: boolean
  isPublic: boolean
  isPaid: boolean
  purchased: boolean
}) {
  const api = useApi()
  const { user } = useAuth()
  const { t } = useI18n()
  const [data, setData] = useState<Awaited<ReturnType<typeof api.getAssetReviews>> | null>(null)
  const [rating, setRating] = useState(5)
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await api.getAssetReviews(assetId)
      setData(res)
      if (res.myReview) {
        setRating(res.myReview.rating)
        setComment(res.myReview.comment ?? '')
      }
    } catch {
      /* ignore when private/unavailable */
    }
  }, [api, assetId])

  useEffect(() => {
    if (isPublic) void load()
  }, [isPublic, load])

  if (!isPublic) return null

  const canReview = Boolean(user && !user.trial && !isMine && (!isPaid || purchased))

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const res = await api.saveAssetReview(assetId, { rating, comment: comment.trim() || undefined })
      setData(res)
    } catch (err: any) {
      setError(t('marketplace.reviewSaveErr', { message: err?.message || '' }))
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.deleteMyAssetReview(assetId)
      setComment('')
      setRating(5)
      await load()
    } catch (err: any) {
      setError(t('marketplace.reviewSaveErr', { message: err?.message || '' }))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="mt-6 rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-white">{t('marketplace.reviewsTitle')}</h3>
        {data && data.count > 0 && data.average != null && (
          <span className="text-xs font-medium text-amber-300">
            ★ {t('marketplace.reviewsSummary', { avg: data.average.toFixed(1), count: data.count })}
          </span>
        )}
      </div>

      {canReview ? (
        <form onSubmit={handleSubmit} className="space-y-3 rounded-md border border-gray-800 bg-gray-950/60 p-3">
          <div className="flex items-center gap-1" role="radiogroup" aria-label={t('marketplace.reviewsTitle')}>
            {[1, 2, 3, 4, 5].map((star) => (
              <button
                key={star}
                type="button"
                aria-label={t('marketplace.reviewRateAria', { stars: star })}
                aria-pressed={rating === star}
                onClick={() => setRating(star)}
                className={`text-lg leading-none transition-colors ${star <= rating ? 'text-amber-400' : 'text-gray-600 hover:text-gray-400'}`}
              >
                ★
              </button>
            ))}
          </div>
          <textarea
            rows={2}
            maxLength={600}
            aria-label={t('marketplace.reviewCommentPlaceholder')}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder={t('marketplace.reviewCommentPlaceholder')}
            className="w-full rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-xs text-white outline-none focus:border-blue-400"
          />
          {error && <p className="text-xs text-red-400" role="alert">{error}</p>}
          <div className="flex items-center justify-between gap-2">
            <button
              type="submit"
              disabled={busy}
              className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {busy
                ? t('marketplace.reviewSaving')
                : data?.myReview
                  ? t('marketplace.reviewUpdateBtn')
                  : t('marketplace.reviewSubmitBtn')}
            </button>
            {data?.myReview && (
              <button
                type="button"
                disabled={busy}
                onClick={handleDelete}
                className="rounded-md px-2.5 py-1 text-xs text-red-400 hover:bg-red-500/10 disabled:opacity-50"
              >
                {t('marketplace.reviewDeleteBtn')}
              </button>
            )}
          </div>
        </form>
      ) : isPaid && !isMine && !purchased ? (
        <p className="text-xs text-gray-500">{t('marketplace.reviewBuyFirst')}</p>
      ) : null}

      {!data || data.reviews.length === 0 ? (
        <p className="text-xs text-gray-500">{t('marketplace.reviewsEmpty')}</p>
      ) : (
        <ul className="space-y-3">
          {data.reviews.map((r) => (
            <li key={r.id} className="rounded-md border border-gray-800/80 bg-gray-950/40 p-3 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-white">{r.reviewerName}</span>
                  <span className="text-xs text-amber-400">{'★'.repeat(r.rating)}{'☆'.repeat(5 - r.rating)}</span>
                  {r.verifiedPurchase && <Badge tone="success">{t('marketplace.reviewVerifiedBuyer')}</Badge>}
                </div>
                <span className="text-[11px] text-gray-500">{new Date(r.updatedAt).toLocaleDateString()}</span>
              </div>
              {r.comment && <p className="text-xs text-gray-300 leading-relaxed">{r.comment}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
