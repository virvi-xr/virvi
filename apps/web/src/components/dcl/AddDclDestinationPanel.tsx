'use client'
// Deploy an existing Virvi scene to a new Decentraland World or Genesis City LAND parcels.
import { useEffect, useRef, useState } from 'react'
import { MAX_PLOT_SIDE, type Plot } from '@virvixr/shared'
import { useApi, type ConnectedScene, type DclDeployment, type DclDestination, type DclDestinationMode, type DclParcelCheck, type DclWorld } from '@/lib/api'
import { getBrowserWallet, signWalletChallenge } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { buildRectParcels, parseParcelList, PLOT_PRESETS } from '@/lib/dcl-parcels'
import { linkedWalletNote } from '@/lib/dcl-link-wallet'
import { normalizeWorldName, shortAddress } from '@/lib/wizard/helpers'
import {
  deployVirvi, errorCode, GRANT_PARTIAL_MESSAGE, grantVirvi, jumpInUrl, progressLines, publishSigned, watchDeployment, wizardErrorMessage,
  type Phase, type RunUpdate,
} from '@/lib/wizard/run'
import { worldInUseView } from '@/lib/world-disconnect'
import { Badge } from '@/components/ui'
import { ProgressLines, useShownPhase } from '@/components/wizard/ProgressLines'
import { WorldInUseNotice } from '@/components/wizard/WorldInUseNotice'

const inputClass = 'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'
const primaryBtn = 'rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50'
const secondaryBtn = 'rounded-md bg-gray-800 px-3 py-2 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-50'

type TargetTab = 'world' | 'parcels'
type ParcelInputMode = 'rect' | 'list'

type NamesState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; wallets: Array<{ address: string; names: DclWorld[] }> }

interface PickedWorld {
  world: string
  wallet: string
  hasScene: boolean
  footprint: { base: string; parcels: string[] } | null
  connectedScene: ConnectedScene | null
}

interface DeployRun {
  status: 'idle' | 'running' | 'failed' | 'done'
  phase: Phase
  models: number | null
  walletPrompt: null | 'grant' | 'deploy'
  deployment: DclDeployment | null
  error: string | null
  partial: string | null
}

const idleRun: DeployRun = {
  status: 'idle', phase: 'packing', models: null, walletPrompt: null, deployment: null, error: null, partial: null,
}

