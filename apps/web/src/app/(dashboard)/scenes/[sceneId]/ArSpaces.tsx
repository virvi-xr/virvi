'use client'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ringMarkerSvg, type ArFloorView, type ArMarkerView, type ArSpaceView } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { svgToDataUrl } from '@/lib/safe-url'
import { ConfirmAction } from '@/components/ui'
import { useAuth } from '@/lib/auth'
import {
  AR_DEFAULT_DIAMETER_MM, AR_MAX_DIAMETER_MM, AR_MIN_DIAMETER_MM, alignmentStatus, friendlyArError, shareUrl, spaceReadiness,
  type ArFileFormat, type ArMarkerStyle, type ArMounting,
} from '@/lib/ar'

const friendly = (err: any): string => friendlyArError(err?.message)
/**
 * Runs a change, then reloads. Resolves to an error message, or null on success.
 * `lock` disables the create/delete buttons meanwhile (double-submit guard); field saves never lock, so focus and clicks survive.
 * `quiet` leaves the banner alone because the caller shows the message inline next to its field.
 */
type Run = (fn: () => Promise<unknown>, opts?: { lock?: boolean; quiet?: boolean }) => Promise<string | null>

const MOUNTINGS: { value: ArMounting; key: MessageKey }[] = [
  { value: 'none', key: 'sceneEd.arMount.none' },
  { value: 'tape', key: 'sceneEd.arMount.tape' },
  { value: 'magnets', key: 'sceneEd.arMount.magnets' },
  { value: 'screws', key: 'sceneEd.arMount.screws' },
  { value: 'keyhole', key: 'sceneEd.arMount.keyhole' },
]
const STYLES: { value: ArMarkerStyle; key: MessageKey }[] = [
  { value: 'normal', key: 'sceneEd.arStyle.normal' },
  { value: 'inverted', key: 'sceneEd.arStyle.inverted' },
]
const DOWNLOADS: { format: ArFileFormat; key: MessageKey }[] = [
  { format: 'pdf', key: 'sceneEd.arDl.pdf' },
  { format: '3mf', key: 'sceneEd.arDl.3mf' },
  { format: 'stl-base', key: 'sceneEd.arDl.stl-base' },
  { format: 'stl-raised', key: 'sceneEd.arDl.stl-raised' },
]
const input = 'rounded-lg bg-gray-800 px-3 py-2 text-sm text-white outline-none focus:ring-2 focus:ring-blue-500'
const smallBtn = 'rounded-lg bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700 disabled:opacity-50'

/**
 * Text input that saves on blur, only when the value changed. `onSave` resolves to an error message to show inline
 * (the field then goes back to the last saved value), or nothing on success.
 */
