'use client'
import { useMemo, useState } from 'react'
import { useApi } from '@/lib/api'
import { requireSafeHttpUrl } from '@/lib/safe-url'
import { Badge, PrimaryButton } from '@/components/ui'
import { planFeatures, priceLabel, type Plan } from '@/lib/billing'

type PlanPrice = NonNullable<Plan['price']>

export type CatalogueItem = {
  key: string
  label: string
  limits: Record<string, number | boolean | null>
  features: Record<string, boolean>
  price: PlanPrice | null
  available: boolean
}

export type CatalogueBundle = {
  key: string
  label: string
  items: Array<{ key: string; quantity: number }>
  limits: Record<string, number | boolean | null>
  features: Record<string, boolean>
  price: PlanPrice | null
  available: boolean
}

export type BillingCatalogue = {
  billingEnabled: boolean
  modularEnabled: boolean
  base: CatalogueItem | null
  addons: CatalogueItem[]
  bundles: CatalogueBundle[]
}

type ProrationPreview = {
  amountDueCents: number
  subtotalCents: number
  currency: string
  prorationDate: number
  lines: Array<{ description: string; amountCents: number; proration: boolean }>
}

const STACKABLE_ADDONS = new Set(['addon_streaming', 'addon_studio_prompts', 'addon_extra_worlds'])

function formatMoney(cents: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency.toUpperCase() }).format(cents / 100)
  } catch {
    return `$${(cents / 100).toFixed(2)}`
  }
}

function addonSummary(addon: CatalogueItem): string {
  const parts: string[] = []
  if (typeof addon.limits.streamMinutes === 'number' && addon.limits.streamMinutes > 0) {
    parts.push(`+${Math.round(addon.limits.streamMinutes / 60)} streaming hrs/mo`)
  }
  if (typeof addon.limits.studioPromptsPerDay === 'number' && addon.limits.studioPromptsPerDay > 0) {
    parts.push(`+${addon.limits.studioPromptsPerDay} Studio prompts/day`)
  }
  if (typeof addon.limits.hyperfyInstances === 'number' && addon.limits.hyperfyInstances > 0) {
    parts.push(`+${addon.limits.hyperfyInstances} hosted worlds`)
  }
  if (typeof addon.limits.storageBytes === 'number' && addon.limits.storageBytes > 0) {
    parts.push(`+${Math.round(addon.limits.storageBytes / (1024 ** 3))} GB storage`)
  }
  if (addon.features.recording) parts.push('Recording')
  if (addon.features.custom_domain) parts.push('Custom domain')
  if (addon.features.analytics_export) parts.push('Analytics export')
  if (addon.features.cross_world_broadcast) parts.push('Cross-world broadcast')
  return parts.join(' · ') || 'Additional capacity'
}

