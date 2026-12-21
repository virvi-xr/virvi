'use client'

/**
 * Decentraland Item Holders & Buyers Lookup (LIV-324, LIV-329, LIV-330).
 *
 * Lets any signed-in Virvi user inspect Polygon v2 wearable/emote current holders and
 * chronological purchase/mint history (with DCL names + public Virvi Proof handles).
 * Verified collection creators & on-chain managers can also browse their collections
 * automatically and export filtered CSVs.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import type {
  DclCreatorCollectionsResponse,
  DclHistoryHoldingFilter,
  DclHistoryResponse,
  DclHoldersResponse,
  DclHoldersSort,
  DclItemSummaryDto,
} from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import {
  DEFAULT_HISTORY_FILTERS,
  DEFAULT_HOLDERS_FILTERS,
  dclMarketplaceItemUrl,
  eventTypeLabelKey,
  explorerAddressUrl,
  explorerTokenUrl,
  explorerTxUrl,
  extractUniqueWalletsFromHistory,
  extractUniqueWalletsFromHolders,
  getHoldersNetworkInfo,
  groupCreatorItemsByCollection,
  HOLDERS_COLLECTION_ITEM_ID,
  HOLDERS_NETWORK_LIST,
  isEvmNftNetwork,
  itemHoldersErrorKey,
  normalizeHoldersNetwork,
  parseNftLookupInput,
  rarityBadgeClass,
  shortAddress,
  type HistoryFilterState,
  type HoldersFilterState,
  type HoldersNetwork,
} from '@/lib/dcl-holders'
import { safeHttpUrl } from '@/lib/safe-url'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'
import { EmptyState, PageHeader, Skeleton, TableScroll } from '@/components/ui'
import { ArrowUpRightIcon, CheckIcon, CopyIcon, SyncIcon, UsersIcon } from '@/components/icons'
import { SnapshotsPanel } from '@/components/dcl-holders/SnapshotsPanel'

type ActiveTab = 'holders' | 'history'

interface SelectedItem {
  network: HoldersNetwork
  contractAddress: string
  itemId: string
}

const FIRST_N_PRESETS = ['8', '10', '25', '50', '100'] as const

export default function ItemHoldersPage() {
  const { t, formatDateTime, formatNumber } = useI18n()
  const { token } = useAuth()
  const api = useApi()

  // Creator collections dropdown state
  const [collections, setCollections] = useState<DclCreatorCollectionsResponse | null>(null)
  const [collectionsLoading, setCollectionsLoading] = useState(false)

  // Selected item/collection + direct URL/URN/contract lookup input
  const [selected, setSelected] = useState<SelectedItem | null>(null)
  const [networkChoice, setNetworkChoice] = useState<'AUTO' | HoldersNetwork>('AUTO')
  const [urlInput, setUrlInput] = useState('')
  const [tokenIdInput, setTokenIdInput] = useState('')
  const [urlError, setUrlError] = useState<string | null>(null)

  // Active tab + filters
  const [tab, setTab] = useState<ActiveTab>('holders')
  const [holdersFilters, setHoldersFilters] = useState<HoldersFilterState>(DEFAULT_HOLDERS_FILTERS)
  const [historyFilters, setHistoryFilters] = useState<HistoryFilterState>(DEFAULT_HISTORY_FILTERS)

  // Data state
  const [holdersData, setHoldersData] = useState<DclHoldersResponse | null>(null)
  const [historyData, setHistoryData] = useState<DclHistoryResponse | null>(null)
  const [loadingData, setLoadingData] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const [expandedIssued, setExpandedIssued] = useState<Record<string, boolean>>({})
  const [snapshotCreateOpen, setSnapshotCreateOpen] = useState(false)

  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearPoll = useCallback(() => {
    if (pollTimerRef.current) {
      clearTimeout(pollTimerRef.current)
      pollTimerRef.current = null
    }
  }, [])

  useEffect(() => () => clearPoll(), [clearPoll])

  // Read optional initial item/collection from query string (?network=POLYGON&contract=0x...&item=all or ?url=...)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const sp = new URLSearchParams(window.location.search)
    const directNet = normalizeHoldersNetwork(sp.get('network'))
    const directContract = sp.get('contract')
    const directItem = sp.get('item')
    const rawUrl = sp.get('url') || (directContract ? (directItem ? `${directContract}:${directItem}` : directContract) : '')
    if (rawUrl) {
      const parsed = parseNftLookupInput(rawUrl, { preferredNetwork: directNet })
      if (parsed) {
        setSelected({ network: parsed.network, contractAddress: parsed.contractAddress, itemId: parsed.itemId })
        setUrlInput(rawUrl)
        if (parsed.network !== 'MATIC') {
          setNetworkChoice(parsed.network)
          if (parsed.itemId !== HOLDERS_COLLECTION_ITEM_ID) setTokenIdInput(parsed.itemId)
        }
      }
    }
  }, [])

  // Load creator's own Polygon collections & items once per session
  useEffect(() => {
    if (!token) return
    let cancelled = false
    setCollectionsLoading(true)
    api.getDclCreatorCollections()
      .then((res) => {
        if (!cancelled) setCollections(res)
      })
      .catch(() => {
        // Non-blocking: user can still paste any Marketplace URL
      })
      .finally(() => {
        if (!cancelled) setCollectionsLoading(false)
      })
    return () => { cancelled = true }
  }, [token, api])

  const formatApiError = useCallback((err: any): string => {
    const code = err?.body?.error as string | undefined
    const retryAfter = err?.body?.retryAfterSeconds as number | undefined
    if (code === 'refresh_cooldown' && typeof retryAfter === 'number') {
      return t('itemHolders.errRefreshCooldown', { seconds: retryAfter })
    }
    return t(itemHoldersErrorKey(code))
  }, [t])

  // Fetch active tab data whenever selected item, tab, or filters change
  const fetchCurrentView = useCallback(async (silent = false) => {
    if (!token || !selected) return
    clearPoll()
    if (!silent) setLoadingData(true)
    setLoadError(null)

    try {
      if (tab === 'holders') {
        const res = await api.getDclItemHolders(selected.contractAddress, selected.itemId, holdersFilters, selected.network)
        setHoldersData(res)
        if (res.syncStatus === 'syncing') {
          const delayMs = Math.max(3, res.retryAfterSeconds ?? 5) * 1000
          pollTimerRef.current = setTimeout(() => { fetchCurrentView(true) }, delayMs)
        }
      } else {
        const res = await api.getDclItemHistory(selected.contractAddress, selected.itemId, historyFilters, selected.network)
        setHistoryData(res)
        if (res.syncStatus === 'syncing') {
          const delayMs = Math.max(3, res.retryAfterSeconds ?? 5) * 1000
          pollTimerRef.current = setTimeout(() => { fetchCurrentView(true) }, delayMs)
        }
      }
    } catch (err: any) {
      setLoadError(formatApiError(err))
    } finally {
      if (!silent) setLoadingData(false)
    }
  }, [token, selected, tab, holdersFilters, historyFilters, api, clearPoll, formatApiError])

  useEffect(() => {
    if (!selected || !token) return
    const timer = setTimeout(() => { fetchCurrentView(false) }, 120)
    return () => clearTimeout(timer)
  }, [selected, token, fetchCurrentView])

  const groupedCreatorItems = useMemo(
    () => groupCreatorItemsByCollection(collections?.items ?? []),
    [collections],
  )

  const summary: DclItemSummaryDto | null =
    (tab === 'holders' ? holdersData?.summary : historyData?.summary) ??
    holdersData?.summary ??
    historyData?.summary ??
    null

  const syncStatus = tab === 'holders' ? holdersData?.syncStatus : historyData?.syncStatus
  const retryAfterSeconds = (tab === 'holders' ? holdersData?.retryAfterSeconds : historyData?.retryAfterSeconds) ?? 5

  const selectItem = useCallback((network: HoldersNetwork, contractAddress: string, itemId: string) => {
    setSelected({ network, contractAddress, itemId })
    setHoldersData(null)
    setHistoryData(null)
    setHoldersFilters(DEFAULT_HOLDERS_FILTERS)
    setHistoryFilters(DEFAULT_HISTORY_FILTERS)
    setLoadError(null)
    setUrlError(null)
    setNotice(null)
    setExpandedIssued({})
  }, [])

  const handleSelectDropdown = (value: string) => {
    if (!value) return
    const [contractAddress, itemId] = value.split(':')
    if (contractAddress && itemId) {
      setNetworkChoice('MATIC')
      setTokenIdInput('')
      setUrlInput(dclMarketplaceItemUrl(contractAddress, itemId))
      selectItem('MATIC', contractAddress, itemId)
    }
  }

  const handleLookupSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const preferredNetwork = networkChoice === 'AUTO' ? null : networkChoice
    const parsed = parseNftLookupInput(urlInput, {
      preferredNetwork,
      tokenIdOverride: tokenIdInput.trim() || null,
    })
    if (!parsed) {
      setUrlError(t('itemHolders.errInvalidItem'))
      return
    }
    selectItem(parsed.network, parsed.contractAddress, parsed.itemId)
  }

  const handleRefresh = async () => {
    if (!selected || refreshing) return
    setRefreshing(true)
    setLoadError(null)
    setNotice(null)
    try {
      await api.refreshDclItem(selected.contractAddress, selected.itemId, selected.network)
      await fetchCurrentView(false)
    } catch (err: any) {
      setLoadError(formatApiError(err))
    } finally {
      setRefreshing(false)
    }
  }

  const flashNotice = (msg: string) => {
    setNotice(msg)
    setTimeout(() => {
      setNotice((prev) => (prev === msg ? null : prev))
    }, 3500)
  }

  const copySingleWallet = async (wallet: string) => {
    try {
      await navigator.clipboard.writeText(wallet)
      setCopiedKey(wallet)
      setTimeout(() => setCopiedKey((k) => (k === wallet ? null : k)), 1500)
    } catch {
      // Clipboard blocked in non-secure context
    }
  }

  const visibleWallets = useMemo(() => {
    if (tab === 'holders') return extractUniqueWalletsFromHolders(holdersData?.holders ?? [])
    return extractUniqueWalletsFromHistory(historyData?.events ?? [])
  }, [tab, holdersData, historyData])

  const handleCopyWallets = async () => {
    if (visibleWallets.length === 0) return
    try {
      await navigator.clipboard.writeText(visibleWallets.join('\n'))
      flashNotice(t('itemHolders.copiedWallets', { count: visibleWallets.length }))
    } catch {
      // Ignore clipboard failure
    }
  }

  const handleExportCsv = async () => {
    if (!selected || !summary?.canExport || exporting) return
    setExporting(true)
    setLoadError(null)
    try {
      const { blob, filename } = await api.downloadDclItemCsv(
        selected.contractAddress,
        selected.itemId,
        tab,
        holdersFilters,
        historyFilters,
        selected.network,
      )
      const objectUrl = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = objectUrl
      a.download = filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(objectUrl)
    } catch (err: any) {
      setLoadError(formatApiError(err))
    } finally {
      setExporting(false)
    }
  }

  const selectedDropdownValue = selected && selected.network === 'MATIC' ? `${selected.contractAddress}:${selected.itemId}` : ''
  const activeCount = tab === 'holders' ? (holdersData?.total ?? 0) : (historyData?.total ?? 0)
  const safeThumb = safeHttpUrl(summary?.thumbnail)
  const activeNetwork = selected?.network ?? 'MATIC'
  const activeNetworkInfo = getHoldersNetworkInfo(activeNetwork)
  const isGenericNft = isEvmNftNetwork(activeNetwork)
  const showTokenIdInput =
    networkChoice !== 'MATIC' &&
    (networkChoice !== 'AUTO' || /^0x[0-9a-f]{40}$/i.test(urlInput.trim()))

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader
        crumbs={[t('studioWs.crumbSystem'), t('nav.itemHolders')]}
        title={t('itemHolders.title')}
        subtitle={t('itemHolders.subtitle')}
        actions={
          <Link
            href="/collection"
            className="inline-flex items-center gap-1.5 rounded-md border border-gray-700 bg-gray-900 px-3.5 py-2 text-sm font-medium text-gray-200 hover:border-gray-500 hover:text-white"
          >
            {t('itemHolders.openMyCollection')}
          </Link>
        }
      />

      {collections && !collections.hasVerifiedWallet && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-700/50 bg-blue-950/30 px-4 py-3 text-sm text-blue-100"
        >
          <span>{t('itemHolders.noWalletBanner')}</span>
          <Link
            href="/settings"
            className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
          >
            {t('itemHolders.linkWalletCta')}
          </Link>
        </div>
      )}

      {/* Item Selector Card */}
      <section
        aria-label={t('itemHolders.pickerTitle')}
        className="rounded-xl border border-gray-800 bg-gray-900/70 p-4 sm:p-5"
      >
        <div className="grid gap-4 lg:grid-cols-2">
          {/* Creator's own Polygon collections dropdown */}
          <div>
            <label htmlFor="dcl-creator-item-select" className="mb-1.5 block text-xs font-medium text-gray-300">
              {t('itemHolders.myItemsLabel')}
            </label>
            {collectionsLoading ? (
              <p className="rounded-lg border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-gray-400">
                {t('itemHolders.myItemsLoading')}
              </p>
            ) : groupedCreatorItems.length > 0 ? (
              <select
                id="dcl-creator-item-select"
                value={groupedCreatorItems.some((g) => g.items.some((i) => `${i.contractAddress}:${i.itemId}` === selectedDropdownValue)) ? selectedDropdownValue : ''}
                onChange={(e) => handleSelectDropdown(e.target.value)}
                className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white focus:border-accent focus:outline-none"
              >
                <option value="">{t('itemHolders.myItemsPlaceholder')}</option>
                {groupedCreatorItems.map((group) => (
                  <optgroup key={group.contractAddress} label={group.collectionName}>
                    {group.items.map((item) => (
                      <option
                        key={`${item.contractAddress}:${item.itemId}`}
                        value={`${item.contractAddress}:${item.itemId}`}
                      >
                        {item.name}
                        {item.category ? ` · ${item.category}` : ''}
                        {item.rarity ? ` · ${item.rarity}` : ''}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            ) : (
              <p className="rounded-lg border border-gray-800 bg-gray-950/70 px-3 py-2 text-xs text-gray-400">
                {t('itemHolders.myItemsEmpty')}
              </p>
            )}
          </div>

          {/* Direct Marketplace URL / URN / OpenSea / Explorer / 0x NFT Contract lookup */}
          <form onSubmit={handleLookupSubmit} className="space-y-2">
            <label htmlFor="dcl-item-url-input" className="block text-xs font-medium text-gray-300">
              {t('itemHolders.urlLabel')}
            </label>
            <div className="flex flex-wrap gap-2">
              <label htmlFor="nft-network-select" className="sr-only">
                {t('itemHolders.networkLabel')}
              </label>
              <select
                id="nft-network-select"
                value={networkChoice}
                onChange={(e) => {
                  const next = e.target.value as 'AUTO' | HoldersNetwork
                  setNetworkChoice(next)
                  if (urlError) setUrlError(null)
                }}
                className="rounded-lg border border-gray-700 bg-gray-950 px-2.5 py-2 text-sm text-white focus:border-accent focus:outline-none"
              >
                <option value="AUTO">{t('itemHolders.networkAuto')}</option>
                {HOLDERS_NETWORK_LIST.map((net) => (
                  <option key={net.id} value={net.id}>
                    {net.label}
                  </option>
                ))}
              </select>
              <input
                id="dcl-item-url-input"
                type="text"
                value={urlInput}
                onChange={(e) => {
                  setUrlInput(e.target.value)
                  if (urlError) setUrlError(null)
                }}
                placeholder={t('itemHolders.urlPlaceholder')}
                className="min-w-[180px] flex-1 rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white placeholder-gray-500 focus:border-accent focus:outline-none"
              />
              <button
                type="submit"
                className="shrink-0 rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover"
              >
                {t('itemHolders.lookupButton')}
              </button>
            </div>
            {showTokenIdInput && (
              <div className="flex items-center gap-2">
                <label htmlFor="nft-token-id-input" className="shrink-0 text-xs text-gray-400">
                  {t('itemHolders.tokenIdLabel')}
                </label>
                <input
                  id="nft-token-id-input"
                  type="text"
                  inputMode="numeric"
                  value={tokenIdInput}
                  onChange={(e) => {
                    setTokenIdInput(e.target.value)
                    if (urlError) setUrlError(null)
                  }}
                  placeholder={t('itemHolders.tokenIdPlaceholder')}
                  className="min-w-0 flex-1 rounded-lg border border-gray-800 bg-gray-950 px-2.5 py-1.5 text-xs text-white placeholder-gray-500 focus:border-accent focus:outline-none"
                />
              </div>
            )}
            {urlError && (
              <p role="alert" className="text-xs text-red-400">{urlError}</p>
            )}
          </form>
        </div>
      </section>

      {loadError && (
        <div role="alert" className="rounded-lg border border-red-800/70 bg-red-950/40 px-4 py-3 text-sm text-red-200">
          {loadError}
        </div>
      )}

      {notice && (
        <div role="status" className="rounded-lg border border-emerald-700/60 bg-emerald-950/40 px-4 py-2.5 text-sm text-emerald-200">
          {notice}
        </div>
      )}

      {!selected && (
        <EmptyState
          icon={<UsersIcon size={40} />}
          title={t('itemHolders.emptyTitle')}
          body={t('itemHolders.emptyBody')}
        />
      )}

      {selected && loadingData && !summary && <Skeleton />}

      {selected && summary && (
        <div className="space-y-5">
          {/* Item Overview Header */}
          <section className="rounded-xl border border-gray-800 bg-gray-900/80 p-4 sm:p-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex items-start gap-4">
                {safeThumb ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={safeThumb}
                    alt={summary.itemName ?? `Item #${summary.itemId}`}
                    className="h-16 w-16 shrink-0 rounded-lg border border-gray-700 bg-gray-950 object-cover"
                  />
                ) : (
                  <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg border border-gray-700 bg-gray-950 text-gray-500">
                    <UsersIcon size={28} />
                  </div>
                )}
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-lg font-semibold text-white">
                      {summary.itemName ??
                        summary.collectionName ??
                        (summary.itemId === HOLDERS_COLLECTION_ITEM_ID
                          ? shortAddress(summary.contractAddress)
                          : `Item #${summary.itemId}`)}
                    </h2>
                    <span className="rounded-full border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-0.5 text-xs font-medium text-indigo-200">
                      {activeNetworkInfo.shortLabel}
                    </span>
                    {summary.rarity && (
                      <span className={`rounded-full border px-2.5 py-0.5 text-xs font-medium capitalize ${rarityBadgeClass(summary.rarity)}`}>
                        {summary.rarity}
                      </span>
                    )}
                    {summary.category && (
                      <span className="rounded-full border border-gray-700 bg-gray-800 px-2.5 py-0.5 text-xs uppercase text-gray-300">
                        {summary.category === 'erc721'
                          ? 'ERC-721'
                          : summary.category === 'erc1155'
                            ? 'ERC-1155'
                            : summary.category}
                      </span>
                    )}
                    {isGenericNft && (
                      <span className="rounded-full border border-gray-700 bg-gray-800/80 px-2.5 py-0.5 text-xs text-gray-300">
                        {summary.itemId === HOLDERS_COLLECTION_ITEM_ID
                          ? t('itemHolders.wholeCollectionBadge')
                          : t('itemHolders.tokenIdBadge', { tokenId: summary.itemId })}
                      </span>
                    )}
                    <span
                      className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${
                        summary.canExport
                          ? 'border-emerald-600/50 bg-emerald-500/15 text-emerald-200'
                          : 'border-gray-700 bg-gray-800/80 text-gray-300'
                      }`}
                    >
                      {summary.accessRole === 'creator'
                        ? t('itemHolders.roleCreator')
                        : summary.accessRole === 'manager'
                          ? t('itemHolders.roleManager')
                          : isGenericNft && summary.canExport
                            ? t('itemHolders.roleNftAllowlist')
                            : t('itemHolders.roleViewer')}
                    </span>
                  </div>
                  <p className="text-xs text-gray-400">
                    {summary.collectionName && summary.collectionName !== summary.itemName ? `${summary.collectionName} · ` : ''}
                    <span className="font-mono">{shortAddress(summary.contractAddress)}</span>
                    {summary.itemId !== HOLDERS_COLLECTION_ITEM_ID ? ` #${summary.itemId}` : ''}
                    {summary.syncedAt ? ` · ${t('itemHolders.lastSynced', { time: formatDateTime(summary.syncedAt) })}` : ''}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <a
                  href={
                    isGenericNft
                      ? explorerTokenUrl(activeNetwork, summary.contractAddress, summary.itemId)
                      : dclMarketplaceItemUrl(summary.contractAddress, summary.itemId)
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-500 hover:text-white"
                >
                  {isGenericNft
                    ? t('itemHolders.viewOnExplorer', { explorer: activeNetworkInfo.explorerName })
                    : t('itemHolders.viewOnMarketplace')}
                  <ArrowUpRightIcon size={14} />
                </a>
                <button
                  type="button"
                  onClick={handleRefresh}
                  disabled={refreshing || syncStatus === 'syncing'}
                  className="inline-flex items-center gap-1.5 rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-500 hover:text-white disabled:opacity-50"
                >
                  <SyncIcon size={14} />
                  {refreshing ? t('itemHolders.refreshingButton') : t('itemHolders.refreshButton')}
                </button>
              </div>
            </div>

            {/* Key Stats Strip */}
            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="rounded-lg border border-gray-800 bg-gray-950/70 px-3 py-2.5">
                <p className="text-xs text-gray-400">{t('itemHolders.statMinted')}</p>
                <p className="mt-0.5 text-lg font-semibold tabular-nums text-white">
                  {formatNumber(summary.totalMinted)}
                  {summary.maxSupply !== null ? (
                    <span className="text-xs font-normal text-gray-400"> / {formatNumber(summary.maxSupply)}</span>
                  ) : null}
                </p>
              </div>
              <div className="rounded-lg border border-gray-800 bg-gray-950/70 px-3 py-2.5">
                <p className="text-xs text-gray-400">{t('itemHolders.statHolders')}</p>
                <p className="mt-0.5 text-lg font-semibold tabular-nums text-white">
                  {formatNumber(summary.totalUniqueHolders)}
                </p>
              </div>
              <div className="rounded-lg border border-gray-800 bg-gray-950/70 px-3 py-2.5">
                <p className="text-xs text-gray-400">
                  {isGenericNft ? t('itemHolders.statMints') : t('itemHolders.statPrimarySales')}
                </p>
                <p className="mt-0.5 text-lg font-semibold tabular-nums text-white">
                  {formatNumber(isGenericNft ? summary.totalMints : summary.totalPrimarySales)}
                </p>
              </div>
              <div className="rounded-lg border border-gray-800 bg-gray-950/70 px-3 py-2.5">
                <p className="text-xs text-gray-400">{t('itemHolders.statBurned')}</p>
                <p className="mt-0.5 text-lg font-semibold tabular-nums text-white">
                  {formatNumber(summary.burnedCount)}
                </p>
              </div>
            </div>
          </section>

          {/* Non-blocking status notices */}
          {syncStatus === 'syncing' && (
            <div role="status" className="rounded-lg border border-blue-700/60 bg-blue-950/30 px-4 py-2.5 text-sm text-blue-100">
              {t('itemHolders.syncingBanner', { seconds: retryAfterSeconds })}
            </div>
          )}
          {summary.profilesUnavailable && (
            <div role="status" className="rounded-lg border border-amber-700/60 bg-amber-950/30 px-4 py-2.5 text-sm text-amber-200">
              {t('itemHolders.profilesUnavailableBanner')}
            </div>
          )}
          {summary.salesUnavailable && (
            <div role="status" className="rounded-lg border border-amber-700/60 bg-amber-950/30 px-4 py-2.5 text-sm text-amber-200">
              {isGenericNft ? t('itemHolders.historyTruncatedBanner') : t('itemHolders.salesUnavailableBanner')}
            </div>
          )}

          {/* View Tabs + Action Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-800 pb-3">
            <div role="tablist" aria-label={t('itemHolders.tabsAria')} onKeyDown={rovingKeys} className="flex gap-2">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'holders'}
                tabIndex={rovingTabIndex(tab === 'holders', 0, true)}
                onClick={() => setTab('holders')}
                className={`rounded-lg px-4 py-2 text-sm font-medium transition ${
                  tab === 'holders'
                    ? 'bg-accent text-accent-ink'
                    : 'bg-gray-900 text-gray-300 hover:bg-gray-800 hover:text-white'
                }`}
              >
                {t('itemHolders.tabHolders')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'history'}
                tabIndex={rovingTabIndex(tab === 'history', 1, true)}
                onClick={() => setTab('history')}
                className={`rounded-lg px-4 py-2 text-sm font-medium transition ${
                  tab === 'history'
                    ? 'bg-accent text-accent-ink'
                    : 'bg-gray-900 text-gray-300 hover:bg-gray-800 hover:text-white'
                }`}
              >
                {isGenericNft ? t('itemHolders.tabHistoryNft') : t('itemHolders.tabHistory')}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCopyWallets}
                disabled={visibleWallets.length === 0}
                className="inline-flex items-center gap-1.5 rounded-md border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-500 hover:text-white disabled:opacity-40"
              >
                <CopyIcon size={14} />
                {t('itemHolders.copyWallets', { count: visibleWallets.length })}
              </button>
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={!summary.canExport || exporting || activeCount === 0 || syncStatus === 'syncing'}
                title={!summary.canExport ? t('itemHolders.exportCreatorOnlyHint') : undefined}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:cursor-not-allowed disabled:bg-gray-800 disabled:text-gray-400"
              >
                {exporting
                  ? t('itemHolders.exportingCsv')
                  : t('itemHolders.exportCsv', { count: activeCount })}
              </button>
              {summary.canExport && (
                <button
                  type="button"
                  onClick={() => setSnapshotCreateOpen((o) => !o)}
                  disabled={activeCount === 0 || syncStatus === 'syncing'}
                  className="inline-flex items-center gap-1.5 rounded-md border border-accent/60 bg-accent/15 px-3 py-1.5 text-xs font-semibold text-accent hover:bg-accent/25 disabled:opacity-40"
                >
                  {t('itemHolders.saveSnapshotBtn')}
                </button>
              )}
            </div>
          </div>

          <SnapshotsPanel
            network={selected.network}
            contractAddress={selected.contractAddress}
            itemId={selected.itemId}
            summary={summary}
            activeTab={tab}
            activeCount={activeCount}
            holdersFilters={holdersFilters}
            historyFilters={historyFilters}
            createOpen={snapshotCreateOpen}
            onCloseCreate={() => setSnapshotCreateOpen(false)}
            onFlashNotice={flashNotice}
            onError={setLoadError}
          />

          {/* CURRENT HOLDERS TAB */}
          {tab === 'holders' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-end gap-3 rounded-xl border border-gray-800 bg-gray-900/50 p-3.5">
                <div className="min-w-[220px] flex-1">
                  <label htmlFor="holders-search" className="mb-1 block text-xs text-gray-400">
                    {t('itemHolders.searchHoldersLabel')}
                  </label>
                  <input
                    id="holders-search"
                    type="search"
                    value={holdersFilters.search}
                    onChange={(e) => setHoldersFilters((f) => ({ ...f, search: e.target.value, page: 1 }))}
                    placeholder={t('itemHolders.searchHoldersPlaceholder')}
                    className="w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-sm text-white placeholder-gray-500 focus:border-accent focus:outline-none"
                  />
                </div>
                <div>
                  <label htmlFor="holders-min-qty" className="mb-1 block text-xs text-gray-400">
                    {t('itemHolders.minQtyLabel')}
                  </label>
                  <select
                    id="holders-min-qty"
                    value={String(holdersFilters.minQuantity)}
                    onChange={(e) => setHoldersFilters((f) => ({ ...f, minQuantity: Number(e.target.value), page: 1 }))}
                    className="rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-sm text-white focus:border-accent focus:outline-none"
                  >
                    <option value="1">{t('itemHolders.minQtyAny')}</option>
                    <option value="2">{t('itemHolders.minQtyTwo')}</option>
                    <option value="5">{t('itemHolders.minQtyFive')}</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="holders-sort" className="mb-1 block text-xs text-gray-400">
                    {t('itemHolders.sortLabel')}
                  </label>
                  <select
                    id="holders-sort"
                    value={holdersFilters.sort}
                    onChange={(e) => setHoldersFilters((f) => ({ ...f, sort: e.target.value as DclHoldersSort, page: 1 }))}
                    className="rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-sm text-white focus:border-accent focus:outline-none"
                  >
                    <option value="quantity_desc">{t('itemHolders.sortQtyDesc')}</option>
                    <option value="earliest_asc">{t('itemHolders.sortEarliest')}</option>
                    <option value="latest_desc">{t('itemHolders.sortLatest')}</option>
                  </select>
                </div>
              </div>

              {loadingData && !holdersData ? (
                <Skeleton />
              ) : holdersData && holdersData.holders.length === 0 ? (
                <p className="rounded-xl border border-gray-800 bg-gray-900/40 px-4 py-8 text-center text-sm text-gray-400">
                  {t('itemHolders.noHoldersMatch')}
                </p>
              ) : holdersData ? (
                <>
                  <p className="text-xs text-gray-400">
                    {t('itemHolders.showingCount', { shown: holdersData.holders.length, total: holdersData.total })}
                  </p>
                  <TableScroll label={t('itemHolders.tableHoldersAria')} className="rounded-xl border border-gray-800">
                    <table aria-label={t('itemHolders.tableHoldersAria')} className="min-w-full divide-y divide-gray-800 text-left text-sm">
                      <thead className="bg-gray-900/90 text-xs uppercase tracking-wider text-gray-400">
                        <tr>
                          <th scope="col" className="px-4 py-3">{t('itemHolders.colIdentity')}</th>
                          <th scope="col" className="px-4 py-3">{t('itemHolders.colWallet')}</th>
                          <th scope="col" className="px-4 py-3 text-right">{t('itemHolders.colQuantity')}</th>
                          <th scope="col" className="px-4 py-3">
                            {isGenericNft ? t('itemHolders.colTokenIds') : t('itemHolders.colIssuedIds')}
                          </th>
                          <th scope="col" className="px-4 py-3">{t('itemHolders.colFirstAcquired')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-800/80 bg-gray-950/60">
                        {holdersData.holders.map((h) => {
                          const expanded = !!expandedIssued[h.wallet]
                          const shownIds = expanded ? h.issuedIds : h.issuedIds.slice(0, 3)
                          const remaining = h.issuedIds.length - shownIds.length
                          return (
                            <tr key={h.wallet} className="hover:bg-gray-900/50">
                              <td className="px-4 py-3">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {h.dclName ? (
                                    <span className="font-medium text-white">{h.dclName}</span>
                                  ) : (
                                    <span className="text-gray-500">{t('itemHolders.noName')}</span>
                                  )}
                                  {h.hasClaimedName && (
                                    <span className="rounded bg-purple-500/20 px-1.5 py-0.5 text-[11px] font-semibold text-purple-200">
                                      {t('itemHolders.claimedNameBadge')}
                                    </span>
                                  )}
                                  {h.proofHandle && (
                                    <Link
                                      href={`/proof/${encodeURIComponent(h.proofHandle)}`}
                                      className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25"
                                    >
                                      <span>{t('itemHolders.proofBadge')}</span>
                                      <span>@{h.proofHandle}</span>
                                    </Link>
                                  )}
                                </div>
                              </td>
                              <td className="px-4 py-3 font-mono text-xs text-gray-300">
                                <div className="flex items-center gap-1.5">
                                  <span>{shortAddress(h.wallet)}</span>
                                  <button
                                    type="button"
                                    onClick={() => copySingleWallet(h.wallet)}
                                    aria-label={`${t('itemHolders.copiedWallet')} ${h.wallet}`}
                                    className="rounded p-1 text-gray-400 hover:bg-gray-800 hover:text-white"
                                  >
                                    {copiedKey === h.wallet ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
                                  </button>
                                  <a
                                    href={explorerAddressUrl(activeNetwork, h.wallet)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    aria-label={`${activeNetworkInfo.explorerName} ${h.wallet}`}
                                    className="rounded p-1 text-gray-400 hover:bg-gray-800 hover:text-white"
                                  >
                                    <ArrowUpRightIcon size={13} />
                                  </a>
                                </div>
                              </td>
                              <td className="px-4 py-3 text-right font-semibold tabular-nums text-white">
                                {h.quantity}
                              </td>
                              <td className="px-4 py-3 font-mono text-xs text-gray-300">
                                <div className="flex flex-wrap items-center gap-1">
                                  {shownIds.length > 0 ? (
                                    shownIds.map((id) => (
                                      <span key={id} className="rounded bg-gray-800 px-1.5 py-0.5">#{id}</span>
                                    ))
                                  ) : (
                                    <span className="text-gray-500">—</span>
                                  )}
                                  {remaining > 0 && (
                                    <button
                                      type="button"
                                      onClick={() => setExpandedIssued((m) => ({ ...m, [h.wallet]: true }))}
                                      className="text-xs text-accent hover:underline"
                                    >
                                      {t('itemHolders.showMoreIssued', { count: remaining })}
                                    </button>
                                  )}
                                  {expanded && h.issuedIds.length > 3 && (
                                    <button
                                      type="button"
                                      onClick={() => setExpandedIssued((m) => ({ ...m, [h.wallet]: false }))}
                                      className="text-xs text-gray-400 hover:underline"
                                    >
                                      {t('itemHolders.showLessIssued')}
                                    </button>
                                  )}
                                </div>
                              </td>
                              <td className="px-4 py-3 text-xs text-gray-300" title={h.firstAcquiredAt ?? undefined}>
                                {h.firstAcquiredAt ? formatDateTime(h.firstAcquiredAt) : '—'}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </TableScroll>

                  {holdersData.totalPages > 1 && (
                    <div className="flex items-center justify-between text-xs text-gray-400">
                      <span>{t('itemHolders.pageSummary', { page: holdersData.page, totalPages: holdersData.totalPages })}</span>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={holdersData.page <= 1}
                          onClick={() => setHoldersFilters((f) => ({ ...f, page: Math.max(1, f.page - 1) }))}
                          className="rounded-md border border-gray-700 px-3 py-1 text-gray-200 hover:bg-gray-800 disabled:opacity-40"
                        >
                          {t('itemHolders.prevPage')}
                        </button>
                        <button
                          type="button"
                          disabled={holdersData.page >= holdersData.totalPages}
                          onClick={() => setHoldersFilters((f) => ({ ...f, page: Math.min(holdersData.totalPages, f.page + 1) }))}
                          className="rounded-md border border-gray-700 px-3 py-1 text-gray-200 hover:bg-gray-800 disabled:opacity-40"
                        >
                          {t('itemHolders.nextPage')}
                        </button>
                      </div>
                    </div>
                  )}
                </>
              ) : null}
            </div>
          )}

          {/* PURCHASE & MINT HISTORY TAB */}
          {tab === 'history' && (
            <div className="space-y-4">
              <div className="space-y-3 rounded-xl border border-gray-800 bg-gray-900/50 p-3.5">
                <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-4">
                  {/* First N Buyers quick input + presets */}
                  <div>
                    <label htmlFor="history-first-n" className="mb-1 block text-xs text-gray-400">
                      {t('itemHolders.firstNLabel')}
                    </label>
                    <input
                      id="history-first-n"
                      type="number"
                      min={1}
                      max={100000}
                      inputMode="numeric"
                      value={historyFilters.firstN}
                      onChange={(e) => setHistoryFilters((f) => ({ ...f, firstN: e.target.value, page: 1 }))}
                      placeholder={t('itemHolders.firstNPlaceholder')}
                      className="w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-sm text-white placeholder-gray-500 focus:border-accent focus:outline-none"
                    />
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {FIRST_N_PRESETS.map((n) => (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setHistoryFilters((f) => ({ ...f, firstN: n, page: 1 }))}
                          className={`rounded px-2 py-0.5 text-xs ${
                            historyFilters.firstN === n
                              ? 'bg-accent font-semibold text-accent-ink'
                              : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
                          }`}
                        >
                          {n}
                        </button>
                      ))}
                      {historyFilters.firstN && (
                        <button
                          type="button"
                          onClick={() => setHistoryFilters((f) => ({ ...f, firstN: '', page: 1 }))}
                          className="rounded bg-gray-800 px-2 py-0.5 text-xs text-gray-300 hover:bg-gray-700"
                        >
                          {t('itemHolders.firstNClear')}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Date range */}
                  <div>
                    <label htmlFor="history-from" className="mb-1 block text-xs text-gray-400">
                      {t('itemHolders.dateFromLabel')}
                    </label>
                    <input
                      id="history-from"
                      type="date"
                      value={historyFilters.from}
                      onChange={(e) => setHistoryFilters((f) => ({ ...f, from: e.target.value, page: 1 }))}
                      className="w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-sm text-white focus:border-accent focus:outline-none"
                    />
                  </div>
                  <div>
                    <label htmlFor="history-to" className="mb-1 block text-xs text-gray-400">
                      {t('itemHolders.dateToLabel')}
                    </label>
                    <input
                      id="history-to"
                      type="date"
                      value={historyFilters.to}
                      onChange={(e) => setHistoryFilters((f) => ({ ...f, to: e.target.value, page: 1 }))}
                      className="w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-sm text-white focus:border-accent focus:outline-none"
                    />
                  </div>

                  {/* Search buyer */}
                  <div>
                    <label htmlFor="history-search" className="mb-1 block text-xs text-gray-400">
                      {t('itemHolders.searchHistoryLabel')}
                    </label>
                    <input
                      id="history-search"
                      type="search"
                      value={historyFilters.search}
                      onChange={(e) => setHistoryFilters((f) => ({ ...f, search: e.target.value, page: 1 }))}
                      placeholder={t('itemHolders.searchHistoryPlaceholder')}
                      className="w-full rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-sm text-white placeholder-gray-500 focus:border-accent focus:outline-none"
                    />
                  </div>
                </div>

                {/* Holding segmented control + checkboxes */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-800/80 pt-3">
                  <div role="group" aria-label={t('itemHolders.holdingGroupAria')} className="flex flex-wrap gap-1">
                    {(['all', 'holding', 'sold'] as DclHistoryHoldingFilter[]).map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        aria-pressed={historyFilters.holding === mode}
                        onClick={() => setHistoryFilters((f) => ({ ...f, holding: mode, page: 1 }))}
                        className={`rounded-full px-3 py-1 text-xs font-medium ${
                          historyFilters.holding === mode
                            ? 'bg-gray-100 text-gray-950'
                            : 'bg-gray-800 text-gray-300 hover:bg-gray-700'
                        }`}
                      >
                        {mode === 'all'
                          ? t('itemHolders.holdingAll')
                          : mode === 'holding'
                            ? t('itemHolders.holdingStill')
                            : t('itemHolders.holdingSold')}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-4 text-xs text-gray-300">
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={historyFilters.includeFreeMints}
                        onChange={(e) => setHistoryFilters((f) => ({ ...f, includeFreeMints: e.target.checked, page: 1 }))}
                        className="rounded border-gray-600 bg-gray-950"
                      />
                      <span>{t('itemHolders.toggleFreeMints')}</span>
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={historyFilters.dedupeBuyers}
                        onChange={(e) => setHistoryFilters((f) => ({ ...f, dedupeBuyers: e.target.checked, page: 1 }))}
                        className="rounded border-gray-600 bg-gray-950"
                      />
                      <span>{t('itemHolders.toggleUniqueBuyers')}</span>
                    </label>
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={historyFilters.includeSecondary}
                        onChange={(e) => setHistoryFilters((f) => ({ ...f, includeSecondary: e.target.checked, page: 1 }))}
                        className="rounded border-gray-600 bg-gray-950"
                      />
                      <span>{t('itemHolders.toggleSecondary')}</span>
                    </label>
                  </div>
                </div>
              </div>

              {loadingData && !historyData ? (
                <Skeleton />
              ) : historyData && historyData.events.length === 0 ? (
                <p className="rounded-xl border border-gray-800 bg-gray-900/40 px-4 py-8 text-center text-sm text-gray-400">
                  {t('itemHolders.noHistoryMatch')}
                </p>
              ) : historyData ? (
                <>
                  <p className="text-xs text-gray-400">
                    {historyFilters.firstN && /^\d+$/.test(historyFilters.firstN)
                      ? t('itemHolders.showingFirstNCount', {
                          shown: historyData.events.length,
                          firstN: historyFilters.firstN,
                          before: historyData.totalBeforeFirstN,
                        })
                      : t('itemHolders.showingCount', { shown: historyData.events.length, total: historyData.total })}
                  </p>
                  <TableScroll label={t('itemHolders.tableHistoryAria')} className="rounded-xl border border-gray-800">
                    <table aria-label={t('itemHolders.tableHistoryAria')} className="min-w-full divide-y divide-gray-800 text-left text-sm">
                      <thead className="bg-gray-900/90 text-xs uppercase tracking-wider text-gray-400">
                        <tr>
                          <th scope="col" className="px-3 py-3">{t('itemHolders.colRank')}</th>
                          <th scope="col" className="px-4 py-3">{t('itemHolders.colBuyer')}</th>
                          <th scope="col" className="px-3 py-3">
                            {isGenericNft ? t('itemHolders.colTokenIds') : t('itemHolders.colIssuedIds')}
                          </th>
                          <th scope="col" className="px-4 py-3">{t('itemHolders.colDate')}</th>
                          <th scope="col" className="px-4 py-3">{t('itemHolders.colPrice')}</th>
                          <th scope="col" className="px-3 py-3">{t('itemHolders.colType')}</th>
                          <th scope="col" className="px-3 py-3">{t('itemHolders.colStatus')}</th>
                          <th scope="col" className="px-3 py-3">{t('itemHolders.colTx')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-800/80 bg-gray-950/60">
                        {historyData.events.map((ev) => {
                          const stillHolding = historyFilters.dedupeBuyers ? ev.stillHoldingAny : ev.stillHoldingToken
                          return (
                            <tr key={ev.eventKey} className="hover:bg-gray-900/50">
                              <td className="px-3 py-3 font-mono text-xs font-semibold text-accent">
                                #{ev.rank}
                              </td>
                              <td className="px-4 py-3">
                                <div className="space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {ev.dclName ? (
                                      <span className="font-medium text-white">{ev.dclName}</span>
                                    ) : (
                                      <span className="text-gray-500">{t('itemHolders.noName')}</span>
                                    )}
                                    {ev.hasClaimedName && (
                                      <span className="rounded bg-purple-500/20 px-1.5 py-0.5 text-[11px] font-semibold text-purple-200">
                                        {t('itemHolders.claimedNameBadge')}
                                      </span>
                                    )}
                                    {ev.proofHandle && (
                                      <Link
                                        href={`/proof/${encodeURIComponent(ev.proofHandle)}`}
                                        className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25"
                                      >
                                        <span>{t('itemHolders.proofBadge')}</span>
                                        <span>@{ev.proofHandle}</span>
                                      </Link>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1 font-mono text-xs text-gray-400">
                                    <span>{shortAddress(ev.buyer)}</span>
                                    <button
                                      type="button"
                                      onClick={() => copySingleWallet(ev.buyer)}
                                      aria-label={`${t('itemHolders.copiedWallet')} ${ev.buyer}`}
                                      className="rounded p-0.5 text-gray-400 hover:bg-gray-800 hover:text-white"
                                    >
                                      {copiedKey === ev.buyer ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                                    </button>
                                    <a
                                      href={explorerAddressUrl(activeNetwork, ev.buyer)}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      aria-label={`${activeNetworkInfo.explorerName} ${ev.buyer}`}
                                      className="rounded p-0.5 text-gray-400 hover:bg-gray-800 hover:text-white"
                                    >
                                      <ArrowUpRightIcon size={12} />
                                    </a>
                                  </div>
                                </div>
                              </td>
                              <td className="px-3 py-3 font-mono text-xs text-gray-300">
                                {ev.issuedId > 0 ? `#${ev.issuedId}` : ev.tokenId ? `#${ev.tokenId.slice(0, 8)}…` : '—'}
                              </td>
                              <td className="px-4 py-3 text-xs text-gray-300" title={ev.occurredAt}>
                                {formatDateTime(ev.occurredAt)}
                              </td>
                              <td className="px-4 py-3 text-xs font-medium text-white">
                                {ev.priceMana ? (
                                  <span className="tabular-nums">{t('itemHolders.manaUnit', { amount: ev.priceMana })}</span>
                                ) : isGenericNft ? (
                                  <span className="text-gray-500">—</span>
                                ) : (
                                  <span className="rounded bg-gray-800 px-2 py-0.5 text-gray-300">
                                    {t('itemHolders.freeMintPrice')}
                                  </span>
                                )}
                              </td>
                              <td className="px-3 py-3 text-xs text-gray-300">
                                {isGenericNft && ev.eventType === 'secondary_sale'
                                  ? t('itemHolders.eventTransfer')
                                  : t(eventTypeLabelKey(ev.eventType))}
                              </td>
                              <td className="px-3 py-3">
                                <span
                                  className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                                    stillHolding
                                      ? 'bg-emerald-500/20 text-emerald-200'
                                      : 'bg-amber-500/20 text-amber-200'
                                  }`}
                                >
                                  {stillHolding
                                    ? t('itemHolders.statusStillHolding')
                                    : t('itemHolders.statusSoldTransferred')}
                                </span>
                              </td>
                              <td className="px-3 py-3 text-xs">
                                {ev.txHash ? (
                                  <a
                                    href={explorerTxUrl(activeNetwork, ev.txHash)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    aria-label={`${activeNetworkInfo.explorerName} tx ${ev.txHash}`}
                                    className="inline-flex items-center gap-0.5 font-mono text-accent hover:underline"
                                  >
                                    {ev.txHash.slice(0, 6)}…
                                    <ArrowUpRightIcon size={12} />
                                  </a>
                                ) : (
                                  <span className="text-gray-500">—</span>
                                )}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </TableScroll>

                  {historyData.totalPages > 1 && (
                    <div className="flex items-center justify-between text-xs text-gray-400">
                      <span>{t('itemHolders.pageSummary', { page: historyData.page, totalPages: historyData.totalPages })}</span>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          disabled={historyData.page <= 1}
                          onClick={() => setHistoryFilters((f) => ({ ...f, page: Math.max(1, f.page - 1) }))}
                          className="rounded-md border border-gray-700 px-3 py-1 text-gray-200 hover:bg-gray-800 disabled:opacity-40"
                        >
                          {t('itemHolders.prevPage')}
                        </button>
                        <button
                          type="button"
                          disabled={historyData.page >= historyData.totalPages}
                          onClick={() => setHistoryFilters((f) => ({ ...f, page: Math.min(historyData.totalPages, f.page + 1) }))}
                          className="rounded-md border border-gray-700 px-3 py-1 text-gray-200 hover:bg-gray-800 disabled:opacity-40"
                        >
                          {t('itemHolders.nextPage')}
                        </button>
                      </div>
                    </div>
                  )}
                </>
              ) : null}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