function BlurField({ value, onSave, className = input, wrap = '', ...rest }: { value: string; onSave: (v: string) => Promise<string | null | void> | string | null | void; wrap?: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [v, setV] = useState(value)
  const [err, setErr] = useState<string | null>(null)
  const saved = useRef(value)
  saved.current = value
  useEffect(() => setV(value), [value])
  const commit = async () => {
    if (v === value) return
    const msg = await onSave(v)
    if (msg) { setErr(msg); setV(saved.current) } else setErr(null)
  }
  return (
    <span className={`flex flex-col ${wrap}`}>
      <input {...rest} className={className} value={v} onChange={(e) => setV(e.target.value)} onBlur={commit} />
      {err && <span className="mt-1 text-xs text-red-400">{err}</span>}
    </span>
  )
}

function MarkerCard({ marker, busy, run }: { marker: ArMarkerView; busy: boolean; run: Run }) {
  const { t } = useI18n()
  const api = useApi()
  const [mounting, setMounting] = useState<ArMounting>('none')
  const [style, setStyle] = useState<ArMarkerStyle>('normal')
  const [diameter, setDiameter] = useState(String(marker.diameterMm))
  const [diameterErr, setDiameterErr] = useState<string | null>(null)
  const [resized, setResized] = useState(false)
  const [dlError, setDlError] = useState<string | null>(null)
  const svgDataUrl = useMemo(() => svgToDataUrl(ringMarkerSvg(marker.ringId, marker.diameterMm)), [marker.ringId, marker.diameterMm])
  useEffect(() => setDiameter(String(marker.diameterMm)), [marker.diameterMm])
  const [copied, setCopied] = useState(false)
  const aligned = alignmentStatus(marker) === 'aligned'
  const link = shareUrl(marker.code)

  const saveDiameter = async () => {
    const n = Number(diameter)
    if (n === marker.diameterMm) return
    const msg = !Number.isFinite(n) || diameter.trim() === '' || n < AR_MIN_DIAMETER_MM || n > AR_MAX_DIAMETER_MM
      ? friendlyArError('bad_diameter')
      : await run(() => api.updateArMarker(marker.id, { diameterMm: n }), { quiet: true })
    setDiameterErr(msg)
    if (msg) setDiameter(String(marker.diameterMm))
    else setResized(true)
  }
  const download = async (format: ArFileFormat) => {
    setDlError(null)
    try {
      const { blob, filename } = await api.downloadArMarkerFile(marker.id, format, mounting, style)
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } catch (err: any) { setDlError(friendly(err)) }
  }

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-950/40 p-4 flex flex-col gap-4 sm:flex-row">
      <div className="w-40 shrink-0">
        {svgDataUrl && (
          <div className="rounded-lg bg-white p-2">
            <img src={svgDataUrl} alt={t('sceneEd.arMarkerAlt', { code: marker.code })} className="h-auto w-full" />
          </div>
        )}
        <p className="mt-2 text-center font-mono text-xs text-gray-400">{marker.code}</p>
      </div>
      <div className="flex-1 space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs text-gray-400">{t('sceneEd.arSizeMm')}</label>
          <input aria-label={t('sceneEd.arSizeMm')} type="number" min={AR_MIN_DIAMETER_MM} max={AR_MAX_DIAMETER_MM} value={diameter} onChange={(e) => setDiameter(e.target.value)} onBlur={saveDiameter} className={`${input} w-24`} />
          {diameterErr && <span className="text-xs text-red-400">{diameterErr}</span>}
          {!diameterErr && (resized || diameter !== String(marker.diameterMm)) && (
            <span className="text-xs text-yellow-400">{aligned ? t('sceneEd.arResizeAligned') : t('sceneEd.arResizeUnaligned')}</span>
          )}
          <span className={`text-xs ${aligned ? 'text-green-400' : 'text-yellow-400'}`}>{aligned ? t('sceneEd.arAligned') : t('sceneEd.arNotAligned')}</span>
          <ConfirmAction
            prompt={t('sceneEd.arRemoveArcPrompt')}
            confirmLabel={t('sceneEd.rolesRemove')}
            disabled={busy}
            onConfirm={() => { void run(() => api.deleteArMarker(marker.id), { lock: true }) }}
            className="ml-auto text-xs text-red-400 underline underline-offset-2 hover:text-red-300"
          >
            {t('sceneEd.rolesRemove')}
          </ConfirmAction>
        </div>
        <div>
          <label className="block text-xs text-gray-400 mb-1">{t('sceneEd.arWhereFind')}</label>
          <BlurField value={marker.whereText ?? ''} placeholder={t('sceneEd.arWherePlaceholder')} maxLength={500} className={`${input} w-full`} wrap="w-full"
            onSave={(v) => run(() => api.updateArMarker(marker.id, { whereText: v.trim() || null }), { quiet: true })} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs text-gray-400">{t('sceneEd.arShareLink')}</span>
          <code className="rounded bg-gray-800 px-2 py-1 text-xs text-gray-200">{link}</code>
          <button className={smallBtn} onClick={async () => { try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 1500) } catch { /* clipboard unavailable */ } }}>{copied ? t('sceneEd.copied') : t('sceneEd.copy')}</button>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-xs text-gray-400">{t('sceneEd.arMountingLabel')}</label>
          <select aria-label={t('sceneEd.arMountingLabel')} value={mounting} onChange={(e) => setMounting(e.target.value as ArMounting)} className="rounded-lg bg-gray-800 px-3 py-1.5 text-xs text-white">
            {MOUNTINGS.map((m) => <option key={m.value} value={m.value}>{t(m.key)}</option>)}
          </select>
          <label className="text-xs text-gray-400">{t('sceneEd.arStyleLabel')}</label>
          <select aria-label={t('sceneEd.arStyleLabel')} value={style} onChange={(e) => setStyle(e.target.value as ArMarkerStyle)} className="rounded-lg bg-gray-800 px-3 py-1.5 text-xs text-white">
            {STYLES.map((m) => <option key={m.value} value={m.value}>{t(m.key)}</option>)}
          </select>
        </div>
        <div className="flex flex-wrap gap-2">
          {DOWNLOADS.map((d) => <button key={d.format} className={smallBtn} onClick={() => download(d.format)}>{t(d.key)}</button>)}
        </div>
        {dlError && <p className="text-xs text-red-400">{dlError}</p>}
        <p className="text-xs text-gray-500">{style === 'inverted' ? t('sceneEd.arPrintHintInverted') : t('sceneEd.arPrintHintNormal')}</p>
        <div className="flex items-center gap-2">
          <button disabled className="rounded-lg bg-gray-800 px-3 py-1.5 text-xs text-gray-500 cursor-not-allowed">{t('sceneEd.arOrderPrinted')}</button>
          <span className="text-xs text-gray-500">{t('sceneEd.arComingLater')}</span>
        </div>
      </div>
    </div>
  )
}

