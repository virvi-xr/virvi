'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { AD_SHAPES, type AdAudience, type AdShape, type AdVenueType } from '@virvixr/shared'
import { useAuth } from '@/lib/auth'
import {
  useApi,
  type AdCampaignBuyKind,
  type BuyerAdCampaign,
  type PublicAdInventory,
} from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { signinPath } from '@/lib/landing-route'
import { Badge, TableScroll, type Tone } from '@/components/ui'
import { LanguagePicker } from '@/components/LanguagePicker'
import { EarlyAccessForm } from '../_landing/EarlyAccessForm'

type CreativeDraft = { shape: AdShape; kind: 'image' | 'video'; url: string }

const INPUT_CLASS =
  'w-full rounded-lg border border-gray-800 bg-gray-900 px-3.5 py-2 text-sm text-white outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/40'

function fmtUsd(cents: number): string {
  return `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function statusTone(status: BuyerAdCampaign['status'], reviewStatus: BuyerAdCampaign['reviewStatus']): Tone {
  if (reviewStatus === 'rejected') return 'danger'
  switch (status) {
    case 'active':
      return 'success'
    case 'pending_review':
      return 'info'
    case 'pending_payment':
    case 'paused':
      return 'warning'
    case 'refunded':
      return 'danger'
    default:
      return 'neutral'
  }
}

export function AdvertiseClient() {
  const { t } = useI18n()
  const { user, loading: authLoading } = useAuth()
  const api = useApi()
  const searchParams = useSearchParams()

  const paidReturn = searchParams.get('paid') === '1'
  const cancelledReturn = searchParams.get('cancelled') === '1'
  const isFullAccount = Boolean(user && !user.trial)

  const [inventory, setInventory] = useState<PublicAdInventory | null>(null)
  const [loadingInventory, setLoadingInventory] = useState(true)
  const [campaigns, setCampaigns] = useState<BuyerAdCampaign[]>([])
  const [loadingCampaigns, setLoadingCampaigns] = useState(false)
  const [busyCampaignId, setBusyCampaignId] = useState<string | null>(null)

  // Builder state
  const [buyKind, setBuyKind] = useState<AdCampaignBuyKind>('network')
  const [selectedVenues, setSelectedVenues] = useState<AdVenueType[]>([])
  const [selectedSpaceIds, setSelectedSpaceIds] = useState<string[]>([])
  const [name, setName] = useState('')
  const [clickUrl, setClickUrl] = useState('')
  const [audience, setAudience] = useState<AdAudience>('family')
  const [budgetDollars, setBudgetDollars] = useState('150')
  const [rentalWeeks, setRentalWeeks] = useState(2)
  const [creatives, setCreatives] = useState<CreativeDraft[]>([
    { shape: '16:9', kind: 'image', url: '' },
  ])
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [teamModalOpen, setTeamModalOpen] = useState(false)

  useEffect(() => {
    let active = true
    setLoadingInventory(true)
    api
      .getPublicAdInventory()
      .then((res) => {
        if (!active) return
        setInventory(res.inventory)
        setRentalWeeks(res.inventory.minRentalWeeks)
      })
      .catch(() => {
        if (active) setInventory(null)
      })
      .finally(() => {
        if (active) setLoadingInventory(false)
      })
    return () => {
      active = false
    }
  }, [api])

  const loadCampaigns = useCallback(async () => {
    if (!isFullAccount) {
      setCampaigns([])
      return
    }
    setLoadingCampaigns(true)
    try {
      const res = await api.listMyAdCampaigns()
      setCampaigns(res.campaigns)
    } catch {
      // keep existing state on transient error
    } finally {
      setLoadingCampaigns(false)
    }
  }, [api, isFullAccount])

  useEffect(() => {
    if (!authLoading && isFullAccount) {
      void loadCampaigns()
    }
  }, [authLoading, isFullAccount, loadCampaigns])

  const rentalEligibleSpaces = useMemo(
    () => (inventory?.spaces ?? []).filter((s) => s.rentalEligible && (s.weeklyRentalCents ?? 0) > 0),
    [inventory],
  )

  const visibleSpaces = useMemo(
    () => (buyKind === 'weekly_rental' ? rentalEligibleSpaces : (inventory?.spaces ?? [])),
    [buyKind, inventory, rentalEligibleSpaces],
  )

  const toggleVenue = (vt: AdVenueType) => {
    setSelectedVenues((prev) => (prev.includes(vt) ? prev.filter((x) => x !== vt) : [...prev, vt]))
  }

  const toggleSpace = (id: string) => {
    setSelectedSpaceIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const updateCreative = (index: number, patch: Partial<CreativeDraft>) => {
    setCreatives((prev) => prev.map((c, idx) => (idx === index ? { ...c, ...patch } : c)))
  }

  const addCreative = () => {
    setCreatives((prev) => (prev.length >= 8 ? prev : [...prev, { shape: '1:1', kind: 'image', url: '' }]))
  }

  const removeCreative = (index: number) => {
    setCreatives((prev) => (prev.length <= 1 ? prev : prev.filter((_, idx) => idx !== index)))
  }

  // Live client-side estimate matching server pricing rules
  const estimate = useMemo(() => {
    const floor = inventory?.floorCpmCents ?? 800
    const defaultCpm = inventory?.startingNetworkCpmCents ?? 1200
    const parsedBudgetCents = Math.round(Number(budgetDollars) * 100)
    const safeBudgetCents = Number.isFinite(parsedBudgetCents) && parsedBudgetCents > 0 ? parsedBudgetCents : 0

    if (buyKind === 'network') {
      const matchingSpaces = (inventory?.spaces ?? []).filter(
        (s) => selectedVenues.length === 0 || selectedVenues.includes(s.venueType),
      )
      const venues = (inventory?.venues ?? []).filter(
        (v) => selectedVenues.length === 0 || selectedVenues.includes(v.venueType),
      )
      const totalW = venues.reduce((sum, v) => sum + v.weeklyOnScreenViews, 0)
      const cpm =
        venues.length === 0
          ? defaultCpm
          : totalW > 0
            ? Math.max(
                floor,
                Math.round(venues.reduce((sum, v) => sum + v.networkCpmCents * v.weeklyOnScreenViews, 0) / totalW),
              )
            : Math.max(
                floor,
                Math.round(venues.reduce((sum, v) => sum + v.networkCpmCents, 0) / venues.length),
              )
      const views = safeBudgetCents > 0 ? Math.max(1000, Math.round((safeBudgetCents / cpm) * 1000)) : 0
      return {
        cpmCents: cpm,
        matchingSpaces: matchingSpaces.length,
        estimatedViews: views,
        totalCents: safeBudgetCents,
      }
    }

    const picked = visibleSpaces.filter((s) => selectedSpaceIds.includes(s.elementId))
    if (buyKind === 'specific_spaces') {
      const totalW = picked.reduce((sum, s) => sum + s.weeklyOnScreenViews, 0)
      const cpm =
        picked.length === 0
          ? defaultCpm
          : totalW > 0
            ? Math.max(
                floor,
                Math.round(picked.reduce((sum, s) => sum + s.specificCpmCents * s.weeklyOnScreenViews, 0) / totalW),
              )
            : Math.max(
                floor,
                Math.round(picked.reduce((sum, s) => sum + s.specificCpmCents, 0) / picked.length),
              )
      const views = safeBudgetCents > 0 ? Math.max(1000, Math.round((safeBudgetCents / cpm) * 1000)) : 0
      return {
        cpmCents: cpm,
        matchingSpaces: picked.length,
        estimatedViews: views,
        totalCents: safeBudgetCents,
      }
    }

    // weekly_rental
    const totalCents = picked.reduce((sum, s) => sum + (s.weeklyRentalCents ?? 0), 0) * rentalWeeks
    const cpm =
      picked.length === 0
        ? defaultCpm
        : Math.max(floor, Math.round(picked.reduce((sum, s) => sum + s.specificCpmCents, 0) / picked.length))
    const views = Math.round(picked.reduce((sum, s) => sum + s.weeklyOnScreenViews, 0) * rentalWeeks)
    return {
      cpmCents: cpm,
      matchingSpaces: picked.length,
      estimatedViews: views,
      totalCents,
    }
  }, [inventory, buyKind, selectedVenues, selectedSpaceIds, visibleSpaces, budgetDollars, rentalWeeks])

  const handleLaunch = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')

    const minUsd = (inventory?.minBudgetCents ?? 2500) / 100
    const maxUsd = (inventory?.maxBudgetCents ?? 5_000_000) / 100

    const trimmedName = name.trim()
    const trimmedClick = clickUrl.trim()
    const validCreatives = creatives
      .map((c) => ({ ...c, url: c.url.trim() }))
      .filter((c) => c.url.length > 0)

    if (!trimmedName || !trimmedClick.startsWith('https://') || validCreatives.length === 0) {
      setError(t('advertise.errMissingFields'))
      return
    }
    if ((buyKind === 'specific_spaces' || buyKind === 'weekly_rental') && selectedSpaceIds.length === 0) {
      setError(t('advertise.errSelectSpace'))
      return
    }
    if (
      buyKind !== 'weekly_rental' &&
      (estimate.totalCents < (inventory?.minBudgetCents ?? 2500) ||
        estimate.totalCents > (inventory?.maxBudgetCents ?? 5_000_000))
    ) {
      setError(t('advertise.errBudgetRange', { min: String(minUsd), max: maxUsd.toLocaleString('en-US') }))
      return
    }

    setSubmitting(true)
    try {
      const res = await api.createAdCampaignCheckout({
        name: trimmedName,
        clickUrl: trimmedClick,
        buyKind,
        ...(buyKind === 'network' ? { venueTypes: selectedVenues } : { targetElementIds: selectedSpaceIds }),
        audience,
        ...(buyKind === 'weekly_rental' ? { rentalWeeks } : { budgetCents: estimate.totalCents }),
        creatives: validCreatives,
      })
      window.location.assign(res.url)
    } catch (err: any) {
      setError(err?.message || t('common.somethingWentWrong'))
      setSubmitting(false)
    }
  }

  const handleTogglePause = async (c: BuyerAdCampaign) => {
    setBusyCampaignId(c.id)
    try {
      const res =
        c.status === 'paused' ? await api.resumeAdCampaign(c.id) : await api.pauseAdCampaign(c.id)
      setCampaigns((prev) => prev.map((item) => (item.id === c.id ? res.campaign : item)))
    } catch (err: any) {
      setError(err?.message || t('common.somethingWentWrong'))
    } finally {
      setBusyCampaignId(null)
    }
  }

  const minBudgetUsd = Math.round((inventory?.minBudgetCents ?? 2500) / 100)
  const maxBudgetUsd = Math.round((inventory?.maxBudgetCents ?? 5_000_000) / 100)
  const minWeeks = inventory?.minRentalWeeks ?? 2
  const maxWeeks = inventory?.maxRentalWeeks ?? 12

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100">
      {/* Top public nav */}
      <header className="border-b border-gray-800/80 bg-gray-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-4 px-4 py-4 sm:px-6">
          <Link href="/" className="shrink-0">
            <img src="/virvi-logo-light.svg" alt="Virvi" className="h-7 w-auto" />
          </Link>
          <Link href="/" className="text-sm text-gray-400 hover:text-white">
            {t('common.backToVirvi')}
          </Link>
          <div className="ml-auto flex items-center gap-3">
            <LanguagePicker compact placement="down" align="right" id="advertise-lang-select" />
            <button
              type="button"
              onClick={() => setTeamModalOpen(true)}
              className="rounded-lg border border-gray-700 px-3 py-1.5 text-sm font-medium text-gray-200 hover:bg-gray-800"
            >
              {t('advertise.talkToTeam')}
            </button>
            {isFullAccount ? (
              <Link
                href="/scenes"
                className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-blue-500"
              >
                {t('advertise.openDashboard')}
              </Link>
            ) : (
              <Link
                href={signinPath('/advertise')}
                className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-sm font-semibold text-white hover:bg-blue-500"
              >
                {t('auth.signIn')}
              </Link>
            )}
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-6xl space-y-12 px-4 py-10 sm:px-6 sm:py-14">
        {/* Post-checkout banners */}
        {paidReturn && (
          <div role="status" className="rounded-xl border border-emerald-700/60 bg-emerald-950/40 p-5">
            <p className="font-semibold text-emerald-300">{t('advertise.paidBannerTitle')}</p>
            <p className="mt-1 text-sm text-emerald-100/90">{t('advertise.paidBannerBody')}</p>
          </div>
        )}
        {cancelledReturn && (
          <div role="status" className="rounded-xl border border-amber-700/60 bg-amber-950/30 p-4 text-sm text-amber-200">
            {t('advertise.cancelledBanner')}
          </div>
        )}

        {/* Hero */}
        <section className="space-y-6">
          <div className="max-w-3xl space-y-3">
            <p className="text-sm font-semibold uppercase tracking-wider text-blue-300">
              {t('advertise.eyebrow')}
            </p>
            <h1 className="text-3xl font-bold tracking-tight text-white sm:text-5xl">
              {t('advertise.title')}
            </h1>
            <p className="text-base leading-relaxed text-gray-300 sm:text-lg">
              {t('advertise.subtitle')}
            </p>
          </div>

          {/* Live network stats */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-gray-800 bg-gray-900/70 p-4">
              <p className="text-xs font-medium uppercase tracking-wider text-gray-400">
                {t('advertise.statSpaces')}
              </p>
              <p className="mt-1 text-2xl font-bold text-white">
                {loadingInventory ? '—' : (inventory?.totalSpaces ?? 0).toLocaleString('en-US')}
              </p>
            </div>
            <div className="rounded-xl border border-gray-800 bg-gray-900/70 p-4">
              <p className="text-xs font-medium uppercase tracking-wider text-gray-400">
                {t('advertise.statWeeklyViews')}
              </p>
              <p className="mt-1 text-2xl font-bold text-white">
                {loadingInventory ? '—' : (inventory?.totalWeeklyOnScreenViews ?? 0).toLocaleString('en-US')}
              </p>
            </div>
            <div className="rounded-xl border border-gray-800 bg-gray-900/70 p-4">
              <p className="text-xs font-medium uppercase tracking-wider text-gray-400">
                {t('advertise.statStartingCpm')}
              </p>
              <p className="mt-1 text-2xl font-bold text-white">
                {loadingInventory ? '—' : fmtUsd(inventory?.startingNetworkCpmCents ?? 1200)}
              </p>
            </div>
            <div className="rounded-xl border border-gray-800 bg-gray-900/70 p-4">
              <p className="text-xs font-medium uppercase tracking-wider text-gray-400">
                {t('advertise.statCreatorShare')}
              </p>
              <p className="mt-1 text-2xl font-bold text-emerald-300">
                {Math.round((inventory?.ownerShare ?? 0.9) * 100)}%
              </p>
            </div>
          </div>
        </section>

        {/* Live venue rate card */}
        <section className="space-y-4">
          <div>
            <h2 className="text-xl font-bold text-white">{t('advertise.ratesTitle')}</h2>
            <p className="mt-1 text-sm text-gray-400">{t('advertise.ratesSubtitle')}</p>
          </div>
          {loadingInventory ? (
            <p className="text-sm text-gray-400">{t('advertise.loading')}</p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {(inventory?.venues ?? []).map((v) => (
                <div
                  key={v.venueType}
                  className="rounded-xl border border-gray-800 bg-gray-900/60 p-4 flex flex-col justify-between gap-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-white">{v.label}</span>
                    <span className="text-lg font-bold text-blue-300">{fmtUsd(v.networkCpmCents)}</span>
                  </div>
                  <p className="text-xs text-gray-400">{t('advertise.ratesCpmSuffix')}</p>
                  <div className="mt-1 flex items-center justify-between text-xs text-gray-400">
                    <span>{t('advertise.ratesSpacesCount', { count: String(v.spaceCount) })}</span>
                    <span>
                      {t('advertise.ratesWeeklyViews', {
                        views: v.weeklyOnScreenViews.toLocaleString('en-US'),
                      })}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Self-Serve Campaign Builder */}
        <section className="space-y-4">
          <div>
            <h2 className="text-2xl font-bold text-white">{t('advertise.builderTitle')}</h2>
            <p className="mt-1 text-sm text-gray-400">{t('advertise.builderSubtitle')}</p>
          </div>

          <form onSubmit={handleLaunch} className="grid gap-6 lg:grid-cols-3">
            <div className="space-y-6 lg:col-span-2">
              {/* Buy Kind Selector */}
              <div className="rounded-xl border border-gray-800 bg-gray-900/60 p-5 space-y-3">
                <p className="text-sm font-semibold text-white">{t('advertise.buyKindLabel')}</p>
                <div className="grid gap-3 sm:grid-cols-3">
                  {(['network', 'specific_spaces', 'weekly_rental'] as const).map((kind) => {
                    const active = buyKind === kind
                    return (
                      <button
                        key={kind}
                        type="button"
                        aria-pressed={active}
                        onClick={() => {
                          setBuyKind(kind)
                          setSelectedSpaceIds([])
                          setError('')
                        }}
                        className={`rounded-lg border p-3.5 text-left transition ${
                          active
                            ? 'border-blue-500 bg-blue-950/50 text-white'
                            : 'border-gray-800 bg-gray-950/60 text-gray-300 hover:border-gray-700'
                        }`}
                      >
                        <p className="text-sm font-semibold">{t(`advertise.buyKind.${kind}`)}</p>
                        <p className="mt-1 text-xs text-gray-400">{t(`advertise.buyKind.${kind}Desc`)}</p>
                      </button>
                    )
                  })}
                </div>
              </div>

              {/* Targeting: Venue categories OR Specific Spaces */}
              <div className="rounded-xl border border-gray-800 bg-gray-900/60 p-5 space-y-4">
                {buyKind === 'network' ? (
                  <div className="space-y-3">
                    <p className="text-sm font-semibold text-white">{t('advertise.venuesSelectLabel')}</p>
                    <div className="flex flex-wrap gap-2">
                      {(inventory?.venues ?? []).map((v) => {
                        const checked = selectedVenues.includes(v.venueType)
                        return (
                          <button
                            key={v.venueType}
                            type="button"
                            aria-pressed={checked}
                            onClick={() => toggleVenue(v.venueType)}
                            className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                              checked
                                ? 'border-blue-500 bg-blue-600/20 text-blue-200'
                                : 'border-gray-700 bg-gray-950 text-gray-300 hover:border-gray-600'
                            }`}
                          >
                            {v.label} · {fmtUsd(v.networkCpmCents)}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <p className="text-sm font-semibold text-white">{t('advertise.spacesSelectLabel')}</p>
                    {visibleSpaces.length === 0 ? (
                      <p className="text-sm text-gray-400">
                        {buyKind === 'weekly_rental'
                          ? t('advertise.rentalsEmpty')
                          : t('advertise.spacesEmpty')}
                      </p>
                    ) : (
                      <TableScroll label={t('advertise.spacesTableRegion')}>
                        <table className="w-full min-w-[540px] text-left text-sm">
                          <thead className="border-b border-gray-800 text-xs uppercase text-gray-400">
                            <tr>
                              <th className="py-2 pr-3">{t('advertise.spaceColScene')}</th>
                              <th className="py-2 pr-3">{t('advertise.spaceColVenue')}</th>
                              <th className="py-2 pr-3">{t('advertise.spaceColShape')}</th>
                              <th className="py-2 pr-3">{t('advertise.spaceColTraffic')}</th>
                              <th className="py-2 text-right">{t('advertise.spaceColRate')}</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-800/70">
                            {visibleSpaces.map((sp) => {
                              const picked = selectedSpaceIds.includes(sp.elementId)
                              return (
                                <tr key={sp.elementId} className={picked ? 'bg-blue-950/30' : ''}>
                                  <td className="py-2.5 pr-3">
                                    <label className="flex cursor-pointer items-center gap-2.5">
                                      <input
                                        type="checkbox"
                                        checked={picked}
                                        onChange={() => toggleSpace(sp.elementId)}
                                        className="h-4 w-4 rounded border-gray-600 bg-gray-800 accent-blue-500"
                                      />
                                      <span>
                                        <span className="font-medium text-white">{sp.sceneName}</span>
                                        <span className="block text-xs text-gray-400">{sp.elementName}</span>
                                      </span>
                                    </label>
                                  </td>
                                  <td className="py-2.5 pr-3 capitalize text-gray-300">{sp.venueType}</td>
                                  <td className="py-2.5 pr-3 text-xs text-gray-300">
                                    {sp.shape} · {sp.formats}
                                  </td>
                                  <td className="py-2.5 pr-3 text-gray-300">
                                    {sp.weeklyOnScreenViews.toLocaleString('en-US')}
                                  </td>
                                  <td className="py-2.5 text-right font-semibold text-blue-300">
                                    {buyKind === 'weekly_rental'
                                      ? sp.weeklyRentalCents
                                        ? `${fmtUsd(sp.weeklyRentalCents)}/wk`
                                        : t('advertise.rentalNotEligible')
                                      : `${fmtUsd(sp.specificCpmCents)} CPM`}
                                  </td>
                                </tr>
                              )
                            })}
                          </tbody>
                        </table>
                      </TableScroll>
                    )}
                  </div>
                )}
              </div>

              {/* Campaign Details & Budget */}
              <div className="rounded-xl border border-gray-800 bg-gray-900/60 p-5 space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="adv-name" className="mb-1 block text-xs font-medium text-gray-300">
                      {t('advertise.fieldName')}
                    </label>
                    <input
                      id="adv-name"
                      type="text"
                      maxLength={120}
                      required
                      placeholder={t('advertise.fieldNamePlaceholder')}
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      className={INPUT_CLASS}
                    />
                  </div>
                  <div>
                    <label htmlFor="adv-click-url" className="mb-1 block text-xs font-medium text-gray-300">
                      {t('advertise.fieldClickUrl')}
                    </label>
                    <input
                      id="adv-click-url"
                      type="url"
                      required
                      placeholder={t('advertise.fieldClickUrlPlaceholder')}
                      value={clickUrl}
                      onChange={(e) => setClickUrl(e.target.value)}
                      className={INPUT_CLASS}
                    />
                  </div>
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="adv-audience" className="mb-1 block text-xs font-medium text-gray-300">
                      {t('advertise.fieldAudience')}
                    </label>
                    <select
                      id="adv-audience"
                      value={audience}
                      onChange={(e) => setAudience(e.target.value as AdAudience)}
                      className={INPUT_CLASS}
                    >
                      <option value="family">{t('advertise.audienceFamily')}</option>
                      <option value="mature">{t('advertise.audienceMature')}</option>
                    </select>
                  </div>

                  {buyKind === 'weekly_rental' ? (
                    <div>
                      <label htmlFor="adv-weeks" className="mb-1 block text-xs font-medium text-gray-300">
                        {t('advertise.fieldWeeks')}
                      </label>
                      <select
                        id="adv-weeks"
                        value={rentalWeeks}
                        onChange={(e) => setRentalWeeks(Number(e.target.value))}
                        className={INPUT_CLASS}
                      >
                        {Array.from({ length: maxWeeks - minWeeks + 1 }, (_, i) => minWeeks + i).map((w) => (
                          <option key={w} value={w}>
                            {t('advertise.weeksOption', { weeks: String(w) })}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <div>
                      <label htmlFor="adv-budget" className="mb-1 block text-xs font-medium text-gray-300">
                        {t('advertise.fieldBudget')}
                      </label>
                      <input
                        id="adv-budget"
                        type="number"
                        min={minBudgetUsd}
                        max={maxBudgetUsd}
                        step="5"
                        required
                        value={budgetDollars}
                        onChange={(e) => setBudgetDollars(e.target.value)}
                        className={INPUT_CLASS}
                      />
                      <p className="mt-1 text-xs text-gray-400">
                        {t('advertise.budgetHint', {
                          min: String(minBudgetUsd),
                          max: maxBudgetUsd.toLocaleString('en-US'),
                        })}
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* Creatives */}
              <div className="rounded-xl border border-gray-800 bg-gray-900/60 p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold text-white">{t('advertise.creativesHeading')}</p>
                    <p className="text-xs text-gray-400">{t('advertise.creativesHint')}</p>
                  </div>
                  {creatives.length < 8 && (
                    <button
                      type="button"
                      onClick={addCreative}
                      className="rounded-lg border border-gray-700 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-800"
                    >
                      {t('advertise.addCreative')}
                    </button>
                  )}
                </div>

                <div className="space-y-3">
                  {creatives.map((c, idx) => (
                    <div key={idx} className="grid gap-2.5 sm:grid-cols-[110px_110px_1fr_auto] items-center">
                      <select
                        aria-label={`${t('advertise.creativeShapeLabel')} ${idx + 1}`}
                        value={c.shape}
                        onChange={(e) => updateCreative(idx, { shape: e.target.value as AdShape })}
                        className={INPUT_CLASS}
                      >
                        {AD_SHAPES.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label={`${t('advertise.creativeKindLabel')} ${idx + 1}`}
                        value={c.kind}
                        onChange={(e) => updateCreative(idx, { kind: e.target.value as 'image' | 'video' })}
                        className={INPUT_CLASS}
                      >
                        <option value="image">{t('advertise.kindImage')}</option>
                        <option value="video">{t('advertise.kindVideo')}</option>
                      </select>
                      <input
                        type="url"
                        required
                        aria-label={`${t('advertise.creativeUrlLabel')} ${idx + 1}`}
                        placeholder={t('advertise.creativeUrlPlaceholder')}
                        value={c.url}
                        onChange={(e) => updateCreative(idx, { url: e.target.value })}
                        className={INPUT_CLASS}
                      />
                      {creatives.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeCreative(idx)}
                          className="rounded-lg border border-gray-700 px-2.5 py-2 text-xs text-gray-300 hover:bg-gray-800"
                        >
                          {t('common.remove')}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {/* Sticky Order Summary Card */}
            <aside className="lg:sticky lg:top-6 h-fit rounded-xl border border-blue-800/60 bg-gray-900/90 p-5 space-y-5">
              <h3 className="text-lg font-bold text-white">{t('advertise.summaryHeading')}</h3>

              <dl className="space-y-2.5 text-sm">
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-gray-400">{t('advertise.summaryRate')}</dt>
                  <dd className="font-semibold text-white">{fmtUsd(estimate.cpmCents)} CPM</dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-gray-400">{t('advertise.summarySpaces')}</dt>
                  <dd className="font-semibold text-white">{estimate.matchingSpaces.toLocaleString('en-US')}</dd>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <dt className="text-gray-400">{t('advertise.summaryViews')}</dt>
                  <dd className="font-semibold text-blue-300">
                    ~{estimate.estimatedViews.toLocaleString('en-US')}
                  </dd>
                </div>
                <div className="flex items-center justify-between gap-2 border-t border-gray-800 pt-3">
                  <dt className="font-semibold text-white">{t('advertise.summaryTotal')}</dt>
                  <dd className="text-xl font-bold text-white">{fmtUsd(estimate.totalCents)}</dd>
                </div>
              </dl>

              <div className="space-y-1.5 text-xs text-gray-400">
                <p>{t('advertise.summaryCreatorNote')}</p>
                <p>{t('advertise.summaryReviewNote')}</p>
              </div>

              {error && (
                <p role="alert" className="rounded-lg border border-red-800/70 bg-red-950/40 p-3 text-xs text-red-300">
                  {error}
                </p>
              )}

              {isFullAccount ? (
                <button
                  type="submit"
                  disabled={submitting}
                  className="clip-corner w-full bg-accent py-3 text-sm font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50"
                >
                  {submitting ? t('advertise.launching') : t('advertise.launchCta')}
                </button>
              ) : (
                <div className="space-y-2.5">
                  <Link
                    href={signinPath('/advertise')}
                    className="clip-corner block w-full bg-accent py-3 text-center text-sm font-semibold text-accent-ink hover:bg-accent-hover"
                  >
                    {t('advertise.signInToLaunch')}
                  </Link>
                  <p className="text-xs text-gray-400">{t('advertise.signInNote')}</p>
                </div>
              )}

              <div className="border-t border-gray-800 pt-3 text-xs text-gray-400 space-y-2">
                <p>{t('advertise.orManaged')}</p>
                <button
                  type="button"
                  onClick={() => setTeamModalOpen(true)}
                  className="text-blue-300 underline underline-offset-2 hover:text-blue-200"
                >
                  {t('advertise.talkToTeam')}
                </button>
              </div>
            </aside>
          </form>
        </section>

        {/* Signed-in Buyer Campaigns & Live 4-Level Delivery Reports */}
        {isFullAccount && (
          <section className="space-y-4 border-t border-gray-800 pt-10">
            <div>
              <h2 className="text-2xl font-bold text-white">{t('advertise.myCampaignsTitle')}</h2>
              <p className="mt-1 text-sm text-gray-400">{t('advertise.myCampaignsSubtitle')}</p>
            </div>

            {loadingCampaigns ? (
              <p className="text-sm text-gray-400">{t('advertise.loading')}</p>
            ) : campaigns.length === 0 ? (
              <div className="rounded-xl border border-gray-800 bg-gray-900/40 p-6 text-sm text-gray-400">
                {t('advertise.myCampaignsEmpty')}
              </div>
            ) : (
              <div className="space-y-4">
                {campaigns.map((c) => {
                  const pct =
                    c.estimatedViews > 0
                      ? Math.min(100, Math.round((c.deliveredViews / c.estimatedViews) * 100))
                      : 0
                  const canToggle =
                    c.status === 'active' ||
                    c.status === 'paused' ||
                    c.status === 'pending_review'
                  return (
                    <div
                      key={c.id}
                      className="rounded-xl border border-gray-800 bg-gray-900/60 p-5 space-y-4"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-lg font-bold text-white">{c.name}</h3>
                            <Badge tone={statusTone(c.status, c.reviewStatus)}>
                              {t(`advertise.status.${c.status}`)}
                            </Badge>
                            <Badge tone="neutral">{t(`advertise.buyKind.${c.buyKind}`)}</Badge>
                          </div>
                          <p className="text-xs text-gray-400 break-all">{c.clickUrl}</p>
                          {c.reviewStatus === 'rejected' && c.rejectReason && (
                            <p className="text-xs text-red-300">
                              {t('advertise.reviewRejected', { reason: c.rejectReason })}
                            </p>
                          )}
                        </div>
                        {canToggle && c.reviewStatus !== 'rejected' && (
                          <button
                            type="button"
                            disabled={busyCampaignId === c.id}
                            onClick={() => handleTogglePause(c)}
                            className="rounded-lg border border-gray-700 px-3.5 py-1.5 text-xs font-semibold text-gray-200 hover:bg-gray-800 disabled:opacity-50"
                          >
                            {c.status === 'paused'
                              ? t('advertise.resumeBtn')
                              : t('advertise.pauseBtn')}
                          </button>
                        )}
                      </div>

                      {/* Budget + CPM + Delivery Bar */}
                      <div className="grid gap-3 sm:grid-cols-4 text-xs">
                        <div className="rounded-lg bg-gray-950/70 p-3">
                          <span className="text-gray-400">{t('advertise.budgetLabel')}</span>
                          <p className="mt-0.5 text-sm font-semibold text-white">{fmtUsd(c.budgetCents)}</p>
                        </div>
                        <div className="rounded-lg bg-gray-950/70 p-3">
                          <span className="text-gray-400">{t('advertise.cpmLabel')}</span>
                          <p className="mt-0.5 text-sm font-semibold text-white">{fmtUsd(c.cpmCents)}</p>
                        </div>
                        <div className="rounded-lg bg-gray-950/70 p-3">
                          <span className="text-gray-400">{t('advertise.estSpendLabel')}</span>
                          <p className="mt-0.5 text-sm font-semibold text-emerald-300">
                            {fmtUsd(c.spentEstimateCents)} ({pct}%)
                          </p>
                        </div>
                        <div className="rounded-lg bg-gray-950/70 p-3">
                          <span className="text-gray-400">{t('advertise.avgLookLabel')}</span>
                          <p className="mt-0.5 text-sm font-semibold text-white">
                            {c.report.avgLookMs ? `${(c.report.avgLookMs / 1000).toFixed(1)}s` : '—'}
                          </p>
                        </div>
                      </div>

                      {/* 4-Level Verified Delivery Funnel */}
                      <div className="grid gap-3 sm:grid-cols-4">
                        {(
                          [
                            ['scene', t('landing.measure.l1.title')],
                            ['screen', t('landing.measure.l2.title')],
                            ['look', t('landing.measure.l3.title')],
                            ['click', t('landing.measure.l4.title')],
                          ] as const
                        ).map(([lvl, label], i) => (
                          <div
                            key={lvl}
                            className="rounded-lg border border-gray-800 bg-gray-950/60 p-3"
                          >
                            <p className="text-[11px] uppercase tracking-wider text-gray-400">
                              {t('landing.measure.levelLabel', { n: String(i + 1) })} · {label}
                            </p>
                            <p className="mt-1 text-xl font-bold text-white">
                              {c.report.totals[lvl].toLocaleString('en-US')}
                            </p>
                          </div>
                        ))}
                      </div>

                      {c.report.bySpace.length > 0 && (
                        <div className="space-y-2">
                          <p className="text-xs font-semibold uppercase tracking-wider text-gray-400">
                            {t('advertise.topSpacesTitle')}
                          </p>
                          <TableScroll label={t('advertise.spaceReportRegion')}>
                            <table className="w-full min-w-[420px] text-left text-xs">
                              <thead className="border-b border-gray-800 text-gray-400">
                                <tr>
                                  <th className="py-1.5 pr-3">{t('advertise.spaceColScene')}</th>
                                  <th className="py-1.5 pr-3 text-right">{t('landing.measure.l1.title')}</th>
                                  <th className="py-1.5 pr-3 text-right">{t('landing.measure.l2.title')}</th>
                                  <th className="py-1.5 pr-3 text-right">{t('landing.measure.l3.title')}</th>
                                  <th className="py-1.5 text-right">{t('landing.measure.l4.title')}</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-gray-800/60 text-gray-300">
                                {c.report.bySpace.map((sp) => (
                                  <tr key={sp.elementId}>
                                    <td className="py-1.5 pr-3 font-medium text-white">{sp.sceneName}</td>
                                    <td className="py-1.5 pr-3 text-right">{sp.scene.toLocaleString('en-US')}</td>
                                    <td className="py-1.5 pr-3 text-right">{sp.screen.toLocaleString('en-US')}</td>
                                    <td className="py-1.5 pr-3 text-right">{sp.look.toLocaleString('en-US')}</td>
                                    <td className="py-1.5 text-right">{sp.click.toLocaleString('en-US')}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </TableScroll>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </section>
        )}

        {/* 4-Level Verification Explainer */}
        <section className="rounded-2xl border border-gray-800 bg-gray-900/40 p-6 sm:p-8 space-y-4">
          <h2 className="text-xl font-bold text-white">{t('landing.measure.title')}</h2>
          <p className="text-sm text-gray-400">{t('landing.measure.subtitle')}</p>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="rounded-xl border border-gray-800 bg-gray-950/60 p-4 space-y-1">
                <p className="text-xs font-semibold uppercase tracking-wider text-blue-300">
                  {t('landing.measure.levelLabel', { n: String(n) })}
                </p>
                <p className="font-semibold text-white">{t(`landing.measure.l${n}.title` as any)}</p>
                <p className="text-xs text-gray-400">{t(`landing.measure.l${n}.text` as any)}</p>
              </div>
            ))}
          </div>
          <p className="text-xs text-gray-400">{t('landing.measure.walletNote')}</p>
        </section>

        {/* Branded Space Onramp */}
        <section className="rounded-2xl border border-blue-900/60 bg-gradient-to-br from-blue-950/40 to-gray-900/70 p-6 sm:p-8 flex flex-wrap items-center justify-between gap-6">
          <div className="max-w-xl space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-blue-300">
              {t('advertise.onrampEyebrow')}
            </p>
            <h2 className="text-2xl font-bold text-white">{t('advertise.onrampTitle')}</h2>
            <p className="text-sm text-gray-300">{t('advertise.onrampBody')}</p>
          </div>
          <div className="flex flex-wrap gap-3">
            <Link
              href="/try/scene"
              className="rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-500"
            >
              {t('advertise.onrampSceneCta')}
            </Link>
            <Link
              href="/ar/"
              className="rounded-lg border border-gray-700 px-4 py-2.5 text-sm font-semibold text-gray-200 hover:bg-gray-800"
            >
              {t('advertise.onrampArCta')}
            </Link>
          </div>
        </section>
      </div>

      <EarlyAccessForm open={teamModalOpen} onClose={() => setTeamModalOpen(false)} />
    </div>
  )
}
