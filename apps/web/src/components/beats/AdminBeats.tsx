'use client'
import { BEAT_CHAIN_INFO, beatAddressUrl, type BeatChain } from '@virvixr/shared'
import { CopyWallet } from '@/components/CopyWallet'
import { Badge, ConfirmAction, tableHeadBand, TableScroll } from '@/components/ui'
import { BATCHES_NOTE, GIVEN_UP_NOTE, balanceLabel, clearPausePrompt, failReasonLabel, giveUpPrompt, lowGasDetail, pauseMessage, type AdminBeatChain, type AdminBeatsOverview } from '@/lib/admin-beats'
import { useI18n } from '@/lib/i18n/context'

const link = 'text-blue-400 underline underline-offset-2 hover:text-blue-300'
const btn = 'rounded-md border border-gray-700 px-3 py-1.5 text-xs hover:border-gray-500 disabled:opacity-50'
const label = (chain: BeatChain) => BEAT_CHAIN_INFO[chain]?.label ?? chain

function ChainCard({ c, busy, onClearPause }: { c: AdminBeatChain; busy: boolean; onClearPause: (chain: BeatChain) => void }) {
  const { t } = useI18n()
  const pause = pauseMessage(c)
  const lowGas = lowGasDetail(c)
  return (
    <section className="rounded-lg border border-gray-800 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{label(c.chain)}</h2>
        {c.missing.length ? <Badge tone="danger">{t('admin.beatsNotSetUp')}</Badge> : pause ? <Badge tone="danger">{t('admin.beatsPaused')}</Badge> : <Badge tone="success">{t('admin.beatsMinting')}</Badge>}
      </div>
      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-gray-400">{t('admin.beatsMinter')}</dt>
        {c.minter
          ? <dd className="flex flex-wrap items-center gap-3"><CopyWallet wallet={c.minter} /><a href={beatAddressUrl(c.chain, c.minter)} target="_blank" rel="noreferrer" className={`${link} text-xs`}>Polygonscan</a></dd>
          : <dd className="text-gray-400">{t('admin.beatsNotSet')}</dd>}
        {c.minter && <>
          <dt className="text-gray-400">{t('admin.beatsBalance')}</dt>
          <dd className={c.balanceError ? 'text-amber-300' : 'tabular-nums'}>{balanceLabel(c)}</dd>
        </>}
        <dt className="text-gray-400">{t('admin.beatsContract')}</dt>
        <dd>{c.contract ? <a href={beatAddressUrl(c.chain, c.contract)} target="_blank" rel="noreferrer" className={`${link} break-all font-mono text-xs`}>{c.contract}</a> : <span className="text-gray-400">{t('admin.beatsNotSet')}</span>}</dd>
      </dl>
      {pause && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p role="status" className="text-amber-300">{pause}</p>
          {lowGas && <p className="w-full tabular-nums text-gray-300">{lowGas}</p>}
          {c.reason === 'id_conflict' && (
            <ConfirmAction prompt={clearPausePrompt(label(c.chain))} confirmLabel={t('admin.beatsClearPause')} onConfirm={() => onClearPause(c.chain)} disabled={busy} className={btn}>
              {t('admin.beatsClearPause')}
            </ConfirmAction>
          )}
        </div>
      )}
    </section>
  )
}