function FloorCard({ floor, busy, run }: { floor: ArFloorView; busy: boolean; run: Run }) {
  const { t } = useI18n()
  const api = useApi()
  return (
    <div className="rounded-lg bg-gray-800/50 p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <BlurField value={floor.name} maxLength={200} aria-label={t('sceneEd.arFloorNameAria')} onSave={(v) => v.trim() ? run(() => api.updateArFloor(floor.id, { name: v.trim() }), { quiet: true }) : t('sceneEd.arBlankErr')} />
        <label className="text-xs text-gray-400">{t('sceneEd.arHeightM')}</label>
        <BlurField type="number" step="0.1" value={String(floor.heightM)} aria-label={t('sceneEd.arHeightAria')} className={`${input} w-full`} wrap="w-24"
          onSave={(v) => Number.isFinite(Number(v)) && v.trim() !== '' ? run(() => api.updateArFloor(floor.id, { heightM: Number(v) }), { quiet: true }) : t('sceneEd.arHeightErr')} />
        <ConfirmAction
          prompt={t('sceneEd.arRemoveFloorPrompt', { name: floor.name })}
          confirmLabel={t('sceneEd.arRemoveFloorBtn')}
          disabled={busy}
          onConfirm={() => { void run(() => api.deleteArFloor(floor.id), { lock: true }) }}
          className="ml-auto text-xs text-red-400 underline underline-offset-2 hover:text-red-300"
        >
          {t('sceneEd.arRemoveFloorBtn')}
        </ConfirmAction>
      </div>
      {floor.markers.map((m) => <MarkerCard key={m.id} marker={m} busy={busy} run={run} />)}
      <button disabled={busy} onClick={() => run(() => api.addArMarker(floor.id, { diameterMm: AR_DEFAULT_DIAMETER_MM }), { lock: true })} className={smallBtn}>{t('sceneEd.arAddArc')}</button>
    </div>
  )
}