export function ModularPlanCustomizer({
  catalogue,
  hasActiveSubscription,
  currentItems,
  onUpdated,
}: {
  catalogue: BillingCatalogue
  hasActiveSubscription: boolean
  currentItems: Array<{ key: string; quantity: number }>
  onUpdated: () => Promise<void>
}) {
  const api = useApi()
  const initialQuantities = useMemo(() => {
    const map: Record<string, number> = {}
    for (const item of currentItems) {
      if (item.key !== 'base') map[item.key] = item.quantity
    }
    return map
  }, [currentItems])

  const [quantities, setQuantities] = useState<Record<string, number>>(initialQuantities)
  const [preview, setPreview] = useState<ProrationPreview | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const desiredItems = useMemo(() => {
    const list: Array<{ key: string; quantity: number }> = [{ key: 'base', quantity: 1 }]
    for (const addon of catalogue.addons) {
      const qty = quantities[addon.key] ?? 0
      if (qty > 0 && addon.available) list.push({ key: addon.key, quantity: qty })
    }
    return list
  }, [catalogue.addons, quantities])

  const setAddonQty = (key: string, next: number) => {
    setPreview(null)
    setError(null)
    setNotice(null)
    setQuantities((prev) => ({ ...prev, [key]: Math.max(0, Math.min(5, next)) }))
  }

  const applyBundle = (bundle: CatalogueBundle) => {
    const next: Record<string, number> = {}
    for (const item of bundle.items) {
      if (item.key !== 'base') next[item.key] = item.quantity
    }
    setQuantities(next)
    setPreview(null)
    setError(null)
    setNotice(null)
  }

  const startCheckout = async (payload: { bundle?: string; items?: Array<{ key: string; quantity: number }> }, key: string) => {
    setBusy(key)
    setError(null)
    try {
      const res = await api.createModularCheckout(payload)
      window.location.href = requireSafeHttpUrl(res.url, 'billing URL')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start checkout.')
      setBusy(null)
    }
  }

  const runPreview = async () => {
    setBusy('preview')
    setError(null)
    setNotice(null)
    try {
      const res = await api.previewSubscriptionItems(desiredItems)
      setPreview(res.preview)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not calculate proration preview.')
    } finally {
      setBusy(null)
    }
  }

  const confirmUpdate = async () => {
    setBusy('confirm')
    setError(null)
    try {
      await api.updateSubscriptionItems(desiredItems, preview?.prorationDate)
      setPreview(null)
      setNotice('Your plan add-ons have been updated.')
      await onUpdated()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update your subscription.')
    } finally {
      setBusy(null)
    }
  }

  const estimatedMonthlyCents = useMemo(() => {
    if (!catalogue.base?.price) return null
    let sum = catalogue.base.price.amountCents
    for (const addon of catalogue.addons) {
      const qty = quantities[addon.key] ?? 0
      if (qty > 0 && addon.price) sum += addon.price.amountCents * qty
    }
    return { cents: sum, currency: catalogue.base.price.currency }
  }, [catalogue.base, catalogue.addons, quantities])

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 sm:p-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-medium text-white">Starter bundles</h3>
            <p className="text-xs text-gray-400">Pick a ready-made bundle or customize add-ons below.</p>
          </div>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {catalogue.bundles.map((bundle) => {
            const pLabel = priceLabel(bundle.price)
            return (
              <div key={bundle.key} className="flex flex-col rounded-lg border border-gray-800 bg-gray-950 p-4">
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-base font-semibold text-white">{bundle.label}</span>
                  <span className="text-sm text-gray-300">{pLabel ?? (bundle.available ? '' : 'Coming soon')}</span>
                </div>
                <ul className="mt-2 flex-1 space-y-1 text-xs text-gray-400">
                  {planFeatures(bundle.limits as any).map((f) => <li key={f}>{f}</li>)}
                </ul>
                <div className="mt-4">
                  {bundle.available ? (
                    hasActiveSubscription ? (
                      <button
                        type="button"
                        onClick={() => applyBundle(bundle)}
                        className="w-full rounded-md border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-600 hover:text-white"
                      >
                        Select {bundle.label} preset
                      </button>
                    ) : (
                      <PrimaryButton
                        type="button"
                        disabled={busy === `bundle:${bundle.key}`}
                        onClick={() => startCheckout({ bundle: bundle.key }, `bundle:${bundle.key}`)}
                        className="w-full"
                      >
                        {busy === `bundle:${bundle.key}` ? 'Redirecting…' : `Choose ${bundle.label}`}
                      </PrimaryButton>
                    )
                  ) : (
                    <p className="text-xs text-gray-500">Not available yet.</p>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 sm:p-6">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-medium text-white">Customize your plan</h3>
            <p className="text-xs text-gray-400">
              Starts with {catalogue.base?.label ?? 'Virvi Base'}
              {catalogue.base?.price ? ` (${priceLabel(catalogue.base.price)})` : ''}. Add only what you use.
            </p>
          </div>
          {estimatedMonthlyCents && (
            <Badge tone="info">
              {formatMoney(estimatedMonthlyCents.cents, estimatedMonthlyCents.currency)}/mo
            </Badge>
          )}
        </div>

        <div className="divide-y divide-gray-800 rounded-md border border-gray-800 bg-gray-950">
          {catalogue.addons.map((addon) => {
            const qty = quantities[addon.key] ?? 0
            const stackable = STACKABLE_ADDONS.has(addon.key)
            return (
              <div key={addon.key} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-white">{addon.label}</span>
                    {addon.price && <span className="text-xs text-gray-400">{priceLabel(addon.price)}</span>}
                    {!addon.available && <Badge tone="neutral">Coming soon</Badge>}
                  </div>
                  <p className="mt-0.5 text-xs text-gray-400">{addonSummary(addon)}</p>
                </div>
                {addon.available && (
                  stackable ? (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={qty === 0 || !!busy}
                        aria-label={`Decrease ${addon.label}`}
                        onClick={() => setAddonQty(addon.key, qty - 1)}
                        className="h-7 w-7 rounded border border-gray-700 bg-gray-900 text-sm text-gray-200 hover:border-gray-600 disabled:opacity-40"
                      >
                        −
                      </button>
                      <span className="w-6 text-center text-sm text-white">{qty}</span>
                      <button
                        type="button"
                        disabled={qty >= 5 || !!busy}
                        aria-label={`Increase ${addon.label}`}
                        onClick={() => setAddonQty(addon.key, qty + 1)}
                        className="h-7 w-7 rounded border border-gray-700 bg-gray-900 text-sm text-gray-200 hover:border-gray-600 disabled:opacity-40"
                      >
                        +
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={!!busy}
                      aria-pressed={qty > 0}
                      onClick={() => setAddonQty(addon.key, qty > 0 ? 0 : 1)}
                      className={`rounded-md px-3 py-1 text-xs font-medium transition ${
                        qty > 0
                          ? 'bg-blue-500/20 text-blue-200 ring-1 ring-blue-400/50'
                          : 'border border-gray-700 bg-gray-900 text-gray-300 hover:text-white'
                      }`}
                    >
                      {qty > 0 ? 'Included' : 'Add'}
                    </button>
                  )
                )}
              </div>
            )
          })}
        </div>

        {error && <p className="mt-3 text-sm text-red-400" role="alert">{error}</p>}
        {notice && <p className="mt-3 text-sm text-emerald-300" role="status">{notice}</p>}

        {preview && (
          <div className="mt-4 rounded-md border border-blue-500/30 bg-blue-500/[0.06] p-4 text-sm">
            <p className="font-medium text-white">
              Prorated charge today: {formatMoney(preview.amountDueCents, preview.currency)}
            </p>
            {preview.lines.length > 0 && (
              <ul className="mt-2 space-y-1 text-xs text-gray-300">
                {preview.lines.map((line, idx) => (
                  <li key={idx} className="flex justify-between gap-3">
                    <span>{line.description}</span>
                    <span>{formatMoney(line.amountCents, preview.currency)}</span>
                  </li>
                ))}
              </ul>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <PrimaryButton type="button" disabled={busy === 'confirm'} onClick={confirmUpdate}>
                {busy === 'confirm' ? 'Updating…' : 'Confirm change'}
              </PrimaryButton>
              <button
                type="button"
                disabled={busy === 'confirm'}
                onClick={() => setPreview(null)}
                className="rounded px-3 py-1.5 text-xs text-gray-400 hover:text-white"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {!preview && (
          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            {hasActiveSubscription ? (
              <PrimaryButton type="button" disabled={busy === 'preview'} onClick={runPreview}>
                {busy === 'preview' ? 'Calculating proration…' : 'Preview proration'}
              </PrimaryButton>
            ) : (
              <PrimaryButton
                type="button"
                disabled={busy === 'custom'}
                onClick={() => startCheckout({ items: desiredItems }, 'custom')}
              >
                {busy === 'custom' ? 'Redirecting…' : 'Subscribe with selected add-ons'}
              </PrimaryButton>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
