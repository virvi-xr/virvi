'use client'
// One scene's Decentraland World on the deploy page: mode, status, models waiting, Redeploy now, the
// permission for Virvi, "Use the live version", "Download what went live", the deploy history and "Disconnect this World".
import { useEffect, useState } from 'react'
import Link from 'next/link'
import { DCL_PARCEL_M, plotBounds } from '@virvixr/shared'
import { useApi, type DclDeployment, type DclDestination, type DclLiveStatus, type DclPendingModel } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import {
  canReplaceLive, deploymentStatusLabel, deploymentSummary, replaceLivePrompt, formatDateTime, modeLabel, pendingLine, signErrorMessage, statusView,
} from '@/lib/deploy'
import { errorCode, grantVirvi, jumpInUrl, progressLines, revokeVirvi } from '@/lib/wizard/run'
import { disconnectedNotice, disconnectFromCardPrompt } from '@/lib/world-disconnect'
import { Badge, ConfirmAction } from '@/components/ui'
import { ProgressLines, useShownPhase } from '@/components/wizard/ProgressLines'
import { useWorldSigning } from './useWorldSigning'
import { DownloadLiveButton } from './DownloadLiveButton'
import { DownloadBackupButton } from './DownloadBackupButton'
import { LiveStatusLine } from './LiveStatusLine'
import { MapDataLine } from './MapDataLine'
import { ResizePlotPanel } from './ResizePlotPanel'
import { editableSpawn, SpawnPointPanel, spawnErrorKey } from './SpawnPointPanel'

interface Detail {
  /** Over the triangles Decentraland recommends: shown, never a stop. */
  warning: string | null
  pending: DclPendingModel[]
  refused: Array<{ name: string; reason: string }>
  lastDeployment: DclDeployment | null
  liveStatus: DclLiveStatus | null
}

const button = 'rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50'
const secondary = 'rounded-md bg-gray-800 px-3 py-1.5 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-50'