function SpaceCard({ space, busy, run }: { space: ArSpaceView; busy: boolean; run: Run }) {
  const { t } = useI18n()
  const api = useApi()
  const [floorName, setFloorName] = useState('')
  const [floorHeight, setFloorHeight] = useState('0')
  const readiness = spaceReadiness(space)
  const note = readiness.ok
    ? t('sceneEd.arReadyNote')
    : t('sceneEd.arMissingNote', {
      missing: readiness.missing.map((m) => (m === 'marker' ? t('sceneEd.arMissingMarker') : t('sceneEd.arMissingAlignment'))).join(', '),
    })

  return (
    <div className="rounded-xl border border-gray-800 bg-gray-900 p-6 space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <BlurField value={space.name} maxLength={200} aria-label={t('sceneEd.arSpaceNameAria')} onSave={(v) => v.trim() ? run(() => api.updateArSpace(space.id, { name: v.trim() }), { quiet: true }) : t('sceneEd.arBlankErr')} />
        <BlurField value={space.place ?? ''} maxLength={500} placeholder={t('sceneEd.arPlacePlaceholder')} aria-label={t('sceneEd.arPlaceAria')} className={`${input} w-full`} wrap="flex-1 min-w-48"
          onSave={(v) => run(() => api.updateArSpace(space.id, { place: v.trim() || null }), { quiet: true })} />
        <ConfirmAction
          prompt={t('sceneEd.arDeleteSpacePrompt', { name: space.name })}
          confirmLabel={t('sceneEd.presetDelete')}
          disabled={busy}
          onConfirm={() => { void run(() => api.deleteArSpace(space.id), { lock: true }) }}
          className="text-xs text-red-400 underline underline-offset-2 hover:text-red-300"
        >
          {t('sceneEd.presetDelete')}
        </ConfirmAction>
      </div>
      <div>
        <label className="flex items-center gap-2 text-sm text-gray-200">
          <input type="checkbox" role="switch" checked={space.published} onChange={(e) => run(() => api.updateArSpace(space.id, { published: e.target.checked }))} />
          {t('sceneEd.arPublished')}
        </label>
        <p className={`mt-1 text-xs ${readiness.ok ? 'text-green-400' : 'text-yellow-400'}`}>{note}</p>
      </div>
      <div className="space-y-3">
        {space.floors.map((f) => <FloorCard key={f.id} floor={f} busy={busy} run={run} />)}
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => {
          e.preventDefault()
          run(async () => { await api.addArFloor(space.id, { name: floorName.trim(), heightM: Number(floorHeight) }); setFloorName(''); setFloorHeight('0') }, { lock: true })
        }}>
          <input aria-label={t('sceneEd.arNewFloorName')} value={floorName} onChange={(e) => setFloorName(e.target.value)} placeholder={t('sceneEd.arNewFloorName')} required maxLength={200} className={input} />
          <input type="number" step="0.1" value={floorHeight} onChange={(e) => setFloorHeight(e.target.value)} required aria-label={t('sceneEd.arNewFloorHeightAria')} className={`${input} w-24`} />
          <span className="text-xs text-gray-400">m</span>
          <button type="submit" disabled={busy} className={smallBtn}>{t('sceneEd.arAddFloor')}</button>
        </form>
      </div>
    </div>
  )
}

/** The scene's AR spaces: floors, ring markers with a live preview, and print downloads. */
export function ArSpaces({ sceneId }: { sceneId: string }) {
  const { t } = useI18n()
  const { token } = useAuth()
  const api = useApi()
  const [spaces, setSpaces] = useState<ArSpaceView[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [place, setPlace] = useState('')
  const [busy, setBusy] = useState(false)

  const load = async () => {
    try { setSpaces(await api.getArSpaces(sceneId)) } catch (err: any) { setError(friendly(err)) }
  }
  // useApi() returns new functions every render; reload when the scene or session changes
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [sceneId, token])

  const run: Run = async (fn, { lock = false, quiet = false } = {}) => {
    if (lock) setBusy(true)
    let msg: string | null = null
    try { await fn(); setError(null) } catch (err: any) { msg = friendly(err); if (!quiet) setError(msg) }
    await load()
    if (lock) setBusy(false)
    return msg
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-gray-800 bg-gray-900 p-6">
        <h2 className="text-sm font-medium text-gray-300 mb-1">{t('sceneEd.arTitle')}</h2>
        <p className="text-xs text-gray-500 mb-4">{t('sceneEd.arDesc')}</p>
        {error && <div className="mb-3 rounded-lg bg-red-900/50 border border-red-700 px-4 py-2 text-sm text-red-300">{error}</div>}
        <form className="flex flex-wrap gap-2" onSubmit={(e) => {
          e.preventDefault()
          run(async () => { await api.createArSpace(sceneId, { name: name.trim(), place: place.trim() || null }); setName(''); setPlace('') }, { lock: true })
        }}>
          <input aria-label={t('sceneEd.arSpaceNameAria')} value={name} onChange={(e) => setName(e.target.value)} placeholder={t('sceneEd.arSpaceNameAria')} required maxLength={200} className={`${input} flex-1 min-w-40`} />
          <input aria-label={t('sceneEd.arPlaceOptional')} value={place} onChange={(e) => setPlace(e.target.value)} placeholder={t('sceneEd.arPlaceOptional')} maxLength={500} className={`${input} flex-1 min-w-40`} />
          <button type="submit" disabled={busy} className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium hover:bg-blue-700 disabled:opacity-50">{t('sceneEd.arAddSpaceBtn')}</button>
        </form>
      </div>
      {spaces?.length === 0 && <p className="text-sm text-gray-500">{t('sceneEd.arEmpty')}</p>}
      {spaces?.map((s) => <SpaceCard key={s.id} space={s} busy={busy} run={run} />)}
    </div>
  )
}
