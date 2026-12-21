'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import type {
  DclHolderSnapshotDto,
  DclHolderSnapshotPublicMode,
  DclItemSummaryDto,
  HoldersNetwork,
} from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import type { GiveawaySummary } from '@/lib/drops'
import {
  HOLDERS_COLLECTION_ITEM_ID,
  shortAddress,
  type HistoryFilterState,
  type HoldersFilterState,
} from '@/lib/dcl-holders'
import { ArrowUpRightIcon, CopyIcon } from '@/components/icons'

interface SnapshotsPanelProps {
  network: HoldersNetwork
  contractAddress: string
  itemId: string
  summary: DclItemSummaryDto
  activeTab: 'holders' | 'history'
  activeCount: number
  holdersFilters: HoldersFilterState
  historyFilters: HistoryFilterState
  createOpen: boolean
  onCloseCreate: () => void
  onFlashNotice: (msg: string) => void
  onError: (msg: string) => void
}

export function SnapshotsPanel({
  network,
  contractAddress,
  itemId,
  summary,
  activeTab,
  activeCount,
  holdersFilters,
  historyFilters,
  createOpen,
  onCloseCreate,
  onFlashNotice,
  onError,
}: SnapshotsPanelProps) {
  const { t, formatDateTime } = useI18n()
  const api = useApi()

  const [snapshots, setSnapshots] = useState<DclHolderSnapshotDto[]>([])
  const [giveaways, setGiveaways] = useState<GiveawaySummary[]>([])
  const [giveawaysAvailable, setGiveawaysAvailable] = useState(false)

  // Create form state
  const [title, setTitle] = useState('')
  const [isPublic, setIsPublic] = useState(false)
  const [publicMode, setPublicMode] = useState<DclHolderSnapshotPublicMode>('checker')
  const [saving, setSaving] = useState(false)

  // Per-snapshot UI state
  const [selectedGiveaway, setSelectedGiveaway] = useState<Record<string, string>>({})
  const [busyId, setBusyId] = useState<string | null>(null)
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null)
  const [createdGiveawayLink, setCreatedGiveawayLink] = useState<string | null>(null)

  const loadSnapshots = useCallback(async () => {
    try {
      const res = await api.listDclHolderSnapshots({ network, contractAddress, itemId })
      setSnapshots(res.snapshots)
    } catch {
      // Non-blocking
    }
  }, [api, network, contractAddress, itemId])

  useEffect(() => {
    if (!summary.canExport) return
    loadSnapshots()
  }, [summary.canExport, loadSnapshots])

  useEffect(() => {
    if (!summary.canExport) return
    let cancelled = false
    api.getGiveawayAvailability()
      .then((avail) => {
        if (cancelled) return
        setGiveawaysAvailable(avail.enabled)
        if (!avail.enabled) return
        return api.getGiveaways().then((r) => {
          if (!cancelled) setGiveaways(r.giveaways)
        })
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [api, summary.canExport])

  // Prefill snapshot title whenever the create form opens
  useEffect(() => {
    if (!createOpen) return
    const itemName =
      summary.itemName ??
      summary.collectionName ??
      (itemId === HOLDERS_COLLECTION_ITEM_ID ? shortAddress(contractAddress) : `Item #${itemId}`)
    const defaultTitle =
      activeTab === 'history' && historyFilters.firstN.trim()
        ? `${itemName} — First ${historyFilters.firstN.trim()} buyers`
        : activeTab === 'history'
          ? `${itemName} — Buyers`
          : `${itemName} — Holders`
    setTitle(defaultTitle)
    setIsPublic(false)
    setPublicMode('checker')
  }, [createOpen, summary.itemName, summary.collectionName, contractAddress, itemId, activeTab, historyFilters.firstN])

  if (!summary.canExport) return null

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (saving || activeCount === 0) return
    setSaving(true)
    try {
      const body: Record<string, unknown> =
        activeTab === 'holders'
          ? {
              view: 'holders',
              title: title.trim() || undefined,
              isPublic,
              publicMode,
              search: holdersFilters.search,
              minQuantity: holdersFilters.minQuantity,
              sort: holdersFilters.sort,
            }
          : {
              view: 'history',
              title: title.trim() || undefined,
              isPublic,
              publicMode,
              from: historyFilters.from || undefined,
              to: historyFilters.to || undefined,
              firstN: historyFilters.firstN || undefined,
              holding: historyFilters.holding,
              includeFreeMints: historyFilters.includeFreeMints,
              includeSecondary: historyFilters.includeSecondary,
              dedupeBuyers: historyFilters.dedupeBuyers,
              search: historyFilters.search,
            }
      const res = await api.createDclHolderSnapshot(contractAddress, itemId, body, network)
      setSnapshots((prev) => [res.snapshot, ...prev])
      onCloseCreate()
      onFlashNotice(
        t('itemHolders.snapshotSavedNotice', {
          title: res.snapshot.title,
          count: res.snapshot.walletCount,
        }),
      )
    } catch {
      onError(t('itemHolders.errGeneric'))
    } finally {
      setSaving(false)
    }
  }

  const handleTogglePublic = async (snap: DclHolderSnapshotDto) => {
    setBusyId(snap.id)
    try {
      const res = await api.updateDclHolderSnapshot(snap.id, { isPublic: !snap.isPublic })
      setSnapshots((prev) => prev.map((s) => (s.id === snap.id ? res.snapshot : s)))
    } catch {
      onError(t('itemHolders.errGeneric'))
    } finally {
      setBusyId(null)
    }
  }

  const handleModeChange = async (snap: DclHolderSnapshotDto, mode: DclHolderSnapshotPublicMode) => {
    setBusyId(snap.id)
    try {
      const res = await api.updateDclHolderSnapshot(snap.id, { publicMode: mode })
      setSnapshots((prev) => prev.map((s) => (s.id === snap.id ? res.snapshot : s)))
    } catch {
      onError(t('itemHolders.errGeneric'))
    } finally {
      setBusyId(null)
    }
  }

  const handleCopyLink = async (snap: DclHolderSnapshotDto) => {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://virvi.io'
    try {
      await navigator.clipboard.writeText(`${origin}${snap.publicPath}`)
      onFlashNotice(t('itemHolders.snapshotLinkCopied'))
    } catch {
      // Ignore clipboard failure
    }
  }

  const handleAttachGiveaway = async (snap: DclHolderSnapshotDto) => {
    const giveawayId = selectedGiveaway[snap.id]
    if (!giveawayId) return
    setBusyId(snap.id)
    try {
      const updated = await api.updateGiveaway(giveawayId, { allowlistSnapshotId: snap.id })
      setGiveaways((prev) => prev.map((g) => (g.id === updated.id ? { ...g, allowlistSnapshotId: snap.id } : g)))
      onFlashNotice(t('itemHolders.snapshotAttachedNotice', { name: updated.name }))
    } catch {
      onError(t('itemHolders.errGeneric'))
    } finally {
      setBusyId(null)
    }
  }

  const handleCreateGiveaway = async (snap: DclHolderSnapshotDto) => {
    setBusyId(snap.id)
    try {
      const name = snap.title.slice(0, 80)
      const { giveaway } = await api.createGiveaway({
        name,
        chain: 'polygon',
        allowlistSnapshotId: snap.id,
      })
      setGiveaways((prev) => [giveaway, ...prev])
      setCreatedGiveawayLink('/rewards')
      onFlashNotice(t('itemHolders.snapshotCreatedGiveawayNotice', { name: giveaway.name }))
    } catch {
      onError(t('itemHolders.errGeneric'))
    } finally {
      setBusyId(null)
    }
  }

  const handleRevoke = async (snap: DclHolderSnapshotDto) => {
    setBusyId(snap.id)
    try {
      await api.revokeDclHolderSnapshot(snap.id)
      setSnapshots((prev) => prev.filter((s) => s.id !== snap.id))
      setConfirmRevokeId(null)
      onFlashNotice(t('itemHolders.snapshotRevokedNotice'))
    } catch {
      onError(t('itemHolders.errGeneric'))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="space-y-4">
      {createOpen && (
        <form
          onSubmit={handleCreate}
          className="space-y-3 rounded-xl border border-accent/50 bg-gray-900/90 p-4"
        >
          <h3 className="text-sm font-semibold text-white">{t('itemHolders.snapshotFormTitle')}</h3>
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <label htmlFor="snapshot-title-input" className="mb-1 block text-xs text-gray-300">
                {t('itemHolders.snapshotTitleLabel')}
              </label>
              <input
                id="snapshot-title-input"
                type="text"
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t('itemHolders.snapshotTitlePlaceholder')}
                className="w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-sm text-white focus:border-accent focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor="snapshot-mode-select" className="mb-1 block text-xs text-gray-300">
                {t('itemHolders.snapshotModeLabel')}
              </label>
              <select
                id="snapshot-mode-select"
                value={publicMode}
                onChange={(e) => setPublicMode(e.target.value as DclHolderSnapshotPublicMode)}
                className="w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-sm text-white focus:border-accent focus:outline-none"
              >
                <option value="checker">{t('itemHolders.snapshotModeChecker')}</option>
                <option value="list">{t('itemHolders.snapshotModeList')}</option>
              </select>
            </div>
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-gray-200">
            <input
              type="checkbox"
              checked={isPublic}
              onChange={(e) => setIsPublic(e.target.checked)}
              className="rounded border-gray-600 bg-gray-950"
            />
            <span>{t('itemHolders.snapshotPublicToggle')}</span>
          </label>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              type="submit"
              disabled={saving || activeCount === 0}
              className="rounded-md bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-40"
            >
              {saving
                ? t('itemHolders.savingSnapshotBtn')
                : t('itemHolders.snapshotCreateBtn', { count: activeCount })}
            </button>
            <button
              type="button"
              onClick={onCloseCreate}
              className="rounded-md border border-gray-700 px-3 py-1.5 text-xs text-gray-300 hover:bg-gray-800"
            >
              {t('itemHolders.snapshotCancelBtn')}
            </button>
          </div>
        </form>
      )}

      {snapshots.length > 0 && (
        <section className="space-y-3 rounded-xl border border-gray-800 bg-gray-900/60 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-white">{t('itemHolders.snapshotsSectionTitle')}</h3>
              <p className="text-xs text-gray-400">{t('itemHolders.snapshotsSectionSubtitle')}</p>
            </div>
            {createdGiveawayLink && (
              <Link
                href={createdGiveawayLink}
                className="rounded-md bg-accent px-3 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover"
              >
                {t('itemHolders.snapshotOpenRewards')}
              </Link>
            )}
          </div>

          <div className="space-y-3">
            {snapshots.map((snap) => (
              <div
                key={snap.id}
                className="space-y-3 rounded-lg border border-gray-800 bg-gray-950/70 p-3.5"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium text-white">{snap.title}</span>
                      <span className="rounded-full bg-gray-800 px-2 py-0.5 text-xs text-gray-200">
                        {t('itemHolders.snapshotWalletsBadge', { count: snap.walletCount })}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                          snap.isPublic
                            ? 'bg-emerald-500/20 text-emerald-200'
                            : 'bg-gray-800 text-gray-400'
                        }`}
                      >
                        {snap.isPublic ? t('itemHolders.snapshotLinkOn') : t('itemHolders.snapshotLinkOff')}
                      </span>
                    </div>
                    <p className="mt-0.5 text-xs text-gray-400">
                      {t('itemHolders.snapshotCapturedAt', { time: formatDateTime(snap.capturedAt) })}
                    </p>
                  </div>

                  {/* Revoke control (inline confirm, never window.confirm) */}
                  {confirmRevokeId === snap.id ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyId === snap.id}
                        onClick={() => handleRevoke(snap)}
                        className="rounded bg-red-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-40"
                      >
                        {t('itemHolders.snapshotRevokeConfirm')}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRevokeId(null)}
                        className="rounded border border-gray-700 px-2 py-1 text-xs text-gray-300 hover:bg-gray-800"
                      >
                        {t('itemHolders.snapshotCancelBtn')}
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmRevokeId(snap.id)}
                      className="rounded border border-gray-700 px-2.5 py-1 text-xs text-gray-300 hover:border-red-500/60 hover:text-red-300"
                    >
                      {t('itemHolders.snapshotRevokeBtn')}
                    </button>
                  )}
                </div>

                {/* Shareable Eligibility Page Controls */}
                <div className="flex flex-wrap items-center gap-2 border-t border-gray-800/80 pt-2.5">
                  <button
                    type="button"
                    disabled={busyId === snap.id}
                    onClick={() => handleTogglePublic(snap)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-medium ${
                      snap.isPublic
                        ? 'border-emerald-600/60 bg-emerald-950/40 text-emerald-200 hover:bg-emerald-950/70'
                        : 'border-gray-700 bg-gray-900 text-gray-200 hover:border-gray-500'
                    }`}
                  >
                    {snap.isPublic ? t('itemHolders.snapshotLinkOn') : t('itemHolders.snapshotLinkOff')}
                  </button>

                  <label className="sr-only" htmlFor={`snap-mode-${snap.id}`}>
                    {t('itemHolders.snapshotModeLabel')}
                  </label>
                  <select
                    id={`snap-mode-${snap.id}`}
                    value={snap.publicMode}
                    disabled={busyId === snap.id}
                    onChange={(e) => handleModeChange(snap, e.target.value as DclHolderSnapshotPublicMode)}
                    className="rounded-md border border-gray-700 bg-gray-900 px-2.5 py-1 text-xs text-gray-200 focus:border-accent focus:outline-none"
                  >
                    <option value="checker">{t('itemHolders.snapshotModeChecker')}</option>
                    <option value="list">{t('itemHolders.snapshotModeList')}</option>
                  </select>

                  {snap.isPublic && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleCopyLink(snap)}
                        className="inline-flex items-center gap-1 rounded-md border border-gray-700 bg-gray-900 px-2.5 py-1 text-xs text-gray-200 hover:border-gray-500 hover:text-white"
                      >
                        <CopyIcon size={12} />
                        {t('itemHolders.snapshotCopyLink')}
                      </button>
                      <a
                        href={snap.publicPath}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 rounded-md border border-gray-700 bg-gray-900 px-2.5 py-1 text-xs text-gray-200 hover:border-gray-500 hover:text-white"
                      >
                        {t('itemHolders.snapshotOpenLink')}
                        <ArrowUpRightIcon size={12} />
                      </a>
                    </>
                  )}
                </div>

                {/* Virvi Giveaway / Reward Kiosk Allowlist Controls */}
                {giveawaysAvailable && (
                  <div className="flex flex-wrap items-center gap-2 border-t border-gray-800/80 pt-2.5">
                    <label htmlFor={`snap-gw-${snap.id}`} className="text-xs text-gray-400">
                      {t('itemHolders.snapshotAttachLabel')}
                    </label>
                    {giveaways.length > 0 && (
                      <>
                        <select
                          id={`snap-gw-${snap.id}`}
                          value={selectedGiveaway[snap.id] ?? ''}
                          onChange={(e) => setSelectedGiveaway((m) => ({ ...m, [snap.id]: e.target.value }))}
                          className="rounded-md border border-gray-700 bg-gray-900 px-2.5 py-1 text-xs text-white focus:border-accent focus:outline-none"
                        >
                          <option value="">{t('itemHolders.snapshotSelectGiveaway')}</option>
                          {giveaways.map((g) => (
                            <option key={g.id} value={g.id}>
                              {g.name}
                              {g.allowlistSnapshotId === snap.id ? ' ✓' : ''}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={!selectedGiveaway[snap.id] || busyId === snap.id}
                          onClick={() => handleAttachGiveaway(snap)}
                          className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-40"
                        >
                          {t('itemHolders.snapshotAttachBtn')}
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      disabled={busyId === snap.id}
                      onClick={() => handleCreateGiveaway(snap)}
                      className="rounded-md border border-accent/60 bg-accent/15 px-2.5 py-1 text-xs font-medium text-accent hover:bg-accent/25 disabled:opacity-40"
                    >
                      {t('itemHolders.snapshotCreateGiveawayBtn')}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  )
}
