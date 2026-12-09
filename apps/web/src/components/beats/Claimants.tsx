'use client'
// A BEAT's attendees and claims (LIV-11): short wallet, display name as plain text, status, tx link, the reissued flag,
// "Copy wallets that claimed", and Remove for claims held for review or waiting for a wallet.
import { useState } from 'react'
import type { PublicBeat } from '@virvixr/shared'
import { useI18n } from '@/lib/i18n/context'
import { bridgedNote, canRemove, claimantRow, claimantsHeading, claimantWallets, hasClaimed, type BeatClaimant } from '@/lib/beats'
import { ConfirmAction, tableHeadBand, TableScroll } from '@/components/ui'

/** Copies the full wallet of every claim that took a BEAT, one per line (not visitors still attending). */
export function copyWallets(list: BeatClaimant[], clipboard: Pick<Clipboard, 'writeText'> | undefined = typeof navigator === 'undefined' ? undefined : navigator.clipboard) {
  return clipboard ? clipboard.writeText(claimantWallets(list)) : Promise.reject(new Error('no_clipboard'))
}

export const CLAIMANTS_LOAD_ERROR = "We couldn't load the attendee list. Try again."
export const REISSUED_TITLE = 'Sent again to this wallet in place of a lost or stolen one'

export function Claimants({ claimants, beat, error, busy, onRetry, onRemove }: {
  claimants: BeatClaimant[]
  beat?: Pick<PublicBeat, 'mintsHeldUntil' | 'mintsReleasedAt'>
  /** The list couldn't be loaded: say so, with Try again, never a false "no claims". */
  error?: boolean
  busy?: boolean
  onRetry?: () => void
  onRemove?: (c: BeatClaimant) => void
}) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const copy = () => {
    copyWallets(claimants).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }).catch(() => {})
  }
  const claimed = claimants.filter(hasClaimed).length
  const rows = claimants.map((c) => ({ c, r: claimantRow(c, beat) }))
  const anyHeld = !!onRemove && rows.some((x) => canRemove(x.c, beat))
  return (
    <section className="rounded-lg border border-gray-800 bg-gray-900">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <h2 className="text-sm font-medium text-gray-300">{error ? t('beats.attendeesTitle') : claimantsHeading(claimants)}</h2>
        {!error && (
          <button type="button" onClick={copy} disabled={claimed === 0}
            className="rounded-md bg-gray-800 px-3 py-1.5 text-sm text-gray-300 hover:bg-gray-700 disabled:opacity-50">
            <span aria-live="polite">{copied ? t('studioTools.copied') : t('beats.copyClaimedWallets')}</span>
          </button>
        )}
      </div>
      {error ? (
        <div className="flex flex-wrap items-center gap-3 px-4 pb-4">
          <p role="alert" className="text-sm text-red-300">{t('beats.loadClaimantsError')}</p>
          {onRetry && <button type="button" onClick={onRetry} className="rounded-md bg-gray-800 px-3 py-1.5 text-sm text-gray-300 hover:bg-gray-700">{t('studioWs.tryAgain')}</button>}
        </div>
      ) : claimants.length === 0 ? <p className="px-4 pb-4 text-sm text-gray-400">{t('beats.noTrackingYet')}</p> : (
        <TableScroll label={t('beats.attendeesTitle')}>
          <table className="w-full text-sm">
            <thead className={tableHeadBand}>
              <tr>
                <th className="px-4 py-2">{t('rewards.colWallet')}</th><th className="px-4 py-2">{t('beats.colName')}</th><th className="px-4 py-2">{t('rewards.colStatus')}</th><th className="px-4 py-2">{t('rewards.colTx')}</th>
                {anyHeld && <th className="px-4 py-2"><span className="sr-only">{t('beats.colActions')}</span></th>}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ c, r }) => (
                <tr key={c.id ?? r.wallet} className="border-t border-gray-800">
                  <td className="px-4 py-2 font-mono text-xs text-gray-300" title={r.wallet}>
                    {r.short}
                    {r.reissued && <span title={t('beats.reissuedTitle')} className="ml-2 rounded bg-amber-900/40 px-1.5 py-0.5 font-sans text-[11px] text-amber-200">{t('beats.reissuedBadge')}</span>}
                  </td>
                  <td className={`px-4 py-2 ${r.name ? 'text-gray-100' : 'italic text-gray-400'}`}>
                    {r.name ?? t('beats.noName')}
                    {c.scanned && <span className="block text-xs not-italic text-gray-400">{c.scanned.by ? t('beats.scannedAtDoorBy', { by: c.scanned.by }) : t('beats.scannedAtDoor')}</span>}
                    {bridgedNote(c.bridgedSeconds) && <span className="block text-xs not-italic text-gray-400">{bridgedNote(c.bridgedSeconds)}</span>}
                  </td>
                  <td className="px-4 py-2 text-gray-300">{r.status}</td>
                  <td className="px-4 py-2">
                    {r.txUrl ? <a href={r.txUrl} target="_blank" rel="noopener noreferrer" className="text-blue-300 underline underline-offset-2">{t('rewards.viewTx')}</a>
                      : <span className="text-gray-400"><span aria-hidden="true">—</span><span className="sr-only">{t('beats.noTransactionSr')}</span></span>}
                    {r.reissueTxUrl && <a href={r.reissueTxUrl} target="_blank" rel="noopener noreferrer" className="ml-3 text-blue-300 underline underline-offset-2">{t('beats.reissueLink')}</a>}
                  </td>
                  {anyHeld && (
                    <td className="px-4 py-2 text-right">
                      {onRemove && canRemove(c, beat) && (
                        <ConfirmAction prompt={c.status === 'waiting'
                          ? t('beats.removeClaimWaiting', { who: r.name ?? t('beats.thisVisitor') })
                          : t('beats.removeClaimWallet', { who: r.name ?? r.short })}
                          confirmLabel={t('beats.removeClaimConfirm')} onConfirm={() => onRemove(c)} disabled={busy}
                          className="rounded-md border border-gray-700 px-2 py-1 text-xs text-gray-300 hover:border-gray-500 disabled:opacity-50">
                          {t('studioTools.remove')}
                        </ConfirmAction>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </section>
  )
}