export function WorldDestinationCard({ destination, history, virviDeploys, offerGrant, onChanged, onDisconnected, canDisconnect = true }: {
  destination: DclDestination
  /** This destination's deployments, newest first. */
  history: DclDeployment[]
  /** Whether Virvi's deploy wallet is set up on the server. */
  virviDeploys: boolean
  /** Just adopted: offer the permission straight away. */
  offerGrant?: boolean
  /** Something changed (a deploy, the mode): the page reloads the history. */
  onChanged: (dest: DclDestination) => void
  /** The World was disconnected from the scene: the page drops the card and shows `notice`. */
  onDisconnected: (dest: DclDestination, notice: string) => void
  /** Full access to the scene (owner or co-host): only then is "Disconnect this World" offered. */
  canDisconnect?: boolean
}) {
  const { t } = useI18n()
  const { user } = useAuth()
  const api = useApi()
  const [dest, setDest] = useState(destination)
  const [detail, setDetail] = useState<Detail | null>(null)
  const [busy, setBusy] = useState<null | 'grant' | 'revoke' | 'rebase' | 'mode' | 'disconnect' | 'spawn'>(null)
  const [error, setError] = useState<string | null>(null)
  /** grant_partial: Virvi may hold World-wide rights, so removing them is offered until it works. */
  const [partial, setPartial] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [panel, setPanel] = useState<'resize' | 'spawn' | null>(null)
  const signing = useWorldSigning(dest)
  const { view } = signing
  const shownPhase = useShownPhase(view.phase)

  const load = () =>
    api.getDclDestination(dest.id)
      .then((d) => {
        setDest(d.destination)
        setDetail({ pending: d.pending, refused: d.refused, lastDeployment: d.lastDeployment, warning: d.warning ?? null, liveStatus: d.liveStatus ?? null })
      })
      .catch((err) => setError(signErrorMessage(err, dest)))

  useEffect(() => { load() }, [dest.id])

  const changed = (next: DclDestination) => {
    setDest(next)
    onChanged(next)
    load()
  }

  const act = async (kind: NonNullable<typeof busy>, fn: () => Promise<DclDestination>, done: string) => {
    setBusy(kind)
    setError(null)
    setNotice(null)
    signing.reset()
    try {
      const next = await fn()
      changed(next)
      // The persistent pending message already confirms a staged spawn edit.
      if (kind !== 'spawn' || !next.spawn?.editedFor) setNotice(done)
      if (kind === 'spawn') setPanel(null)
      if (kind === 'revoke') setPartial(false)
    } catch (err) {
      if (errorCode(err) === 'grant_partial') setPartial(true)
      setError(kind === 'spawn' ? t(spawnErrorKey(errorCode(err))) : signErrorMessage(err, dest))
    }
    setBusy(null)
  }

  const grant = () => act('grant', async () => grantVirvi(dest.id, await signing.signer(), api),
    t('dcl.grantWorldDone', { world: dest.worldName }))
  const revoke = () => act('revoke', async () => revokeVirvi(dest.id, await signing.signer(), api),
    t('dcl.revokeWorldDone', { world: dest.worldName }))
  // Nothing was granted yet, so there is no permission to remove: just stop asking for one.
  const signEach = () => act('mode', async () => (await api.patchDclDestination(dest.id, { mode: 'sign' })).destination,
    t('dcl.signEachDone'))
  const rebase = () => act('rebase', async () => (await api.rebaseDclDestination(dest.id)).destination,
    t('dcl.rebaseWorldDone'))

  // Only Virvi's link goes: the World keeps what's live, and Virvi's permission stays until the owner removes it
  const disconnect = async () => {
    setBusy('disconnect')
    setError(null)
    setNotice(null)
    try {
      onDisconnected(dest, disconnectedNotice(await api.disconnectDclDestination(dest.id)))
    } catch (err) {
      setError(signErrorMessage(err, dest))
      setBusy(null)
    }
  }

  const redeploy = async () => {
    setError(null)
    setNotice(null)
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

  const status = statusView(dest)
  const granted = dest.mode === 'virvi' && !!dest.grantedAt
  const running = view.status === 'running' || busy !== null
  const canForce = !dest.adopted && detail?.liveStatus?.codeSource !== 'creator_hub' && (!!dest.lastEntityId || history.length > 0) && (dest.mode === 'sign' || granted)
  const canResize = canDisconnect && !dest.adopted && detail?.liveStatus?.codeSource !== 'creator_hub'
  const spawn = editableSpawn(dest, detail?.liveStatus, user?.id, canDisconnect)
  const bounds = plotBounds(dest.parcels, dest.base)
  const liveBounds = detail?.liveStatus?.liveParcels ? plotBounds(detail.liveStatus.liveParcels) : null
  const pending = detail?.pending.length ?? null
  const last = detail?.lastDeployment ?? history[0] ?? null
  const lines = progressLines(shownPhase, view.models, view.status === 'failed')
  // The button that removes Virvi's permission, as it reads now (null when the card doesn't offer it)
  const revokeLabel = granted ? t('dcl.switchToSigning') : partial ? t('dcl.removeVirviPerm') : null

  return (
    <div className="space-y-4 rounded-lg border border-gray-800 bg-gray-900 p-5 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <a href={jumpInUrl(dest.worldName)} target="_blank" rel="noreferrer" className="truncate text-base font-medium text-white hover:text-blue-300">{dest.worldName}</a>
          <p className="text-gray-400">
            {modeLabel(dest)}{dest.adopted ? t('dcl.creatorHubSuffix') : ''}
            {bounds ? ` · ${t('resizePlot.plotSummary', { w: bounds.width, d: bounds.depth, xm: bounds.width * DCL_PARCEL_M, zm: bounds.depth * DCL_PARCEL_M })}` : ''}
          </p>
        </div>
        <Badge tone={status.tone}>{status.label}</Badge>
      </div>

      {status.line && <p className={status.tone === 'danger' ? 'text-red-300' : 'text-yellow-200'}>{status.line}</p>}
      {detail?.warning && <p className="text-yellow-200">{detail.warning}</p>}
      <LiveStatusLine liveStatus={detail?.liveStatus} />
      {spawn?.staged && (
        <p className="rounded-md border border-blue-900/60 bg-blue-950/40 px-3 py-2 text-blue-200" role="status">
          {t('worldSpawn.pending', { x: spawn.current.x, z: spawn.current.z })}
        </p>
      )}
      {detail?.liveStatus?.plotOutOfDate && bounds && (
        <p className="rounded-md border border-yellow-700/50 bg-yellow-950/30 px-3 py-2 text-xs text-yellow-200" role="status">
          {t('resizePlot.outOfDate', {
            live: liveBounds ? `${liveBounds.width}×${liveBounds.depth}` : `${detail.liveStatus.liveParcels?.length ?? '?'} parcels`,
            next: `${bounds.width}×${bounds.depth}`,
          })}
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <p className="text-xs text-gray-500">{t('dcl.modelsLabel')}</p>
          <p className="text-gray-200">{pending === null ? '…' : pendingLine(detail!.pending)}</p>
          {pending !== null && pending > 0 && (
            <p className="mt-0.5 text-xs text-gray-500">{detail!.pending.map((m) => m.name).join(', ')}</p>
          )}
        </div>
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
        </div>
      </div>

      {detail && detail.refused.length > 0 && (
        <div className="text-yellow-200">
          <p>{t('dcl.leftOutTitle')}</p>
          <ul className="list-disc pl-5">
            {detail.refused.map((r) => <li key={r.name}>{r.name}: {r.reason}</li>)}
          </ul>
        </div>
      )}

      {offerGrant && dest.mode === 'sign' && virviDeploys && !notice && (
        <div className="rounded-md border border-blue-500/40 bg-blue-950/30 p-3 text-blue-100">
          <p className="font-medium">{t('dcl.worldConnected', { world: dest.worldName })}</p>
          <p className="mt-1 text-blue-200/80">
            {t('dcl.offerGrantDesc')}
          </p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {dest.mode === 'sign' && busy === 'spawn' ? (
          <button type="button" disabled className={button}>{t('dcl.redeployNow')}</button>
        ) : dest.mode === 'sign' ? (
          <Link href={`/publish/?d=${dest.id}`} className={button}>{dest.lastEntityId || history.length > 0 ? t('dcl.redeployNow') : t('dcl.deployNow')}</Link>
        ) : granted ? (
          <button type="button" onClick={redeploy} disabled={running} className={button}>
            {view.status === 'running' ? t('dcl.deploying') : dest.lastEntityId || history.length > 0 ? t('dcl.redeployNow') : t('dcl.deployNow')}
          </button>
        ) : null}
        {canForce && (
          <button type="button" onClick={forceRedeploy} disabled={running} className={secondary}>
            {t('dcl.forceRedeploy')}
          </button>
        )}
        {spawn && (
          <button type="button" aria-expanded={panel === 'spawn'} disabled={running || panel === 'resize'} className={secondary}
            onClick={() => setPanel(panel === 'spawn' ? null : 'spawn')}>
            {panel === 'spawn' ? t('worldSpawn.close') : t('worldSpawn.title')}
          </button>
        )}
        {canResize && (
          <button type="button" onClick={() => setPanel(panel === 'resize' ? null : 'resize')} disabled={running || (!!spawn && panel === 'spawn')} className={secondary}>
            {panel === 'resize' ? t('resizePlot.closeBtn') : t('resizePlot.openBtn')}
          </button>
        )}
        {virviDeploys && !granted && (
          <button type="button" onClick={grant} disabled={running} className={dest.mode === 'sign' ? secondary : button}>
            {busy === 'grant' ? t('dcl.working') : t('dcl.letVirviDeployMe')}
          </button>
        )}
        {dest.mode === 'virvi' && !granted && (
          <button type="button" onClick={signEach} disabled={running} className={secondary}>{t('dcl.signEachInstead')}</button>
        )}
        {(granted || partial) && (
          <ConfirmAction
            disabled={running}
            danger={false}
            confirmLabel={t('dcl.signToSwitch')}
            prompt={t('dcl.revokeWorldPrompt', { world: dest.worldName })}
            onConfirm={revoke}
            className={secondary}
          >
            {busy === 'revoke' ? t('dcl.working') : revokeLabel}
          </ConfirmAction>
        )}
        {dest.status === 'needs_review' && (
          <ConfirmAction
            disabled={running}
            danger={false}
            confirmLabel={t('dcl.useItConfirm')}
            prompt={t('dcl.rebaseWorldPrompt', { world: dest.worldName })}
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
            prompt={replaceLivePrompt(dest.worldName)}
            onConfirm={replaceLive}
            className={secondary}
          >
            {t('dcl.replaceWithVirvi')}
          </ConfirmAction>
        )}
        {canDisconnect && (
          <ConfirmAction
            disabled={running}
            confirmLabel={t('resonite.disconnect')}
            prompt={disconnectFromCardPrompt(dest.worldName, revokeLabel)}
            onConfirm={disconnect}
            className={`${secondary} sm:ml-auto`}
          >
            {busy === 'disconnect' ? t('dcl.disconnecting') : t('dcl.disconnectWorld')}
          </ConfirmAction>
        )}
      </div>

      {view.underway && <ProgressLines lines={lines} />}
      {signing.asking && (
        <p className="rounded-md border border-blue-900/60 bg-blue-950/40 px-3 py-2 text-blue-200" role="status">
          {t('dcl.checkWalletWorld', { world: dest.worldName })}
        </p>
      )}
      {view.status === 'done' && <p className="text-green-300">{t('dcl.liveInPlace', { place: dest.worldName })}</p>}
      {(error || view.error) && (
        (error ?? view.error)?.includes('already running the latest Virvi release') ? (
          <p className="rounded-md border border-blue-900/60 bg-blue-950/40 px-3 py-2 text-blue-200" role="status">{error ?? view.error}</p>
        ) : (
          <p className="rounded-md border border-red-900/60 bg-red-950/40 px-3 py-2 text-red-300" role="alert">{error ?? view.error}</p>
        )
      )}
      {notice && <p className="rounded-md border border-blue-900/60 bg-blue-950/40 px-3 py-2 text-blue-200" role="status">{notice}</p>}

      {panel === 'spawn' && spawn && (
        <SpawnPointPanel
          key={`${spawn.current.x},${spawn.current.z}`}
          plot={dest}
          current={spawn.current}
          live={spawn.live}
          disabled={running}
          saving={busy === 'spawn'}
          onSave={(point) => act('spawn', async () => (await api.setDclSpawn(dest.id, point)).destination,
            t('worldSpawn.saved'))}
        />
      )}

      {panel === 'resize' && canResize && (
        <ResizePlotPanel
          destination={dest}
          onResized={(result, msg) => {
            changed(result.destination)
            setNotice(msg)
            setPanel(null)
          }}
          onClose={() => setPanel(null)}
        />
      )}

      {history.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer select-none text-gray-400 hover:text-white">{t('dcl.deployHistory', { count: history.length })}</summary>
          <ul className="mt-2 divide-y divide-gray-800 rounded-md border border-gray-800">
            {history.map((d) => (
              <li key={d.id} className="flex flex-wrap items-baseline justify-between gap-2 px-3 py-2">
                <span className={d.status === 'failed' ? 'text-red-300' : d.status === 'deployed' ? 'text-gray-200' : 'text-yellow-200'}>
                  {deploymentStatusLabel(d.status)}
                  {deploymentSummary(d) && <span className="text-gray-500"> · {deploymentSummary(d)}</span>}
                </span>
                <span className="text-xs text-gray-500">{formatDateTime(d.deployedAt ?? d.createdAt)}</span>
                {d.errorMessage && <p className="w-full text-xs text-red-300">{d.errorMessage}</p>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

/** A Creator Hub `@virvixr/dcl` scene set up in-world for this scene, with no destination yet. */
export function AdoptWorldCard({ world, sceneId, onAdopted }: { world: string; sceneId: string; onAdopted: (dest: DclDestination) => void }) {
  const { t } = useI18n()
  const api = useApi()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const adopt = async () => {
    setBusy(true)
    setError(null)
    try {
      // No plot: the destination takes the live scene's parcels and files, and its code is never touched.
      const { destination } = await api.createDclDestination({ sceneId, world, mode: 'sign' })
      onAdopted(destination)
    } catch (err) {
      setError(signErrorMessage(err, { ownerWallet: '', worldName: world }))
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-dashed border-gray-700 bg-gray-900 p-5 text-sm">
      <p className="text-base font-medium text-white">{world}</p>
      <p className="text-gray-400">
        {t('dcl.adoptWorldDesc', { world })}
      </p>
      {error && <p className="rounded-md border border-red-900/60 bg-red-950/40 px-3 py-2 text-red-300" role="alert">{error}</p>}
      <button type="button" onClick={adopt} disabled={busy} className={button}>
        {busy ? t('dcl.connecting') : t('dcl.turnOnDeploysFor', { world })}
      </button>
    </div>
  )
}
