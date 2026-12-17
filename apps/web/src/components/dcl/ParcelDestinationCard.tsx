'use client'
// One scene's Genesis City parcels destination on the deploy page: status, last deploy, Redeploy now (signed in the
// browser by an owner or operator, or by Virvi once it is an operator), "Use the live version", signing each deploy
// yourself again (free), and the optional operator grant.
import { useEffect, useState } from 'react'
import { DCL_PARCEL_M, plotBounds } from '@virvixr/shared'
import { useApi, type DclDeployment, type DclDestination, type DclLiveStatus } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { canReplaceLive, deploymentStatusLabel, destinationLocation, formatDateTime, modeLabel, replaceLivePrompt, signErrorMessage, statusView } from '@/lib/deploy'
import { placeLabel, SIGNERS_UNKNOWN_NOTE } from '@/lib/import'
import { jumpInUrl, progressLines } from '@/lib/wizard/run'
import { Badge, ConfirmAction } from '@/components/ui'
import { ProgressLines, useShownPhase } from '@/components/wizard/ProgressLines'
import { useWorldSigning } from './useWorldSigning'
import { DownloadLiveButton } from './DownloadLiveButton'
import { DownloadBackupButton } from './DownloadBackupButton'
import { LiveStatusLine } from './LiveStatusLine'
import { MapDataLine } from './MapDataLine'
import { ParcelGrantCard } from './ParcelGrantCard'
import { ResizePlotPanel } from './ResizePlotPanel'

const button = 'rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50'
const secondary = 'rounded-md bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-50'

