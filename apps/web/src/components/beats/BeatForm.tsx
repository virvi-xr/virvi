'use client'
// The BEAT create and edit form (LIV-11): the fields of the spec's Flow 1, with each server refusal beside its field.
import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import dynamic from 'next/dynamic'
import {
  BEAT_DESCRIPTION_MAX, BEAT_LOCATION_MAX, BEAT_MIN_PRESENT_MAX_MINUTES, BEAT_NAME_MAX, BEAT_PIN_RADIUS, BEAT_SUPPLY_CAP_MAX, type PublicBeat,
} from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import type { BeatContractView } from '@/lib/beat-contracts'
import {
  AUTO_CLAIM_HINT, AUTO_CLAIM_LABEL, BEAT_IMAGE_HINT, FIELD_IDS, HOLD_HINT, HOLD_LABEL, LOCATION_SCENE_ONLY, LOCATION_TYPE_LABELS, MINUTES_HINT, PAID_SUPPLY_HINT, SUPPLY_HINT,
  TRADEABLE_HINT, WALLET_REQUIRED_HINT, beatFormError, fieldsOfPatch, shownFieldError,
  type BeatField, type BeatInput, type BeatLocationType, type FieldError, type LocationInput,
} from '@/lib/beats'
import { MediaPicker } from '@/components/MediaPicker'
import { PIN_COPY, clampRadius, shouldAutoSuggest, type LatLng } from '@/lib/venue-pin'
import { BEAT_CLAIM_WAYS, BEAT_CLAIM_WAY_LABELS } from '@virvixr/shared'

// Leaflet reads `window`, so the map is client-only (the site is a static export)
const VenuePin = dynamic(() => import('./VenuePin'), { ssr: false, loading: () => <div className="h-64 w-full rounded-md border border-gray-800 bg-gray-950" /> })

const INPUT = 'rounded-md bg-gray-950 px-3 py-2 text-sm text-white outline-none border border-gray-800 focus:border-blue-400 disabled:opacity-60 aria-[invalid=true]:border-red-500'
const LABEL = 'block text-xs text-gray-400'
const HINT = 'mt-1 text-xs text-gray-400'

type SceneOption = { id: string; name: string }

const errId = (field: BeatField) => `${FIELD_IDS[field as keyof typeof FIELD_IDS] ?? 'beat-form'}-error`

/** The refusal for one field, outside its label, so it isn't read out as part of the field's name (plain-ux I13). */
function FieldNote({ error, field }: { error: FieldError | null; field: BeatField }) {
  if (!error || error.field !== field) return null
  return <p id={errId(field)} role="alert" className="mt-1 text-xs text-red-400">{error.message}</p>
}

/** A number input that keeps what is typed (an empty box stays empty) and gives the number on each change. */
function NumberInput({ id, value, min, max, disabled, invalid, describedBy, onChange }: {
  id: string; value: number; min: number; max: number; disabled?: boolean; invalid: boolean; describedBy?: string; onChange: (n: number) => void
}) {
  const [text, setText] = useState(Number.isFinite(value) ? String(value) : '')
  useEffect(() => { if (Number(text) !== value && Number.isFinite(value)) setText(String(value)) }, [value]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <input id={id} type="number" min={min} max={max} className={`${INPUT} mt-1 block w-28`} value={text} disabled={disabled}
      aria-invalid={invalid} aria-describedby={describedBy}
      onChange={(e) => { setText(e.target.value); onChange(e.target.value === '' ? Number.NaN : Number(e.target.value)) }} />
  )
}

/**
 * `editing`: the BEAT being changed (a paid one keeps its supply; one that has started is never edited here, as Edit
 * isn't offered). `error` is the last refusal, shown beside its field until that field is edited; `submitLabel` names
 * the button, and `busyLabel` replaces it while it works.
 */
