'use client'

import { useEffect, useState } from 'react'
import type { AdContent, OwnerAdCandidate, OwnerAdSpace } from '@virvixr/shared'
import type { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { safeHttpUrl } from '@/lib/safe-url'
import AdSpaceDelivery from './AdSpaceDelivery'

const CONTENT_OPTIONS: AdContent[] = ['family', 'all', 'approve']
const CONTENT_KEYS: Record<AdContent, MessageKey> = {
  family: 'sceneEd.ad.content.family',
  all: 'sceneEd.ad.content.all',
  approve: 'sceneEd.ad.content.approve',
}
const ERROR_KEYS: Record<string, MessageKey> = {
  not_an_ad_space: 'sceneEd.ad.errNotAdSpace',
  ad_not_a_candidate: 'sceneEd.ad.errNotCandidate',
  content_must_be_family_all_or_approve: 'sceneEd.ad.errChooseSetting',
}

/** The owner's setting for who can advertise on an ad space, plus per-ad approvals. Renders nothing for callers without full access (403). */
export default function AdSpaceContent({ elementId, refreshKey, api }: { elementId: string; refreshKey: string; api: ReturnType<typeof useApi> }) {
  const { t } = useI18n()
  const [space, setSpace] = useState<OwnerAdSpace | null>(null)
  const [hidden, setHidden] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const errorFor = (e: { message?: string } | null | undefined, fallback: MessageKey = 'sceneEd.ad.errGeneric') =>
    t(ERROR_KEYS[e?.message ?? ''] ?? fallback)

  const badgesFor = (ad: Pick<OwnerAdCandidate, 'house' | 'audience'>): string[] => {
    const out = [t(ad.house ? 'sceneEd.ad.badgeHouse' : 'sceneEd.ad.badgePartner')]
    if (ad.audience === 'family') out.push(t('sceneEd.ad.badgeFamily'))
    else if (ad.audience === 'mature') out.push(t('sceneEd.ad.badgeMature'))
    return out
  }

  useEffect(() => {
    let live = true
    setSpace(null)
    setHidden(false)
    setError(null)
    api.getAdSpace(elementId).then(
      (d) => { if (live) setSpace(d.space) },
      (e: any) => {
        if (!live) return
        if (e?.status === 403) setHidden(true)
        else setError(errorFor(e, 'sceneEd.ad.errLoad'))
      },
    )
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [elementId, refreshKey])

  if (hidden || (!space && !error)) return null

  const run = async (fn: () => Promise<{ space: OwnerAdSpace }>) => {
    setBusy(true)
    setError(null)
    try {
      setSpace((await fn()).space)
    } catch (e: any) {
      setError(errorFor(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-gray-800 bg-gray-950 p-3">
      <div className="flex flex-col gap-1">
        <span className="text-xs text-gray-500">{t('sceneEd.ad.whoAdvertise')}</span>
        <select aria-label={t('sceneEd.ad.whoAdvertise')} value={space?.content ?? 'family'} disabled={!space || busy}
          onChange={(e) => run(() => api.setAdSpaceContent(elementId, e.target.value as AdContent, space?.allowHouseAds))}
          className="w-full max-w-md rounded bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400 border border-gray-800 disabled:opacity-50">
          {CONTENT_OPTIONS.map((c) => <option key={c} value={c}>{t(CONTENT_KEYS[c])}</option>)}
        </select>
      </div>
      <label className="flex items-start gap-2.5 text-xs text-gray-300">
        <input
          type="checkbox"
          checked={space?.allowHouseAds ?? true}
          disabled={!space || busy}
          onChange={(e) => space && run(() => api.setAdSpaceContent(elementId, space.content, e.target.checked))}
          className="mt-0.5 rounded border-gray-700 bg-gray-900 accent-blue-500 disabled:opacity-50"
        />
        <span>
          <span className="font-medium text-gray-200">{t('sceneEd.ad.houseAdsTitle')}</span>
          <span className="mt-0.5 block text-gray-500">
            {t('sceneEd.ad.houseAdsDesc')}
          </span>
        </span>
      </label>
      <p className="text-xs text-gray-500">{t('sceneEd.ad.reviewNotice')}</p>
      {error && <p className="text-xs text-red-400">{error}</p>}
      {space?.content === 'approve' && (
        space.ads.length === 0 ? (
          <p className="text-sm text-gray-500">{t('sceneEd.ad.noApproved')}</p>
        ) : (
          <div className="space-y-2">
            {space.ads.map((ad) => (
              <div key={ad.adId} className="space-y-2 rounded-lg border border-gray-800 bg-gray-900 p-2">
                <div className="flex flex-wrap gap-2">
                  {ad.creatives.map((c) => (
                    <div key={c.id} className="flex h-20 w-28 items-center justify-center overflow-hidden rounded bg-gray-800">
                      {c.kind === 'image'
                        ? <img src={c.url} alt={ad.name} className="max-h-full max-w-full object-contain" />
                        : <video src={c.url} muted preload="metadata" className="max-h-full max-w-full object-contain" />}
                    </div>
                  ))}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{ad.name}</p>
                    <div className="flex gap-1">
                      {badgesFor(ad).map((b) => <span key={b} className="rounded bg-gray-800 px-2 py-0.5 text-xs text-gray-400">{b}</span>)}
                    </div>
                    {(() => {
                      const clickHref = safeHttpUrl(ad.clickUrl)
                      return clickHref ? (
                        <a href={clickHref} target="_blank" rel="noopener noreferrer" className="block truncate text-xs text-blue-400 hover:text-blue-300">{ad.clickUrl}</a>
                      ) : (
                        <span className="block truncate text-xs text-gray-400">{ad.clickUrl}</span>
                      )
                    })()}
                    {ad.decision && (
                      <p className={`text-xs ${ad.decision === 'approved' ? 'text-green-400' : 'text-gray-500'}`}>
                        {ad.decision === 'approved' ? t('sceneEd.ad.approved') : t('sceneEd.ad.declined')}
                      </p>
                    )}
                  </div>
                  <div className="flex gap-2">
                    <button disabled={busy || ad.decision === 'approved'} onClick={() => run(() => api.decideAdSpaceAd(elementId, ad.adId, 'approved'))}
                      className="rounded bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600 disabled:opacity-50">{t('sceneEd.ad.approveBtn')}</button>
                    <button disabled={busy || ad.decision === 'declined'} onClick={() => run(() => api.decideAdSpaceAd(elementId, ad.adId, 'declined'))}
                      className="rounded bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600 disabled:opacity-50">{t('sceneEd.ad.declineBtn')}</button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )
      )}
      {space && <AdSpaceDelivery elementId={elementId} api={api} />}
    </div>
  )
}