export function AddDclDestinationPanel({
  sceneId,
  virviDeploys,
  existingWorlds,
  onCreated,
  onClose,
}: {
  sceneId: string
  virviDeploys: boolean
  /** Worlds already connected to this scene (shown as already connected). */
  existingWorlds: Set<string>
  /** Called as soon as a destination row is created (and again when its first deploy completes). */
  onCreated: (dest: DclDestination, deployed: boolean) => void
  onClose: () => void
}) {
  const { t } = useI18n()
  const api = useApi()
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const [tab, setTab] = useState<TargetTab>('world')
  const [linking, setLinking] = useState(false)
  const [linkError, setLinkError] = useState<string | null>(null)
  const [linkNote, setLinkNote] = useState<string | null>(null)

  // ── World picker state ─────────────────────────────────────────────────────
  const [names, setNames] = useState<NamesState>({ status: 'loading' })
  const [picked, setPicked] = useState<PickedWorld | null>(null)
  const [checkingWorld, setCheckingWorld] = useState<string | null>(null)
  const [contractBlocked, setContractBlocked] = useState(false)
  const [replaceWorldOk, setReplaceWorldOk] = useState(false)
  const [typedWorld, setTypedWorld] = useState('')
  const [typedBusy, setTypedBusy] = useState(false)
  const [typedError, setTypedError] = useState<string | null>(null)

  // Plot size for World deploy
  const [plotWidth, setPlotWidth] = useState(2)
  const [plotDepth, setPlotDepth] = useState(2)
  const [mode, setMode] = useState<DclDestinationMode>(virviDeploys ? 'virvi' : 'sign')

  useEffect(() => {
    if (!virviDeploys && mode === 'virvi') setMode('sign')
  }, [virviDeploys, mode])

  const loadNames = () => {
    setNames({ status: 'loading' })
    api.getDclNames()
      .then((r) => { if (alive.current) setNames({ status: 'ready', wallets: r.wallets }) })
      .catch((err) => { if (alive.current) setNames({ status: 'error', message: wizardErrorMessage(err) }) })
  }

  useEffect(() => { loadNames() }, [])

  // ── Genesis City parcels state ─────────────────────────────────────────────
  const [parcelMode, setParcelMode] = useState<ParcelInputMode>('rect')
  const [baseX, setBaseX] = useState('0')
  const [baseY, setBaseY] = useState('0')
  const [landWidth, setLandWidth] = useState('1')
  const [landDepth, setLandDepth] = useState('1')
  const [parcelText, setParcelText] = useState('')
  const [parcelCheck, setParcelCheck] = useState<DclParcelCheck | null>(null)
  const [checkingParcels, setCheckingParcels] = useState(false)
  const [parcelError, setParcelError] = useState<string | null>(null)
  const [replaceParcelsOk, setReplaceParcelsOk] = useState(false)

  // ── Deploy execution state ─────────────────────────────────────────────────
  const [run, setRun] = useState<DeployRun>(idleRun)
  const createdDest = useRef<DclDestination | null>(null)
  const shownPhase = useShownPhase(run.phase)

  const linkWallet = async () => {
    setLinking(true)
    setLinkError(null)
    setLinkNote(null)
    const before = names.status === 'ready' ? names.wallets.map((w) => w.address) : []
    try {
      const proof = await signWalletChallenge()
      await api.linkWallet(proof)
      if (alive.current) setLinkNote(linkedWalletNote(before, proof.address))
      loadNames()
      setParcelCheck(null)
    } catch (err) {
      if (alive.current) setLinkError(wizardErrorMessage(err))
    } finally {
      if (alive.current) setLinking(false)
    }
  }

  const pickWorld = async (world: DclWorld, wallet: string) => {
    setReplaceWorldOk(false)
    setContractBlocked(false)
    setRun(idleRun)
    createdDest.current = null
    setCheckingWorld(world.world)
    const provider = getBrowserWallet()
    let contract = false
    if (provider && wallet) {
      try {
        contract = await (await import('@/lib/dcl-sign')).isContractWallet(provider, wallet)
      } catch {
        // Advisory check only
      }
    }
    if (!alive.current) return
    setCheckingWorld(null)
    if (contract) {
      setContractBlocked(true)
      setPicked(null)
      return
    }
    setPicked({
      world: world.world,
      wallet,
      hasScene: world.hasScene,
      footprint: world.footprint,
      connectedScene: world.connectedScene ?? null,
    })
  }

  const checkTypedWorld = async (e: React.FormEvent) => {
    e.preventDefault()
    const normalized = normalizeWorldName(typedWorld)
    if (!normalized) return
    setTypedBusy(true)
    setTypedError(null)
    try {
      const found = await api.getDclWorld(normalized)
      if (!alive.current) return
      if (!found.owner) {
        setTypedError(t('addDcl.worldNotOwned', { world: normalized }))
      } else {
        await pickWorld(found, '')
      }
    } catch (err) {
      if (alive.current) setTypedError(wizardErrorMessage(err))
    } finally {
      if (alive.current) setTypedBusy(false)
    }
  }

  const checkParcels = async (e?: React.FormEvent) => {
    e?.preventDefault()
    setParcelError(null)
    setParcelCheck(null)
    setReplaceParcelsOk(false)
    setRun(idleRun)
    createdDest.current = null

    let parcels: string[]
    let base: string | undefined
    if (parcelMode === 'rect') {
      const built = buildRectParcels(Number(baseX), Number(baseY), Number(landWidth), Number(landDepth))
      if (!built) {
        setParcelError(t('addDcl.errRectRange', { max: MAX_PLOT_SIDE }))
        return
      }
      parcels = built.parcels
      base = built.base
    } else {
      const parsed = parseParcelList(parcelText)
      if (parsed.error || !parsed.base) {
        setParcelError(parsed.error ?? t('addDcl.errParcelCoords'))
        return
      }
      parcels = parsed.parcels
      base = parsed.base
    }

    setCheckingParcels(true)
    try {
      const res = await api.checkDclParcels(parcels, base)
      if (alive.current) setParcelCheck(res)
    } catch (err) {
      if (alive.current) setParcelError(wizardErrorMessage(err))
    } finally {
      if (alive.current) setCheckingParcels(false)
    }
  }

  const updateRun = (u: RunUpdate) => {
    if (!alive.current) return
    setRun((prev) => ({
      ...prev,
      ...(u.phase ? { phase: u.phase } : {}),
      ...(u.models !== undefined ? { models: u.models } : {}),
      deployment: u.deployment ?? prev.deployment,
    }))
  }

  const startWorldDeploy = async () => {
    if (!picked) return
    const plot: Plot = { width: plotWidth, depth: plotDepth, base: { x: 0, y: 0 } }
    setRun({ ...idleRun, status: 'running', phase: 'packing' })
    try {
      let dest = createdDest.current
      if (!dest) {
        const res = await api.createDclDestination({ sceneId, world: picked.world, mode, plot })
        dest = res.destination
        createdDest.current = dest
        onCreated(dest, false)
      }

      const wallet = getBrowserWallet()
      if (!wallet) throw new Error(t('sceneDel.noWallet'))

      if (alive.current) setRun((r) => ({ ...r, walletPrompt: mode === 'virvi' ? 'grant' : 'deploy' }))
      const { startSignSession } = await import('@/lib/dcl-sign')
      const signer = await startSignSession(wallet, { expectedAddress: dest.ownerWallet || picked.wallet || undefined })
      if (alive.current) setRun((r) => ({ ...r, walletPrompt: null }))

      let deploymentId: string
      let settled: DclDeployment | null = null
      if (mode === 'virvi') {
        if (!dest.grantedAt) {
          dest = await grantVirvi(dest.id, signer, api)
          createdDest.current = dest
        }
        deploymentId = await deployVirvi(dest.id, api)
      } else {
        ;({ deploymentId, settled } = await publishSigned(dest.id, signer, api, updateRun))
      }

      await watchDeployment(deploymentId, settled, {
        api,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        cancelled: () => !alive.current,
      }, updateRun)

      if (alive.current) {
        setRun((r) => ({ ...r, status: 'done', phase: 'live', walletPrompt: null }))
        onCreated(dest, true)
      }
    } catch (err) {
      if (!alive.current) return
      const partial = errorCode(err) === 'grant_partial' ? GRANT_PARTIAL_MESSAGE : null
      setRun((r) => ({
        ...r,
        status: 'failed',
        walletPrompt: null,
        error: partial ? null : wizardErrorMessage(err),
        partial,
      }))
    }
  }

  const startParcelDeploy = async () => {
    if (!parcelCheck || !parcelCheck.controlled) return
    setRun({ ...idleRun, status: 'running', phase: 'packing' })
    try {
      let dest = createdDest.current
      if (!dest) {
        const res = await api.createDclDestination({
          sceneId,
          kind: 'parcels',
          parcels: parcelCheck.parcels,
          base: parcelCheck.base,
          mode: 'sign',
        })
        dest = res.destination
        createdDest.current = dest
        onCreated(dest, false)
      }

      const wallet = getBrowserWallet()
      if (!wallet) throw new Error(t('sceneDel.noWallet'))

      if (alive.current) setRun((r) => ({ ...r, walletPrompt: 'deploy' }))
      const { startSignSession } = await import('@/lib/dcl-sign')
      const signer = await startSignSession(wallet, { expectedAddress: dest.ownerWallet || parcelCheck.wallet || undefined })
      if (alive.current) setRun((r) => ({ ...r, walletPrompt: null }))

      const { deploymentId, settled } = await publishSigned(dest.id, signer, api, updateRun)
      await watchDeployment(deploymentId, settled, {
        api,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        cancelled: () => !alive.current,
      }, updateRun)

      if (alive.current) {
        setRun((r) => ({ ...r, status: 'done', phase: 'live', walletPrompt: null }))
        onCreated(dest, true)
      }
    } catch (err) {
      if (!alive.current) return
      setRun((r) => ({
        ...r,
        status: 'failed',
        walletPrompt: null,
        error: wizardErrorMessage(err),
      }))
    }
  }

  const wallets = names.status === 'ready' ? names.wallets : []
  const listed = wallets.flatMap((w) => w.names.map((n) => ({ ...n, wallet: w.address })))
  const running = run.status === 'running'
  const worldHeld = !!picked && worldInUseView(picked.world, picked.connectedScene, sceneId) !== null
  const worldAlreadyOnThisScene = !!picked && existingWorlds.has(picked.world)
  const canDeployWorld =
    !!picked && !running && !worldHeld && !worldAlreadyOnThisScene && (!picked.hasScene || replaceWorldOk)
  const parcelsHeld = !!parcelCheck?.connectedScene
  const canDeployParcels =
    !!parcelCheck && parcelCheck.controlled && !parcelsHeld && !running && (!parcelCheck.hasScene || replaceParcelsOk)

  return (
    <div className="space-y-5 rounded-lg border border-blue-500/30 bg-gray-900 p-5 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-white">{t('addDcl.title')}</h3>
          <p className="mt-0.5 text-gray-400">
            {t('addDcl.subtitle')}
          </p>
        </div>
        <button type="button" onClick={onClose} disabled={running} className="text-xs text-gray-400 hover:text-white disabled:opacity-50">
          {t('sceneDel.closeAria')}
        </button>
      </div>

      {/* Target switcher */}
      <div className="inline-flex rounded-md border border-gray-800 bg-gray-950 p-1">
        <button
          type="button"
          disabled={running}
          onClick={() => { setTab('world'); setRun(idleRun); createdDest.current = null }}
          className={`rounded px-3 py-1.5 text-sm font-medium transition ${tab === 'world' ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'}`}
        >
          {t('addDcl.tabWorld')}
        </button>
        <button
          type="button"
          disabled={running}
          onClick={() => { setTab('parcels'); setRun(idleRun); createdDest.current = null }}
          className={`rounded px-3 py-1.5 text-sm font-medium transition ${tab === 'parcels' ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'}`}
        >
          {t('addDcl.tabParcels')}
        </button>
      </div>

      {/* ── TAB 1: DECENTRALAND WORLD ─────────────────────────────────────── */}
      {tab === 'world' && (
        <div className="space-y-4">
          {names.status === 'loading' && <p className="text-gray-400">{t('addDcl.lookingUpWorlds')}</p>}

          {names.status === 'error' && (
            <div className="space-y-2 rounded-md border border-red-900/60 bg-red-950/30 p-3 text-red-200">
              <p>{names.message}</p>
              <button type="button" onClick={loadNames} className={secondaryBtn}>{t('wizard.tryAgain')}</button>
            </div>
          )}

          {names.status === 'ready' && wallets.length === 0 && (
            <div className="space-y-3 rounded-md border border-gray-800 bg-gray-950 p-4">
              <p className="text-gray-300">{t('addDcl.linkWalletIntro')}</p>
              <button type="button" onClick={linkWallet} disabled={linking} className={primaryBtn}>
                {linking ? t('addDcl.waitingWallet') : t('addDcl.linkWalletBtn')}
              </button>
              {linkError && <p className="text-red-300" role="alert">{linkError}</p>}
              {linkNote && <p className="text-green-300" role="status">{linkNote}</p>}
            </div>
          )}

          {names.status === 'ready' && wallets.length > 0 && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-gray-400">
                  {wallets.length === 1
                    ? t('addDcl.linkedWalletOne', { wallets: wallets.map((w) => shortAddress(w.address)).join(', ') })
                    : t('addDcl.linkedWalletMany', { wallets: wallets.map((w) => shortAddress(w.address)).join(', ') })}
                </p>
                <button type="button" onClick={linkWallet} disabled={linking || running} className="text-xs text-blue-400 hover:text-blue-300 disabled:opacity-50">
                  {linking ? t('addDcl.linking') : t('addDcl.linkAnotherWallet')}
                </button>
              </div>
              {linkError && <p className="text-red-300" role="alert">{linkError}</p>}
              {linkNote && <p className="text-green-300" role="status">{linkNote}</p>}

              {listed.length > 0 ? (
                <ul className="grid gap-2 sm:grid-cols-2" aria-label={t('addDcl.yourDclWorldsAria')}>
                  {listed.map((w) => {
                    const selected = picked?.world === w.world
                    const alreadyHere = existingWorlds.has(w.world)
                    const busy = checkingWorld === w.world
                    return (
                      <li key={w.world}>
                        <button
                          type="button"
                          disabled={alreadyHere || running || busy}
                          onClick={() => pickWorld(w, w.wallet)}
                          className={`flex w-full items-center justify-between gap-2 rounded-md border px-3 py-2.5 text-left transition disabled:opacity-50 ${
                            selected ? 'border-blue-400 bg-blue-500/10' : 'border-gray-800 bg-gray-950 hover:border-gray-700'
                          }`}
                        >
                          <span className="min-w-0">
                            <span className="block truncate font-medium text-white">{w.world}</span>
                            <span className="block text-xs text-gray-500">{shortAddress(w.wallet)}</span>
                          </span>
                          <span className="flex shrink-0 items-center gap-1.5">
                            {alreadyHere ? (
                              <Badge tone="success">{t('addDcl.connectedHere')}</Badge>
                            ) : w.connectedScene ? (
                              <Badge tone="warning">{t('addDcl.inUse')}</Badge>
                            ) : w.hasScene ? (
                              <Badge tone="warning">{t('addDcl.hasAScene')}</Badge>
                            ) : (
                              <Badge tone="neutral">{t('addDcl.empty')}</Badge>
                            )}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <p className="rounded-md border border-gray-800 bg-gray-950 px-3 py-2.5 text-gray-400">
                  {wallets.length === 1 ? t('addDcl.noNamesOne') : t('addDcl.noNamesMany')}
                </p>
              )}

              <details className="text-sm" open={!!typedError || listed.length === 0}>
                <summary className="cursor-pointer text-gray-400 hover:text-gray-200">{t('wizard.useEnsOrOther')}</summary>
                <form onSubmit={checkTypedWorld} className="mt-2 flex gap-2">
                  <input
                    value={typedWorld}
                    onChange={(e) => setTypedWorld(e.target.value)}
                    placeholder="name.dcl.eth or name.eth"
                    aria-label={t('wizard.worldNameAria')}
                    className={inputClass}
                  />
                  <button type="submit" disabled={typedBusy || !typedWorld.trim() || running} className={secondaryBtn}>
                    {typedBusy ? t('sceneDel.checking') : t('addDcl.checkBtn')}
                  </button>
                </form>
                {typedError && <p className="mt-2 text-red-300" role="alert">{typedError}</p>}
              </details>
            </>
          )}

          {contractBlocked && (
            <p className="rounded-md border border-yellow-700/60 bg-yellow-950/30 px-3 py-2 text-yellow-200" role="alert">
              {t('wizard.contractWalletMsg')}
            </p>
          )}

          {picked && worldHeld && picked.connectedScene && (
            <WorldInUseNotice
              world={picked.world}
              connected={picked.connectedScene}
              onDisconnected={() => {
                setPicked((p) => (p ? { ...p, connectedScene: null } : null))
                loadNames()
              }}
            />
          )}

          {picked && !worldHeld && !worldAlreadyOnThisScene && (
            <div className="space-y-4 border-t border-gray-800 pt-4">
              {picked.hasScene && (
                <div className="space-y-2 rounded-md border border-yellow-700/60 bg-yellow-950/30 px-3 py-2.5 text-yellow-100">
                  <p>
                    {(picked.footprint?.parcels.length ?? 1) === 1
                      ? t('addDcl.worldLiveSceneOne', { world: picked.world, count: 1 })
                      : t('addDcl.worldLiveSceneMany', { world: picked.world, count: picked.footprint?.parcels.length ?? 1 })}
                  </p>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={replaceWorldOk} onChange={(e) => setReplaceWorldOk(e.target.checked)} disabled={running} />
                    {t('wizard.replaceCurrentScene')}
                  </label>
                </div>
              )}

              {/* Plot size */}
              <div className="space-y-2">
                <label className="block text-xs font-medium text-gray-400">{t('addDcl.plotSizeLabel')}</label>
                <div className="flex flex-wrap items-center gap-2">
                  {PLOT_PRESETS.map((preset) => {
                    const active = plotWidth === preset.width && plotDepth === preset.depth
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        disabled={running}
                        onClick={() => { setPlotWidth(preset.width); setPlotDepth(preset.depth) }}
                        className={`rounded-md border px-3 py-1.5 text-xs font-medium ${
                          active ? 'border-blue-400 bg-blue-500/15 text-white' : 'border-gray-800 bg-gray-950 text-gray-300 hover:border-gray-700'
                        }`}
                      >
                        {preset.label}
                      </button>
                    )
                  })}
                  <div className="flex items-center gap-1.5 text-xs text-gray-400">
                    <span>{t('addDcl.customColon')}</span>
                    <input
                      type="number"
                      min={1}
                      max={MAX_PLOT_SIDE}
                      value={plotWidth}
                      disabled={running}
                      aria-label={t('addDcl.plotWidthAria')}
                      onChange={(e) => setPlotWidth(Math.max(1, Math.min(MAX_PLOT_SIDE, Number(e.target.value) || 1)))}
                      className="w-14 rounded border border-gray-800 bg-gray-950 px-2 py-1 text-white"
                    />
                    <span>×</span>
                    <input
                      type="number"
                      min={1}
                      max={MAX_PLOT_SIDE}
                      value={plotDepth}
                      disabled={running}
                      aria-label={t('addDcl.plotDepthAria')}
                      onChange={(e) => setPlotDepth(Math.max(1, Math.min(MAX_PLOT_SIDE, Number(e.target.value) || 1)))}
                      className="w-14 rounded border border-gray-800 bg-gray-950 px-2 py-1 text-white"
                    />
                    <span className="text-gray-500">
                      {plotWidth * plotDepth === 1
                        ? t('addDcl.parcelCountOne', { count: 1 })
                        : t('addDcl.parcelCountMany', { count: plotWidth * plotDepth })}
                    </span>
                  </div>
                </div>
              </div>

              {/* Deploy mode */}
              <div className="space-y-2">
                <label className="block text-xs font-medium text-gray-400">{t('addDcl.howSignedLabel')}</label>
                <div className="grid gap-2 sm:grid-cols-2">
                  {virviDeploys && (
                    <label className={`cursor-pointer rounded-md border p-3 ${mode === 'virvi' ? 'border-blue-400 bg-blue-500/10' : 'border-gray-800 bg-gray-950'}`}>
                      <div className="flex items-center gap-2 font-medium text-white">
                        <input type="radio" name="dcl-deploy-mode" checked={mode === 'virvi'} onChange={() => setMode('virvi')} disabled={running} />
                        {t('dcl.letVirviDeployMe')}
                      </div>
                      <p className="mt-1 text-xs text-gray-400">{t('addDcl.virviModeShort')}</p>
                    </label>
                  )}
                  <label className={`cursor-pointer rounded-md border p-3 ${mode === 'sign' ? 'border-blue-400 bg-blue-500/10' : 'border-gray-800 bg-gray-950'}`}>
                    <div className="flex items-center gap-2 font-medium text-white">
                      <input type="radio" name="dcl-deploy-mode" checked={mode === 'sign'} onChange={() => setMode('sign')} disabled={running} />
                      {t('wizard.modeSignTitle')}
                    </div>
                    <p className="mt-1 text-xs text-gray-400">{t('addDcl.signModeShort')}</p>
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-3">
                <button type="button" onClick={startWorldDeploy} disabled={!canDeployWorld} className={primaryBtn}>
                  {running ? t('dcl.deploying') : t('addDcl.deployToTarget', { target: picked.world })}
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── TAB 2: GENESIS CITY LAND (PARCELS) ────────────────────────────── */}
      {tab === 'parcels' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex gap-2 text-xs">
              <button
                type="button"
                disabled={running}
                onClick={() => { setParcelMode('rect'); setParcelCheck(null); setParcelError(null) }}
                className={`rounded border px-2.5 py-1 ${parcelMode === 'rect' ? 'border-blue-400 bg-blue-500/15 text-white' : 'border-gray-800 text-gray-400 hover:text-white'}`}
              >
                {t('addDcl.rectModeBtn')}
              </button>
              <button
                type="button"
                disabled={running}
                onClick={() => { setParcelMode('list'); setParcelCheck(null); setParcelError(null) }}
                className={`rounded border px-2.5 py-1 ${parcelMode === 'list' ? 'border-blue-400 bg-blue-500/15 text-white' : 'border-gray-800 text-gray-400 hover:text-white'}`}
              >
                {t('addDcl.listModeBtn')}
              </button>
            </div>
            <div className="flex items-center gap-3 text-xs">
              {wallets.length > 0 && (
                <span className="text-gray-500">
                  {wallets.length === 1
                    ? t('addDcl.linkedWalletOne', { wallets: wallets.map((w) => shortAddress(w.address)).join(', ') })
                    : t('addDcl.linkedWalletMany', { wallets: wallets.map((w) => shortAddress(w.address)).join(', ') })}
                </span>
              )}
              <button type="button" onClick={linkWallet} disabled={linking || running} className="text-blue-400 hover:text-blue-300 disabled:opacity-50">
                {linking ? t('addDcl.linking') : wallets.length > 0 ? t('addDcl.linkAnotherWallet') : t('addDcl.linkWalletPlus')}
              </button>
            </div>
          </div>
          {linkError && <p className="text-red-300" role="alert">{linkError}</p>}
              {linkNote && <p className="text-green-300" role="status">{linkNote}</p>}

          <form onSubmit={checkParcels} className="space-y-3">
            {parcelMode === 'rect' ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <label className="space-y-1 text-xs text-gray-400">
                  <span>{t('addDcl.baseX')}</span>
                  <input type="number" min={-150} max={150} value={baseX} onChange={(e) => { setBaseX(e.target.value); setParcelCheck(null) }} disabled={running} className={inputClass} />
                </label>
                <label className="space-y-1 text-xs text-gray-400">
                  <span>{t('addDcl.baseY')}</span>
                  <input type="number" min={-150} max={150} value={baseY} onChange={(e) => { setBaseY(e.target.value); setParcelCheck(null) }} disabled={running} className={inputClass} />
                </label>
                <label className="space-y-1 text-xs text-gray-400">
                  <span>{t('addDcl.widthParcels')}</span>
                  <input type="number" min={1} max={MAX_PLOT_SIDE} value={landWidth} onChange={(e) => { setLandWidth(e.target.value); setParcelCheck(null) }} disabled={running} className={inputClass} />
                </label>
                <label className="space-y-1 text-xs text-gray-400">
                  <span>{t('addDcl.depthParcels')}</span>
                  <input type="number" min={1} max={MAX_PLOT_SIDE} value={landDepth} onChange={(e) => { setLandDepth(e.target.value); setParcelCheck(null) }} disabled={running} className={inputClass} />
                </label>
              </div>
            ) : (
              <div className="space-y-1">
                <label htmlFor="dcl-parcel-list" className="block text-xs text-gray-400">{t('addDcl.parcelListLabel')}</label>
                <textarea
                  id="dcl-parcel-list"
                  aria-label={t('addDcl.parcelListAria')}
                  rows={2}
                  value={parcelText}
                  disabled={running}
                  onChange={(e) => { setParcelText(e.target.value); setParcelCheck(null) }}
                  placeholder="10,-20; 10,-21; 11,-20"
                  className={inputClass}
                />
              </div>
            )}

            <button type="submit" disabled={checkingParcels || running} className={secondaryBtn}>
              {checkingParcels ? t('addDcl.checkingOwnership') : t('addDcl.checkParcelsBtn')}
            </button>
          </form>

          {parcelError && <p className="text-red-300" role="alert">{parcelError}</p>}

          {parcelCheck && (
            <div className="space-y-3 border-t border-gray-800 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-medium text-white">
                    {parcelCheck.parcels.length === 1
                      ? t('addDcl.genesisSummaryOne', { base: parcelCheck.base, count: 1 })
                      : t('addDcl.genesisSummaryMany', { base: parcelCheck.base, count: parcelCheck.parcels.length })}
                  </p>
                  {parcelCheck.controlled && parcelCheck.wallet && (
                    <p className="text-xs text-green-300">{t('addDcl.verifiedRights', { wallet: shortAddress(parcelCheck.wallet) })}</p>
                  )}
                </div>
                <Badge tone={parcelCheck.controlled ? 'success' : 'danger'}>
                  {parcelCheck.controlled ? t('addDcl.readyBadge') : t('addDcl.noRightsBadge')}
                </Badge>
              </div>

              {!parcelCheck.controlled && (
                <div className="space-y-2 rounded-md border border-red-900/60 bg-red-950/30 px-3 py-2.5 text-red-200">
                  <p>
                    {parcelCheck.missing
                      ? t('addDcl.noRightsParcel', { parcel: parcelCheck.missing })
                      : t('addDcl.noRightsParcels')}
                  </p>
                  <button type="button" onClick={linkWallet} disabled={linking} className={secondaryBtn}>
                    {linking ? t('addDcl.waitingWallet') : t('addDcl.linkWalletBtn')}
                  </button>
                </div>
              )}

              {parcelCheck.connectedScene && (
                <p className="rounded-md border border-yellow-700/60 bg-yellow-950/30 px-3 py-2.5 text-yellow-200">
                  {'name' in parcelCheck.connectedScene && parcelCheck.connectedScene.name
                    ? t('addDcl.connectedToNamed', { name: parcelCheck.connectedScene.name })
                    : t('addDcl.connectedToOther')}
                </p>
              )}

              {parcelCheck.controlled && !parcelCheck.connectedScene && parcelCheck.hasScene && (
                <div className="space-y-2 rounded-md border border-yellow-700/60 bg-yellow-950/30 px-3 py-2.5 text-yellow-100">
                  <p>
                    {(parcelCheck.footprint?.parcels.length ?? parcelCheck.parcels.length) === 1
                      ? t('addDcl.parcelsLiveSceneOne', { count: 1 })
                      : t('addDcl.parcelsLiveSceneMany', { count: parcelCheck.footprint?.parcels.length ?? parcelCheck.parcels.length })}
                  </p>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={replaceParcelsOk} onChange={(e) => setReplaceParcelsOk(e.target.checked)} disabled={running} />
                    {t('addDcl.replaceParcelsScene')}
                  </label>
                </div>
              )}

              {parcelCheck.controlled && !parcelCheck.connectedScene && (
                <div className="space-y-2">
                  <p className="text-xs text-gray-400">
                    {t('addDcl.parcelsDirectSignHint')}
                  </p>
                  <button type="button" onClick={startParcelDeploy} disabled={!canDeployParcels} className={primaryBtn}>
                    {running ? t('dcl.deploying') : t('addDcl.deployToTarget', { target: parcelCheck.base })}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ── DEPLOY PROGRESS & STATUS ──────────────────────────────────────── */}
      {(run.status === 'running' || run.status === 'done' || run.status === 'failed') && (
        <div className="space-y-3 border-t border-gray-800 pt-4">
          <ProgressLines lines={progressLines(shownPhase, run.models, run.status === 'failed')} />
          {run.walletPrompt && (
            <p className="rounded-md border border-blue-900/60 bg-blue-950/40 px-3 py-2 text-blue-200" role="status">
              {run.walletPrompt === 'grant'
                ? t('wizard.signGrantWorld')
                : t('addDcl.checkWalletDeploy')}
            </p>
          )}
          {run.status === 'done' && createdDest.current && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-green-900/60 bg-green-950/30 px-3 py-2.5 text-green-200">
              <span>
                {createdDest.current.kind === 'parcels'
                  ? t('addDcl.liveInGenesis', { base: createdDest.current.base })
                  : t('addDcl.liveInWorldExcl', { world: createdDest.current.worldName })}
              </span>
              <a
                href={jumpInUrl(
                  createdDest.current.kind === 'parcels'
                    ? { kind: 'parcels', base: createdDest.current.base, parcels: createdDest.current.parcels }
                    : createdDest.current.worldName,
                )}
                target="_blank"
                rel="noreferrer"
                className="font-medium text-green-100 underline underline-offset-2 hover:text-white"
              >
                {t('addDcl.openInDclArrow')}
              </a>
            </div>
          )}
          {run.partial && (
            <p className="rounded-md border border-yellow-700/60 bg-yellow-950/30 px-3 py-2 text-yellow-200" role="alert">
              {run.partial}
            </p>
          )}
          {run.error && (
            <p className="rounded-md border border-red-900/60 bg-red-950/40 px-3 py-2 text-red-300" role="alert">
              {run.error}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
