'use client'
// Link an existing Virvi scene to a Decentraland World or Genesis City LAND parcels that the user deploys themselves
// via the Decentraland SDK or Creator Hub. Virvi does NOT deploy or overwrite the live scene.
import { useEffect, useRef, useState } from 'react'
import { MAX_PLOT_SIDE } from '@virvixr/shared'
import { useApi, type ConnectedScene, type DclLinkedLocation, type DclParcelCheck, type DclWorld } from '@/lib/api'
import { signWalletChallenge } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { buildRectParcels, parseParcelList } from '@/lib/dcl-parcels'
import { linkedWalletNote } from '@/lib/dcl-link-wallet'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'
import { normalizeWorldName, shortAddress } from '@/lib/wizard/helpers'
import { errorCode, wizardErrorMessage } from '@/lib/wizard/run'
import { Badge } from '@/components/ui'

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
  wallet: string | null
  hasScene: boolean
  connectedScene: ConnectedScene | null
}

interface ConflictState {
  message: string
  canReplace: boolean
}

export function LinkDclLocationPanel({
  sceneId,
  existingWorlds,
  onLinked,
  onClose,
}: {
  sceneId: string
  /** Worlds already connected or linked to this scene. */
  existingWorlds: Set<string>
  onLinked: (loc: DclLinkedLocation) => void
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
  const [linkingWallet, setLinkingWallet] = useState(false)
  const [linkError, setLinkError] = useState<string | null>(null)
  const [linkNote, setLinkNote] = useState<string | null>(null)

  // ── World state ────────────────────────────────────────────────────────────
  const [names, setNames] = useState<NamesState>({ status: 'loading' })
  const [picked, setPicked] = useState<PickedWorld | null>(null)
  const [typedWorld, setTypedWorld] = useState('')
  const [typedBusy, setTypedBusy] = useState(false)
  const [typedError, setTypedError] = useState<string | null>(null)

  // ── Parcels state ──────────────────────────────────────────────────────────
  const [parcelMode, setParcelMode] = useState<ParcelInputMode>('rect')
  const [baseX, setBaseX] = useState('0')
  const [baseY, setBaseY] = useState('0')
  const [landWidth, setLandWidth] = useState('1')
  const [landDepth, setLandDepth] = useState('1')
  const [parcelText, setParcelText] = useState('')
  const [parcelCheck, setParcelCheck] = useState<DclParcelCheck | null>(null)
  const [checkingParcels, setCheckingParcels] = useState(false)
  const [parcelError, setParcelError] = useState<string | null>(null)

  // ── Submit state ───────────────────────────────────────────────────────────
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [conflict, setConflict] = useState<ConflictState | null>(null)

  const loadNames = () => {
    setNames({ status: 'loading' })
    api.getDclNames()
      .then((r) => { if (alive.current) setNames({ status: 'ready', wallets: r.wallets }) })
      .catch((err) => { if (alive.current) setNames({ status: 'error', message: wizardErrorMessage(err) }) })
  }

  useEffect(() => { loadNames() }, [])

  const linkWallet = async () => {
    setLinkError(null)
    setLinkNote(null)
    setLinkingWallet(true)
    const before = names.status === 'ready' ? names.wallets.map((w) => w.address) : []
    try {
      const proof = await signWalletChallenge()
      await api.linkWallet(proof)
      if (!alive.current) return
      setLinkNote(linkedWalletNote(before, proof.address))
      loadNames()
      setParcelCheck(null)
    } catch (err) {
      if (alive.current) setLinkError(wizardErrorMessage(err))
    } finally {
      if (alive.current) setLinkingWallet(false)
    }
  }

  const pickWorld = (w: DclWorld, wallet: string | null) => {
    setPicked({ world: w.world, wallet, hasScene: w.hasScene, connectedScene: w.connectedScene ?? null })
    setSubmitError(null)
    setConflict(null)
  }

  const checkTypedWorld = async (e: React.FormEvent) => {
    e.preventDefault()
    const normalized = normalizeWorldName(typedWorld)
    if (!normalized) return
    setTypedBusy(true)
    setTypedError(null)
    setSubmitError(null)
    setConflict(null)
    try {
      const w = await api.getDclWorld(normalized)
      if (!alive.current) return
      if (!w.owner && !w.canDeploy) {
        setTypedError(t('linkDcl.errNotController', { world: normalized }))
        return
      }
      setPicked({ world: w.world, wallet: null, hasScene: w.hasScene, connectedScene: w.connectedScene ?? null })
    } catch (err) {
      if (alive.current) setTypedError(wizardErrorMessage(err))
    } finally {
      if (alive.current) setTypedBusy(false)
    }
  }

  const submitWorldLink = async (replace = false) => {
    if (!picked) return
    setSubmitting(true)
    setSubmitError(null)
    setConflict(null)
    try {
      const res = await api.linkSceneDclLocation(sceneId, { kind: 'world', world: picked.world, ...(replace ? { replace: true } : {}) })
      if (!alive.current) return
      onLinked(res.linkedLocation)
      onClose()
    } catch (err: unknown) {
      if (!alive.current) return
      const body = (err as { body?: { error?: string; canReplace?: boolean; connectedScene?: ConnectedScene; message?: string } })?.body
      if (errorCode(err) === 'world_in_use') {
        const otherName = body?.connectedScene?.name
        setConflict({
          canReplace: body?.canReplace === true,
          message: otherName
            ? t('linkDcl.worldLinkedElsewhereNamed', { world: picked.world, scene: otherName })
            : t('linkDcl.worldLinkedElsewhere', { world: picked.world }),
        })
      } else {
        setSubmitError(wizardErrorMessage(err))
      }
    } finally {
      if (alive.current) setSubmitting(false)
    }
  }

  const resolveParcelsInput = (): { parcels: string[]; base: string } | { error: string } => {
    if (parcelMode === 'rect') {
      const built = buildRectParcels(Number(baseX), Number(baseY), Number(landWidth), Number(landDepth))
      if (!built) return { error: t('addDcl.errRectRange', { max: MAX_PLOT_SIDE }) }
      return { parcels: built.parcels, base: built.base }
    }
    const parsed = parseParcelList(parcelText)
    if (parsed.error || !parsed.base) return { error: parsed.error ?? t('addDcl.errParcelCoords') }
    return { parcels: parsed.parcels, base: parsed.base }
  }

  const checkParcels = async (e: React.FormEvent) => {
    e.preventDefault()
    setParcelError(null)
    setParcelCheck(null)
    setSubmitError(null)
    setConflict(null)
    const parsed = resolveParcelsInput()
    if ('error' in parsed) {
      setParcelError(parsed.error)
      return
    }
    setCheckingParcels(true)
    try {
      const check = await api.checkDclParcels(parsed.parcels, parsed.base)
      if (alive.current) setParcelCheck(check)
    } catch (err) {
      if (alive.current) setParcelError(wizardErrorMessage(err))
    } finally {
      if (alive.current) setCheckingParcels(false)
    }
  }

  const submitParcelsLink = async (replace = false) => {
    if (!parcelCheck || !parcelCheck.controlled) return
    setSubmitting(true)
    setSubmitError(null)
    setConflict(null)
    try {
      const res = await api.linkSceneDclLocation(sceneId, {
        kind: 'parcels',
        parcels: parcelCheck.parcels,
        base: parcelCheck.base,
        ...(replace ? { replace: true } : {}),
      })
      if (!alive.current) return
      onLinked(res.linkedLocation)
      onClose()
    } catch (err: unknown) {
      if (!alive.current) return
      const body = (err as { body?: { error?: string; canReplace?: boolean; connectedScene?: ConnectedScene } })?.body
      if (errorCode(err) === 'parcels_in_use') {
        const otherName = body?.connectedScene?.name
        setConflict({
          canReplace: body?.canReplace === true,
          message: otherName
            ? t('linkDcl.parcelsLinkedElsewhereNamed', { base: parcelCheck.base, scene: otherName })
            : t('linkDcl.parcelsLinkedElsewhere', { base: parcelCheck.base }),
        })
      } else {
        setSubmitError(wizardErrorMessage(err))
      }
    } finally {
      if (alive.current) setSubmitting(false)
    }
  }

  const wallets = names.status === 'ready' ? names.wallets : []
  const listed = wallets.flatMap((w) => w.names.map((n) => ({ ...n, wallet: w.address })))
  const worldAlreadyOnThisScene = !!picked && existingWorlds.has(picked.world)

  return (
    <div className="space-y-5 rounded-lg border border-blue-500/40 bg-gray-900 p-5 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-white">{t('linkDcl.title')}</h3>
          <p className="mt-0.5 text-xs text-gray-400">{t('linkDcl.subtitle')}</p>
        </div>
        <button type="button" onClick={onClose} disabled={submitting} className="text-xs text-gray-400 hover:text-white disabled:opacity-50">
          {t('ui.close')}
        </button>
      </div>

      <p className="rounded-md border border-blue-800/50 bg-blue-950/30 px-3 py-2 text-xs text-blue-100">
        {t('linkDcl.noDeployNote')}
      </p>

      {/* World vs Genesis City tabs */}
      <div
        role="tablist"
        aria-label={t('linkDcl.targetTabsAria')}
        onKeyDown={rovingKeys}
        className="inline-flex rounded-md border border-gray-800 bg-gray-950 p-0.5 text-xs"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'world'}
          tabIndex={rovingTabIndex(tab === 'world', 0, true)}
          disabled={submitting}
          onClick={() => { setTab('world'); setSubmitError(null); setConflict(null) }}
          className={`rounded px-3 py-1.5 font-medium transition ${tab === 'world' ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'}`}
        >
          {t('addDcl.tabWorld')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'parcels'}
          tabIndex={rovingTabIndex(tab === 'parcels', 1, true)}
          disabled={submitting}
          onClick={() => { setTab('parcels'); setSubmitError(null); setConflict(null) }}
          className={`rounded px-3 py-1.5 font-medium transition ${tab === 'parcels' ? 'bg-blue-600 text-white' : 'text-gray-400 hover:text-white'}`}
        >
          {t('addDcl.tabParcels')}
        </button>
      </div>

      {tab === 'world' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-gray-400">
              {wallets.length === 0
                ? t('addDcl.linkWalletIntro')
                : wallets.length === 1
                  ? t('addDcl.linkedWalletOne', { wallets: wallets.map((w) => shortAddress(w.address)).join(', ') })
                  : t('addDcl.linkedWalletMany', { wallets: wallets.map((w) => shortAddress(w.address)).join(', ') })}
            </span>
            <button type="button" onClick={linkWallet} disabled={linkingWallet || submitting} className="text-blue-400 hover:text-blue-300 disabled:opacity-50">
              {linkingWallet ? t('addDcl.linking') : wallets.length > 0 ? t('addDcl.linkAnotherWallet') : t('addDcl.linkWalletPlus')}
            </button>
          </div>
          {linkError && <p className="text-red-300" role="alert">{linkError}</p>}
          {linkNote && <p className="text-green-300" role="status">{linkNote}</p>}

          {names.status === 'loading' && <p className="text-gray-400">{t('addDcl.lookingUpWorlds')}</p>}
          {names.status === 'error' && (
            <div className="space-y-2 rounded-md border border-red-900/60 bg-red-950/30 p-3 text-red-200" role="alert">
              <p>{names.message}</p>
              <button type="button" onClick={loadNames} className={secondaryBtn}>{t('wizard.tryAgain')}</button>
            </div>
          )}

          {names.status === 'ready' && (
            <>
              {listed.length > 0 ? (
                <ul className="space-y-2">
                  {listed.map((w) => {
                    const selected = picked?.world === w.world
                    const alreadyHere = existingWorlds.has(w.world)
                    return (
                      <li key={w.world}>
                        <button
                          type="button"
                          disabled={submitting || alreadyHere}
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
                              <Badge tone="info">{t('addDcl.hasAScene')}</Badge>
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
                <summary className="cursor-pointer text-gray-400 hover:text-gray-200">{t('linkDcl.useEnsOrDeployer')}</summary>
                <form onSubmit={checkTypedWorld} className="mt-2 flex gap-2">
                  <input
                    value={typedWorld}
                    onChange={(e) => setTypedWorld(e.target.value)}
                    placeholder="name.dcl.eth or name.eth"
                    aria-label={t('wizard.worldNameAria')}
                    className={inputClass}
                  />
                  <button type="submit" disabled={typedBusy || !typedWorld.trim() || submitting} className={secondaryBtn}>
                    {typedBusy ? t('sceneDel.checking') : t('addDcl.checkBtn')}
                  </button>
                </form>
                {typedError && <p className="mt-2 text-red-300" role="alert">{typedError}</p>}
              </details>
            </>
          )}

          {picked && !worldAlreadyOnThisScene && (
            <div className="space-y-3 border-t border-gray-800 pt-4">
              <p className="text-xs text-gray-300">
                {picked.hasScene
                  ? t('linkDcl.worldReadyLive', { world: picked.world })
                  : t('linkDcl.worldReadyEmpty', { world: picked.world })}
              </p>
              <button type="button" onClick={() => submitWorldLink(false)} disabled={submitting} className={primaryBtn}>
                {submitting ? t('linkDcl.linkingAction') : t('linkDcl.linkWorldBtn', { world: picked.world })}
              </button>
            </div>
          )}
        </div>
      )}

      {tab === 'parcels' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex gap-2 text-xs">
              <button
                type="button"
                disabled={submitting}
                onClick={() => { setParcelMode('rect'); setParcelCheck(null); setParcelError(null) }}
                className={`rounded border px-2.5 py-1 ${parcelMode === 'rect' ? 'border-blue-400 bg-blue-500/15 text-white' : 'border-gray-800 text-gray-400 hover:text-white'}`}
              >
                {t('addDcl.rectModeBtn')}
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => { setParcelMode('list'); setParcelCheck(null); setParcelError(null) }}
                className={`rounded border px-2.5 py-1 ${parcelMode === 'list' ? 'border-blue-400 bg-blue-500/15 text-white' : 'border-gray-800 text-gray-400 hover:text-white'}`}
              >
                {t('addDcl.listModeBtn')}
              </button>
            </div>
            <button type="button" onClick={linkWallet} disabled={linkingWallet || submitting} className="text-xs text-blue-400 hover:text-blue-300 disabled:opacity-50">
              {linkingWallet ? t('addDcl.linking') : wallets.length > 0 ? t('addDcl.linkAnotherWallet') : t('addDcl.linkWalletPlus')}
            </button>
          </div>
          {linkError && <p className="text-red-300" role="alert">{linkError}</p>}
          {linkNote && <p className="text-green-300" role="status">{linkNote}</p>}

          <form onSubmit={checkParcels} className="space-y-3">
            {parcelMode === 'rect' ? (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <label className="space-y-1 text-xs text-gray-400">
                  <span>{t('addDcl.baseX')}</span>
                  <input type="number" min={-150} max={150} value={baseX} onChange={(e) => { setBaseX(e.target.value); setParcelCheck(null) }} disabled={submitting} className={inputClass} />
                </label>
                <label className="space-y-1 text-xs text-gray-400">
                  <span>{t('addDcl.baseY')}</span>
                  <input type="number" min={-150} max={150} value={baseY} onChange={(e) => { setBaseY(e.target.value); setParcelCheck(null) }} disabled={submitting} className={inputClass} />
                </label>
                <label className="space-y-1 text-xs text-gray-400">
                  <span>{t('addDcl.widthParcels')}</span>
                  <input type="number" min={1} max={MAX_PLOT_SIDE} value={landWidth} onChange={(e) => { setLandWidth(e.target.value); setParcelCheck(null) }} disabled={submitting} className={inputClass} />
                </label>
                <label className="space-y-1 text-xs text-gray-400">
                  <span>{t('addDcl.depthParcels')}</span>
                  <input type="number" min={1} max={MAX_PLOT_SIDE} value={landDepth} onChange={(e) => { setLandDepth(e.target.value); setParcelCheck(null) }} disabled={submitting} className={inputClass} />
                </label>
              </div>
            ) : (
              <div className="space-y-1">
                <label htmlFor="link-dcl-parcel-list" className="block text-xs text-gray-400">{t('addDcl.parcelListLabel')}</label>
                <textarea
                  id="link-dcl-parcel-list"
                  aria-label={t('addDcl.parcelListAria')}
                  rows={2}
                  value={parcelText}
                  disabled={submitting}
                  onChange={(e) => { setParcelText(e.target.value); setParcelCheck(null) }}
                  placeholder="10,-20; 10,-21; 11,-20"
                  className={inputClass}
                />
              </div>
            )}
            <button type="submit" disabled={checkingParcels || submitting} className={secondaryBtn}>
              {checkingParcels ? t('addDcl.checkingOwnership') : t('addDcl.checkParcelsBtn')}
            </button>
          </form>

          {parcelError && <p className="text-red-300" role="alert">{parcelError}</p>}

          {parcelCheck && !parcelCheck.controlled && (
            <p className="rounded-md border border-red-900/60 bg-red-950/30 px-3 py-2 text-red-200" role="alert">
              {parcelCheck.missing
                ? t('linkDcl.errMissingParcel', { parcel: parcelCheck.missing })
                : t('linkDcl.errNotParcelController')}
            </p>
          )}

          {parcelCheck && parcelCheck.controlled && (
            <div className="space-y-3 border-t border-gray-800 pt-4">
              <p className="text-xs text-gray-300">
                {t('linkDcl.parcelsReady', { base: parcelCheck.base, count: parcelCheck.parcels.length })}
              </p>
              <button type="button" onClick={() => submitParcelsLink(false)} disabled={submitting} className={primaryBtn}>
                {submitting ? t('linkDcl.linkingAction') : t('linkDcl.linkParcelsBtn', { base: parcelCheck.base })}
              </button>
            </div>
          )}
        </div>
      )}

      {conflict && (
        <div className="space-y-2 rounded-md border border-yellow-700/60 bg-yellow-950/30 p-3 text-xs text-yellow-100" role="alert">
          <p>{conflict.message}</p>
          {conflict.canReplace && (
            <button
              type="button"
              disabled={submitting}
              onClick={() => (tab === 'world' ? submitWorldLink(true) : submitParcelsLink(true))}
              className="rounded-md bg-yellow-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-yellow-600 disabled:opacity-50"
            >
              {submitting ? t('linkDcl.linkingAction') : t('linkDcl.moveLinkHereBtn')}
            </button>
          )}
        </div>
      )}

      {submitError && <p className="text-red-300" role="alert">{submitError}</p>}
    </div>
  )
}
