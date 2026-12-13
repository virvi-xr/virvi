'use client'
// Collection (LIV-160): what the account's linked wallets hold in Decentraland, and who gifted what.
import { useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import {
  filterCollection, formatGiftDate, giftCount, groupByGiftSender, itemSubtitle, KIND_FILTERS, kindCounts,
  senderLabel, shortWallet, type Collection, type CollectionItem, type KindFilter,
} from '@/lib/collection'
import { safeHttpUrl } from '@/lib/safe-url'
import { EmptyState, PageHeader, SelectField, Skeleton } from '@/components/ui'
import { HangerIcon } from '@/components/icons'

const KIND_KEYS: Record<KindFilter, MessageKey> = {
  all: 'collection.kindAll',
  wearable: 'collection.kindWearable',
  emote: 'collection.kindEmote',
  ens: 'collection.kindName',
  land: 'collection.kindLand',
}

export default function CollectionPage() {
  const { t } = useI18n()
  const { token } = useAuth()
  const api = useApi()
  const [data, setData] = useState<Collection | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [kind, setKind] = useState<KindFilter>('all')
  const [wallet, setWallet] = useState<string>('all')
  const [giftsOnly, setGiftsOnly] = useState(false)
  const [groupBySender, setGroupBySender] = useState(false)
  const [query, setQuery] = useState('')

  useEffect(() => {
    if (!token) return
    api.getCollection().then(setData, (e: any) => setError(e?.message ?? t('collection.loadError')))
    // useApi() returns new functions every render; load once per session
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  const counts = useMemo(() => (data ? kindCounts(data.items) : null), [data])
  const totalGifts = useMemo(() => (data ? giftCount(data.items) : 0), [data])
  const shown = useMemo(
    () => (data ? filterCollection(data.items, { kind, wallet, query, giftsOnly: giftsOnly || groupBySender }) : []),
    [data, kind, wallet, query, giftsOnly, groupBySender],
  )
  const senderGroups = useMemo(() => (groupBySender ? groupByGiftSender(shown) : []), [groupBySender, shown])

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader crumbs={[t('studioWs.crumbSystem'), t('collection.title')]} title={t('collection.title')} count={data ? String(data.items.length) : undefined}
        subtitle={t('collection.subtitle')}
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/item-holders" className="inline-flex items-center gap-1.5 rounded-md border border-gray-700 bg-gray-900 px-3.5 py-2 text-sm font-medium text-gray-200 hover:border-gray-500 hover:text-white">{t('nav.itemHolders')}</Link>
            <Link href="/scenes" className="clip-corner inline-flex items-center gap-1.5 bg-accent px-4 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover">{t('collection.openCreatorWorkspace')}</Link>
          </div>
        )} />
      {error && <p role="alert" className="text-red-400">{error}</p>}
      {!data && !error && <Skeleton />}
      {data && data.wallets.length === 0 && (
        <EmptyState icon={<HangerIcon size={40} />} title={t('collection.noWalletTitle')}
          body={t('collection.noWalletBody')} action={<Link href="/settings" className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700">{t('collection.openSettings')}</Link>} />
      )}
      {data && data.wallets.length > 0 && (
        <>
          {data.unavailable.length > 0 && (
            <p role="status" className="mb-4 rounded-md border border-amber-700/60 bg-amber-900/20 px-4 py-2 text-sm text-amber-200">
              {t('collection.marketplaceUnavailable', { wallets: data.unavailable.map(shortWallet).join(', ') })}
            </p>
          )}
          {data.giftsUnavailable && (
            <p role="status" className="mb-4 rounded-md border border-amber-700/60 bg-amber-900/20 px-4 py-2 text-sm text-amber-200">
              {t('collection.giftsUnavailable')}
            </p>
          )}
          {data.truncated.length > 0 && (
            <p role="status" className="mb-4 text-sm text-gray-400">{t('collection.truncatedNotice', { wallets: data.truncated.map(shortWallet).join(', ') })}</p>
          )}
          <div className="mb-6 flex flex-wrap items-center gap-3">
            <div role="group" aria-label={t('collection.kindAria')} className="flex flex-wrap gap-1">
              {KIND_FILTERS.map(([k, label]) => (
                <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)}
                  className={`rounded-full px-3 py-1 text-sm ${kind === k ? 'bg-gray-100 text-gray-900' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}>
                  {KIND_KEYS[k] ? t(KIND_KEYS[k]) : label} <span className="tabular-nums opacity-70">{counts?.[k] ?? 0}</span>
                </button>
              ))}
            </div>
            <div role="group" aria-label={t('collection.giftFiltersAria')} className="flex flex-wrap gap-1">
              <button
                type="button"
                aria-pressed={giftsOnly}
                onClick={() => {
                  const next = !giftsOnly
                  setGiftsOnly(next)
                  if (!next) setGroupBySender(false)
                }}
                className={`rounded-full px-3 py-1 text-sm ${giftsOnly ? 'bg-emerald-500/25 text-emerald-100 ring-1 ring-emerald-500/60' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}
              >
                {t('collection.giftsOnly')} <span className="tabular-nums opacity-70">{totalGifts}</span>
              </button>
              {totalGifts > 0 && (
                <button
                  type="button"
                  aria-pressed={groupBySender}
                  onClick={() => {
                    const next = !groupBySender
                    setGroupBySender(next)
                    if (next) setGiftsOnly(true)
                  }}
                  className={`rounded-full px-3 py-1 text-sm ${groupBySender ? 'bg-blue-500/25 text-blue-100 ring-1 ring-blue-500/60' : 'bg-gray-800 text-gray-300 hover:bg-gray-700'}`}
                >
                  {t('collection.groupBySender')}
                </button>
              )}
            </div>
            {data.wallets.length > 1 && (
              <SelectField label={t('rewards.colWallet')} value={wallet} onChange={setWallet}>
                <option value="all">{t('collection.allWallets')}</option>
                {data.wallets.map((w) => <option key={w} value={w}>{shortWallet(w)}</option>)}
              </SelectField>
            )}
            <input aria-label={t('collection.searchAria')} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('collection.searchPlaceholder')}
              className="min-w-[12rem] flex-1 rounded-md border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400 sm:flex-none" />
          </div>
          {shown.length === 0 ? (
            <p className="text-sm text-gray-400">
              {data.items.length === 0
                ? t('collection.emptyWallets')
                : giftsOnly
                  ? t('collection.emptyGifts')
                  : t('collection.emptyFilter')}
            </p>
          ) : groupBySender ? (
            <div className="space-y-8">
              {senderGroups.map((g) => (
                <section key={g.sender} aria-label={t('collection.giftsFromAria', { sender: g.label })} className="space-y-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-gray-800 pb-2">
                    <h2 className="text-base font-medium text-white">
                      {t('collection.fromSender', { sender: g.label })}{' '}
                      <span className="text-sm font-normal text-gray-400">
                        {g.items.length === 1 ? t('collection.giftOne') : t('collection.giftMany', { count: g.items.length })}
                      </span>
                    </h2>
                    <span className="font-mono text-xs text-gray-500">{shortWallet(g.sender)}</span>
                  </div>
                  <ItemGrid items={g.items} showWallet={data.wallets.length > 1} hideSender />
                </section>
              ))}
            </div>
          ) : (
            <ItemGrid items={shown} showWallet={data.wallets.length > 1} />
          )}
        </>
      )}
    </div>
  )
}

function ItemGrid({ items, showWallet, hideSender = false }: { items: CollectionItem[]; showWallet: boolean; hideSender?: boolean }) {
  const { t } = useI18n()
  return (
    <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
      {items.map((i) => {
        const href = safeHttpUrl(i.url)
        const giftDate = i.gift ? formatGiftDate(i.gift.at) : null
        const sender = i.gift ? senderLabel(i.gift) : ''
        const body = (
          <>
            <div className="mb-3 flex aspect-square items-center justify-center overflow-hidden rounded-md bg-gray-950">
              {i.image
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={i.image} alt="" loading="lazy" className="h-full w-full object-contain" />
                : <span aria-hidden className="px-2 text-center text-sm font-medium text-gray-400 break-all">{i.name}</span>}
            </div>
            <p className="truncate text-sm font-medium text-white" title={i.name}>{i.name}</p>
            <p className="truncate text-xs text-gray-400">{itemSubtitle(i)}</p>
            {i.gift && (
              <p className="mt-1.5 truncate rounded bg-emerald-950/60 px-2 py-0.5 text-xs text-emerald-200"
                title={giftDate ? t('collection.giftFromTooltipOn', { sender, date: giftDate }) : t('collection.giftFromTooltip', { sender })}>
                {hideSender
                  ? (giftDate ? t('collection.giftedOn', { date: giftDate }) : t('collection.giftLabel'))
                  : (giftDate ? t('collection.giftFromLineDate', { sender, date: giftDate }) : t('collection.giftFromLine', { sender }))}
              </p>
            )}
            {showWallet && <p className="mt-1 font-mono text-xs text-gray-500">{shortWallet(i.wallet)}</p>}
            {href && <span className="sr-only">{t('collection.opensMarketplaceSr')}</span>}
          </>
        )
        return (
          <li key={i.id}>
            {href ? (
              <a href={href} target="_blank" rel="noopener noreferrer" className="block rounded-lg border border-gray-800 bg-gray-900 p-3 hover:border-gray-600">
                {body}
              </a>
            ) : (
              <div className="block rounded-lg border border-gray-800 bg-gray-900 p-3">{body}</div>
            )}
          </li>
        )
      })}
    </ul>
  )
}