/** The admin BEATs page body: minters per chain, claim counts, failed claims and recent transactions. */
export function AdminBeatsView({ data, busy, onRetry, onClearPause, onGiveUp }: {
  data: AdminBeatsOverview; busy: boolean; onRetry: (beatId?: string) => void; onClearPause: (chain: BeatChain) => void; onGiveUp: (beatId: string) => void
}) {
  const { t } = useI18n()
  return (
    <div className="space-y-4">
      {data.chains.length === 0
        ? <p className="text-sm text-gray-400">{t('admin.beatsNoChains')}</p>
        : <div className="grid gap-4 md:grid-cols-2">{data.chains.map((c) => <ChainCard key={c.chain} c={c} busy={busy} onClearPause={onClearPause} />)}</div>}

      <section className="rounded-lg border border-gray-800 p-3 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex flex-wrap gap-4">
            <span>{t('admin.beatsClaimed')} <strong className="tabular-nums text-white">{data.counts.claimed}</strong></span>
            <span>{t('admin.beatsMinting')} <strong className="tabular-nums text-white">{data.counts.minting}</strong></span>
            <span>{t('admin.beatsFailed')} <strong className="tabular-nums text-white">{data.counts.failed}</strong></span>
            {data.counts.givenUp > 0 && <span>{t('admin.beatsGivenUp')} <strong className="tabular-nums text-white">{data.counts.givenUp}</strong> <span className="text-xs text-gray-400">{GIVEN_UP_NOTE}</span></span>}
          </p>
          <button type="button" className={btn} disabled={busy || data.counts.failed === 0} title={data.counts.failed === 0 ? t('admin.beatsNoFailedTitle') : undefined} onClick={() => onRetry()}>{t('admin.beatsRetryFailed')}</button>
        </div>
      </section>

      <section className="rounded-lg border border-gray-800">
        <h2 className="border-b border-gray-800 px-3 py-2 text-sm font-semibold">{t('admin.beatsFailedHeading')}</h2>
        {data.failed.length === 0 ? <p className="p-3 text-sm text-gray-400">{t('admin.beatsNoFailed')}</p> : (
          <TableScroll label={t('admin.beatsFailedHeading')}>
            <table className="w-full text-sm">
              <thead className={tableHeadBand}><tr><th className="p-2">BEAT</th><th className="p-2">{t('admin.beatsColWallet')}</th><th className="p-2">{t('admin.reason')}</th><th className="p-2"><span className="sr-only">{t('admin.actionsSr')}</span></th></tr></thead>
              <tbody>
                {data.failed.map((f) => (
                  <tr key={`${f.beatId}-${f.wallet}`} className="border-t border-gray-800">
                    <td className="p-2">{f.name}</td>
                    <td className="p-2"><CopyWallet wallet={f.wallet} /></td>
                    <td className="p-2 text-xs text-gray-300" title={f.failReason ?? undefined}>{failReasonLabel(f.failReason, f.retryable, f.retired)}</td>
                    <td className="p-2 text-right">{f.retryable && <button type="button" className="text-xs text-blue-300 underline underline-offset-2 disabled:opacity-50" disabled={busy} onClick={() => onRetry(f.beatId)}>{t('admin.beatsRetryForBeat')}</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </section>

      {data.held.length > 0 && (
        <section className="rounded-lg border border-gray-800">
          <h2 className="border-b border-gray-800 px-3 py-2 text-sm font-semibold">{t('admin.beatsHeldHeading')}</h2>
          <ul className="divide-y divide-gray-800 text-sm">
            {data.held.map((h) => (
              <li key={h.beatId} className="flex flex-wrap items-center justify-between gap-3 p-3">
                <span>{h.name} <span className="text-xs text-gray-400">{h.retryable === 1 ? t('admin.beatsHeldOne', { count: h.retryable }) : t('admin.beatsHeldMany', { count: h.retryable })}</span></span>
                <ConfirmAction prompt={giveUpPrompt(h.name)} confirmLabel={t('admin.beatsStopCloseConfirm')}
                  onConfirm={() => onGiveUp(h.beatId)} disabled={busy} className={btn}>
                  {t('admin.beatsStopCloseBtn')}
                </ConfirmAction>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="rounded-lg border border-gray-800">
        <div className="border-b border-gray-800 px-3 py-2">
          <h2 className="text-sm font-semibold">{t('admin.beatsRecentTxHeading')}</h2>
          <p className="text-xs text-gray-400">{BATCHES_NOTE}</p>
        </div>
        {data.batches.length === 0 ? <p className="p-3 text-sm text-gray-400">{t('admin.beatsNoTx')}</p> : (
          <TableScroll label={t('admin.beatsRecentTxHeading')}>
            <table className="w-full text-sm">
              <thead className={tableHeadBand}><tr><th className="p-2">{t('admin.beatsColWhen')}</th><th className="p-2">{t('admin.beatsColChain')}</th><th className="p-2">{t('admin.beatsColKind')}</th><th className="p-2">{t('admin.beatsColToken')}</th><th className="p-2">{t('admin.beatsColNonce')}</th><th className="p-2">{t('admin.status')}</th><th className="p-2">{t('admin.beatsColTries')}</th><th className="p-2">{t('admin.beatsColTx')}</th></tr></thead>
              <tbody>
                {data.batches.map((b) => (
                  <tr key={b.id} className="border-t border-gray-800">
                    <td className="p-2 text-xs text-gray-400">{new Date(b.createdAt).toLocaleString()}</td>
                    <td className="p-2 text-xs">{label(b.chain)}</td>
                    <td className="p-2">{b.kind}</td>
                    <td className="p-2 tabular-nums">{b.tokenId}</td>
                    <td className="p-2 tabular-nums">{b.nonce}</td>
                    <td className="p-2"><Badge tone={b.status === 'confirmed' ? 'success' : b.status === 'failed' ? 'danger' : 'info'}>{b.status}</Badge></td>
                    <td className="p-2 tabular-nums">{b.attempts}</td>
                    <td className="p-2">{b.txUrl ? <a href={b.txUrl} target="_blank" rel="noreferrer" className={link}>Polygonscan</a> : <span className="text-gray-400">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </section>
    </div>
  )
}
