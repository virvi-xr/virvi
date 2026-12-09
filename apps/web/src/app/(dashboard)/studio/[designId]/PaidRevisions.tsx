'use client'
import { useState } from 'react'
import Link from 'next/link'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { Badge, PrimaryButton } from '@/components/ui'
import { generateQuickProof, hashBlobSha256Hex, listMyIdentities } from '@/lib/proof'
import type { ProofSecurityLevel, VirviProofArtifact } from '@virvixr/proof-verify'
import {
  formatCents, formatCredit, manaBack, paidByReader, paidSummary, REPORT_MAX, refusalMessage, reportCopy, reportOk, revisionActions,
  type FinalizedRevision, type StudioPiece, type WallState,
} from '@/lib/studio'
import { WALL_BAD_LINK, wallToggleState } from '@/lib/wall'

/** `wall`: the wall-of-fame choice, given only to the owner (the PUT is the owner's alone); without it, no wall toggle. */
type Props = { designId: string; pieces: StudioPiece[]; wall?: WallState; onChanged: () => Promise<void>; kind?: string; support?: boolean; act?: boolean }

/** Save a downloaded blob under its file name. */
export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/**
 * Every paid piece's revisions, whichever tab is selected: download, a free retry when packaging failed, and mistake
 * reports. With two or more pieces ready, "Download all" fetches them as one zip; while pieces package, it says how many
 * are ready. A revision's payer (`paidByMe`, LIV-159) sees its mistake report and outcome, MANA back and their 3D Models
 * link; `support`: Virvi support is looking, and sees none of them. `act`: not a viewer, so a failed package can be tried again.
 */
