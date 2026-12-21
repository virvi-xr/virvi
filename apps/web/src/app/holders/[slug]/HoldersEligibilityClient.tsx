'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import type { DclPublicEligibilityCheckResponse, DclPublicSnapshotDto } from '@virvixr/shared'
import { API_URL } from '@/lib/config'
import { useI18n } from '@/lib/i18n/context'
import {
  dclMarketplaceItemUrl,
  explorerTokenUrl,
  getHoldersNetworkInfo,
  HOLDERS_COLLECTION_ITEM_ID,
  isEvmNftNetwork,
  shortAddress,
} from '@/lib/dcl-holders'
import { safeHttpUrl } from '@/lib/safe-url'
import { BrandMark } from '@/components/BrandMark'
import { Skeleton, TableScroll } from '@/components/ui'
import { ArrowUpRightIcon, CheckIcon, UsersIcon } from '@/components/icons'

const WALLET_RE = /^0x[0-9a-f]{40}$/i

function extractSlugFromLocation(): string {
  if (typeof window === 'undefined') return ''
  const m = /^\/holders\/([^/?#]+)\/?$/.exec(window.location.pathname)
  return m ? decodeURIComponent(m[1]) : ''
}

export function HoldersEligibilityClient() {
  const { t, formatDateTime, formatNumber } = useI18n()
  const [slug, setSlug] = useState('')
  const [snapshot, setSnapshot] = useState<DclPublicSnapshotDto | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)

  const [walletInput, setWalletInput] = useState('')
  const [walletError, setWalletError] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [result, setResult] = useState<DclPublicEligibilityCheckResponse | null>(null)

  useEffect(() => {
    const s = extractSlugFromLocation()
    setSlug(s)
    if (!s || s === '_') {
      setNotFound(true)
      setLoading(false)
      return
    }
    let cancelled = false
    fetch(`${API_URL}/api/public/dcl-holders/${encodeURIComponent(s)}`)
      .then(async (res) => {
        if (!res.ok) {
          if (!cancelled) setNotFound(true)
          return
        }
        const data = (await res.json()) as { snapshot?: DclPublicSnapshotDto }
        if (!cancelled) {
          if (data.snapshot) setSnapshot(data.snapshot)
          else setNotFound(true)
        }
      })
      .catch(() => {
        if (!cancelled) setNotFound(true)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [])

  const handleCheck = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = walletInput.trim()
    if (!WALLET_RE.test(trimmed)) {
      setWalletError(t('itemHolders.publicInvalidWallet'))
      return
    }
    setWalletError(null)
    setChecking(true)
    setResult(null)
    try {
      const res = await fetch(
        `${API_URL}/api/public/dcl-holders/${encodeURIComponent(slug)}/check?wallet=${encodeURIComponent(trimmed)}`,
      )
      if (!res.ok) {
        if (res.status === 404) setNotFound(true)
        else setWalletError(t('itemHolders.errGeneric'))
        return
      }
      const data = (await res.json()) as DclPublicEligibilityCheckResponse
      setResult(data)
    } catch {
      setWalletError(t('itemHolders.errGeneric'))
    } finally {
      setChecking(false)
    }
  }

  const safeThumb = safeHttpUrl(snapshot?.thumbnail)
  const snapIsGenericNft = snapshot ? isEvmNftNetwork(snapshot.network) : false
  const snapNetworkInfo = getHoldersNetworkInfo(snapshot?.network)
  const snapDisplayItem = snapshot
    ? snapshot.itemName ??
      snapshot.collectionName ??
      (snapshot.itemId === HOLDERS_COLLECTION_ITEM_ID
        ? shortAddress(snapshot.contractAddress)
        : `Item #${snapshot.itemId}`)
    : ''

  return (
    <div className="min-h-screen bg-gray-950 text-gray-100">
      <header className="border-b border-gray-800/80 bg-gray-950/90 px-4 py-4">
        <div className="mx-auto flex max-w-4xl items-center justify-between gap-4">
          <a href="/" className="inline-flex items-center gap-2 text-sm font-semibold text-white">
            <BrandMark />
            <span>{t('itemHolders.publicEyebrow')}</span>
          </a>
          <a href="/" className="text-xs text-gray-300 underline hover:text-white">
            {t('itemHolders.publicBackHome')}
          </a>
        </div>
      </header>

      <main className="mx-auto max-w-4xl space-y-6 px-4 py-8">
        {loading && <Skeleton />}

        {!loading && notFound && (
          <section className="rounded-xl border border-gray-800 bg-gray-900/70 p-8 text-center">
            <h1 className="text-xl font-semibold text-white">{t('itemHolders.publicNotFoundTitle')}</h1>
            <p className="mt-2 text-sm text-gray-400">{t('itemHolders.publicNotFoundBody')}</p>
            <div className="mt-5">
              <Link href="/" className="inline-flex rounded-md bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover">
                {t('itemHolders.publicBackHome')}
              </Link>
            </div>
          </section>
        )}

        {!loading && snapshot && (
          <>
            {/* Snapshot Header */}
            <section className="rounded-xl border border-gray-800 bg-gray-900/70 p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-start gap-4">
                  {safeThumb ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={safeThumb}
                      alt={snapshot.itemName ?? `Item #${snapshot.itemId}`}
                      className="h-16 w-16 shrink-0 rounded-lg border border-gray-700 bg-gray-950 object-cover"
                    />
                  ) : (
                    <div className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg border border-gray-700 bg-gray-950 text-gray-500">
                      <UsersIcon size={28} />
                    </div>
                  )}
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="text-xl font-semibold text-white">{snapshot.title}</h1>
                      {snapIsGenericNft && (
                        <span className="rounded-full border border-indigo-500/40 bg-indigo-500/15 px-2.5 py-0.5 text-xs font-medium text-indigo-200">
                          {snapNetworkInfo.shortLabel}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-sm text-gray-300">
                      {snapDisplayItem}
                      {snapshot.collectionName && snapshot.collectionName !== snapDisplayItem
                        ? ` · ${snapshot.collectionName}`
                        : ''}
                    </p>
                    <p className="mt-1 text-xs text-gray-400">
                      {t('itemHolders.publicSnapshotMeta', {
                        time: formatDateTime(snapshot.capturedAt),
                        count: formatNumber(snapshot.walletCount),
                      })}
                    </p>
                  </div>
                </div>
                <a
                  href={
                    snapIsGenericNft
                      ? explorerTokenUrl(snapshot.network, snapshot.contractAddress, snapshot.itemId)
                      : dclMarketplaceItemUrl(snapshot.contractAddress, snapshot.itemId)
                  }
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-500 hover:text-white"
                >
                  {snapIsGenericNft
                    ? t('itemHolders.viewOnExplorer', { explorer: snapNetworkInfo.explorerName })
                    : t('itemHolders.viewOnMarketplace')}
                  <ArrowUpRightIcon size={14} />
                </a>
              </div>
            </section>

            {/* Privacy-preserving Wallet Checker */}
            <section className="rounded-xl border border-gray-800 bg-gray-900/70 p-5">
              <h2 className="text-base font-semibold text-white">{t('itemHolders.publicCheckerTitle')}</h2>
              <p className="mt-1 text-sm text-gray-400">{t('itemHolders.publicCheckerDesc')}</p>

              <form onSubmit={handleCheck} className="mt-4 space-y-2">
                <label htmlFor="public-wallet-check" className="block text-xs font-medium text-gray-300">
                  {t('itemHolders.publicWalletLabel')}
                </label>
                <div className="flex flex-wrap gap-2">
                  <input
                    id="public-wallet-check"
                    type="text"
                    value={walletInput}
                    onChange={(e) => {
                      setWalletInput(e.target.value)
                      if (walletError) setWalletError(null)
                    }}
                    placeholder={t('itemHolders.publicWalletPlaceholder')}
                    className="min-w-[240px] flex-1 rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-sm text-white placeholder-gray-500 focus:border-accent focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={checking}
                    className="rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50"
                  >
                    {checking ? t('itemHolders.publicCheckingBtn') : t('itemHolders.publicCheckBtn')}
                  </button>
                </div>
                {walletError && (
                  <p role="alert" className="text-xs text-red-400">{walletError}</p>
                )}
              </form>

              {result && result.eligible && (
                <div role="status" className="mt-4 rounded-lg border border-emerald-600/60 bg-emerald-950/40 p-4">
                  <div className="flex items-center gap-2 text-emerald-200">
                    <CheckIcon size={18} />
                    <span className="font-semibold">{t('itemHolders.publicEligibleTitle')}</span>
                  </div>
                  <p className="mt-1 text-sm text-emerald-100">
                    {result.rank !== null
                      ? t('itemHolders.publicEligibleRank', { rank: result.rank, total: result.walletCount })
                      : result.quantity !== null
                        ? t('itemHolders.publicEligibleQty', { qty: result.quantity })
                        : t('itemHolders.publicEligibleGeneral', { total: result.walletCount })}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-emerald-200/90">
                    {result.dclName && <span className="font-medium text-white">{result.dclName}</span>}
                    {result.proofHandle && (
                      <Link
                        href={`/proof/${encodeURIComponent(result.proofHandle)}`}
                        className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-emerald-100 underline"
                      >
                        @{result.proofHandle}
                      </Link>
                    )}
                    <span className="font-mono">{shortAddress(result.wallet)}</span>
                    {result.stillHolding !== null && (
                      <span className="rounded-full bg-emerald-500/20 px-2 py-0.5">
                        {result.stillHolding
                          ? t('itemHolders.statusStillHolding')
                          : t('itemHolders.statusSoldTransferred')}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {result && !result.eligible && (
                <div role="status" className="mt-4 rounded-lg border border-gray-700 bg-gray-950/70 p-4">
                  <p className="font-semibold text-gray-100">{t('itemHolders.publicNotEligibleTitle')}</p>
                  <p className="mt-1 text-sm text-gray-400">
                    {t('itemHolders.publicNotEligibleBody', {
                      wallet: shortAddress(result.wallet),
                      time: formatDateTime(result.capturedAt),
                    })}
                  </p>
                </div>
              )}
            </section>

            {/* Opt-in Public Qualifying List (ONLY when creator enabled publicMode === 'list') */}
            {snapshot.publicMode === 'list' && snapshot.entries && snapshot.entries.length > 0 && (
              <section className="space-y-3 rounded-xl border border-gray-800 bg-gray-900/70 p-5">
                <div>
                  <h2 className="text-base font-semibold text-white">
                    {t('itemHolders.publicListTitle', { count: formatNumber(snapshot.walletCount) })}
                  </h2>
                  <p className="mt-1 text-xs text-gray-400">{t('itemHolders.publicListPrivacyNote')}</p>
                </div>
                <TableScroll label={t('itemHolders.publicListTableAria')} className="rounded-lg border border-gray-800">
                  <table aria-label={t('itemHolders.publicListTableAria')} className="min-w-full divide-y divide-gray-800 text-left text-sm">
                    <thead className="bg-gray-900/90 text-xs uppercase tracking-wider text-gray-400">
                      <tr>
                        {snapshot.view === 'history' ? (
                          <th scope="col" className="px-4 py-2.5">{t('itemHolders.colRank')}</th>
                        ) : (
                          <th scope="col" className="px-4 py-2.5">{t('itemHolders.colQuantity')}</th>
                        )}
                        <th scope="col" className="px-4 py-2.5">{t('itemHolders.colIdentity')}</th>
                        <th scope="col" className="px-4 py-2.5">{t('itemHolders.colWallet')}</th>
                        <th scope="col" className="px-4 py-2.5">{t('itemHolders.colStatus')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-800/80 bg-gray-950/60">
                      {snapshot.entries.map((entry, idx) => (
                        <tr key={`${entry.walletShort}-${idx}`}>
                          <td className="px-4 py-2.5 font-mono text-xs text-accent">
                            {snapshot.view === 'history' ? `#${entry.rank ?? idx + 1}` : entry.quantity ?? 1}
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              {entry.dclName ? (
                                <span className="font-medium text-white">{entry.dclName}</span>
                              ) : (
                                <span className="text-gray-500">{t('itemHolders.noName')}</span>
                              )}
                              {entry.hasClaimedName && (
                                <span className="rounded bg-purple-500/20 px-1.5 py-0.5 text-[11px] font-semibold text-purple-200">
                                  {t('itemHolders.claimedNameBadge')}
                                </span>
                              )}
                              {entry.proofHandle && (
                                <Link
                                  href={`/proof/${encodeURIComponent(entry.proofHandle)}`}
                                  className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[11px] font-medium text-emerald-200 underline"
                                >
                                  @{entry.proofHandle}
                                </Link>
                              )}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 font-mono text-xs text-gray-300">{entry.walletShort}</td>
                          <td className="px-4 py-2.5">
                            {entry.stillHolding !== null ? (
                              <span
                                className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                                  entry.stillHolding
                                    ? 'bg-emerald-500/20 text-emerald-200'
                                    : 'bg-amber-500/20 text-amber-200'
                                }`}
                              >
                                {entry.stillHolding
                                  ? t('itemHolders.statusStillHolding')
                                  : t('itemHolders.statusSoldTransferred')}
                              </span>
                            ) : (
                              <span className="text-gray-500">—</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </TableScroll>
                {snapshot.entriesTruncated && (
                  <p className="text-xs text-gray-400">{t('itemHolders.publicListTruncated')}</p>
                )}
              </section>
            )}
          </>
        )}
      </main>
    </div>
  )
}
