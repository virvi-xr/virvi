'use client'
// A collected BEAT as a round medal (LIV-185). Round is only for BEATs you hold, so they never look like hosted ones.
// The signed-in Collected tab and the public wallet page both use it.
import { useState } from 'react'
import { useI18n } from '@/lib/i18n/context'
import type { CollectedBeat } from '@/lib/beats'
import { medalDate, shortWallet } from '@/lib/beats'
import { Badge } from '@/components/ui'
import { MedalIcon } from '@/components/icons'

function explorerDisplayName(chain: string): string {
  return chain === 'base' ? 'BaseScan' : 'Polygonscan'
}

/** `neon`: the public BEAT pages' look (inside .beat-world); `dashboard` (default): the signed-in Collected tab. */
export function BeatMedal({ beat, showWallet, look = 'dashboard' }: { beat: CollectedBeat; showWallet: boolean; look?: 'dashboard' | 'neon' }) {
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const sub = [beat.place, medalDate(beat.startsAt)].filter(Boolean).join(' · ')
  const chainStr: string = beat.chain
  const chainLabel = chainStr === 'base' ? 'Base' : chainStr === 'polygon' ? 'Polygon' : t('beats.chainAmoyTest')
  if (look === 'neon') return <NeonMedal beat={beat} sub={sub} chainLabel={chainLabel} open={open} toggle={() => setOpen((o) => !o)} />
  return (
    <li className="min-w-0">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open}
        className="flex w-full flex-col items-center gap-2 rounded-lg border border-gray-800 bg-gray-900 p-4 text-center hover:border-gray-700">
        <span className="flex h-28 w-28 items-center justify-center overflow-hidden rounded-full border-4 border-accent bg-gray-800 text-gray-600">
          {beat.imageUrl ? <img src={beat.imageUrl} alt="" className="h-full w-full object-cover" /> : <MedalIcon size={36} />}
        </span>
        <span className="w-full break-words font-medium text-white">{beat.name}</span>
        <span className="w-full break-words text-xs text-gray-400">{sub}</span>
        <span className="flex flex-wrap items-center justify-center gap-1.5">
          {beat.earned
            ? <span className="inline-flex items-center rounded-full bg-accent px-2.5 py-0.5 text-xs font-medium text-accent-ink">{t('beats.earnedBadge')}</span>
            : <Badge>{t('beats.heldBadge')}</Badge>}
          {beat.kind === 'custom' && <Badge>{t('beats.customBadge')}</Badge>}
          {beat.quantity > 1 && <Badge>×{beat.quantity}</Badge>}
          {beat.tradeable && <Badge>{t('beats.fieldTradeable')}</Badge>}
        </span>
        {showWallet && <span className="font-mono text-xs text-gray-500" title={beat.wallet}>{shortWallet(beat.wallet)}</span>}
      </button>
      {open && (
        <dl className="mt-1 space-y-1 rounded-lg border border-gray-800 bg-gray-950 p-3 text-xs text-gray-300">
          <Row label={t('rewards.startsLabel')}>{new Date(beat.startsAt).toUTCString()}</Row>
          <Row label={t('rewards.endsLabel')}>{new Date(beat.endsAt).toUTCString()}</Row>
          {beat.place && <Row label={t('beats.rowPlace')}>{beat.place}</Row>}
          <Row label={t('beats.rowHeldBy')}><span className="font-mono" title={beat.wallet}>{shortWallet(beat.wallet)}</span></Row>
          <Row label={t('beats.rowNetwork')}>{chainLabel}</Row>
          {beat.claimedAt && <Row label={t('beats.rowClaimed')}>{new Date(beat.claimedAt).toUTCString()}</Row>}
          <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
            <a href={beat.tokenUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">{t('beats.viewTokenOn', { explorer: explorerDisplayName(beat.chain) })}</a>
            {beat.mintTxUrl && <a href={beat.mintTxUrl} target="_blank" rel="noopener noreferrer" className="text-accent hover:underline">{t('beats.viewMintTx')}</a>}
          </div>
        </dl>
      )}
    </li>
  )
}

function NeonMedal({ beat, sub, chainLabel, open, toggle }: { beat: CollectedBeat; sub: string; chainLabel: string; open: boolean; toggle: () => void }) {
  const { t } = useI18n()
  return (
    <li className="min-w-0">
      <button type="button" onClick={toggle} aria-expanded={open} className="group flex w-full flex-col items-center gap-3 rounded-2xl p-3 text-center">
        <span className={`bw-tile-ring ${beat.earned ? '' : 'bw-held'} flex h-32 w-32 items-center justify-center overflow-hidden rounded-full bg-[#1c1545] text-[var(--bw-dim)] transition-transform group-hover:scale-[1.04]`}>
          {beat.imageUrl ? <img src={beat.imageUrl} alt="" className="h-full w-full object-cover" /> : <MedalIcon size={40} />}
        </span>
        <span className="bw-display w-full break-words text-sm font-bold text-[var(--bw-chrome)]">{beat.name}</span>
        <span className="w-full break-words text-xs text-[var(--bw-dim)]">{sub}</span>
        <span className="flex flex-wrap items-center justify-center gap-1.5 text-xs">
          {beat.earned
            ? <span className="rounded-full bg-[var(--bw-cyan)] px-2.5 py-0.5 font-semibold text-[var(--bw-night)]">{t('beats.earnedBadge')}</span>
            : <span className="rounded-full border border-[var(--bw-dim)] px-2.5 py-0.5 text-[var(--bw-dim)]">{t('beats.heldBadge')}</span>}
          {beat.kind === 'custom' && <span className="rounded-full border border-[var(--bw-cyan)] px-2 py-0.5 text-[var(--bw-cyan)]">{t('beats.customBadge')}</span>}
          {beat.quantity > 1 && <span className="rounded-full border border-[var(--bw-grid)] px-2 py-0.5 text-[var(--bw-dim)]">×{beat.quantity}</span>}
          {beat.tradeable && <span className="rounded-full border border-[var(--bw-pink)] px-2 py-0.5 text-[var(--bw-pink)]">{t('beats.fieldTradeable')}</span>}
        </span>
      </button>
      {open && (
        <dl className="mt-1 space-y-1 rounded-xl border border-[var(--bw-grid)] bg-[rgb(18_12_43/0.85)] p-3 text-left text-xs text-[var(--bw-chrome)]">
          <Row label={t('rewards.startsLabel')}>{new Date(beat.startsAt).toUTCString()}</Row>
          <Row label={t('rewards.endsLabel')}>{new Date(beat.endsAt).toUTCString()}</Row>
          {beat.place && <Row label={t('beats.rowPlace')}>{beat.place}</Row>}
          <Row label={t('beats.rowNetwork')}>{chainLabel}</Row>
          <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1">
            <a href={beat.tokenUrl} target="_blank" rel="noopener noreferrer" className="text-[var(--bw-cyan)] hover:underline">{t('beats.viewTokenOn', { explorer: explorerDisplayName(beat.chain) })}</a>
            {beat.mintTxUrl && <a href={beat.mintTxUrl} target="_blank" rel="noopener noreferrer" className="text-[var(--bw-cyan)] hover:underline">{t('beats.viewMintTx')}</a>}
          </div>
        </dl>
      )}
    </li>
  )
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="flex flex-wrap gap-x-2"><dt className="text-gray-500">{label}</dt><dd className="min-w-0 break-words">{children}</dd></div>
}