export function ParcelDestinationCard({ destination, history, onChanged }: {
  destination: DclDestination
  /** This destination's deployments, newest first. */
  history: DclDeployment[]
  onChanged: (dest: DclDestination) => void
}) {
  const { t } = useI18n()
  const api = useApi()
  const [dest, setDest] = useState(destination)
  const [signers, setSigners] = useState<string[] | null | undefined>(undefined)
  const [mapStale, setMapStale] = useState(false)
  const [liveStatus, setLiveStatus] = useState<DclLiveStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState<null | 'rebase' | 'mode'>(null)
  const [showResize, setShowResize] = useState(false)
  /** Bumped to make the grant card read the rights again after the mode changed here. */
  const [grantKey, setGrantKey] = useState(0)
  const signing = useWorldSigning({ ...dest, signers })
  const { view } = signing
  const shownPhase = useShownPhase(view.phase)

  const load = () =>
    api.getDclDestination(dest.id)
      .then((d) => { setDest(d.destination); setSigners(d.signers); setMapStale(!!d.mapOutOfDate); setLiveStatus(d.liveStatus ?? null) })
      .catch((err) => setError(signErrorMessage(err, { ...dest, kind: 'parcels' })))
  useEffect(() => { load() }, [dest.id])

  const loc = destinationLocation(dest)
  const status = statusView(dest)
  const last = history[0] ?? null
  const redeploying = view.status === 'running'
  const running = redeploying || busy !== null
  const active = dest.mode === 'virvi' && !!dest.grantedAt

  const act = async (kind: NonNullable<typeof busy>, fn: () => Promise<{ destination: DclDestination; message?: string }>, done: string) => {
    setBusy(kind)
    setError(null)
    setNotice(null)
    signing.reset()
    try {
      const r = await fn()
      setDest(r.destination)
      onChanged(r.destination)
      setNotice(r.message ?? done)
      setGrantKey((k) => k + 1)
      load()
    } catch (err) {
      setError(signErrorMessage(err, { ...dest, kind: 'parcels' }))
    }
    setBusy(null)
  }
  // Free: Virvi stays an operator on-chain (removing that is the grant card's transaction), it just stops deploying
  const signEach = () => act('mode', () => api.patchDclDestination(dest.id, { mode: 'sign' }), t('dcl.signEachDone'))
  const rebase = () => act('rebase', () => api.rebaseDclDestination(dest.id), t('dcl.rebaseParcelsDone'))

  const redeploy = async () => {
    setError(null)
    setNotice(null)
    // Signers are read before the wallet is asked, so the right wallets are accepted
    await signing.deploy()
    onChanged(dest)
    load()
  }
  const forceRedeploy = async () => {
    setError(null)
    setNotice(null)
    await signing.deploy({ force: true })
    onChanged(dest)
    load()
  }
  // The live scene changed outside Virvi and the owner wants Virvi's scene back there, overwriting it
  const replaceLive = async () => {
    setError(null)
    setNotice(null)
    await signing.deploy({ replaceLive: true })
    onChanged(dest)
    load()
  }

  const canForce = !dest.adopted && liveStatus?.codeSource !== 'creator_hub' && (!!dest.lastEntityId || history.length > 0)
  const canResize = !dest.adopted && liveStatus?.codeSource !== 'creator_hub'
  const bounds = plotBounds(dest.parcels, dest.base)
  const liveBounds = liveStatus?.liveParcels ? plotBounds(liveStatus.liveParcels) : null

  return (
    <div className="space-y-4 rounded-lg border border-gray-800 bg-gray-900 p-5 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <a href={jumpInUrl(loc)} target="_blank" rel="noreferrer" className="truncate text-base font-medium text-white hover:text-blue-300">{placeLabel(loc)}</a>
          <p className="text-gray-400">
            {modeLabel(dest)}{dest.adopted ? t('dcl.creatorHubSuffix') : ''}
            {bounds ? ` · ${t('resizePlot.plotSummary', { w: bounds.width, d: bounds.depth, xm: bounds.width * DCL_PARCEL_M, zm: bounds.depth * DCL_PARCEL_M })}` : ''}
          </p>
          {dest.adopted && (
            <p className="mt-1 text-xs text-gray-500">
              {t('dcl.adoptedParcelsNote')}
            </p>
          )}
        </div>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>

      {status.line && <p className={status.tone === 'danger' ? 'text-red-300' : 'text-yellow-200'}>{status.line}</p>}

      <LiveStatusLine liveStatus={liveStatus} />
      {liveStatus?.plotOutOfDate && bounds && (
        <p className="rounded-md border border-yellow-700/50 bg-yellow-950/30 px-3 py-2 text-xs text-yellow-200" role="status">
          {t('resizePlot.outOfDate', {
            live: liveBounds ? `${liveBounds.width}×${liveBounds.depth}` : `${liveStatus.liveParcels?.length ?? '?'} parcels`,
            next: `${bounds.width}×${bounds.depth}`,
          })}
        </p>
      )}

      <div>
        <p className="text-xs text-gray-500">{t('dcl.lastDeploy')}</p>
        <p className="text-gray-200">
          {last ? `${deploymentStatusLabel(last.status)} · ${formatDateTime(last.deployedAt ?? last.createdAt)}` : t('dcl.notDeployedYet')}
        </p>
        {last?.status === 'deployed' && (
          <div className="mt-1.5 flex flex-wrap gap-2">
            <DownloadLiveButton deploymentId={last.id} className={secondary} />
            <DownloadBackupButton sceneId={dest.sceneId} destinationId={dest.id} className={secondary} />
          </div>
        )}
        <MapDataLine destination={dest} />
        {mapStale && (
          <p className="mt-1.5 text-yellow-200">
            {t('dcl.mapOutOfDate')}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={redeploy} disabled={running} className={button}>
          {redeploying ? t('dcl.deploying') : dest.lastEntityId || history.length > 0 ? t('dcl.redeployNow') : t('dcl.deployNow')}
        </button>
        {canForce && (
          <button type="button" onClick={forceRedeploy} disabled={running} className={secondary}>
            {t('dcl.forceRedeploy')}
          </button>
        )}
        {canResize && (
          <button type="button" onClick={() => setShowResize((v) => !v)} disabled={running} className={secondary}>
            {showResize ? t('resizePlot.closeBtn') : t('resizePlot.openBtn')}
          </button>
        )}
        {active && (
          <button type="button" onClick={signEach} disabled={running} className={secondary}>
            {busy === 'mode' ? t('dcl.working') : t('dcl.signEachMyself')}
          </button>
        )}
        {dest.status === 'needs_review' && (
          <ConfirmAction
            disabled={running}
            danger={false}
            confirmLabel={t('dcl.useItConfirm')}
            prompt={t('dcl.rebaseParcelsPrompt', { place: placeLabel(loc) })}
            onConfirm={rebase}
            className={secondary}
          >
            {t('dcl.useLiveVersion')}
          </ConfirmAction>
        )}
        {canReplaceLive(dest) && (
          <ConfirmAction
            disabled={running}
            confirmLabel={t('dcl.replaceItConfirm')}
            prompt={replaceLivePrompt(placeLabel(loc))}
            onConfirm={replaceLive}
            className={secondary}
          >
            {t('dcl.replaceWithVirvi')}
          </ConfirmAction>
        )}
      </div>
      {signers === null && <p className="text-yellow-200">{SIGNERS_UNKNOWN_NOTE}</p>}

      {view.underway && <ProgressLines lines={progressLines(shownPhase, view.models, view.status === 'failed')} />}
      {signing.asking && (
        <p className="rounded-md border border-blue-900/60 bg-blue-950/40 px-3 py-2 text-blue-200" role="status">
          {t('dcl.checkWalletParcels')}
        </p>
      )}
      {view.status === 'done' && <p className="text-green-300">{t('dcl.liveInPlace', { place: placeLabel(loc) })}</p>}
      {notice && <p className="rounded-md border border-blue-900/60 bg-blue-950/40 px-3 py-2 text-blue-200" role="status">{notice}</p>}
      {(error || view.error) && (
        (error ?? view.error)?.includes('already running the latest Virvi release') ? (
          <p className="rounded-md border border-blue-900/60 bg-blue-950/40 px-3 py-2 text-blue-200" role="status">{error ?? view.error}</p>
        ) : (
          <p className="rounded-md border border-red-900/60 bg-red-950/40 px-3 py-2 text-red-300" role="alert">{error ?? view.error}</p>
        )
      )}

      {showResize && canResize && (
        <ResizePlotPanel
          destination={dest}
          onResized={(result, msg) => {
            setDest(result.destination)
            onChanged(result.destination)
            setNotice(msg)
            setGrantKey((k) => k + 1)
            setShowResize(false)
            load()
          }}
          onClose={() => setShowResize(false)}
        />
      )}

      <ParcelGrantCard key={grantKey} destinationId={dest.id} onChanged={() => { load(); onChanged(dest) }} />
    </div>
  )
}