export default function PaidRevisions({ designId, pieces, wall, onChanged, kind, support = false, act = true }: Props) {
  const { t } = useI18n()
  const api = useApi()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const paid = pieces.filter((p) => p.finalized.length > 0)
  if (paid.length === 0) return null
  const summary = paidSummary(pieces)
  const several = paid.length > 1

  const downloadAll = async () => {
    setBusy(true)
    setError(null)
    try {
      const { blob, filename } = await api.downloadStudioPackages(designId)
      saveBlob(blob, filename)
    } catch (err) {
      setError(refusalMessage(err as never, new Date()).text)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-800 px-4 py-3">
        <div>
          <h3 className="text-sm font-medium">{several ? t('studioTools.paidPiecesTitle', { ready: summary.ready, paid: summary.paid }) : t('studioTools.paidRevisionsTitle', { name: paid[0].name })}</h3>
          {summary.progress && several && <p className="text-xs text-gray-400" role="status">{summary.progress}</p>}
        </div>
        {summary.downloadAll && <PrimaryButton type="button" disabled={busy} onClick={downloadAll}>{t('studioTools.downloadAll')}</PrimaryButton>}
      </div>
      {error && <p className="px-4 pt-3 text-sm text-amber-300" role="alert">{error}</p>}
      {wall && <WallChoice designId={designId} pieces={pieces} wall={wall} onChanged={onChanged} />}
      {paid.map((piece) => (
        <section key={piece.category} aria-label={piece.name}>
          {several && <h4 className="px-4 pt-3 text-xs font-medium uppercase tracking-wide text-gray-400">{piece.name}</h4>}
          <ul className="divide-y divide-gray-800">
            {piece.finalized.map((f) => <PaidRevision key={f.revision} designId={designId} category={piece.category} f={f} onChanged={onChanged} scene={kind === 'scene'} mine={paidByReader(f, support)} act={act} />)}
          </ul>
        </section>
      ))}
    </div>
  )
}

/** Opt in to the Made with Virvi Design Studio wall, with an optional Marketplace link saved when the field loses focus. */
function WallChoice({ designId, pieces, wall, onChanged }: { designId: string; pieces: StudioPiece[]; wall: WallState; onChanged: () => Promise<void> }) {
  const { t } = useI18n()
  const api = useApi()
  const toggle = wallToggleState({ pieces })
  const saved = wall.marketplaceUrl ?? ''
  const [link, setLink] = useState(saved)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async (body: { shown: boolean; marketplaceUrl?: string | null }) => {
    setBusy(true)
    setError(null)
    try {
      await api.setStudioWall(designId, body)
      await onChanged()
    } catch (err) {
      const e = err as { body?: { code?: string } }
      setError(e.body?.code === 'bad_marketplace_url' ? WALL_BAD_LINK : refusalMessage(err as never, new Date()).text)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2 border-b border-gray-800 px-4 py-3 text-sm">
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={wall.shown} disabled={busy || (!wall.shown && !toggle.canShow)}
          onChange={(e) => save({ shown: e.target.checked })} />
        <span>{t('studioTools.wallShowLabel')}</span>
      </label>
      {toggle.reason && !wall.shown && <p className="text-xs text-gray-500">{toggle.reason}</p>}
      {wall.shown && wall.hidden && <p className="text-xs text-gray-500">{t('studioTools.wallHiddenNote')}</p>}
      {wall.shown && (
        <label className="block">
          <span className="mb-1 block text-xs text-gray-400">{t('studioTools.marketplaceLinkOptional')}</span>
          <input type="url" value={link} maxLength={300} onChange={(e) => setLink(e.target.value)} disabled={busy}
            onBlur={() => { const next = link.trim(); if (next !== saved) save({ shown: true, marketplaceUrl: next === '' ? null : next }) }}
            className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-1.5 text-white outline-none focus:border-blue-400" />
        </label>
      )}
      {error && <p className="text-amber-300" role="alert">{error}</p>}
    </div>
  )
}

function PaidRevision({ designId, category, f, onChanged, scene, mine, act }: { designId: string; category: string; f: FinalizedRevision; onChanged: () => Promise<void>; scene?: boolean; mine: boolean; act: boolean }) {
  const { t } = useI18n()
  const api = useApi()
  const { token } = useAuth()
  const actions = revisionActions(f, new Date())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reporting, setReporting] = useState(false)
  const [text, setText] = useState('')
  const [refunded, setRefunded] = useState<{ refundCents: number; creditedCents: number } | null>(null)
  const [cosigning, setCosigning] = useState(false)
  const [cosignResult, setCosignResult] = useState<{
    filename: string
    sha256: string
    proof: VirviProofArtifact
    securityLevel?: ProofSecurityLevel | null
    fragmentUrl: string
  } | null>(null)
  const [cosignNeedsSetup, setCosignNeedsSetup] = useState(false)
  const [copiedProof, setCopiedProof] = useState(false)
  const mana = manaBack(f.report)

  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await fn()
    } catch (err) {
      setError(refusalMessage(err as never, new Date()).text)
    } finally {
      setBusy(false)
    }
  }

  const download = () => run(async () => {
    const { blob, filename } = await api.downloadStudioPackage(designId, category, f.revision)
    saveBlob(blob, filename)
  })

  const cosignPackage = async () => {
    if (!token) return
    setCosigning(true)
    setError(null)
    setCosignNeedsSetup(false)
    try {
      const { identities } = await listMyIdentities(token)
      const primary = identities[0]
      if (!primary) {
        setCosignNeedsSetup(true)
        return
      }
      const { blob, filename } = await api.downloadStudioPackage(designId, category, f.revision)
      const sha256 = await hashBlobSha256Hex(blob)
      const hasPq = primary.credentials.some((c) => c.status === 'active' && c.kind === 'pq_mldsa')
      const issued = await generateQuickProof(token, {
        identityId: primary.id,
        purpose: 'content-authenticity',
        platform: 'virvi-design-studio',
        description: `Finalized Virvi Design Studio package (${category}, revision ${f.revision})`,
        contentSha256: sha256,
        contentName: filename,
        contentType: blob.type || 'application/zip',
        contentBytes: blob.size,
        ttlSeconds: 300,
        ...(hasPq ? { version: 2 as const, signatureType: 'hybrid' as const } : { version: 1 as const }),
      })
      setCosignResult({
        filename,
        sha256,
        proof: issued.proof,
        securityLevel: issued.securityLevel,
        fragmentUrl: issued.fragmentUrl,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : t('studioTools.cosignErrorFallback'))
    } finally {
      setCosigning(false)
    }
  }

  const retry = () => run(async () => {
    await api.retryStudioPackage(designId, category, f.revision)
    await onChanged()
  })

  const report = () => run(async () => {
    const r = await api.reportStudioMistake(designId, category, f.revision, text.trim())
    if (r.status === 'refunded') setRefunded({ refundCents: r.refundCents, creditedCents: r.creditedCents ?? 0 })
    setReporting(false)
    await onChanged()
  })

  // The MANA share of a refund went back as Virvi credit: it can go back to the wallet as MANA instead
  const manaInstead = () => run(async () => {
    await api.requestStudioManaRefund(f.report!.id!)
    await onChanged()
  })

  return (
    <li className="px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="font-medium">{t('studioWs.revisionMeta', { rev: f.revision })}</p>
          <p className="text-xs text-gray-500">
            {f.kind === 'first' ? t('studioTools.firstFinalize') : t('studioTools.revisionLabel')}{f.amountCents !== null && ` · ${formatCents(f.amountCents)}`}
            {f.paidAt && t('studioTools.paidOn', { date: new Date(f.paidAt).toLocaleDateString() })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {f.report && (f.report.status === 'waived' || f.report.status === 'refunded') && (
            <Badge tone="success">{f.report.status === 'waived' ? t('studioTools.waived') : t('studioTools.refunded')}</Badge>
          )}
          {actions.packaging && <span className="text-gray-400">{t('studioTools.packaging')}</span>}
          {actions.download && scene && mine && <Link href="/library?tab=mine&type=model" className="text-blue-300 underline">{t('studioTools.inYourLibrary')}</Link>}
          {actions.download && <PrimaryButton type="button" disabled={busy || cosigning} onClick={download}>{t('studio.download')}</PrimaryButton>}
          {actions.download && mine && token && (
            <button
              type="button"
              disabled={busy || cosigning}
              onClick={cosignPackage}
              className="rounded-md border border-blue-700 bg-blue-950/60 px-3 py-1.5 text-xs font-medium text-blue-200 hover:bg-blue-900/70 hover:text-white disabled:opacity-50"
            >
              {cosigning ? t('studioTools.signing') : t('studioTools.cosignButton')}
            </button>
          )}
          {actions.retry && act && <PrimaryButton type="button" disabled={busy} onClick={retry}>{t('studioWs.tryAgain')}</PrimaryButton>}
          {mine && actions.report === 'open' && !reporting && refunded === null && (
            <button type="button" onClick={() => setReporting(true)} className="text-gray-400 underline hover:text-white">{t('studioTools.reportMistake')}</button>
          )}
        </div>
      </div>
      {actions.retry && <p className="mt-1 text-xs text-gray-500">{act ? t('studioTools.packagingFailedRetry') : t('studioTools.packagingFailed')}</p>}
      {reporting && (
        <form className="mt-3 space-y-2" onSubmit={(e) => { e.preventDefault(); if (reportOk(text)) report() }}>
          <label className="block">
            <span className="mb-1 block text-xs text-gray-400">{t('studioWs.whatWentWrong')}</span>
            <textarea rows={3} maxLength={REPORT_MAX} value={text} onChange={(e) => setText(e.target.value)} autoFocus
              className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-white outline-none focus:border-blue-400" />
          </label>
          <div className="flex gap-2">
            <PrimaryButton type="submit" disabled={busy || !reportOk(text)}>{t('studioTools.refundRevision')}</PrimaryButton>
            <button type="button" onClick={() => setReporting(false)} className="rounded-md bg-gray-800 px-4 py-2 text-sm hover:bg-gray-700">{t('studio.cancel')}</button>
          </div>
        </form>
      )}
      {refunded !== null && (
        <p className="mt-2 text-emerald-300" role="status">
          {t('studioTools.refundedAmount', { amount: formatCents(refunded.refundCents) })}
          {refunded.creditedCents > 0 && t('studioTools.refundedCredit', { credit: formatCredit(refunded.creditedCents) })}
        </p>
      )}
      {mine && mana.offer && (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <p className="text-gray-300">{t('studioTools.paidInMana', { credit: formatCredit(f.report!.manaCents!) })}</p>
          <button type="button" disabled={busy} onClick={manaInstead} className="rounded-md bg-gray-800 px-3 py-1.5 text-sm hover:bg-gray-700 disabled:opacity-50">
            {t('studioTools.sendBackAsMana')}
          </button>
        </div>
      )}
      {mine && mana.note && <p className="mt-2 text-gray-300" role="status">{mana.note}</p>}
      {mine && f.report && reportCopy(f.report.status) && <p className="mt-2 text-gray-300" role="status">{reportCopy(f.report.status)}</p>}
      {cosignNeedsSetup && (
        <p className="mt-2 rounded-md border border-blue-800/70 bg-blue-950/40 px-3 py-2 text-xs text-blue-200" role="status">
          {t('studioTools.cosignSetupPrefix')}{' '}
          <Link href="/proof/manage/" className="underline hover:text-white">
            {t('studioTools.cosignSetupLink')}
          </Link>{' '}
          {t('studioTools.cosignSetupSuffix')}
        </p>
      )}
      {cosignResult && (
        <div className="mt-3 space-y-2 rounded-lg border border-emerald-800/80 bg-emerald-950/30 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-emerald-200">
              {t('studioTools.cosignedHeading', { level: cosignResult.securityLevel === 'hybrid_pq' ? t('studioTools.cosignLevelPq') : t('studioTools.cosignLevelV1') })}
            </span>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  const proofBlob = new Blob([JSON.stringify(cosignResult.proof, null, 2)], { type: 'application/json' })
                  saveBlob(proofBlob, `${cosignResult.filename}.virvi-proof.json`)
                }}
                className="rounded bg-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-600"
              >
                {t('studioTools.downloadProofJson')}
              </button>
              <button
                type="button"
                onClick={async () => {
                  await navigator.clipboard.writeText(cosignResult.fragmentUrl)
                  setCopiedProof(true)
                  setTimeout(() => setCopiedProof(false), 2000)
                }}
                className="rounded bg-gray-800 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-gray-700"
              >
                {copiedProof ? t('studioTools.copiedLink') : t('studioTools.copyVerifyLink')}
              </button>
            </div>
          </div>
          <div className="font-mono text-[11px] text-emerald-100 break-all">
            {cosignResult.filename} · SHA-256: {cosignResult.sha256}
          </div>
          <p className="text-[11px] text-gray-400">
            {t('studioTools.cosignDisclaimer')}
          </p>
        </div>
      )}
      {error && <p className="mt-2 text-amber-300" role="alert">{error}</p>}
    </li>
  )
}