const LOC_TYPE_KEYS: Record<BeatLocationType, MessageKey> = {
  scene: 'beats.locScene',
  online: 'beats.locOnline',
  in_person: 'beats.locInPerson',
}

export function BeatForm({ initial, editing, error, busy, submitLabel, busyLabel, onSubmit, onCancel }: {
  initial: BeatInput
  editing?: PublicBeat
  error: FieldError | null
  busy: boolean
  submitLabel: string
  busyLabel?: string
  onSubmit: (f: BeatInput) => void
  onCancel?: () => void
}) {
  const { t } = useI18n()
  const api = useApi()
  const formRef = useRef<HTMLFormElement>(null)
  const [f, setF] = useState<BeatInput>(initial)
  // Wallet required follows Tradeable until the host sets it themselves (LIV-198); an edit starts from what's saved
  const [walletTouched, setWalletTouched] = useState(initial.walletRequired !== initial.tradeable)
  const [local, setLocal] = useState<FieldError | null>(null)
  const [picking, setPicking] = useState(false)
  const [fileName, setFileName] = useState<string | null>(null)
  const [scenes, setScenes] = useState<SceneOption[] | null>(null)
  const [customContracts, setCustomContracts] = useState<BeatContractView[]>([])
  // The fields edited since the last server refusal: its message goes once its own field changes
  const [edited, setEdited] = useState<ReadonlySet<BeatField>>(new Set())
  useEffect(() => { setEdited(new Set()) }, [error])
  const set = (patch: Partial<BeatInput>) => {
    setLocal(null)
    setEdited((cur) => new Set([...cur, ...fieldsOfPatch(patch)]))
    setF((cur) => ({ ...cur, ...patch }))
  }
  // Merges into the latest location, so a suggestion that arrives after more typing keeps it; like `set`, it clears a stale location error
  const setLoc = (patch: Partial<LocationInput>) => {
    setLocal(null)
    setEdited((cur) => new Set([...cur, ...fieldsOfPatch({ location: f.location })]))
    setF((cur) => ({ ...cur, location: { ...cur.location, ...patch } }))
  }

  // Venue pin: suggested from the address at most once on its own (when the address first becomes complete, checked as a
  // field is left, not on every key), and never over a pin the host placed. The button suggests again on request.
  const [pinNote, setPinNote] = useState<'suggested' | 'failed' | string | null>(null)
  const [suggesting, setSuggesting] = useState(false)
  const suggestedOnce = useRef(false)
  const checkedLoc = useRef(initial.location)
  const pinRef = useRef<LatLng | null>(f.location.pin)
  pinRef.current = f.location.pin
  const suggestPin = async (loc: LocationInput, auto: boolean) => {
    const venue = loc.venue.trim(), address = loc.address.trim()
    if (!venue && !address) { if (!auto) setPinNote('failed'); return }
    if (auto) suggestedOnce.current = true
    setSuggesting(true)
    try {
      const r = await api.suggestBeatPin({ ...(venue ? { venue } : {}), ...(address ? { address } : {}), ...(loc.city.trim() ? { city: loc.city.trim() } : {}), country: loc.country.trim() })
      if (r.pin && !(auto && pinRef.current)) {
        setLoc({ pin: r.pin })
        setPinNote('suggested')
      } else if (!r.pin && !(auto && pinRef.current)) setPinNote('failed')
    } catch (err) {
      if (auto && pinRef.current) { setSuggesting(false); return }
      setPinNote((err as { status?: number }).status === 429 ? (err as Error).message : 'failed')
    }
    setSuggesting(false)
  }
  const onAddressBlur = () => {
    const next = f.location
    if (shouldAutoSuggest(checkedLoc.current, next, suggestedOnce.current)) void suggestPin(next, true)
    checkedLoc.current = next
  }
  const placePin = (p: LatLng) => { setLoc({ pin: p }); setPinNote(null) }

  useEffect(() => {
    let live = true
    api.getScenes()
      .then((r) => { if (live) setScenes((r.scenes ?? []).filter((s: any) => s.relationship !== 'org_admin').map((s: any) => ({ id: s.id, name: s.name }))) })
      .catch(() => { if (live) setScenes([]) })
    api.listCustomBeatContracts()
      .then((r) => { if (live) setCustomContracts(r.contracts ?? []) })
      .catch(() => { if (live) setCustomContracts([]) })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const selectedContract = f.customContractId ? customContracts.find((c) => c.id === f.customContractId) ?? null : null

  const paid = !!editing && editing.status !== 'draft'
  const shown = local ?? shownFieldError(error, edited)
  // A refusal moves focus to its field (or the form's message), so a keyboard user lands on what to fix
  useEffect(() => {
    if (!shown) return
    const id = shown.field === 'form' || shown.field === 'pay' ? 'beat-form-error' : FIELD_IDS[shown.field]
    const el = formRef.current?.querySelector<HTMLElement>(`#${id}`)
    el?.focus()
  }, [shown])
  const bad = (field: BeatField) => shown?.field === field
  const aria = (field: BeatField, hint?: string) => ({
    'aria-invalid': bad(field), 'aria-describedby': [hint, bad(field) ? errId(field) : null].filter(Boolean).join(' ') || undefined,
  })

  // A scene picked before the list loads (the scene page's link), or one the host can't open from here, still shows
  const options: SceneOption[] = [
    ...(scenes ?? []),
    ...f.sceneIds.filter((id) => !scenes?.some((s) => s.id === id)).map((id) => ({ id, name: scenes ? t('beats.aSceneYouPicked') : t('studioWs.loading') })),
  ]

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const why = beatFormError(f, { editing: !!editing })
    if (why) { setLocal(why); return }
    onSubmit(f)
  }
  const toggleScene = (id: string) => set({ sceneIds: f.sceneIds.includes(id) ? f.sceneIds.filter((s) => s !== id) : [...f.sceneIds, id] })
  const M = BEAT_LOCATION_MAX

  return (
    <form ref={formRef} onSubmit={submit} noValidate className="space-y-5 rounded-lg border border-gray-800 bg-gray-900 p-6">
      {shown && (shown.field === 'form' || shown.field === 'pay') && (
        <div id="beat-form-error" tabIndex={-1} role="alert" className="rounded-md border border-red-700 bg-red-900/50 px-4 py-2 text-sm text-red-300">{shown.message}</div>
      )}

      <div>
        <label htmlFor="beat-name" className={LABEL}>{t('beats.fieldName')}</label>
        <input id="beat-name" className={`${INPUT} mt-1 w-full`} value={f.name} maxLength={BEAT_NAME_MAX} {...aria('name')} onChange={(e) => set({ name: e.target.value })} />
        <FieldNote error={shown} field="name" />
      </div>

      <div>
        <label htmlFor="beat-description" className={LABEL}>{t('beats.fieldDescription')}</label>
        <textarea id="beat-description" className={`${INPUT} mt-1 w-full`} rows={3} value={f.description} maxLength={BEAT_DESCRIPTION_MAX}
          {...aria('description', 'beat-description-hint')} onChange={(e) => set({ description: e.target.value })} />
        <p id="beat-description-hint" className={HINT}>{t('beats.descPublicHint')}</p>
        <FieldNote error={shown} field="description" />
      </div>

      <div>
        <span id="beat-image-label" className={LABEL}>{t('beats.fieldArtwork')}</span>
        <div className="mt-1 flex items-center gap-4">
          {f.imageUrl
            ? <img src={f.imageUrl} alt={t('beats.selectedArtworkAlt')} className="h-20 w-20 rounded-md border border-gray-800 object-cover" />
            : <div className="h-20 w-20 rounded-md border border-dashed border-gray-700" />}
          <div>
            <button id="beat-image" type="button" onClick={() => setPicking(true)} aria-labelledby="beat-image-label beat-image" {...aria('image', 'beat-image-hint')}
              className="rounded-md bg-gray-800 px-3 py-1.5 text-sm text-gray-300 hover:bg-gray-700 disabled:opacity-50">
              {f.imageUrl ? t('beats.changeImageHeading') : t('beats.pickImage')}
            </button>
            {fileName && <p className="mt-1 text-xs text-gray-300">{fileName}</p>}
            <p id="beat-image-hint" className={HINT}>{BEAT_IMAGE_HINT}</p>
          </div>
        </div>
        <FieldNote error={shown} field="image" />
        {picking && (
          <MediaPicker api={api} accept="image/png,image/jpeg,image/webp" onClose={() => setPicking(false)}
            onSelect={(url, asset) => { set({ imageMediaId: asset.id, imageUrl: url }); setFileName((asset as { filename?: string }).filename ?? null); setPicking(false) }} />
        )}
      </div>

      <div>
        <div className="flex flex-wrap gap-4">
          <div>
            <label htmlFor="beat-starts" className={LABEL}>{t('rewards.startsLabel')}</label>
            <input id="beat-starts" type="datetime-local" className={`${INPUT} mt-1 block`} value={f.startsAt} {...aria('window')} onChange={(e) => set({ startsAt: e.target.value })} />
          </div>
          <div>
            <label htmlFor="beat-ends" className={LABEL}>{t('rewards.endsLabel')}</label>
            <input id="beat-ends" type="datetime-local" className={`${INPUT} mt-1 block`} value={f.endsAt} {...aria('window')} onChange={(e) => set({ endsAt: e.target.value })} />
          </div>
          <div>
            <label htmlFor="beat-minutes" className={LABEL}>{t('beats.minMinutesPresent')}</label>
            <NumberInput id="beat-minutes" min={0} max={BEAT_MIN_PRESENT_MAX_MINUTES} value={f.minPresentMinutes} invalid={bad('minutes')}
              describedBy={['beat-minutes-hint', bad('minutes') ? errId('minutes') : ''].filter(Boolean).join(' ')} onChange={(n) => set({ minPresentMinutes: n })} />
          </div>
        </div>
        <p id="beat-minutes-hint" className={HINT}>{MINUTES_HINT}</p>
        <FieldNote error={shown} field="window" />
        <FieldNote error={shown} field="minutes" />
      </div>

      <fieldset id="beat-scenes" tabIndex={-1} aria-invalid={bad('scenes')} aria-describedby={bad('scenes') ? errId('scenes') : undefined}>
        <legend className={LABEL}>{t('beats.fieldScenes')}</legend>
        {scenes === null && f.sceneIds.length === 0 ? <p className="mt-1 text-sm text-gray-400">{t('studioWs.loading')}</p>
          : options.length === 0 ? <p className="mt-1 text-sm text-gray-400">{t('beats.noScenesYet')}</p> : (
            <div className="mt-1 flex flex-wrap gap-x-5 gap-y-2">
              {options.map((s) => (
                <label key={s.id} className="inline-flex items-center gap-2 text-sm text-gray-200">
                  <input type="checkbox" checked={f.sceneIds.includes(s.id)} onChange={() => toggleScene(s.id)} />
                  {s.name}
                </label>
              ))}
            </div>
          )}
        <FieldNote error={shown} field="scenes" />
      </fieldset>

      <fieldset id="beat-location" tabIndex={-1} aria-describedby={bad('location') ? errId('location') : undefined} className="space-y-3">
        <legend className="text-sm font-medium text-gray-300">{t('beats.whereIsIt')}</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {(Object.keys(LOCATION_TYPE_LABELS) as BeatLocationType[]).map((locType) => (
            <label key={locType} className="inline-flex items-center gap-2 text-sm text-gray-200">
              <input type="radio" name="beat-location-type" checked={f.location.type === locType} onChange={() => setLoc({ type: locType })} />
              {LOC_TYPE_KEYS[locType] ? t(LOC_TYPE_KEYS[locType]) : LOCATION_TYPE_LABELS[locType]}
            </label>
          ))}
        </div>
        {f.location.type === 'scene' && <p className={HINT}>{t('beats.locSceneHint')}</p>}
        {f.location.type === 'online' && (
          <div className="flex flex-wrap gap-4">
            <div>
              <label htmlFor="beat-loc-platform" className={LABEL}>{t('beats.platformName')}</label>
              <input id="beat-loc-platform" className={`${INPUT} mt-1 block w-56`} maxLength={M.platform} value={f.location.platform} aria-invalid={bad('location')} onChange={(e) => setLoc({ platform: e.target.value })} />
            </div>
            <div className="min-w-0 flex-1">
              <label htmlFor="beat-loc-url" className={LABEL}>{t('beats.eventLink')}</label>
              <input id="beat-loc-url" type="url" placeholder="https://" className={`${INPUT} mt-1 block w-full`} maxLength={M.url} value={f.location.url} aria-invalid={bad('location')} onChange={(e) => setLoc({ url: e.target.value })} />
            </div>
          </div>
        )}
        {f.location.type === 'in_person' && (
          <div className="grid gap-4 sm:grid-cols-2">
            {([
              ['venue', t('beats.venueName'), M.venue, false], ['address', t('beats.streetAddressOpt'), M.address, false],
              ['city', t('beats.cityOrRegion'), M.city, false], ['country', t('beats.country'), M.country, false], ['mapUrl', t('beats.mapLinkOpt'), M.mapUrl, true],
            ] as const).map(([k, label, max, url]) => (
              <div key={k}>
                <label htmlFor={`beat-loc-${k}`} className={LABEL}>{label}</label>
                <input id={`beat-loc-${k}`} type={url ? 'url' : 'text'} placeholder={url ? 'https://' : undefined} className={`${INPUT} mt-1 block w-full`} maxLength={max}
                  value={f.location[k]} aria-invalid={bad('location')} onBlur={onAddressBlur} onChange={(e) => setLoc({ [k]: e.target.value } as Partial<LocationInput>)} />
              </div>
            ))}
          </div>
        )}
        {f.location.type === 'in_person' && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" onClick={() => void suggestPin(f.location, false)} disabled={suggesting}
                className="rounded-md bg-gray-800 px-3 py-1.5 text-sm text-gray-300 hover:bg-gray-700 disabled:opacity-50">{PIN_COPY.button}</button>
              {f.location.pin && (
                <button type="button" onClick={() => { setLoc({ pin: null }); setPinNote(null) }}
                  className="rounded-md bg-gray-800 px-3 py-1.5 text-sm text-gray-300 hover:bg-gray-700">{PIN_COPY.clear}</button>
              )}
              <div>
                <label htmlFor="beat-pin-radius" className={LABEL}>{t('beats.radiusMetres')}</label>
                <NumberInput id="beat-pin-radius" min={BEAT_PIN_RADIUS.minM} max={BEAT_PIN_RADIUS.maxM} value={f.location.radiusM} invalid={false}
                  describedBy="beat-pin-radius-hint" onChange={(n) => setLoc({ radiusM: n })} />
              </div>
            </div>
            <p id="beat-pin-radius-hint" className={HINT}>{t('beats.radiusHint', { min: BEAT_PIN_RADIUS.minM, max: BEAT_PIN_RADIUS.maxM })}</p>
            <p id="beat-pin-optional-hint" className={HINT}>{PIN_COPY.optional}</p>
            <p role="status" className={pinNote && pinNote !== 'suggested' ? 'text-xs text-amber-300' : HINT}>
              {pinNote === 'suggested' ? PIN_COPY.suggested : pinNote === 'failed' ? PIN_COPY.failed : (pinNote ?? '')}
            </p>
            <VenuePin pin={f.location.pin} radiusM={clampRadius(f.location.radiusM)} onPin={placePin} />
          </div>
        )}
        {f.location.type === 'online' && <p role="note" className="rounded-md border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-gray-300">{LOCATION_SCENE_ONLY}</p>}
        <FieldNote error={shown} field="location" />
      </fieldset>

      <div className="space-y-3">
        {/* LIV-247: Optional customer-owned branded or imported external attendance token contract */}
        <div className="rounded-lg border border-gray-800 bg-gray-950/60 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="beat-custom-contract" className="text-sm font-medium text-gray-200">
              {t('beats.contractLabel')}
            </label>
            <Link
              href="/rewards?tab=beats&beatsView=contracts"
              className="text-xs text-blue-400 hover:text-blue-300 underline"
            >
              {t('beats.deployOrImportLink')}
            </Link>
          </div>
          <select
            id="beat-custom-contract"
            disabled={paid}
            value={f.customContractId ?? ''}
            onChange={(e) => {
              const id = e.target.value || null
              const picked = id ? customContracts.find((c) => c.id === id) : null
              set({
                customContractId: id,
                externalTokenId: picked?.defaultTokenId ?? '',
              })
            }}
            className={`${INPUT} w-full`}
          >
            <option value="">{t('beats.virviSharedContract')}</option>
            {customContracts.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.symbol || c.standard.toUpperCase()} · {c.origin === 'virvi_branded' ? t('beats.originBranded') : t('beats.originImported')} · {c.chain})
                {!c.delegationVerified ? t('beats.pendingPermDash') : ''}
              </option>
            ))}
          </select>
          <p className={HINT}>
            {t('beats.contractSelectHint')}
          </p>

          {selectedContract && (
            <div className="space-y-2.5 rounded-md border border-gray-800 bg-gray-900/70 p-3 text-xs">
              <div className="flex flex-wrap items-center gap-2 text-gray-200">
                <span className="font-semibold text-white">{selectedContract.name}</span>
                <span className="rounded-full border border-gray-700 bg-gray-800 px-2 py-0.5 font-mono text-[10px] uppercase">
                  {selectedContract.standard} · {selectedContract.chain}
                </span>
                <span className="rounded-full border border-gray-700 bg-gray-800 px-2 py-0.5 text-[10px]">
                  {selectedContract.distributionMode === 'vault_transfer' ? t('beats.distPreMintedVault') : t('beats.distDelegatedMint')}
                </span>
              </div>

              {!selectedContract.delegationVerified && (
                <p className="rounded-md border border-amber-800/80 bg-amber-950/40 px-3 py-2 text-amber-200">
                  {t('beats.notAuthorizedBefore')}{' '}
                  <Link href="/rewards?tab=beats&beatsView=contracts" className="underline font-medium">
                    {t('rewards.subCustomContracts')}
                  </Link>{' '}
                  {t('beats.notAuthorizedAfter')}
                </p>
              )}

              {selectedContract.origin === 'external_imported' &&
                (selectedContract.standard === 'erc1155' || selectedContract.distributionMode === 'vault_transfer') && (
                  <div>
                    <label htmlFor="beat-external-token-id" className={LABEL}>
                      {t('beats.tokenIdOnContract')}
                    </label>
                    <input
                      id="beat-external-token-id"
                      type="text"
                      disabled={paid}
                      value={f.externalTokenId ?? ''}
                      onChange={(e) => set({ externalTokenId: e.target.value })}
                      placeholder={selectedContract.defaultTokenId || t('beats.tokenIdExample')}
                      className={`${INPUT} mt-1 block w-44 font-mono`}
                    />
                    <p className={HINT}>{t('beats.tokenIdHint')}</p>
                  </div>
                )}

              {selectedContract.compensations.length > 0 && (
                <div>
                  <p className="font-medium text-gray-300">{t('beats.autoCompensationsTitle')}</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-gray-400">
                    {selectedContract.compensations.slice(0, 4).map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>

        <div>
          <label htmlFor="beat-cap" className={LABEL}>{t('beats.supplyCapLabel')}</label>
          <NumberInput id="beat-cap" min={1} max={BEAT_SUPPLY_CAP_MAX} value={f.supplyCap} disabled={paid} invalid={bad('cap')}
            describedBy={['beat-cap-hint', bad('cap') ? errId('cap') : ''].filter(Boolean).join(' ')} onChange={(n) => set({ supplyCap: n })} />
          <p id="beat-cap-hint" className={HINT}>{paid ? PAID_SUPPLY_HINT : SUPPLY_HINT}</p>
          <FieldNote error={shown} field="cap" />
        </div>
        <div>
          <label className="inline-flex items-center gap-2 text-sm text-gray-200">
            <input type="checkbox" checked={f.tradeable} aria-describedby="beat-tradeable-hint"
              onChange={(e) => set({ tradeable: e.target.checked, ...(walletTouched ? {} : { walletRequired: e.target.checked }) })} />
            {t('beats.fieldTradeable')}
          </label>
          <p id="beat-tradeable-hint" className={HINT}>{TRADEABLE_HINT}</p>
        </div>
        <div>
          <label className="inline-flex items-center gap-2 text-sm text-gray-200">
            <input type="checkbox" checked={f.walletRequired} aria-describedby="beat-wallet-hint" onChange={(e) => { setWalletTouched(true); set({ walletRequired: e.target.checked }) }} />
            {t('beats.fieldWalletRequired')}
          </label>
          <p id="beat-wallet-hint" className={HINT}>{WALLET_REQUIRED_HINT}</p>
        </div>
        <fieldset aria-describedby="beat-ways-hint">
          <legend className="text-sm text-gray-200">{t('beats.whereClaimLegend')}</legend>
          {BEAT_CLAIM_WAYS.map((w) => (
            <label key={w} className="mt-1 flex items-center gap-2 text-sm text-gray-300">
              <input type="checkbox" checked={f.allowedClaims.includes(w)}
                onChange={(e) => {
                  const next = e.target.checked ? [...f.allowedClaims, w] : f.allowedClaims.filter((x) => x !== w)
                  if (next.length) set({ allowedClaims: BEAT_CLAIM_WAYS.filter((x) => next.includes(x)) })
                }} />
              {BEAT_CLAIM_WAY_LABELS[w]}
            </label>
          ))}
          <p id="beat-ways-hint" className={HINT}>{t('beats.whereClaimHint')}</p>
        </fieldset>
        <div>
          <label className="inline-flex items-center gap-2 text-sm text-gray-200">
            <input type="checkbox" checked={f.holdMints} aria-describedby="beat-hold-hint" onChange={(e) => set({ holdMints: e.target.checked })} />
            {HOLD_LABEL}
          </label>
          <p id="beat-hold-hint" className={HINT}>{HOLD_HINT}</p>
        </div>
        <div>
          <label className="inline-flex items-center gap-2 text-sm text-gray-200">
            <input type="checkbox" checked={f.autoClaim} aria-describedby="beat-auto-claim-hint" onChange={(e) => set({ autoClaim: e.target.checked })} />
            {AUTO_CLAIM_LABEL}
          </label>
          <p id="beat-auto-claim-hint" className={HINT}>{AUTO_CLAIM_HINT}</p>
        </div>
      </div>

      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50">{busy && busyLabel ? busyLabel : submitLabel}</button>
        {onCancel && <button type="button" onClick={onCancel} className="rounded-md bg-gray-800 px-4 py-2 text-sm text-gray-300 hover:bg-gray-700">{t('beats.back')}</button>}
      </div>
    </form>
  )
}
