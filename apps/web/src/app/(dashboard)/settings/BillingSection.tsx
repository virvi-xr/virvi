'use client'
import { useEffect, useRef, useState } from 'react'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { requireSafeHttpUrl } from '@/lib/safe-url'
import { Badge, PrimaryButton, Skeleton, type Tone } from '@/components/ui'
import { instanceLabel, useInstance } from '@/lib/instance'
import { formatBytes } from '@/lib/format'
import { checkoutReturnNote, planFeatures, priceLabel, tierName, upgradesFrom, type Plan, type PlanLimits } from '@/lib/billing'
import { ModularPlanCustomizer, type BillingCatalogue } from '@/components/billing/ModularPlanCustomizer'

const TIER_TONE: Record<string, Tone> = { free: 'neutral', creator: 'info', pro: 'violet', studio: 'warning', enterprise: 'success' }

type Usage = { tier: string; usage: { scenes: number; storageBytes: number; streamMinutes: number }; limits: Partial<PlanLimits> | null }

function UsageBar({ label, current, limit, formatValue }: { label: string; current: number; limit: number | null | undefined; formatValue: (v: number) => string }) {
  const { t } = useI18n()
  const unlimited = limit === null || limit === undefined
  const pct = unlimited || !limit ? 0 : Math.min((current / limit) * 100, 100)
  const barColor = pct >= 90 ? 'bg-red-500' : pct >= 70 ? 'bg-yellow-500' : 'bg-green-500'
  return (
    <div>
      <div className="mb-1 flex items-center justify-between gap-3 text-sm">
        <span className="text-gray-400">{label}</span>
        <span className="text-right text-gray-300">{formatValue(current)} / {unlimited ? t('settings.unlimited') : formatValue(limit)}</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-gray-800">
        {unlimited ? <div className="h-full w-full rounded-full bg-green-500/30" /> : <div className={`h-full rounded-full transition-all ${barColor}`} style={{ width: `${pct}%` }} />}
      </div>
    </div>
  )
}

/** Settings → Billing & Usage: your plan and usage, and the plans above it as the server has them. */
export function BillingSection() {
  const { t } = useI18n()
  const api = useApi()
  const apiRef = useRef(api)
  apiRef.current = api
  const instance = useInstance()
  // Back from Stripe Checkout: read once on the client (useSearchParams would need a Suspense boundary)
  const [returned, setReturned] = useState<string | null>(null)
  useEffect(() => { setReturned(checkoutReturnNote(new URLSearchParams(window.location.search).get('billing'))) }, [])
  const [loading, setLoading] = useState(true)
  const [enabled, setEnabled] = useState(true)
  const [usage, setUsage] = useState<Usage | null>(null)
  const [usageError, setUsageError] = useState(false)
  const [plans, setPlans] = useState<Plan[] | null>(null)
  const [catalogue, setCatalogue] = useState<BillingCatalogue | null>(null)
  const [subItems, setSubItems] = useState<Array<{ key: string; quantity: number }>>([])
  const [hasStripeSub, setHasStripeSub] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = async () => {
    const a = apiRef.current
    const [sub, u, p, cat] = await Promise.allSettled([
      a.getBillingSubscription(),
      a.getBillingUsage(),
      a.getBillingPlans(),
      a.getBillingCatalogue(),
    ])
    if (sub.status === 'fulfilled') {
      if (sub.value.billingEnabled === false) setEnabled(false)
      setSubItems(sub.value.items ?? [])
      setHasStripeSub(Boolean(sub.value.stripeSubscriptionId && sub.value.status !== 'canceled'))
    }
    if (u.status === 'fulfilled') { setUsage(u.value as Usage); setUsageError(false) } else setUsageError(true)
    if (p.status === 'fulfilled') setPlans(p.value.plans)
    if (cat.status === 'fulfilled') setCatalogue(cat.value)
    setLoading(false)
  }

  useEffect(() => {
    refresh()
  }, [])

  const tier = usage?.tier ?? null
  const run = async (key: string, fn: () => Promise<{ url: string }>) => {
    setBusy(key)
    setError(null)
    try { window.location.href = requireSafeHttpUrl((await fn()).url, 'billing URL') } catch (err) {
      setError(err instanceof Error ? err.message : t('settings.billingErr'))
      setBusy(null)
    }
  }

  return (
    <section className="mt-10">
      <h2 className="mb-4 text-lg font-semibold">{t('settings.billingTitle')}</h2>
      {loading ? <Skeleton rows={2} className="h-12" /> : !enabled ? (
        <div className="rounded-lg border border-gray-800 bg-gray-900 p-6">
          <div className="mb-2 flex items-center gap-3"><Badge tone="success">{instanceLabel(instance?.mode) ?? t('settings.billingOff')}</Badge></div>
          <p className="text-gray-300">{t('settings.billingOffDesc')}</p>
        </div>
      ) : (
        <div className="space-y-4">
          {returned && <p className="rounded-md border border-gray-800 bg-gray-900 px-4 py-3 text-sm text-gray-300" role="status">{returned}</p>}
          {error && <p className="text-sm text-red-400" role="alert">{error}</p>}
          <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 sm:p-6">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="text-sm text-gray-400">{t('settings.currentPlan')}</span>
                {tier && <Badge tone={TIER_TONE[tier] ?? 'neutral'}>{tierName(tier)}</Badge>}
              </div>
              {tier && tier !== 'free' && (
                <button type="button" disabled={busy === 'portal'} onClick={() => run('portal', () => api.getPortalUrl())}
                  className="rounded-md bg-gray-700 px-4 py-2 text-sm font-medium transition-colors hover:bg-gray-600 disabled:opacity-50">
                  {busy === 'portal' ? t('settings.redirecting') : t('settings.manageSubscription')}
                </button>
              )}
            </div>
            {usageError || !usage ? (
              <p className="text-sm text-amber-300" role="alert">{t('settings.usageLoadErr')}</p>
            ) : (
              <div className="space-y-3">
                <UsageBar label={t('settings.storage')} current={usage.usage.storageBytes} limit={usage.limits?.storageBytes} formatValue={formatBytes} />
                {usage.limits?.streamMinutes !== 0 && (
                  <UsageBar label={t('settings.streamingMinutes')} current={usage.usage.streamMinutes} limit={usage.limits?.streamMinutes} formatValue={(v) => v.toLocaleString('en-US')} />
                )}
                <p className="text-sm text-gray-400">
                  {usage.usage.scenes === 1
                    ? t('settings.scenesUsageOne', { count: usage.usage.scenes.toLocaleString('en-US') })
                    : t('settings.scenesUsageMany', { count: usage.usage.scenes.toLocaleString('en-US') })}
                </p>
              </div>
            )}
          </div>

          {catalogue?.modularEnabled ? (
            <ModularPlanCustomizer
              catalogue={catalogue}
              hasActiveSubscription={hasStripeSub}
              currentItems={subItems}
              onUpdated={refresh}
            />
          ) : tier && plans && upgradesFrom(tier, plans).length > 0 && (
            <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 sm:p-6">
              <h3 className="mb-3 text-sm font-medium text-gray-300">{t('settings.upgradePlan')}</h3>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {upgradesFrom(tier, plans).map((p) => {
                  const enterprise = p.tier === 'enterprise'
                  const price = priceLabel(p.price)
                  return (
                    <div key={p.tier} className="flex flex-col rounded-lg border border-gray-800 bg-gray-950 p-4">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="text-base font-semibold text-white">{tierName(p.tier)}</span>
                        <span className="text-sm text-gray-300">{enterprise ? t('settings.custom') : price ?? (p.available ? '' : t('settings.priceComingSoon'))}</span>
                      </div>
                      {enterprise ? (
                        <p className="mt-2 flex-1 text-sm text-gray-400">{t('settings.enterpriseDesc')}</p>
                      ) : (
                        <ul className="mt-2 flex-1 space-y-1 text-sm text-gray-400">
                          {planFeatures(p.limits).map((f) => <li key={f}>{f}</li>)}
                        </ul>
                      )}
                      <div className="mt-4">
                        {enterprise ? (
                          <a href="mailto:sales@virvi.io?subject=Enterprise%20plan" className="inline-block rounded-md border border-gray-700 px-4 py-2 text-sm font-medium text-gray-200 hover:border-gray-600">{t('settings.contactSales')}</a>
                        ) : p.available ? (
                          // On a paid plan already: the switch happens in the Stripe portal, on the same subscription
                          <PrimaryButton type="button" disabled={busy === p.tier}
                            onClick={() => run(p.tier, () => (tier === 'free' ? api.createCheckout(p.tier as 'creator' | 'pro' | 'studio') : api.getPortalUrl()))}>
                            {busy === p.tier
                              ? t('settings.redirecting')
                              : tier === 'free'
                                ? t('settings.upgradeTo', { tier: tierName(p.tier) })
                                : t('settings.switchTo', { tier: tierName(p.tier) })}
                          </PrimaryButton>
                        ) : (
                          <p className="text-xs text-gray-500">{t('settings.notAvailableBuy')}</p>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
