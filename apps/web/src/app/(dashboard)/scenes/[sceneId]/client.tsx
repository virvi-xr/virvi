'use client'
import { SceneCode } from '@/components/scenes/SceneCode'
import { dclKeyLine, dclStreamLine, type DclStreamState } from '@/lib/dcl-stream'
import { tenantNote, type EditArea } from '@/lib/edit-areas'
import { cleanCustomId, supportsCustomRendering } from '@/lib/custom-rendering'
import Link from 'next/link'
import { useApi, fileToBase64, mediaContentType, uploadErrorMessage } from '@/lib/api'
import { renderGlbPreviewFromFile } from '@/lib/glb-thumbnail'
import { uploadWithRateLimitRetry } from '@/lib/upload-queue'
import { ASSET_LIBRARY, MEDIA_LIBRARY } from '@/lib/libraries'
import { MediaPicker } from '@/components/MediaPicker'
import { LibraryModelPicker } from '@/components/library/LibraryModelPicker'
import { useAuth } from '@/lib/auth'
import { AD_SHAPES, type AdFormats, type ClickEvent, DCL_STREAM_CHOICE, DCL_STREAM_SRC, isDclStream, readStereoMode, VIDEO_STEREO_HINTS, VIDEO_STEREO_LABELS, VIDEO_STEREO_MODES, type VideoStereoMode } from '@virvixr/shared'
import { shapeLabel, offImageLabel, adModeHint, isAdsMode, adSpaceRefreshKey } from '@/lib/ads'
import AdSpaceContent from '@/components/AdSpaceContent'
import { useSceneRoom } from '@/lib/colyseus'
import { applyPresetsChange, editingPreset, type PresetsChange } from '@/lib/presets'
import { PresetBar } from './PresetBar'
import { PresetSchedules } from './PresetSchedules'
import { ScreenShowings } from './ScreenShowings'
import { ClickActionField } from './ClickAction'
import { FrameField } from './FrameField'
import { ColorSwatches } from './ColorSwatches'
import { ClaimPointType, type KioskColor } from '@virvixr/shared'
import { dropsError, type GiveawaySummary } from '@/lib/drops'
import {
  KIOSK_COLOR_FIELDS, KIOSK_DISPLAY_CHOICES, KIOSK_HELP, MANNEQUIN_CHOICES, NEW_KIOSK_PROPERTIES, colorToHex, hexToColor, kioskGiveawayNote,
  kioskGiveawayOptions, kioskItemNote, kioskSaveError, kioskSettings,
} from '@/lib/kiosk'
import { SceneRoles } from './SceneRoles'
import { SceneActivity } from './SceneActivity'
import { FinishSetupCard } from './FinishSetupCard'
import { SceneStatePanel } from './SceneStatePanel'
import { parseSelectorOptions, selectorChoice, selectorOptions } from '@virvixr/shared'
import { SceneRules } from './SceneRules'
import { SceneHealth } from './SceneHealth'
import { Raffles } from './Raffles'
import { SceneBeats } from '@/components/beats/SceneBeats'
import { ArSpaces } from './ArSpaces'
import { SceneThumbnail } from './SceneThumbnail'
import { ScenePlotSizePanel } from './ScenePlotSizePanel'
import { SceneAssetLibrary } from './SceneAssetLibrary'
import { ScenePrivacyButtonPanel } from './ScenePrivacyButtonPanel'
import { DeleteSceneSection } from './DeleteSceneSection'
import { RoomSetPanel } from './RoomSetPanel'
import { sceneHasRoomSet } from '@/lib/room-set'
import { mediaLabel, useMediaNames } from '@/lib/media-names'
import { imageSourceRow, pastedSource } from '@/lib/image-source'
import { deleteAllInstancesPrompt, deleteElementPrompt, withoutElement, withoutInstancesOf } from '@/lib/instances'
import { streamForSource, streamOptionLabel, type SceneStream } from '@/lib/streams'
import { EditableSceneTitle, UseNameEverywhere, connectedNamesDiffer, hasConnected, useConnected } from './SceneName'
import { useParams, useSearchParams } from 'next/navigation'
import { useEffect, useState, useCallback, useRef } from 'react'
import { DCL_CHANGELOG_URL, hudBehindNote, hudMissingNote, hudRedeployHere, type DclHudStatus } from '@/lib/hud-version'
import { Badge, PageHeader, Skeleton, type Tone } from '@/components/ui'
import { SceneTabBar } from './SceneTabBar'
import { SceneVenueTab } from './SceneVenueTab'
import { SceneOpenMicTab } from './SceneOpenMicTab'
import { ScenePacksTab } from './ScenePacksTab'
import { LockedButton, LockedSection, askSceneSignUp } from '@/components/TrialLock'
import { offTypeLocked, sceneTabLocked } from '@/lib/trial-scene'
import { sceneTabFromParam } from '@/lib/conversion-bridges'
import { FallbackStreamsField } from '@/components/streaming/FallbackStreamsField'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'


// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type ElementType = 'video' | 'image' | 'sound' | 'model' | 'widget' | 'ad_space' | 'claim_point'
type TabKey = ElementType | 'library' | 'packs' | 'moderation' | 'open_mic' | 'roles' | 'raffles' | 'ar' | 'performance' | 'activity' | 'code' | 'venue' | 'settings'
/** Tabs that aren't a list of one element type. */
const PANEL_TABS = new Set<TabKey>(['library', 'packs', 'moderation', 'open_mic', 'roles', 'raffles', 'ar', 'performance', 'activity', 'code', 'venue', 'settings'])

interface Instance {
  id: string
  position: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number }
  scale: { x: number; y: number; z: number }
  enabled: boolean
  /** This copy's own click action (LIV-126); null uses the item's. */
  clickEvent?: ClickEvent | null
  /** The name scene code finds this copy by (LIV-350). */
  customId?: string | null
  /** Scene code draws this copy itself; Virvi doesn't (LIV-350). */
  customRendering?: boolean
}

/** `rethrow`: the caller shows the failure (the click action editor shows the server's reason). */
type SaveOpts = { rethrow?: boolean }

interface Element {
  id: string
  type: ElementType
  name: string
  enabled: boolean
  properties: Record<string, any>
  instances: Instance[]
  /** What clicking the item does in-world (LIV-126). */
  clickEvent?: ClickEvent | null
  /** The name scene code finds this item by (LIV-350). */
  customId?: string | null
  /** Scene code draws this item and all its copies itself; Virvi doesn't (LIV-350). */
  customRendering?: boolean
  /** Model elements: the room set behind this model, null for an ordinary model. */
  roomSetId?: string | null
}

interface Preset {
  id: string
  name: string
  elements: Element[]
}

interface Scene {
  id: string
  name: string
  /** LIV-33: the Decentraland HUD release it runs, and whether it is behind (null until a HUD has called). */
  dclHud?: DclHudStatus
  /** LIV-32: a tenant's areas (they can only edit inside these); null for everyone else. */
  editAreas?: EditArea[] | null
  /** LIV-88: shown here and on the Scenes list, and deployed to Decentraland as the scene's navmapThumbnail. */
  thumbnailUrl?: string | null
  /** LIV-89: 'import' when it came from an imported scene's own scene.json (not deployed by Virvi). */
  thumbnailSource?: 'upload' | 'import' | null
  activePresetId?: string | null
  presets: Preset[]
  /** LIV-83: the caller may delete it (its host, an owner or admin of its organization). */
  canDelete?: boolean
  /** LIV-291: owners and admins only may turn this scene into a venue or edit its venue settings. */
  canManageVenue?: boolean
  /** Per-scene override for the in-scene Privacy button (null = inherit account default). */
  privacyButton?: import('@virvixr/shared').PrivacyButtonConfig | null
  /** Owner's account-wide default for the in-scene Privacy button. */
  accountPrivacyButtonDefault?: import('@virvixr/shared').PrivacyButtonConfig | null
}

// ---------------------------------------------------------------------------
// Tab config
// ---------------------------------------------------------------------------

const TABS: { key: TabKey; label: string }[] = [
  { key: 'video', label: 'Videos' },
  { key: 'image', label: 'Images' },
  { key: 'model', label: 'Models' },
  { key: 'library', label: '3D Library' },
  { key: 'sound', label: 'Sounds' },
  { key: 'widget', label: 'Widgets' },
  { key: 'packs', label: 'Interactive Packs' },
  { key: 'ad_space', label: 'Ad spaces' },
  { key: 'claim_point', label: 'Kiosks' },
  { key: 'moderation', label: 'Moderation' },
  { key: 'open_mic', label: 'Open Mic' },
  { key: 'roles', label: 'Roles' },
  { key: 'raffles', label: 'Raffles' },
  { key: 'ar', label: 'AR spaces' },
  { key: 'performance', label: 'Performance' },
  { key: 'activity', label: 'Activity' },
  { key: 'code', label: 'Code' },
  { key: 'venue', label: 'Venue' },
  { key: 'settings', label: 'Settings' },
]

const CONTROL_TYPES: Array<{ value: number; key: MessageKey }> = [
  { value: 0, key: 'sceneEd.ctrl.0' },
  { value: 1, key: 'sceneEd.ctrl.1' },
  { value: 2, key: 'sceneEd.ctrl.2' },
  { value: 3, key: 'sceneEd.ctrl.3' },
  { value: 4, key: 'sceneEd.ctrl.4' },
  { value: 5, key: 'sceneEd.ctrl.5' },
  { value: 6, key: 'sceneEd.ctrl.6' },
]

const OFF_TYPES: Array<{ value: number; key: MessageKey }> = [
  { value: 0, key: 'sceneEd.off.0' },
  { value: 1, key: 'sceneEd.off.1' },
  { value: 2, key: 'sceneEd.off.2' },
  { value: 4, key: 'sceneEd.off.4' },
  { value: 5, key: 'sceneEd.off.5' },
  { value: 6, key: 'sceneEd.off.6' },
]

const AD_SPACE_FORMATS: Array<{ value: AdFormats; key: MessageKey }> = [
  { value: 'both', key: 'sceneEd.adFmt.both' },
  { value: 'image', key: 'sceneEd.adFmt.image' },
  { value: 'video', key: 'sceneEd.adFmt.video' },
]

const AD_SHAPE_KEYS: Record<string, MessageKey> = {
  '16:9': 'sceneEd.adShape.16_9',
  '1:1': 'sceneEd.adShape.1_1',
  '9:16': 'sceneEd.adShape.9_16',
  '2:5': 'sceneEd.adShape.2_5',
}

const STEREO_LABEL_KEYS: Record<VideoStereoMode, MessageKey> = {
  none: 'sceneEd.stereo.none',
  sbs: 'sceneEd.stereo.sbs',
  tb: 'sceneEd.stereo.tb',
}

const STEREO_HINT_KEYS: Record<VideoStereoMode, MessageKey> = {
  none: 'sceneEd.stereoHint.none',
  sbs: 'sceneEd.stereoHint.sbs',
  tb: 'sceneEd.stereoHint.tb',
}

const ELEMENT_TYPE_LABELS: Record<ElementType, string> = {
  video: 'Video', image: 'Image', model: 'Model', sound: 'Sound', widget: 'Widget', ad_space: 'Ad space', claim_point: 'Reward kiosk',
}

const ELEMENT_TYPE_KEYS: Record<ElementType, MessageKey> = {
  video: 'sceneEd.elType.video',
  image: 'sceneEd.elType.image',
  model: 'sceneEd.elType.model',
  sound: 'sceneEd.elType.sound',
  widget: 'sceneEd.elType.widget',
  ad_space: 'sceneEd.elType.ad_space',
  claim_point: 'sceneEd.elType.claim_point',
}

const ELEMENT_PLURAL_KEYS: Record<ElementType, MessageKey> = {
  video: 'sceneEd.elPlural.video',
  image: 'sceneEd.elPlural.image',
  model: 'sceneEd.elPlural.model',
  sound: 'sceneEd.elPlural.sound',
  widget: 'sceneEd.elPlural.widget',
  ad_space: 'sceneEd.elPlural.ad_space',
  claim_point: 'sceneEd.elPlural.claim_point',
}

const KIOSK_DISP_KEYS: Record<number, MessageKey> = {
  0: 'sceneEd.core.kioskDisp.0',
  1: 'sceneEd.core.kioskDisp.1',
  2: 'sceneEd.core.kioskDisp.2',
  3: 'sceneEd.core.kioskDisp.3',
}

const KIOSK_DISP_HINT_KEYS: Record<number, MessageKey> = {
  0: 'sceneEd.core.kioskDispHint.0',
  1: 'sceneEd.core.kioskDispHint.1',
  2: 'sceneEd.core.kioskDispHint.2',
  3: 'sceneEd.core.kioskDispHint.3',
}

const MANNEQUIN_KEYS: Record<number, MessageKey> = {
  0: 'sceneEd.core.mannequin.0',
  1: 'sceneEd.core.mannequin.1',
  2: 'sceneEd.core.mannequin.2',
}

const KIOSK_COLOR_KEYS: Record<'color1' | 'color2' | 'color3', MessageKey> = {
  color1: 'sceneEd.core.kioskColor1',
  color2: 'sceneEd.core.kioskColor2',
  color3: 'sceneEd.core.kioskColor3',
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** A trial's session (LIV-91): its account-only parts are shown locked and never fetched. */
const useTrial = () => !!useAuth().user?.trial

function NumberInput({ value, onChange, label }: { value: number; onChange: (v: number) => void; label: string }) {
  const [local, setLocal] = useState(String(value))
  const ref = useRef<HTMLInputElement>(null)

  useEffect(() => { setLocal(String(value)) }, [value])

  const commit = () => {
    const n = parseFloat(local)
    if (!isNaN(n) && n !== value) onChange(n)
    else setLocal(String(value))
  }

  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-gray-500">{label}</span>
      <input aria-label={label} ref={ref} type="number" step="any" value={local}
        onChange={e => setLocal(e.target.value)}
        onBlur={commit}
        onKeyDown={e => { if (e.key === 'Enter') ref.current?.blur() }}
        className="w-20 rounded bg-gray-950 px-2 py-1 text-sm text-white outline-none focus:border-blue-400 border border-gray-800" />
    </div>
  )
}

function TextInput({ value, onChange, label, readOnly }: { value: string; onChange: (v: string) => void; label: string; readOnly?: boolean }) {
  const [local, setLocal] = useState(value)
  const ref = useRef<HTMLInputElement>(null)

  useEffect(() => { setLocal(value) }, [value])

  const commit = () => {
    if (local !== value) onChange(local)
  }

  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-gray-500">{label}</span>
      <input aria-label={label} ref={ref} type="text" value={local} readOnly={readOnly}
        onChange={e => setLocal(e.target.value)}
        onBlur={commit}
        onKeyDown={e => { if (e.key === 'Enter') ref.current?.blur() }}
        className={`w-full rounded bg-gray-950 px-3 py-1.5 text-sm text-white outline-none ${readOnly ? 'opacity-60 cursor-not-allowed' : ''} focus:border-blue-400 border border-gray-800`} />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Instance Editor
// ---------------------------------------------------------------------------

/**
 * What the scene's own code reads (LIV-350): the custom ID it finds an item or a placed copy by, and, for the kinds
 * code can draw, the switch that hands it over so Virvi stops drawing it. `byItem`: a copy whose item is already handed over.
 */
function SceneCodeFields({ customId, customRendering, canRender, byItem, copy, onCustomId, onCustomRendering }: {
  customId: string | null | undefined
  customRendering: boolean
  canRender: boolean
  byItem?: boolean
  copy?: boolean
  onCustomId: (id: string | null) => void
  onCustomRendering: (on: boolean) => void
}) {
  const { t } = useI18n()
  const on = customRendering || !!byItem
  return (
    <details className="rounded-md border border-gray-800 bg-gray-950/40 px-3 py-2" open={on || !!customId}>
      <summary className="cursor-pointer text-xs text-gray-400">
        {t('sceneEd.core.codeTitle')}
        {on && <span className="ml-2 rounded bg-amber-900/40 px-1.5 py-0.5 text-[11px] text-amber-200">{t('sceneEd.core.customRenderingOn')}</span>}
      </summary>
      <div className="mt-2 space-y-2">
        <TextInput label={t('sceneEd.core.customId')} value={customId ?? ''} onChange={v => onCustomId(cleanCustomId(v))} />
        <p className="text-xs text-gray-500">{t('sceneEd.core.customIdHint')}</p>
        {canRender && (
          <>
            <label className="flex items-center gap-2 text-sm text-gray-300">
              <input type="checkbox" checked={on} disabled={!!byItem}
                onChange={e => onCustomRendering(e.target.checked)}
                className="accent-blue-500" />
              {t('sceneEd.core.customRendering')}
            </label>
            <p className="text-xs text-gray-500">
              {byItem ? t('sceneEd.core.customRenderingByItem') : copy ? t('sceneEd.core.customRenderingCopyHint') : t('sceneEd.core.customRenderingHint')}{' '}
              <a href="/docs/custom-features/custom-rendering/" className="text-blue-400 hover:text-blue-300">{t('sceneEd.core.howItWorks')}</a>
            </p>
          </>
        )}
      </div>
    </details>
  )
}

/** An element's name and Enabled, with optional Duplicate and Delete (after a confirmation: its instances go with it). */
function ElementHeader({ element, onUpdateElement, onDelete, onDuplicate }: {
  element: Element
  onUpdateElement: (id: string, data: Record<string, any>, opts?: SaveOpts) => void | Promise<void>
  onDelete: (id: string) => void
  onDuplicate?: (id: string) => void
}) {
  const { t } = useI18n()
  const [confirming, setConfirming] = useState(false)
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-semibold">{element.name}</h2>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-gray-400">
            <input type="checkbox" checked={element.enabled}
              onChange={e => onUpdateElement(element.id, { enabled: e.target.checked })}
              className="accent-blue-500" />
            {t('sceneEd.core.enabled')}
          </label>
          {onDuplicate && !confirming && (
            <button type="button" onClick={() => onDuplicate(element.id)} className="text-xs text-blue-400 hover:text-blue-300">
              Duplicate
            </button>
          )}
          {!confirming && <button type="button" onClick={() => setConfirming(true)} className="text-xs text-red-400 hover:text-red-300">{t('sceneEd.presetDelete')}</button>}
        </div>
      </div>
      {confirming && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-red-900/60 bg-red-950/30 px-3 py-2" role="alertdialog" aria-label={t('sceneEd.core.deleteItemAria', { name: element.name })}>
          <p className="flex-1 text-xs text-red-200">{deleteElementPrompt(element.name, element.instances.length)}</p>
          <button type="button" onClick={() => { setConfirming(false); onDelete(element.id) }}
            className="rounded bg-red-600 px-3 py-1 text-xs font-medium text-white hover:bg-red-500">{t('sceneEd.presetDelete')}</button>
          <button type="button" onClick={() => setConfirming(false)} className="rounded bg-gray-800 px-3 py-1 text-xs text-gray-200 hover:bg-gray-700">{t('sceneEd.cancel')}</button>
        </div>
      )}
      <SceneCodeFields customId={element.customId} customRendering={element.customRendering === true}
        canRender={supportsCustomRendering(element.type)}
        onCustomId={customId => onUpdateElement(element.id, { customId })}
        onCustomRendering={on => onUpdateElement(element.id, { customRendering: on })} />
    </div>
  )
}

/** An element's instance count, with Add and (after a confirmation) Delete all. */
function InstancesHeader({ count, onAdd, onDeleteAll }: { count: number; onAdd: () => void; onDeleteAll: () => void }) {
  const { t } = useI18n()
  const [confirming, setConfirming] = useState(false)
  useEffect(() => { if (count === 0) setConfirming(false) }, [count])
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-gray-400">{t('sceneEd.core.instancesCount', { count })}</p>
        <div className="flex items-center gap-3">
          {count > 0 && !confirming && (
            <button type="button" onClick={() => setConfirming(true)} className="text-xs text-red-400 hover:text-red-300">{t('sceneEd.core.deleteAll')}</button>
          )}
          <button type="button" onClick={onAdd} className="text-xs text-blue-400 hover:text-blue-300">{t('sceneEd.core.addInstance')}</button>
        </div>
      </div>
      {confirming && (
        <div className="flex flex-wrap items-center gap-2 rounded-md border border-red-900/60 bg-red-950/30 px-3 py-2" role="alertdialog" aria-label={t('sceneEd.core.deleteAllAria')}>
          <p className="flex-1 text-xs text-red-200">{deleteAllInstancesPrompt(count)}</p>
          <button type="button" onClick={() => { setConfirming(false); onDeleteAll() }}
            className="rounded bg-red-600 px-3 py-1 text-xs font-medium text-white hover:bg-red-500">{count === 1 ? t('sceneEd.core.deleteOne') : t('sceneEd.core.deleteMany', { count })}</button>
          <button type="button" onClick={() => setConfirming(false)} className="rounded bg-gray-800 px-3 py-1 text-xs text-gray-200 hover:bg-gray-700">{t('sceneEd.cancel')}</button>
        </div>
      )}
    </div>
  )
}

function InstanceEditor({ instance, onUpdate, onDelete, onDuplicate, click, item }: {
  instance: Instance
  onUpdate: (data: Partial<Instance>, opts?: SaveOpts) => void | Promise<void>
  onDelete: () => void
  onDuplicate?: () => void
  /** Items with click actions: the item's own (the copy uses it unless it has one), for the copy's override. */
  click?: { inherited: ClickEvent | null | undefined; api: ReturnType<typeof import('@/lib/api').useApi> }
  /** Kinds scene code can draw: the copy's item, so the copy gets its own custom ID and custom rendering switch (LIV-350). */
  item?: Element
}) {
  const { t } = useI18n()
  const updatePos = (axis: 'x' | 'y' | 'z', v: number) => {
    onUpdate({ position: { ...instance.position, [axis]: v } })
  }
  const updateRot = (axis: 'x' | 'y' | 'z', v: number) => {
    onUpdate({ rotation: { ...instance.rotation, [axis]: v } })
  }
  const updateScale = (axis: 'x' | 'y' | 'z', v: number) => {
    onUpdate({ scale: { ...instance.scale, [axis]: v } })
  }

  return (
    <div className="rounded-lg border border-gray-700 bg-gray-800/50 p-3 space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-xs font-mono text-gray-500">{t('sceneEd.core.instanceId', { id: instance.id.slice(0, 8) })}</span>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1.5 text-xs text-gray-400">
            <input type="checkbox" checked={instance.enabled}
              onChange={e => onUpdate({ enabled: e.target.checked })}
              className="accent-blue-500" />
            {t('sceneEd.core.enabled')}
          </label>
          {onDuplicate && (
            <button type="button" onClick={onDuplicate} className="text-xs text-blue-400 hover:text-blue-300">
              Duplicate
            </button>
          )}
          <button onClick={onDelete} className="text-xs text-red-400 hover:text-red-300">{t('sceneEd.presetDelete')}</button>
        </div>
      </div>

      <div>
        <p className="text-xs text-gray-500 mb-1">{t('sceneEd.core.position')}</p>
        <div className="flex gap-2">
          <NumberInput label="X" value={instance.position.x} onChange={v => updatePos('x', v)} />
          <NumberInput label="Y" value={instance.position.y} onChange={v => updatePos('y', v)} />
          <NumberInput label="Z" value={instance.position.z} onChange={v => updatePos('z', v)} />
        </div>
      </div>

      <div>
        <p className="text-xs text-gray-500 mb-1">{t('sceneEd.core.rotation')}</p>
        <div className="flex gap-2">
          <NumberInput label="X" value={instance.rotation.x} onChange={v => updateRot('x', v)} />
          <NumberInput label="Y" value={instance.rotation.y} onChange={v => updateRot('y', v)} />
          <NumberInput label="Z" value={instance.rotation.z} onChange={v => updateRot('z', v)} />
        </div>
      </div>

      <div>
        <p className="text-xs text-gray-500 mb-1">{t('sceneEd.core.scale')}</p>
        <div className="flex gap-2">
          <NumberInput label="X" value={instance.scale.x} onChange={v => updateScale('x', v)} />
          <NumberInput label="Y" value={instance.scale.y} onChange={v => updateScale('y', v)} />
          <NumberInput label="Z" value={instance.scale.z} onChange={v => updateScale('z', v)} />
        </div>
      </div>

      {click && (
        <ClickActionField value={instance.clickEvent} inherited={click.inherited ?? null} api={click.api} MediaPicker={MediaPicker}
          onSave={(clickEvent) => onUpdate({ clickEvent }, { rethrow: true })} />
      )}

      {item && (
        <SceneCodeFields copy customId={instance.customId} customRendering={instance.customRendering === true}
          canRender={supportsCustomRendering(item.type)} byItem={item.customRendering === true}
          onCustomId={customId => onUpdate({ customId })}
          onCustomRendering={on => onUpdate({ customRendering: on })} />
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Video Element Editor
// ---------------------------------------------------------------------------

function VideoElementEditor({ element, sceneId, screens, onUpdateElement, onUpdateInstance, onDeleteInstance, onAddInstance, onDeleteAllInstances, onDeleteElement, api }: {
  element: Element
  /** The preset's video elements (showings can be copied between them). */
  screens: Element[]
  sceneId: string
  onUpdateElement: (id: string, data: Record<string, any>, opts?: SaveOpts) => void | Promise<void>
  onUpdateInstance: (id: string, data: Partial<Instance>, opts?: SaveOpts) => void | Promise<void>
  onDeleteInstance: (id: string) => void
  onAddInstance: (elementId: string) => void
  onDeleteAllInstances: (elementId: string) => void
  onDeleteElement: (elementId: string) => void
  api: ReturnType<typeof import('@/lib/api').useApi>
}) {
  const { t } = useI18n()
  const props = element.properties || {}
  const playlist: string[] = props.playlist || []
  const trial = useTrial()
  // The playlist stores URLs only: names are looked up, so a rename in Images & Video shows here (not for a trial)
  const names = useMediaNames(api, sceneId, sceneTabLocked('media-names', trial) ? [] : playlist)
  const fileRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [showPicker, setShowPicker] = useState(false)
  const [urlInput, setUrlInput] = useState('')
  const [dragIdx, setDragIdx] = useState<number | null>(null)
  const [uploadError, setUploadError] = useState('')

  const updateProp = (key: string, value: any) => {
    onUpdateElement(element.id, { properties: { ...props, [key]: value } })
  }

  const addToPlaylist = (url: string) => {
    updateProp('playlist', [...playlist, url])
  }

  const removeFromPlaylist = (idx: number) => {
    updateProp('playlist', playlist.filter((_, i) => i !== idx))
  }

  const handleDragStart = (idx: number) => setDragIdx(idx)

  const handleDragOver = (e: React.DragEvent, idx: number) => {
    e.preventDefault()
    if (dragIdx === null || dragIdx === idx) return
    const reordered = [...playlist]
    const [moved] = reordered.splice(dragIdx, 1)
    reordered.splice(idx, 0, moved)
    updateProp('playlist', reordered)
    setDragIdx(idx)
  }

  const handleDragEnd = () => setDragIdx(null)

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files
    if (!files?.length) return
    setUploading(true)
    setUploadError('')
    for (const file of Array.from(files)) {
      try {
        const base64 = await fileToBase64(file)
        const { asset } = await api.uploadMedia(file.name, mediaContentType(file), base64)
        addToPlaylist(asset.publicUrl)
      } catch (err: any) {
        console.error('Upload failed:', err)
        setUploadError(uploadErrorMessage(err))
      }
    }
    setUploading(false)
    if (fileRef.current) fileRef.current.value = ''
  }

  const handleAddUrl = () => {
    if (!urlInput.trim()) return
    addToPlaylist(urlInput.trim())
    setUrlInput('')
  }

  const offTypeVal = props.offType ?? 0
  const localizedOffImgLabel =
    offTypeVal === 1 ? t('sceneEd.core.offImgImage')
    : (offTypeVal === 4 || offTypeVal === 5) ? t('sceneEd.core.offImgFallback')
    : offTypeVal === 6 ? t('sceneEd.core.offImgHolding')
    : null
  const localizedAdHint =
    offTypeVal === 4 ? t('sceneEd.core.adHintAds')
    : offTypeVal === 5 ? t('sceneEd.core.adHintPlaylistAds')
    : null
  const stereoMode = readStereoMode(props.stereoMode)

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-4">
      <ElementHeader element={element} onUpdateElement={onUpdateElement} onDelete={onDeleteElement} />
      <ClickActionField value={element.clickEvent} api={api} MediaPicker={MediaPicker}
        onSave={(clickEvent) => onUpdateElement(element.id, { clickEvent }, { rethrow: true })} />

      <LiveStreamField value={props.liveSrc} onChange={v => updateProp('liveSrc', v)} api={api} sceneId={sceneId} />
      {!sceneTabLocked('streams', trial) && <FallbackStreamsField value={Array.isArray(props.fallbackStreams) ? props.fallbackStreams : []} onChange={ids => updateProp('fallbackStreams', ids)} liveOn={props.enableLiveStream === true} sceneId={sceneId} />}

      <div className="flex flex-wrap items-center gap-4">
        {/* Live streaming on (LIV-163): what the HUDs' Turn live on/off sets; the stream and the fallback list play only while it's on */}
        <label className="flex items-center gap-2 text-sm text-gray-300">
          <input type="checkbox" checked={props.enableLiveStream === true} onChange={e => updateProp('enableLiveStream', e.target.checked)} />
          {t('sceneEd.core.showLiveStreams')}
        </label>
        <div className="flex items-center gap-2 text-sm">
          <span className={`inline-block h-2 w-2 rounded-full ${props.isLive ? 'bg-green-400' : 'bg-gray-600'}`} />
          <span className="text-gray-400">{props.isLive ? t('sceneEd.core.statusLive') : t('sceneEd.core.statusOffline')}</span>
        </div>
      </div>

      <div className="flex flex-wrap items-start gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-xs text-gray-500">{t('sceneEd.core.offType')}</span>
          <select aria-label={t('sceneEd.core.offType')} value={offTypeVal}
            onChange={e => updateProp('offType', parseInt(e.target.value))}
            className="w-48 rounded bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400 border border-gray-800">
            {OFF_TYPES.map(opt => (
              <option key={opt.value} value={opt.value} disabled={offTypeLocked(opt.value, trial)}>
                {t(opt.key)}{offTypeLocked(opt.value, trial) ? t('sceneEd.core.needsAccountParen') : ''}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-xs text-gray-500">{t('sceneEd.core.video3dLabel')}</span>
          <select aria-label={t('sceneEd.core.video3dAria')} value={stereoMode}
            onChange={e => {
              const next = e.target.value as VideoStereoMode
              updateProp('stereoMode', next === 'none' ? null : next)
            }}
            className="w-60 rounded bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400 border border-gray-800">
            {VIDEO_STEREO_MODES.map(mode => (
              <option key={mode} value={mode}>{t(STEREO_LABEL_KEYS[mode])}</option>
            ))}
          </select>
          {stereoMode !== 'none' && (
            <p className="text-xs text-gray-500 max-w-sm">{t(STEREO_HINT_KEYS[stereoMode])}</p>
          )}
        </div>
      </div>

      {localizedOffImgLabel && (
        <ImageSourceField label={localizedOffImgLabel} value={props.offImageSrc} onChange={v => updateProp('offImageSrc', v)} api={api} sceneId={sceneId} />
      )}

      {localizedAdHint && (
        <p className="text-xs text-gray-500">{localizedAdHint}</p>
      )}

      {isAdsMode(offTypeVal) && (sceneTabLocked('ads', trial)
        ? <LockedSection tab="ads" label={t('sceneEd.off.4')} />
        : <AdSpaceContent elementId={element.id} refreshKey={adSpaceRefreshKey(props)} api={api} />)}

      {offTypeVal === 6 && (sceneTabLocked('showings', trial)
        ? <LockedSection tab="showings" label={t('sceneEd.off.6')} />
        : <ScreenShowings api={api} sceneId={sceneId} elementId={element.id} MediaPicker={MediaPicker} screens={screens} />)}

      {/* Playlist (a scheduled screen plays its showings instead) */}
      {offTypeVal !== 6 && <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs text-gray-500">
            {playlist.length === 1
              ? t('sceneEd.core.playlistOne', { count: 1 })
              : t('sceneEd.core.playlistMany', { count: playlist.length })}
          </span>
        </div>

        {playlist.length > 0 && (
          <div className="space-y-1">
            {playlist.map((url, idx) => (
              <div key={idx} draggable onDragStart={() => handleDragStart(idx)}
                onDragOver={e => handleDragOver(e, idx)} onDragEnd={handleDragEnd}
                className={`flex items-center gap-2 rounded-md border bg-gray-800/50 px-3 py-2 text-sm cursor-grab active:cursor-grabbing ${
                  dragIdx === idx ? 'border-blue-500 bg-blue-900/20' : 'border-gray-700'
                }`}>
                <span className="text-gray-500 text-xs w-5 shrink-0">{idx + 1}.</span>
                {(() => {
                  const { label, missing } = mediaLabel(url, names)
                  return <span className={`truncate flex-1 ${missing ? 'text-amber-300 italic' : 'text-gray-300'}`} title={url}>{label}</span>
                })()}
                <button onClick={() => removeFromPlaylist(idx)} className="text-red-400 hover:text-red-300 text-xs shrink-0">{t('sceneEd.rolesRemove')}</button>
              </div>
            ))}
          </div>
        )}

        <div className="flex items-center gap-2">
          {sceneTabLocked('uploads', trial) ? (
            <LockedButton tab="uploads" className="rounded bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600 transition-colors shrink-0">{t('sceneEd.core.upload')}</LockedButton>
          ) : (
            <label className={`rounded bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600 transition-colors cursor-pointer shrink-0 ${uploading ? 'opacity-50 pointer-events-none' : ''}`}>
              {uploading ? t('sceneEd.core.uploading') : t('sceneEd.core.upload')}
              <input ref={fileRef} type="file" accept="video/*" multiple onChange={handleUpload} className="hidden" />
            </label>
          )}
          {sceneTabLocked('media-library', trial) ? (
            <LockedButton tab="media-library" className="rounded bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600 transition-colors shrink-0">{t('sceneEd.core.mediaLibName')}</LockedButton>
          ) : (
            <button onClick={() => setShowPicker(true)}
              className="rounded bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600 transition-colors shrink-0">
              {t('sceneEd.core.mediaLibName')}
            </button>
          )}
        </div>
        {uploadError && <p className="text-xs text-red-400">{uploadError}</p>}

        <div className="flex items-center gap-2">
          <input aria-label={t('sceneEd.core.pasteVideoUrl')} type="text" value={urlInput} onChange={e => setUrlInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') handleAddUrl() }}
            placeholder={t('sceneEd.core.pasteVideoUrl')}
            className="flex-1 rounded bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400 border border-gray-800" />
          <button onClick={handleAddUrl} disabled={!urlInput.trim()}
            className="rounded bg-blue-600 px-3 py-1.5 text-sm text-white hover:bg-blue-500 transition-colors disabled:opacity-50">
            {t('sceneEd.rolesAdd')}
          </button>
        </div>
      </div>}

      {showPicker && (
        <MediaPicker api={api} accept="video/*" onSelect={url => { addToPlaylist(url); setShowPicker(false) }} onClose={() => setShowPicker(false)} />
      )}

      <div className="flex flex-col gap-1">
        <span className="text-xs text-gray-500">{t('sceneEd.core.volume')}</span>
        <div className="flex items-center gap-3">
          <input aria-label={t('sceneEd.core.volume')} type="range" min={0} max={1} step={0.01} value={props.volume ?? 1}
            onChange={e => updateProp('volume', parseFloat(e.target.value))}
            className="flex-1 accent-blue-500" />
          <span className="text-sm text-gray-400 w-10 text-right">{Math.round((props.volume ?? 1) * 100)}%</span>
        </div>
      </div>

      <FrameField properties={props} onSave={(properties) => onUpdateElement(element.id, { properties }, { rethrow: true })} />

      <div className="space-y-2">
        <InstancesHeader count={element.instances.length} onAdd={() => onAddInstance(element.id)} onDeleteAll={() => onDeleteAllInstances(element.id)} />
        {element.instances.map(inst => (
          <InstanceEditor key={inst.id} instance={inst} item={element}
            onUpdate={(data, opts) => onUpdateInstance(inst.id, data, opts)}
            click={{ inherited: element.clickEvent, api }}
            onDelete={() => onDeleteInstance(inst.id)} />
        ))}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Image Element Editor
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Live stream field: pick one of your Virvi streams, or paste any stream URL
// ---------------------------------------------------------------------------

/** A video screen's live source: a Virvi stream shown by name, or a custom URL. */
/** Whether Decentraland's stream is on and when its key expires (LIV-245), refreshed every minute. */
function DclStreamStatus({ api, sceneId }: { api: ReturnType<typeof import('@/lib/api').useApi>; sceneId: string }) {
  const [state, setState] = useState<DclStreamState | null>(null)
  useEffect(() => {
    let live = true
    const load = () => api.getDclStream(sceneId).then(s => { if (live) setState(s) }).catch(() => {})
    void load()
    const timer = setInterval(load, 60_000)
    return () => { live = false; clearInterval(timer) }
  }, [api, sceneId])
  const key = dclKeyLine(state)
  return (
    <div role="status" className="rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-xs text-gray-300">
      <p className="flex items-center gap-2">
        <span aria-hidden="true" className={`inline-block h-2 w-2 shrink-0 rounded-full ${state?.live ? 'bg-green-400' : 'bg-gray-500'}`} />
        {dclStreamLine(state)}
      </p>
      {key && <p className="mt-1 text-gray-400">{key}</p>}
    </div>
  )
}

function LiveStreamField({ value, onChange, api, sceneId }: {
  value: string | undefined
  onChange: (url: string) => void
  api: ReturnType<typeof import('@/lib/api').useApi>
  sceneId: string
}) {
  const { t } = useI18n()
  const [streams, setStreams] = useState<SceneStream[] | null>(null)
  const [urlInput, setUrlInput] = useState('')
  // A trial pastes a URL: Virvi streams are account-only, so they are neither listed nor offered
  const trial = useTrial()
  const streamsLocked = sceneTabLocked('streams', trial)
  useEffect(() => {
    if (streamsLocked) return
    let live = true
    api.getSceneStreams(sceneId).then(r => { if (live) setStreams(r.streams) }).catch(() => { if (live) setStreams([]) })
    return () => { live = false }
  }, [api, sceneId, streamsLocked])
  const chosen = streamForSource(value, streams)

  const handlePaste = () => {
    const url = urlInput.trim()
    if (!url) return
    onChange(url)
    setUrlInput('')
  }

  return (
    <div className="space-y-2">
      <span className="text-xs text-gray-500">{t('sceneEd.core.liveStream')}</span>
      {value && (
        <div className="flex items-center gap-3 rounded-md border border-gray-700 bg-gray-800/50 px-3 py-2">
          {chosen && <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${chosen.live ? 'bg-green-400' : 'bg-gray-500'}`} aria-hidden="true" />}
          <span className="min-w-0 flex-1 truncate text-sm text-gray-300" title={value}>
            {isDclStream(value) ? t('sceneEd.core.dclStreamName') : chosen ? `${chosen.name} · ${chosen.live ? t('sceneEd.core.streamLiveNow') : t('sceneEd.core.streamOffline')}` : value}
          </span>
          <button type="button" onClick={() => onChange('')} className="shrink-0 text-xs text-red-400 hover:text-red-300">{t('sceneEd.raffleClear')}</button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <select value={isDclStream(value) ? DCL_STREAM_CHOICE : chosen?.id ?? ''} aria-label={t('sceneEd.core.chooseStreamAria')}
          onChange={e => {
            if (e.target.value === DCL_STREAM_CHOICE) return onChange(DCL_STREAM_SRC)
            const s = streams?.find(x => x.id === e.target.value); if (s) onChange(s.hlsPlaylistUrl)
          }}
          className="rounded border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400">
          <option value="" disabled>{t('sceneEd.core.chooseStreamPh')}</option>
          <option value={DCL_STREAM_CHOICE}>{t('sceneEd.core.dclStreamName')}</option>
          {(streams ?? []).map(s => <option key={s.id} value={s.id}>{streamOptionLabel(s)}</option>)}
        </select>
        <input type="text" value={urlInput} onChange={e => setUrlInput(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') handlePaste() }} onBlur={handlePaste}
          placeholder={streams?.length ? t('sceneEd.core.orPasteStreamUrl') : t('sceneEd.core.pasteStreamUrl')} aria-label={t('sceneEd.core.pasteStreamUrl')}
          className="min-w-48 flex-1 rounded border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400" />
      </div>
      {isDclStream(value) && <DclStreamStatus api={api} sceneId={sceneId} />}
      {isDclStream(value) && (
        <p className="text-xs text-gray-400">
          {t('sceneEd.core.dclStreamHelpBefore')}<strong>{t('sceneEd.core.dclStreamHelpStrong')}</strong>{t('sceneEd.core.dclStreamHelpAfter')}
          <a href="/docs/dashboard/decentraland-stream/" className="text-blue-400 hover:text-blue-300">{t('sceneEd.core.howItWorks')}</a>
        </p>
      )}
      {streams && streams.length === 0 && (
        <p className="text-xs text-gray-500">{t('sceneEd.core.noStreamsYet')} <Link href="/streaming" className="text-blue-400 hover:text-blue-300">{t('sceneEd.core.createOnStreaming')}</Link>.</p>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Image field: upload, pick from Images & Video, or paste a URL
// ---------------------------------------------------------------------------

/** An image an element shows (texture, ad fallback, video off image), named as it is in Images & Video. */
function ImageSourceField({ label, value, onChange, hint, api, sceneId }: {
  label: string
  value: string | undefined
  onChange: (url: string) => void
  hint?: string
  api: ReturnType<typeof import('@/lib/api').useApi>
  sceneId: string
}) {
  const { t } = useI18n()
  const trial = useTrial()
  const names = useMediaNames(api, sceneId, value && !sceneTabLocked('media-names', trial) ? [value] : [])
  const row = imageSourceRow(value, names)
  const fileRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [showPicker, setShowPicker] = useState(false)
  const [urlInput, setUrlInput] = useState('')
  const [uploadError, setUploadError] = useState('')

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setUploading(true)
    setUploadError('')
    try {
      const base64 = await fileToBase64(file)
      const { asset } = await api.uploadMedia(file.name, mediaContentType(file), base64)
      onChange(asset.publicUrl)
    } catch (err: any) {
      console.error('Upload failed:', err)
      setUploadError(uploadErrorMessage(err))
    }
    setUploading(false)
    if (fileRef.current) fileRef.current.value = ''
  }

  const handlePaste = () => {
    const url = pastedSource(urlInput)
    if (!url) return
    onChange(url)
    setUrlInput('')
  }

  return (
    <div className="space-y-2">
      <span className="text-xs text-gray-500">{label}</span>
      {row && (
        <div className="flex items-center gap-3 rounded-md border border-gray-700 bg-gray-800/50 p-2">
          <img src={value} alt="" className="h-14 w-14 shrink-0 rounded bg-gray-950 object-contain" />
          <span className={`min-w-0 flex-1 truncate text-sm ${row.missing ? 'italic text-amber-300' : 'text-gray-300'}`} title={row.title}>{row.label}</span>
          <button type="button" onClick={() => onChange('')} className="shrink-0 text-xs text-red-400 hover:text-red-300">{t('sceneEd.raffleClear')}</button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {sceneTabLocked('uploads', trial) ? (
          <LockedButton tab="uploads" className="shrink-0 rounded bg-gray-700 px-3 py-1.5 text-sm text-white transition-colors hover:bg-gray-600">{t('sceneEd.core.upload')}</LockedButton>
        ) : (
          <label className={`shrink-0 cursor-pointer rounded bg-gray-700 px-3 py-1.5 text-sm text-white transition-colors hover:bg-gray-600 ${uploading ? 'pointer-events-none opacity-50' : ''}`}>
            {uploading ? t('sceneEd.core.uploading') : t('sceneEd.core.upload')}
            <input ref={fileRef} type="file" accept="image/*" onChange={handleUpload} className="hidden" />
          </label>
        )}
        {sceneTabLocked('media-library', trial) ? (
          <LockedButton tab="media-library" className="shrink-0 rounded bg-gray-700 px-3 py-1.5 text-sm text-white transition-colors hover:bg-gray-600">{t('sceneEd.core.mediaLibName')}</LockedButton>
        ) : (
          <button type="button" onClick={() => setShowPicker(true)}
            className="shrink-0 rounded bg-gray-700 px-3 py-1.5 text-sm text-white transition-colors hover:bg-gray-600">
            {t('sceneEd.core.mediaLibName')}
          </button>
        )}
        <input type="text" value={urlInput} onChange={e => setUrlInput(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') handlePaste() }} onBlur={handlePaste}
          placeholder={t('sceneEd.core.orPasteImgUrl')} aria-label={t('sceneEd.core.pasteImgUrlAria', { label })}
          className="min-w-40 flex-1 rounded border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400" />
      </div>
      {hint && <p className="text-xs text-gray-500">{hint}</p>}
      {uploadError && <p className="text-xs text-red-400">{uploadError}</p>}
      {showPicker && (
        <MediaPicker api={api} accept="image/*" onSelect={url => { onChange(url); setShowPicker(false) }} onClose={() => setShowPicker(false)} />
      )}
    </div>
  )
}

function ImageElementEditor({ element, sceneId, onUpdateElement, onUpdateInstance, onDeleteInstance, onAddInstance, onDuplicateInstance, onDeleteAllInstances, onDeleteElement, onDuplicateElement, api }: {
  element: Element
  onUpdateElement: (id: string, data: Record<string, any>, opts?: SaveOpts) => void | Promise<void>
  onUpdateInstance: (id: string, data: Partial<Instance>, opts?: SaveOpts) => void | Promise<void>
  onDeleteInstance: (id: string) => void
  onAddInstance: (elementId: string) => void
  onDuplicateInstance: (elementId: string, instanceId: string) => void
  onDeleteAllInstances: (elementId: string) => void
  onDeleteElement: (elementId: string) => void
  onDuplicateElement: (elementId: string) => void
  api: ReturnType<typeof import('@/lib/api').useApi>
  sceneId: string
}) {
  const { t } = useI18n()
  const props = element.properties || {}

  const setTexture = (url: string) => {
    onUpdateElement(element.id, { properties: { ...props, textureSrc: url } })
  }

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-4">
      <ElementHeader element={element} onUpdateElement={onUpdateElement} onDelete={onDeleteElement} onDuplicate={onDuplicateElement} />
      <ClickActionField value={element.clickEvent} api={api} MediaPicker={MediaPicker}
        onSave={(clickEvent) => onUpdateElement(element.id, { clickEvent }, { rethrow: true })} />

      <ImageSourceField label={t('sceneEd.core.texture')} value={props.textureSrc} onChange={setTexture} api={api} sceneId={sceneId} />

      <FrameField properties={props} onSave={(properties) => onUpdateElement(element.id, { properties }, { rethrow: true })} />

      <div className="space-y-2">
        <InstancesHeader count={element.instances.length} onAdd={() => onAddInstance(element.id)} onDeleteAll={() => onDeleteAllInstances(element.id)} />
        {element.instances.map(inst => (
          <InstanceEditor key={inst.id} instance={inst} item={element}
            onUpdate={(data, opts) => onUpdateInstance(inst.id, data, opts)}
            click={{ inherited: element.clickEvent, api }}
            onDuplicate={() => onDuplicateInstance(element.id, inst.id)}
            onDelete={() => onDeleteInstance(inst.id)} />
        ))}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Ad Space Element Editor
// ---------------------------------------------------------------------------

function AdSpaceElementEditor({ element, sceneId, onUpdateElement, onUpdateInstance, onDeleteInstance, onAddInstance, onDeleteAllInstances, onDeleteElement, api }: {
  element: Element
  onUpdateElement: (id: string, data: Record<string, any>, opts?: SaveOpts) => void | Promise<void>
  onUpdateInstance: (id: string, data: Partial<Instance>, opts?: SaveOpts) => void | Promise<void>
  onDeleteInstance: (id: string) => void
  onAddInstance: (elementId: string) => void
  onDeleteAllInstances: (elementId: string) => void
  onDeleteElement: (elementId: string) => void
  api: ReturnType<typeof import('@/lib/api').useApi>
  sceneId: string
}) {
  const { t } = useI18n()
  const props = element.properties || {}

  const updateProp = (key: string, value: any) => {
    onUpdateElement(element.id, { properties: { ...props, [key]: value } })
  }

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-4">
      <ElementHeader element={element} onUpdateElement={onUpdateElement} onDelete={onDeleteElement} />

      <div className="flex flex-wrap gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-xs text-gray-500">{t('sceneEd.core.shape')}</span>
          <select aria-label={t('sceneEd.core.shape')} value={props.shape ?? '16:9'}
            onChange={e => updateProp('shape', e.target.value)}
            className="w-48 rounded bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400 border border-gray-800">
            {AD_SHAPES.map(s => (
              <option key={s} value={s}>{AD_SHAPE_KEYS[s] ? t(AD_SHAPE_KEYS[s]) : shapeLabel(s)}</option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <span className="text-xs text-gray-500">{t('sceneEd.core.formats')}</span>
          <select aria-label={t('sceneEd.core.formats')} value={props.formats ?? 'both'}
            onChange={e => updateProp('formats', e.target.value)}
            className="w-48 rounded bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400 border border-gray-800">
            {AD_SPACE_FORMATS.map(f => (
              <option key={f.value} value={f.value}>{t(f.key)}</option>
            ))}
          </select>
        </div>
      </div>
      <p className="text-xs text-gray-500">
        {t('sceneEd.core.adShapeHint')}
      </p>

      <AdSpaceContent elementId={element.id} refreshKey={adSpaceRefreshKey(props)} api={api} />

      <ImageSourceField label={t('sceneEd.core.fallbackImage')} value={props.fallbackImageSrc} onChange={v => updateProp('fallbackImageSrc', v)}
        hint={t('sceneEd.core.fallbackImageHint')} api={api} sceneId={sceneId} />

      <div className="space-y-2">
        <InstancesHeader count={element.instances.length} onAdd={() => onAddInstance(element.id)} onDeleteAll={() => onDeleteAllInstances(element.id)} />
        {element.instances.map(inst => (
          <InstanceEditor key={inst.id} instance={inst}
            onUpdate={data => onUpdateInstance(inst.id, data)}
            onDelete={() => onDeleteInstance(inst.id)} />
        ))}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Model Element Editor
// ---------------------------------------------------------------------------

function ModelElementEditor({ element, onUpdateElement, onRoomSetSaved, onUpdateInstance, onDeleteInstance, onAddInstance, onDuplicateInstance, onDeleteAllInstances, onDeleteElement, onDuplicateElement, api }: {
  element: Element
  onUpdateElement: (id: string, data: Record<string, any>, opts?: SaveOpts) => void | Promise<void>
  /** The room set rewrote this element's model on the server: show the new URL. */
  onRoomSetSaved: (id: string, modelSrc: string) => void
  onUpdateInstance: (id: string, data: Partial<Instance>, opts?: SaveOpts) => void | Promise<void>
  onDeleteInstance: (id: string) => void
  onAddInstance: (elementId: string) => void
  onDuplicateInstance: (elementId: string, instanceId: string) => void
  onDeleteAllInstances: (elementId: string) => void
  onDeleteElement: (elementId: string) => void
  onDuplicateElement: (elementId: string) => void
  api: ReturnType<typeof import('@/lib/api').useApi>
}) {
  const props = element.properties || {}
  const trial = useTrial()

  const setModel = (url: string) => {
    onUpdateElement(element.id, { properties: { ...props, modelSrc: url } })
  }

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-4">
      <ElementHeader element={element} onUpdateElement={onUpdateElement} onDelete={onDeleteElement} onDuplicate={onDuplicateElement} />
      <ClickActionField value={element.clickEvent} api={api} MediaPicker={MediaPicker}
        onSave={(clickEvent) => onUpdateElement(element.id, { clickEvent }, { rethrow: true })} />

      {element.roomSetId && !sceneTabLocked('room-set', trial) && <RoomSetPanel roomSetId={element.roomSetId} onSaved={(url) => onRoomSetSaved(element.id, url)} />}

      <ModelSourceField value={props.modelSrc || ''} onChange={setModel} api={api} />

      <div className="space-y-2">
        <InstancesHeader count={element.instances.length} onAdd={() => onAddInstance(element.id)} onDeleteAll={() => onDeleteAllInstances(element.id)} />
        {element.instances.map(inst => (
          <InstanceEditor key={inst.id} instance={inst} item={element}
            onUpdate={(data, opts) => onUpdateInstance(inst.id, data, opts)}
            click={{ inherited: element.clickEvent, api }}
            onDuplicate={() => onDuplicateInstance(element.id, inst.id)}
            onDelete={() => onDeleteInstance(inst.id)} />
        ))}
      </div>
    </div>
  )
}

/** A model an element shows: its URL, Upload GLB (into 3D Models) or Choose from 3D Models. */
function ModelSourceField({ value, onChange, api, label }: {
  value: string
  onChange: (url: string) => void
  api: ReturnType<typeof import('@/lib/api').useApi>
  label?: string
}) {
  const { t } = useI18n()
  const resolvedLabel = label ?? t('sceneEd.core.modelUrl')
  const trial = useTrial()
  const fileRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [showPicker, setShowPicker] = useState(false)
  const [uploadError, setUploadError] = useState('')
  const setModel = onChange

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setUploading(true)
    setUploadError('')
    try {
      // New models go in 3D Models, private to you (LIV-132)
      const [base64, rendered] = await Promise.all([
        fileToBase64(file),
        renderGlbPreviewFromFile(file),
      ])
      const { asset } = await uploadWithRateLimitRetry(() =>
        api.uploadAsset({
          name: file.name.replace(/\.glb$/i, '') || file.name,
          fileData: base64,
          contentType: 'model/gltf-binary',
          filename: file.name,
          triangleCount: rendered?.triangleCount,
          textureCount: rendered?.textureCount,
          materialCount: rendered?.materialCount,
          dimensions: rendered?.dimensions,
          thumbnailData: rendered?.thumbnailData,
          thumbnailContentType: rendered?.thumbnailContentType,
        }),
      )
      setModel(asset.cdnUrl)
    } catch (err: any) {
      console.error('Upload failed:', err)
      setUploadError(['unsupported_type', 'too_large', 'HTTP 413'].includes(err?.message) ? t('sceneEd.core.onlyGlbErr') : (err?.message || t('sceneEd.core.uploadFailed')))
    }
    setUploading(false)
    if (fileRef.current) fileRef.current.value = ''
  }

  return (
    <>
      <div className="space-y-2">
        <TextInput label={resolvedLabel} value={value} onChange={setModel} />
        <div className="flex items-center gap-2">
          {sceneTabLocked('uploads', trial) ? (
            <LockedButton tab="uploads" className="rounded bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600 transition-colors">{t('sceneEd.core.uploadGlb')}</LockedButton>
          ) : (
            <label className={`rounded bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600 transition-colors cursor-pointer ${uploading ? 'opacity-50 pointer-events-none' : ''}`}>
              {uploading ? t('sceneEd.core.uploading') : t('sceneEd.core.uploadGlb')}
              <input ref={fileRef} type="file" accept=".glb,model/gltf-binary" onChange={handleUpload} className="hidden" />
            </label>
          )}
          {sceneTabLocked('media-library', trial) ? (
            <LockedButton tab="media-library" className="rounded bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600 transition-colors">{t('sceneEd.core.choose3dModels')}</LockedButton>
          ) : (
            <button onClick={() => setShowPicker(true)}
              className="rounded bg-gray-700 px-3 py-1.5 text-sm text-white hover:bg-gray-600 transition-colors">
              {t('sceneEd.core.choose3dModels')}
            </button>
          )}
        </div>
        {uploadError && <p className="text-xs text-red-400">{uploadError}</p>}
        <p className="text-xs text-gray-500">{t('sceneEd.core.uploadGlbHelp')}</p>
        <p className="text-xs text-gray-500">{t('sceneEd.core.glbSyncBefore')}<code className="text-gray-400">npx @virvixr/dcl sync</code>{t('sceneEd.core.glbSyncAfter')}</p>
      </div>

      {showPicker && (
        <MediaPicker api={api} accept=".glb,model/gltf-binary" onSelect={setModel} onClose={() => setShowPicker(false)} />
      )}
    </>
  )
}

// ---------------------------------------------------------------------------
// Giveaway Kiosk Element Editor (claim_point)
// ---------------------------------------------------------------------------

/** A booth colour, picked like a frame's. */
function KioskColorField({ label, value, onChange }: { label: string; value: KioskColor; onChange: (c: KioskColor) => void }) {
  return <ColorSwatches label={label} value={colorToHex(value)} onChange={(hex) => { const c = hexToColor(hex); if (c) onChange(c) }} />
}

function KioskElementEditor({ element, sceneId, onUpdateElement, onUpdateInstance, onDeleteInstance, onAddInstance, onDeleteAllInstances, onDeleteElement, api }: {
  element: Element
  onUpdateElement: (id: string, data: Record<string, any>, opts?: SaveOpts) => void | Promise<void>
  onUpdateInstance: (id: string, data: Partial<Instance>, opts?: SaveOpts) => void | Promise<void>
  onDeleteInstance: (id: string) => void
  onAddInstance: (elementId: string) => void
  onDeleteAllInstances: (elementId: string) => void
  onDeleteElement: (elementId: string) => void
  api: ReturnType<typeof import('@/lib/api').useApi>
  sceneId: string
}) {
  const { t } = useI18n()
  const props = element.properties || {}
  const s = kioskSettings(props)
  const [giveaways, setGiveaways] = useState<GiveawaySummary[] | null>(null)
  const [listError, setListError] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    let live = true
    api.getGiveaways().then((r) => { if (live) setGiveaways(r.giveaways) }, (e) => { if (live) setListError(dropsError(e)) })
    return () => { live = false }
  }, [api])

  const save = async (patch: Record<string, unknown>) => {
    setError('')
    try {
      await onUpdateElement(element.id, { properties: { ...props, ...patch } }, { rethrow: true })
    } catch (e) {
      setError(kioskSaveError(e))
    }
  }

  const select = 'w-56 rounded border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400'
  const note = listError || kioskGiveawayNote(giveaways, s)
  const itemNote = kioskItemNote(s)

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-4">
      <ElementHeader element={element} onUpdateElement={onUpdateElement} onDelete={onDeleteElement} />
      <p className="text-xs text-gray-500">{t('sceneEd.core.kioskHelp')}</p>

      <div className="flex flex-col gap-1">
        <span className="text-xs text-gray-500">{t('sceneEd.core.kioskDrop')}</span>
        <select aria-label={t('sceneEd.core.kioskDrop')} value={s.giveawayId ?? ''} disabled={!giveaways && !listError} className={select}
          onChange={(e) => void save({ giveawayId: e.target.value || null })}>
          {kioskGiveawayOptions(giveaways ?? [], s.giveawayId).map((o) => <option key={o.value} value={o.value} disabled={o.disabled}>{o.label}</option>)}
        </select>
        {note && <p className="text-xs text-gray-500">{note} {giveaways?.length === 0 && <Link href="/rewards?tab=drops" className="text-blue-400 underline hover:text-blue-300">{t('sceneEd.core.kioskGoDrops')}</Link>}</p>}
      </div>

      <div className="flex flex-wrap gap-4">
        <div className="flex flex-col gap-1">
          <span className="text-xs text-gray-500">{t('sceneEd.core.kioskShowAs')}</span>
          <select aria-label={t('sceneEd.core.kioskShowAs')} value={s.claimPointType} className={select}
            onChange={(e) => void save({ claimPointType: Number(e.target.value) })}>
            {KIOSK_DISPLAY_CHOICES.map((c) => <option key={c.value} value={c.value}>{KIOSK_DISP_KEYS[c.value] ? t(KIOSK_DISP_KEYS[c.value]) : c.label}</option>)}
          </select>
          <p className="max-w-xs text-xs text-gray-500">
            {KIOSK_DISP_HINT_KEYS[s.claimPointType] ? t(KIOSK_DISP_HINT_KEYS[s.claimPointType]) : KIOSK_DISPLAY_CHOICES.find((c) => c.value === s.claimPointType)?.hint}
          </p>
        </div>
        {s.claimPointType === ClaimPointType.MANNEQUIN && (
          <div className="flex flex-col gap-1">
            <span className="text-xs text-gray-500">{t('sceneEd.core.kioskMannequin')}</span>
            <select aria-label={t('sceneEd.core.kioskMannequin')} value={s.mannequinType} className={select}
              onChange={(e) => void save({ mannequinType: Number(e.target.value) })}>
              {MANNEQUIN_CHOICES.map((c) => <option key={c.value} value={c.value}>{MANNEQUIN_KEYS[c.value] ? t(MANNEQUIN_KEYS[c.value]) : c.label}</option>)}
            </select>
          </div>
        )}
      </div>
      {s.claimPointType === ClaimPointType.CUSTOM_IMAGE && (
        <ImageSourceField label={t('sceneEd.elType.image')} value={s.imgSrc ?? undefined} onChange={(url) => void save({ imgSrc: url || null })} api={api} sceneId={sceneId} />
      )}
      {s.claimPointType === ClaimPointType.MODEL && (
        <ModelSourceField label={t('sceneEd.elType.model')} value={s.modelSrc ?? ''} onChange={(url) => void save({ modelSrc: url || null })} api={api} />
      )}
      {itemNote && <p className="text-xs text-amber-300">{itemNote}</p>}

      <div className="space-y-3 rounded-md border border-gray-800 bg-gray-950 p-3">
        <label className="flex items-center gap-2 text-sm text-gray-300">
          <input type="checkbox" checked={s.enableKiosk} onChange={(e) => void save({ enableKiosk: e.target.checked })} className="accent-blue-500" />
          {t('sceneEd.core.kioskShowBooth')}
        </label>
        <p className="text-xs text-gray-500">{s.enableKiosk ? t('sceneEd.core.kioskBoothOnHint') : t('sceneEd.core.kioskBoothOffHint')}</p>
        {s.enableKiosk && (
          <>
            {KIOSK_COLOR_FIELDS.map((f) => (
              <KioskColorField key={f.key} label={t(KIOSK_COLOR_KEYS[f.key])} value={s[f.key]} onChange={(c) => void save({ [f.key]: c })} />
            ))}
            <ImageSourceField label={t('sceneEd.core.kioskBoothImg')} value={s.kioskImgSrc ?? undefined} onChange={(url) => void save({ kioskImgSrc: url || null })}
              hint={t('sceneEd.core.kioskBoothImgHint')} api={api} sceneId={sceneId} />
          </>
        )}
      </div>

      <div className="flex flex-wrap items-end gap-4">
        <label className="flex items-center gap-2 text-sm text-gray-300">
          <input type="checkbox" checked={s.enableSpin} onChange={(e) => void save({ enableSpin: e.target.checked })} className="accent-blue-500" />
          {t('sceneEd.core.kioskSpin')}
        </label>
        <div className="w-56"><TextInput label={t('sceneEd.clickHoverText')} value={s.hoverText} onChange={(v) => void save({ hoverText: v.trim() || null })} /></div>
        <NumberInput label={t('sceneEd.core.kioskHeightM')} value={s.itemYOffset} onChange={(v) => void save({ itemYOffset: v })} />
        <NumberInput label={t('sceneEd.core.kioskSize')} value={s.itemScale} onChange={(v) => void save({ itemScale: v })} />
      </div>
      {error && <p role="alert" className="text-xs text-red-400">{error}</p>}

      <div className="space-y-2">
        <InstancesHeader count={element.instances.length} onAdd={() => onAddInstance(element.id)} onDeleteAll={() => onDeleteAllInstances(element.id)} />
        {element.instances.map(inst => (
          <InstanceEditor key={inst.id} instance={inst}
            onUpdate={data => onUpdateInstance(inst.id, data)}
            onDelete={() => onDeleteInstance(inst.id)} />
        ))}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Sound Element Editor
// ---------------------------------------------------------------------------

const AUDIO_ACCEPT = 'audio/*,.mp3,.ogg,.wav,.m4a'

function AudioSourceField({ label, value, onChange, api, sceneId }: {
  label: string
  value: string | undefined
  onChange: (url: string) => void
  api: ReturnType<typeof import('@/lib/api').useApi>
  sceneId: string
}) {
  const { t } = useI18n()
  const trial = useTrial()
  const names = useMediaNames(api, sceneId, value && !sceneTabLocked('media-names', trial) ? [value] : [])
  const row = imageSourceRow(value, names)
  const fileRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [showPicker, setShowPicker] = useState(false)
  const [urlInput, setUrlInput] = useState('')
  const [uploadError, setUploadError] = useState('')

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setUploading(true)
    setUploadError('')
    try {
      const base64 = await fileToBase64(file)
      const { asset } = await api.uploadMedia(file.name, mediaContentType(file), base64)
      onChange(asset.publicUrl)
    } catch (err: any) {
      console.error('Upload failed:', err)
      setUploadError(uploadErrorMessage(err))
    }
    setUploading(false)
    if (fileRef.current) fileRef.current.value = ''
  }

  const handlePaste = () => {
    const url = pastedSource(urlInput)
    if (!url) return
    onChange(url)
    setUrlInput('')
  }

  return (
    <div className="space-y-2">
      <span className="text-xs text-gray-500">{label}</span>
      {row && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-gray-700 bg-gray-800/50 p-2">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded bg-gray-950 text-lg text-accent/80" aria-hidden="true">♪</span>
          <div className="min-w-0 flex-1 space-y-1">
            <p className={`truncate text-sm ${row.missing ? 'italic text-amber-300' : 'text-gray-300'}`} title={row.title}>{row.label}</p>
            {value && <audio controls preload="none" src={value} className="h-8 w-full max-w-sm" />}
          </div>
          <button type="button" onClick={() => onChange('')} className="shrink-0 text-xs text-red-400 hover:text-red-300">{t('sceneEd.raffleClear')}</button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {sceneTabLocked('uploads', trial) ? (
          <LockedButton tab="uploads" className="shrink-0 rounded bg-gray-700 px-3 py-1.5 text-sm text-white transition-colors hover:bg-gray-600">{t('sceneEd.core.upload')}</LockedButton>
        ) : (
          <label className={`shrink-0 cursor-pointer rounded bg-gray-700 px-3 py-1.5 text-sm text-white transition-colors hover:bg-gray-600 ${uploading ? 'pointer-events-none opacity-50' : ''}`}>
            {uploading ? t('sceneEd.core.uploading') : t('sceneEd.core.upload')}
            <input ref={fileRef} type="file" accept={AUDIO_ACCEPT} onChange={handleUpload} className="hidden" />
          </label>
        )}
        {sceneTabLocked('media-library', trial) ? (
          <LockedButton tab="media-library" className="shrink-0 rounded bg-gray-700 px-3 py-1.5 text-sm text-white transition-colors hover:bg-gray-600">{t('sceneEd.core.mediaLibName')}</LockedButton>
        ) : (
          <button type="button" onClick={() => setShowPicker(true)}
            className="shrink-0 rounded bg-gray-700 px-3 py-1.5 text-sm text-white transition-colors hover:bg-gray-600">
            {t('sceneEd.core.mediaLibName')}
          </button>
        )}
        <input type="text" value={urlInput} onChange={e => setUrlInput(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') handlePaste() }} onBlur={handlePaste}
          placeholder="Or paste an audio URL (MP3, OGG, WAV)" aria-label={label}
          className="min-w-40 flex-1 rounded border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400" />
      </div>
      {uploadError && <p className="text-xs text-red-400">{uploadError}</p>}
      {showPicker && (
        <MediaPicker api={api} accept={AUDIO_ACCEPT} onSelect={url => { onChange(url); setShowPicker(false) }} onClose={() => setShowPicker(false)} />
      )}
    </div>
  )
}

function SoundElementEditor({ element, sceneId, api, onUpdateElement, onUpdateInstance, onDeleteInstance, onAddInstance, onDuplicateInstance, onDeleteAllInstances, onDeleteElement, onDuplicateElement }: {
  element: Element
  sceneId: string
  api: ReturnType<typeof import('@/lib/api').useApi>
  onUpdateElement: (id: string, data: Record<string, any>, opts?: SaveOpts) => void | Promise<void>
  onUpdateInstance: (id: string, data: Partial<Instance>, opts?: SaveOpts) => void | Promise<void>
  onDeleteInstance: (id: string) => void
  onAddInstance: (elementId: string) => void
  onDuplicateInstance: (elementId: string, instanceId: string) => void
  onDeleteAllInstances: (elementId: string) => void
  onDeleteElement: (elementId: string) => void
  onDuplicateElement: (elementId: string) => void
}) {
  const { t } = useI18n()
  const props = element.properties || {}

  const updateProps = (patch: Record<string, any>) => {
    onUpdateElement(element.id, { properties: { ...props, ...patch } })
  }

  const isLoop = props.loop ?? props.sourceType === 1

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-4">
      <ElementHeader element={element} onUpdateElement={onUpdateElement} onDelete={onDeleteElement} onDuplicate={onDuplicateElement} />

      <AudioSourceField label={t('sceneEd.core.audioUrl')} value={props.audioSrc || ''} onChange={v => updateProps({ audioSrc: v })} api={api} sceneId={sceneId} />

      <div className="flex flex-col gap-1">
        <span className="text-xs text-gray-500">{t('sceneEd.core.volume')}</span>
        <div className="flex items-center gap-3">
          <input aria-label={t('sceneEd.core.volume')} type="range" min={0} max={1} step={0.01} value={props.volume ?? 1}
            onChange={e => updateProps({ volume: parseFloat(e.target.value) })}
            className="flex-1 accent-blue-500" />
          <span className="text-sm text-gray-400 w-10 text-right">{Math.round((props.volume ?? 1) * 100)}%</span>
        </div>
      </div>

      <label className="flex items-center gap-2 text-sm text-gray-400">
        <input type="checkbox" checked={isLoop}
          onChange={e => updateProps({ loop: e.target.checked, sourceType: e.target.checked ? 1 : 0 })}
          className="accent-blue-500" />
        {t('sceneEd.core.loop')}
      </label>

      <div className="space-y-2">
        <InstancesHeader count={element.instances.length} onAdd={() => onAddInstance(element.id)} onDeleteAll={() => onDeleteAllInstances(element.id)} />
        {element.instances.map(inst => (
          <InstanceEditor key={inst.id} instance={inst} item={element}
            onUpdate={data => onUpdateInstance(inst.id, data)}
            onDuplicate={() => onDuplicateInstance(element.id, inst.id)}
            onDelete={() => onDeleteInstance(inst.id)} />
        ))}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Selector: its options, and the one chosen (LIV-196)
// ---------------------------------------------------------------------------

function SelectorEditor({ id, properties, onChange }: { id: string; properties: Record<string, any>; onChange: (patch: Record<string, any>) => void }) {
  const { t } = useI18n()
  const options = selectorOptions(properties)
  const chosen = selectorChoice(properties)
  const [text, setText] = useState(options.join(', '))
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <label htmlFor={`opts-${id}`} className="text-xs text-gray-500">{t('sceneEd.core.selectorOpts')}</label>
        <input id={`opts-${id}`} value={text} onChange={e => setText(e.target.value)}
          onBlur={() => {
            const next = parseSelectorOptions(text)
            setText(next.join(', '))
            // An option that's gone can't stay chosen
            onChange({ options: next, value: chosen && next.includes(chosen) ? chosen : '' })
          }}
          placeholder={t('sceneEd.core.selectorOptsPh')}
          className="w-96 max-w-full rounded border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400" />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={`chosen-${id}`} className="text-xs text-gray-500">{t('sceneEd.core.selectorChosen')}</label>
        <select id={`chosen-${id}`} value={chosen ?? ''} disabled={!options.length}
          onChange={e => onChange({ options, value: e.target.value })}
          className="w-64 rounded border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400">
          <option value="">{t('sceneEd.core.selectorNothing')}</option>
          {options.map(o => <option key={o} value={o}>{o}</option>)}
        </select>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Widget Value Editor (renders appropriate input based on controlType)
// ---------------------------------------------------------------------------

function WidgetValueEditor({ controlType, value, onChange }: { controlType: number; value: any; onChange: (v: any) => void }) {
  const { t } = useI18n()
  switch (controlType) {
    case 1: // Toggle
      return (
        <label className="flex items-center gap-2 text-sm text-gray-400">
          <input type="checkbox" checked={!!value} onChange={e => onChange(e.target.checked)} className="accent-blue-500" />
          {value ? t('sceneEd.core.widgetOn') : t('sceneEd.core.widgetOff')}
        </label>
      )
    case 2: // Text
      return <TextInput label={t('sceneEd.core.valueLabel')} value={value || ''} onChange={onChange} />
    case 4: // DateTime
      return (
        <div className="flex flex-col gap-1">
          <span className="text-xs text-gray-500">{t('sceneEd.core.dateTime')}</span>
          <input aria-label={t('sceneEd.core.dateTime')} type="datetime-local" value={value || ''}
            onChange={e => onChange(e.target.value)}
            className="w-64 rounded bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400 border border-gray-800" />
        </div>
      )
    case 5: // Trigger
      return (
        // Each press stores its time, so every press is a change scene code can hear (onWidgetClick, LIV-158)
        <button onClick={() => onChange(Date.now())}
          className="rounded bg-blue-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-blue-500 transition-colors">
          {t('sceneEd.core.trigger')}
        </button>
      )
    case 6: // Slider
      return (
        <div className="flex flex-col gap-1">
          <span className="text-xs text-gray-500">{t('sceneEd.core.valueColon', { value: value ?? 50 })}</span>
          <div className="flex items-center gap-3">
            <span className="text-xs text-gray-500">0</span>
            <input aria-label={t('sceneEd.core.valueLabel')} type="range" min={0} max={100} step={1} value={value ?? 50}
              onChange={e => onChange(parseInt(e.target.value))}
              className="flex-1 accent-blue-500" />
            <span className="text-xs text-gray-500">100</span>
          </div>
        </div>
      )
    default: // None
      return <span className="text-xs text-gray-500 italic">{t('sceneEd.core.noControl')}</span>
  }
}

// ---------------------------------------------------------------------------
// Widget Element Editor
// ---------------------------------------------------------------------------

function WidgetElementEditor({ element, onUpdateElement, onDelete }: {
  element: Element
  onUpdateElement: (id: string, data: Record<string, any>, opts?: SaveOpts) => void | Promise<void>
  onDelete: (id: string) => void
}) {
  const { t } = useI18n()
  const props = element.properties || {}

  const updateProp = (key: string, value: any) => {
    onUpdateElement(element.id, { properties: { ...props, [key]: value } })
  }

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">{element.name}</h2>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-gray-400">
            <input type="checkbox" checked={element.enabled}
              onChange={e => onUpdateElement(element.id, { enabled: e.target.checked })}
              className="accent-blue-500" />
            {t('sceneEd.core.enabled')}
          </label>
          <button onClick={() => onDelete(element.id)} className="text-xs text-red-400 hover:text-red-300">{t('sceneEd.presetDelete')}</button>
        </div>
      </div>

      <TextInput label={t('sceneEd.raffleName')} value={element.name} onChange={v => onUpdateElement(element.id, { name: v })} />

      <div className="flex flex-col gap-1">
        <span className="text-xs text-gray-500">{t('sceneEd.core.controlType')}</span>
        <select aria-label={t('sceneEd.core.controlType')} value={props.controlType ?? 0}
          onChange={e => updateProp('controlType', parseInt(e.target.value))}
          className="w-48 rounded bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400 border border-gray-800">
          {CONTROL_TYPES.map(ct => (
            <option key={ct.value} value={ct.value}>{t(ct.key)}</option>
          ))}
        </select>
      </div>

      {(props.controlType ?? 0) === 3
        ? <SelectorEditor id={element.id} properties={props} onChange={patch => onUpdateElement(element.id, { properties: { ...props, ...patch } })} />
        : <WidgetValueEditor controlType={props.controlType ?? 0} value={props.value} onChange={v => updateProp('value', v)} />}

      <NumberInput label={t('sceneEd.core.displayOrder')} value={props.order ?? 0} onChange={v => updateProp('order', v)} />
    </div>
  )
}

// ---------------------------------------------------------------------------
// Moderation Panel
// ---------------------------------------------------------------------------

interface ModerationAction {
  id: string
  type: string
  detail: string
  timestamp: Date
}

function ModerationPanel({ sendMessage }: { sendMessage: (type: string, payload: any) => void }) {
  const { t } = useI18n()
  const [msgText, setMsgText] = useState('')
  const [msgColor, setMsgColor] = useState('#ffffff')
  const [msgFontSize, setMsgFontSize] = useState(16)
  const [msgDelay, setMsgDelay] = useState(5000)
  const [crashTarget, setCrashTarget] = useState('')
  const [actions, setActions] = useState<ModerationAction[]>([])

  const addAction = (type: string, detail: string) => {
    setActions(prev => [{ id: crypto.randomUUID(), type, detail, timestamp: new Date() }, ...prev].slice(0, 50))
  }

  const handleSendMessage = () => {
    if (!msgText.trim()) return
    sendMessage('scene_moderator_message', {
      message: msgText,
      color: msgColor,
      fontSize: msgFontSize,
      delay: msgDelay,
    })
    addAction('Message', msgText)
    setMsgText('')
  }

  const handleCrashUser = () => {
    if (!crashTarget.trim()) return
    sendMessage('scene_moderator_crash', { connectedWallet: crashTarget })
    addAction('Crash', crashTarget)
    setCrashTarget('')
  }

  return (
    <div className="space-y-6">
      {/* Send Message */}
      <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-4">
        <h2 className="font-semibold">{t('sceneEd.core.modSendHeading')}</h2>
        <div className="flex flex-col gap-1">
          <span className="text-xs text-gray-500">{t('sceneEd.core.modMsgText')}</span>
          <textarea aria-label={t('sceneEd.core.modMsgPh')} value={msgText} onChange={e => setMsgText(e.target.value)}
            placeholder={t('sceneEd.core.modMsgPh')}
            className="w-full rounded bg-gray-950 px-3 py-2 text-sm text-white outline-none resize-y min-h-[60px] focus:border-blue-400 border border-gray-800" />
        </div>
        <div className="flex items-end gap-4">
          <div className="flex flex-col gap-1">
            <span className="text-xs text-gray-500">{t('sceneEd.colorLabel')}</span>
            <input aria-label={t('sceneEd.colorLabel')} type="color" value={msgColor} onChange={e => setMsgColor(e.target.value)}
              className="h-8 w-12 rounded bg-gray-800 border border-gray-700 cursor-pointer" />
          </div>
          <NumberInput label={t('sceneEd.core.modFontSize')} value={msgFontSize} onChange={setMsgFontSize} />
          <NumberInput label={t('sceneEd.core.modDelayMs')} value={msgDelay} onChange={setMsgDelay} />
          <button onClick={handleSendMessage}
            className="rounded bg-blue-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-blue-500 transition-colors disabled:opacity-50"
            disabled={!msgText.trim()}>
            {t('sceneEd.omSend')}
          </button>
        </div>
      </div>

      {/* Crash User */}
      <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-4">
        <h2 className="font-semibold">{t('sceneEd.core.modCrashHeading')}</h2>
        <div className="flex items-end gap-4">
          <div className="flex-1">
            <TextInput label={t('sceneEd.core.modWalletId')} value={crashTarget} onChange={setCrashTarget} />
          </div>
          <button onClick={handleCrashUser}
            className="rounded bg-red-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-red-500 transition-colors disabled:opacity-50"
            disabled={!crashTarget.trim()}>
            {t('sceneEd.core.modCrashBtn')}
          </button>
        </div>
      </div>

      {/* Recent Actions */}
      <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-3">
        <h2 className="font-semibold">{t('sceneEd.core.modRecentHeading')}</h2>
        {actions.length === 0 ? (
          <p className="text-gray-500 text-sm">{t('sceneEd.core.modRecentEmpty')}</p>
        ) : (
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {actions.map(action => (
              <div key={action.id} className="flex items-center gap-3 text-sm border-b border-gray-800 pb-2">
                <Badge tone={action.type === 'Message' ? 'info' : 'danger'}>{action.type === 'Message' ? t('sceneEd.core.modActMessage') : t('sceneEd.core.modActCrash')}</Badge>
                <span className="text-gray-400 truncate flex-1">{action.detail}</span>
                <span className="text-xs text-gray-500 whitespace-nowrap">{action.timestamp.toLocaleTimeString()}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Main Scene Editor Page
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Collaborators Section
// ---------------------------------------------------------------------------

interface Collaborator {
  userId: string
  displayName: string
  email: string | null
  role: string
}

function CollaboratorsSection({ sceneId, api, currentUserId }: {
  sceneId: string
  api: ReturnType<typeof import('@/lib/api').useApi>
  currentUserId: string
}) {
  const { t } = useI18n()
  const [collaborators, setCollaborators] = useState<Collaborator[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'editor' | 'viewer'>('editor')
  const [adding, setAdding] = useState(false)

  const isOwner = collaborators.some(c => c.userId === currentUserId && c.role === 'owner')
  const roleLabel = (r: string) =>
    r === 'owner' ? t('sceneEd.core.collabRoleOwner') : r === 'editor' ? t('sceneEd.core.collabRoleEditor') : t('sceneEd.core.collabRoleViewer')

  const loadCollaborators = useCallback(async () => {
    try {
      const data = await api.getSceneCollaborators(sceneId)
      setCollaborators(data.collaborators)
      setError('')
    } catch (err: any) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }, [api, sceneId])

  useEffect(() => {
    loadCollaborators()
  }, [loadCollaborators])

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!email.trim()) return
    setAdding(true)
    setError('')
    setSuccess('')
    try {
      const data = await api.addSceneCollaborator(sceneId, email.trim(), role)
      setCollaborators(prev => [...prev, data.collaborator])
      setEmail('')
      setSuccess(t('sceneEd.core.collabAdded', { who: data.collaborator.displayName || data.collaborator.email || '', role: roleLabel(role) }))
      setTimeout(() => setSuccess(''), 3000)
    } catch (err: any) {
      setError(err.message)
    } finally {
      setAdding(false)
    }
  }

  const handleChangeRole = async (userId: string, newRole: string) => {
    setError('')
    try {
      await api.updateSceneCollaborator(sceneId, userId, newRole)
      setCollaborators(prev =>
        prev.map(c => c.userId === userId ? { ...c, role: newRole } : c)
      )
    } catch (err: any) {
      setError(err.message)
    }
  }

  const handleRemove = async (userId: string) => {
    setError('')
    try {
      await api.removeSceneCollaborator(sceneId, userId)
      setCollaborators(prev => prev.filter(c => c.userId !== userId))
    } catch (err: any) {
      setError(err.message)
    }
  }

  const roleTone = (r: string): Tone => (r === 'owner' ? 'violet' : r === 'editor' ? 'info' : 'neutral')

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-4">
      <h2 className="text-lg font-semibold">{t('sceneEd.core.collabHeading')}</h2>

      {error && (
        <div className="rounded-md bg-red-900/30 border border-red-800 px-3 py-2 text-sm text-red-400">
          {error}
        </div>
      )}
      {success && (
        <div className="rounded-md bg-green-900/30 border border-green-800 px-3 py-2 text-sm text-green-400">
          {success}
        </div>
      )}

      {loading ? (
        <Skeleton rows={2} className="h-12" />
      ) : (
        <div className="space-y-2">
          {collaborators.map(c => (
            <div key={c.userId} className="flex items-center justify-between rounded-md border border-gray-700 bg-gray-800/50 px-3 py-2">
              <div className="flex items-center gap-3 min-w-0">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-white truncate">{c.displayName}</p>
                  {c.email && <p className="text-xs text-gray-500 truncate">{c.email}</p>}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {c.role === 'owner' ? (
                  <Badge tone={roleTone(c.role)}>{roleLabel(c.role)}</Badge>
                ) : isOwner ? (
                  <select aria-label={t('sceneEd.rolesRoleAria')}
                    value={c.role}
                    onChange={e => handleChangeRole(c.userId, e.target.value)}
                    className="rounded bg-gray-700 px-2 py-1 text-xs text-white outline-none focus:border-blue-400 border border-gray-800"
                  >
                    <option value="editor">{t('sceneEd.core.collabRoleEditor')}</option>
                    <option value="viewer">{t('sceneEd.core.collabRoleViewer')}</option>
                  </select>
                ) : (
                  <Badge tone={roleTone(c.role)}>{roleLabel(c.role)}</Badge>
                )}
                {c.role !== 'owner' && (isOwner || c.userId === currentUserId) && (
                  <button
                    onClick={() => handleRemove(c.userId)}
                    className="text-xs text-red-400 hover:text-red-300"
                  >
                    {t('sceneEd.rolesRemove')}
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {isOwner && (
        <form onSubmit={handleAdd} className="flex items-end gap-2 pt-2 border-t border-gray-800">
          <div className="flex-1">
            <label className="text-xs text-gray-500 mb-1 block">{t('sceneEd.core.collabEmail')}</label>
            <input aria-label={t('sceneEd.core.collabEmail')}
              type="email"
              value={email}
              onChange={e => setEmail(e.target.value)}
              placeholder="user@example.com"
              className="w-full rounded bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400 border border-gray-800"
              required
            />
          </div>
          <div>
            <label className="text-xs text-gray-500 mb-1 block">{t('sceneEd.rolesRoleAria')}</label>
            <select aria-label={t('sceneEd.rolesRoleAria')}
              value={role}
              onChange={e => setRole(e.target.value as 'editor' | 'viewer')}
              className="rounded bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400 border border-gray-800"
            >
              <option value="editor">{t('sceneEd.core.collabRoleEditor')}</option>
              <option value="viewer">{t('sceneEd.core.collabRoleViewer')}</option>
            </select>
          </div>
          <button
            type="submit"
            disabled={adding || !email.trim()}
            className="rounded bg-blue-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-blue-500 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {adding ? t('sceneEd.core.collabAdding') : t('sceneEd.rolesAdd')}
          </button>
        </form>
      )}
    </div>
  )
}

export default function SceneEditorPage() {
  const { t } = useI18n()
  const params = useParams()
  const searchParams = useSearchParams()
  const sceneId = (searchParams.get('id') || params.sceneId) as string
  const { token, user } = useAuth()
  const trial = !!user?.trial
  const api = useApi()
  // A trial token is no Colyseus session: a trial edits through the API only (no live updates, no moderation)
  const live = !sceneTabLocked('realtime', trial)
  const { room, connected, sendMessage } = useSceneRoom(sceneId, live ? token : null)

  const [scene, setScene] = useState<Scene | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [activeTab, setActiveTab] = useState<TabKey>(() => {
    const requested = sceneTabFromParam(searchParams.get('tab'), TABS.map((t) => t.key), 'video')
    return sceneTabLocked(requested, trial) ? 'video' : requested
  })
  // The Code tab (LIV-256) shows only where the code API answers (site admins while it's tried out)
  const [codeOpen, setCodeOpen] = useState(false)
  useEffect(() => {
    if (sceneTabLocked('code', trial)) return
    let live = true
    api.getSceneCode(sceneId).then(() => { if (live) setCodeOpen(true) }).catch(() => {})
    return () => { live = false }
  }, [api, sceneId, trial])
  const [copied, setCopied] = useState(false)
  const { connected: linked, reload: reloadConnected } = useConnected(sceneId, !sceneTabLocked('destinations', trial) && !sceneTabLocked('hyperfy', trial) && !sceneTabLocked('ar', trial))
  /** The name before this visit's last rename, while "Use the new name everywhere?" can still compare against it. */
  const [renamedFrom, setRenamedFrom] = useState<string | null>(null)
  const [namePanel, setNamePanel] = useState(false)
  const [showModelLibraryPicker, setShowModelLibraryPicker] = useState(false)

  // -----------------------------------------------------------------------
  // Load scene
  // -----------------------------------------------------------------------

  const apiRef = useRef(api)
  apiRef.current = api
  const loadedSceneKeyRef = useRef<string | null>(null)
  const hasToken = !!token
  const userId = user?.id ?? ''

  useEffect(() => {
    if (!hasToken || !sceneId || sceneId === '_') return
    const key = `${sceneId}:${userId}`
    if (loadedSceneKeyRef.current === key) return
    loadedSceneKeyRef.current = key
    apiRef.current.getScene(sceneId)
      .then(data => { setScene(data.scene); setLoading(false) })
      .catch(err => { loadedSceneKeyRef.current = null; setError(err.message); setLoading(false) })
  }, [hasToken, sceneId, userId])

  /** Load the scene again, e.g. after a preset was copied (its elements aren't in the change message). */
  const reloadScene = useCallback(() => {
    apiRef.current.getScene(sceneId).then(data => setScene(data.scene)).catch(() => {})
  }, [sceneId])

  // The assistant changed something (LIV-155): reload when it was this scene, or it couldn't say which
  useEffect(() => {
    const onChanged = (e: Event) => {
      const id = (e as CustomEvent<{ sceneId?: string | null }>).detail?.sceneId
      if (!id || id === sceneId) reloadScene()
    }
    window.addEventListener('virvi:assistant-changed', onChanged)
    return () => window.removeEventListener('virvi:assistant-changed', onChanged)
  }, [sceneId, reloadScene])

  const sceneRef = useRef<Scene | null>(null)
  sceneRef.current = scene

  /** The preset being edited: chosen in the preset bar, else the live one (null = follow the live preset). */
  const [editingPresetId, setEditingPresetId] = useState<string | null>(null)

  // -----------------------------------------------------------------------
  // Listen for Colyseus broadcasts
  // -----------------------------------------------------------------------

  useEffect(() => {
    if (!room) return

    const handler = (message: any) => {
      // Update local state based on incoming broadcast
      setScene(prev => {
        if (!prev) return prev
        return applyRemoteUpdate(prev, message)
      })
    }

    room.onMessage('scene_preset_update', handler)
    // Someone (here, another dashboard, the HUD or a booking) made another preset live
    room.onMessage('scene_change_preset', (msg: any) => {
      const id = msg?.scenePreset?.sk
      if (!id) return
      if (sceneRef.current && !sceneRef.current.presets.some(p => p.id === id)) reloadScene()
      setScene(prev => prev && { ...prev, activePresetId: id })
    })
    // Presets created, renamed or deleted elsewhere
    room.onMessage('scene_presets_changed', (change: PresetsChange) => {
      // A new preset may be a copy with content the message doesn't carry: load it
      if (change.action === 'upsert' && sceneRef.current && !sceneRef.current.presets.some(p => p.id === change.preset.id)) reloadScene()
      setScene(prev => prev && applyPresetsChange(prev, change))
    })

    return () => {
      // Colyseus SDK does not have a removeListener for onMessage in all versions,
      // but the room cleanup on unmount handles this via the parent useEffect.
    }
  }, [room])

  // -----------------------------------------------------------------------
  // Apply remote update to local scene state
  // -----------------------------------------------------------------------

  const applyRemoteUpdate = useCallback((scene: Scene, message: any): Scene => {
    const { action, element: elType, elementData, instanceData } = message

    return {
      ...scene,
      presets: scene.presets.map(preset => ({
        ...preset,
        elements: preset.elements.map(el => {
          // Match element update
          if (action === 'update' && elementData && el.id === elementData.id) {
            return {
              ...el,
              ...elementData,
              properties: { ...el.properties, ...(elementData.properties || {}) },
              instances: el.instances, // keep instances unless explicitly included
            }
          }

          // Match instance update
          if (instanceData && el.instances.some(i => i.id === instanceData.id)) {
            return {
              ...el,
              instances: el.instances.map(inst =>
                inst.id === instanceData.id ? { ...inst, ...instanceData } : inst
              ),
            }
          }

          return el
        }),
      })),
    }
  }, [])

  // -----------------------------------------------------------------------
  // Get active preset elements
  // -----------------------------------------------------------------------

  // Edits go to the preset chosen in the preset bar, else the live one; never just "the first preset"
  const activePreset = editingPreset(scene, editingPresetId)
  const elements = activePreset?.elements || []
  const filteredElements = PANEL_TABS.has(activeTab) ? [] : elements.filter(el => el.type === activeTab)

  // -----------------------------------------------------------------------
  // Update handlers
  // -----------------------------------------------------------------------

  const handleUpdateElement = useCallback(async (elementId: string, data: Record<string, any>, opts?: SaveOpts) => {
    try {
      // The server broadcasts the full element upsert to the scene room after this write.
      await api.updateElement(elementId, data)

      // Update local state
      setScene(prev => {
        if (!prev) return prev
        return {
          ...prev,
          presets: prev.presets.map(preset => ({
            ...preset,
            elements: preset.elements.map(el => {
              if (el.id !== elementId) return el
              return {
                ...el,
                ...data,
                properties: data.properties ? { ...el.properties, ...data.properties } : el.properties,
              }
            }),
          })),
        }
      })
    } catch (err: any) {
      console.error('Failed to update element:', err)
      if (opts?.rethrow) throw err
    }
  }, [api])

  // The server already wrote the element (and told the scene room): local state only.
  const handleRoomSetSaved = useCallback((elementId: string, modelSrc: string) => {
    setScene(prev => prev && {
      ...prev,
      presets: prev.presets.map(preset => ({
        ...preset,
        elements: preset.elements.map(el => (el.id === elementId ? { ...el, properties: { ...el.properties, modelSrc } } : el)),
      })),
    })
  }, [])

  const handleUpdateInstance = useCallback(async (instanceId: string, data: Partial<Instance>, opts?: SaveOpts) => {
    try {
      await api.updateInstance(instanceId, data)

      // Update local state
      setScene(prev => {
        if (!prev) return prev
        return {
          ...prev,
          presets: prev.presets.map(preset => ({
            ...preset,
            elements: preset.elements.map(el => ({
              ...el,
              instances: el.instances.map(inst =>
                inst.id === instanceId ? { ...inst, ...data } : inst
              ),
            })),
          })),
        }
      })
    } catch (err: any) {
      console.error('Failed to update instance:', err)
      if (opts?.rethrow) throw err
    }
  }, [api])

  const handleDeleteInstance = useCallback(async (instanceId: string) => {
    try {
      await api.deleteInstance(instanceId)

      // Remove from local state
      setScene(prev => {
        if (!prev) return prev
        return {
          ...prev,
          presets: prev.presets.map(preset => ({
            ...preset,
            elements: preset.elements.map(el => ({
              ...el,
              instances: el.instances.filter(inst => inst.id !== instanceId),
            })),
          })),
        }
      })
    } catch (err: any) {
      console.error('Failed to delete instance:', err)
    }
  }, [api])

  const handleDeleteAllInstances = useCallback(async (elementId: string) => {
    try {
      await api.deleteElementInstances(elementId)
      setScene(prev => withoutInstancesOf(prev, elementId))
    } catch (err: any) {
      console.error('Failed to delete instances:', err)
    }
  }, [api])

  const handleAddInstance = useCallback(async (elementId: string) => {
    try {
      const { instance } = await api.createInstance(elementId, {
        position: { x: 8, y: 1, z: 8 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
        enabled: true,
      })

      // Add to local state
      setScene(prev => {
        if (!prev) return prev
        return {
          ...prev,
          presets: prev.presets.map(preset => ({
            ...preset,
            elements: preset.elements.map(el => {
              if (el.id !== elementId) return el
              return { ...el, instances: [...el.instances, instance] }
            }),
          })),
        }
      })
    } catch (err: any) {
      console.error('Failed to create instance:', err)
    }
  }, [api])

  const handleDuplicateInstance = useCallback(async (elementId: string, instanceId: string) => {
    try {
      const { instance } = await api.duplicateInstance(instanceId)
      setScene(prev => {
        if (!prev) return prev
        return {
          ...prev,
          presets: prev.presets.map(preset => ({
            ...preset,
            elements: preset.elements.map(el => {
              if (el.id !== elementId) return el
              return { ...el, instances: [...el.instances, instance] }
            }),
          })),
        }
      })
    } catch (err: any) {
      console.error('Failed to duplicate instance:', err)
    }
  }, [api])

  const handleDuplicateElement = useCallback(async (elementId: string) => {
    if (!activePreset) return
    try {
      const { element } = await api.duplicateElement(elementId, { mode: 'element' })
      if (!element) return
      setScene(prev => {
        if (!prev) return prev
        return {
          ...prev,
          presets: prev.presets.map(preset => {
            if (preset.id !== activePreset.id) return preset
            return { ...preset, elements: [...preset.elements, { ...element, instances: element.instances || [] }] }
          }),
        }
      })
    } catch (err: any) {
      console.error('Failed to duplicate element:', err)
    }
  }, [api, activePreset])

  // -----------------------------------------------------------------------
  // Widget: Add / Delete
  // -----------------------------------------------------------------------

  const handleAddElement = useCallback(async (type: ElementType) => {
    if (!activePreset) return
    const count = elements.filter(e => e.type === type).length + 1
    const defaults: Record<ElementType, Record<string, any>> = {
      video: { liveSrc: '', offType: 0, volume: 1, isLive: false },
      image: { textureSrc: '' },
      model: { modelSrc: '' },
      sound: { audioSrc: '', volume: 1, loop: false, sourceType: 0 },
      widget: { controlType: 1, value: false, order: 0 },
      ad_space: { shape: '16:9', formats: 'both' },
      claim_point: NEW_KIOSK_PROPERTIES,
    }
    try {
      const { element } = await api.createElement(activePreset.id, {
        type,
        name: `${ELEMENT_TYPE_LABELS[type]} ${count}`,
        enabled: true,
        properties: defaults[type],
      })
      const { instance } = await api.createInstance(element.id, {
        position: { x: 8, y: 1, z: 8 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: { x: 1, y: 1, z: 1 },
        enabled: true,
      })
      setScene(prev => {
        if (!prev) return prev
        return {
          ...prev,
          presets: prev.presets.map(preset => {
            if (preset.id !== activePreset.id) return preset
            return { ...preset, elements: [...preset.elements, { ...element, instances: [instance] }] }
          }),
        }
      })
    } catch (err: any) {
      console.error(`Failed to add ${type}:`, err)
    }
  }, [api, activePreset, elements])

  const handleAddModelsFromLibrary = useCallback(async (models: Array<{ name: string; modelSrc: string }>) => {
    if (!activePreset || models.length === 0) return
    const payload = models.map((m) => ({
      type: 'model',
      name: m.name || 'Model',
      enabled: true,
      properties: { modelSrc: m.modelSrc },
      instances: [
        {
          position: { x: 8, y: 1, z: 8 },
          rotation: { x: 0, y: 0, z: 0 },
          scale: { x: 1, y: 1, z: 1 },
          enabled: true,
        },
      ],
    }))

    const added: Element[] = []
    for (let i = 0; i < payload.length; i += 200) {
      const chunk = payload.slice(i, i + 200)
      const { elements: created } = await uploadWithRateLimitRetry(() =>
        api.createElementsBatch(activePreset.id, chunk),
      )
      added.push(...created)
    }

    setScene((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        presets: prev.presets.map((preset) => {
          if (preset.id !== activePreset.id) return preset
          return { ...preset, elements: [...preset.elements, ...added] }
        }),
      }
    })
  }, [api, activePreset])

  const handleAddWidget = useCallback(async () => {
    if (!activePreset) return
    try {
      const { element } = await api.createElement(activePreset.id, {
        type: 'widget',
        name: `Widget ${elements.filter(e => e.type === 'widget').length + 1}`,
        enabled: true,
        properties: { controlType: 1, value: false, order: 0 },
      })
      // Add to local state (widgets have no instances)
      setScene(prev => {
        if (!prev) return prev
        return {
          ...prev,
          presets: prev.presets.map(preset => {
            if (preset.id !== activePreset.id) return preset
            return { ...preset, elements: [...preset.elements, { ...element, instances: [] }] }
          }),
        }
      })
    } catch (err: any) {
      console.error('Failed to add widget:', err)
    }
  }, [api, activePreset, elements])

  const handleDeleteElement = useCallback(async (elementId: string) => {
    try {
      await api.deleteElement(elementId)
      setScene(prev => withoutElement(prev, elementId))
    } catch (err: any) {
      console.error('Failed to delete element:', err)
    }
  }, [api])

  // -----------------------------------------------------------------------
  // Copy scene ID
  // -----------------------------------------------------------------------

  const renameScene = async (name: string) => {
    const old = scene?.name ?? ''
    const { scene: updated } = await api.updateScene(sceneId, { name })
    setScene((prev) => (prev ? { ...prev, name: updated.name } : prev))
    if (updated.name === old) return
    setRenamedFrom(old)
    await reloadConnected()
    setNamePanel(true)
  }

  const copySceneId = () => {
    navigator.clipboard.writeText(sceneId)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  // -----------------------------------------------------------------------
  // Render
  // -----------------------------------------------------------------------

  if (loading) return <Skeleton />
  if (error) return <p className="text-red-400">{t('sceneEd.core.errorPrefix', { error })}</p>
  if (!scene) return <p className="text-gray-400">{t('sceneEd.core.notFound')}</p>

  return (
    <div className="space-y-6">
      <PageHeader
        crumbs={[t('nav.section.workspace'), { label: t('nav.spaces'), href: '/scenes' }, scene.name]}
        title={
          <span className="flex items-center gap-3">
            {scene.thumbnailUrl && (
              <img src={scene.thumbnailUrl} alt="" className="aspect-video h-12 shrink-0 rounded border border-gray-700 object-cover" />
            )}
            <EditableSceneTitle name={scene.name} onSave={renameScene} />
          </span>
        }
        subtitle={
          <>
            {!namePanel && hasConnected(linked) && (
              <button type="button" onClick={() => setNamePanel(true)} className="mb-1 text-xs text-blue-400 hover:text-blue-300">
                {connectedNamesDiffer(linked, scene.name) ? t('sceneEd.core.namesDiffer') : t('sceneEd.core.useNameEverywhere')}
              </button>
            )}
            <div className="flex items-center gap-2">
              <code className="text-sm text-gray-500 font-mono">{sceneId}</code>
              <button onClick={copySceneId} className="text-xs text-blue-400 hover:text-blue-300">
                {copied ? t('sceneEd.core.copiedBang') : t('sceneEd.core.copyId')}
              </button>
            </div>
          </>
        }
        actions={
          <div className="flex items-center gap-2">
            {!trial && (
              <Link
                href={`/sync?scene=${sceneId}`}
                className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
              >
                {t('sceneEd.core.deploySync')}
              </Link>
            )}
            {live && (
              <Badge tone={connected ? 'success' : 'neutral'}>
                <span className={`inline-block h-1.5 w-1.5 rounded-full ${connected ? 'bg-green-400' : 'bg-gray-600'}`} />
                {connected ? t('sceneEd.healthConnected') : t('sceneEd.core.disconnected')}
              </Badge>
            )}
          </div>
        }
      />

      {scene.editAreas && (
        <div className="rounded-lg border border-blue-500/40 bg-blue-500/10 px-4 py-3 text-sm text-blue-100" role="status">
          {tenantNote(scene.editAreas)}
        </div>
      )}

      {hudBehindNote(scene.dclHud) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100" role="status">
          <div className="space-y-1">
            <p>{hudBehindNote(scene.dclHud)}</p>
            <p className="text-amber-100/90">
              {hudMissingNote(scene.dclHud) && <>{hudMissingNote(scene.dclHud)}{' '}</>}
              <a href={DCL_CHANGELOG_URL} target="_blank" rel="noreferrer" className="text-amber-50 underline underline-offset-2 hover:text-white">{t('sceneEd.core.seeChanged')}</a>
            </p>
          </div>
          {hudRedeployHere(scene.dclHud) && <Link href={`/sync?scene=${sceneId}`} className="shrink-0 rounded-md bg-amber-500/20 px-3 py-1.5 font-medium text-amber-50 hover:bg-amber-500/30">{t('sceneEd.core.redeploy')}</Link>}
        </div>
      )}

      {!trial && <FinishSetupCard sceneId={sceneId} />}

      {namePanel && linked && hasConnected(linked) && (
        <UseNameEverywhere key={`${scene.name}:${renamedFrom ?? ''}`} sceneName={scene.name} oldName={renamedFrom} connected={linked}
          hasRoomSet={sceneHasRoomSet(scene.presets.flatMap((p) => p.elements))}
          onDone={reloadConnected} onClose={() => setNamePanel(false)} />
      )}

      <PresetBar api={api} sceneId={sceneId}
        presets={scene.presets.map(p => ({ id: p.id, name: p.name }))}
        activePresetId={scene.activePresetId ?? null}
        editingId={activePreset?.id}
        onSelect={setEditingPresetId}
        onCreated={(id) => { setEditingPresetId(id); reloadScene() }}
        onRenamed={(id, name) => setScene(prev => prev && applyPresetsChange(prev, { action: 'upsert', preset: { id, name } }))}
        onDeleted={(id) => { setEditingPresetId(null); setScene(prev => prev && applyPresetsChange(prev, { action: 'delete', presetId: id })) }}
        onMadeLive={(id) => setScene(prev => prev && { ...prev, activePresetId: id })}
        schedules={!sceneTabLocked('schedules', trial)} />

      {sceneTabLocked('schedules', trial)
        ? <LockedSection tab="schedules" label={t('sceneEd.core.lockedSchedLabel')} detail={t('sceneEd.core.lockedSchedDetail')} />
        : <PresetSchedules api={api} sceneId={sceneId} presets={scene.presets.map(p => ({ id: p.id, name: p.name }))} />}

      {/* Grouped 5-section Space Editor tabs (IA-7 / LIV-266) */}
      <SceneTabBar
        activeTab={activeTab}
        onSelect={setActiveTab}
        counts={Object.fromEntries(
          TABS.filter((tab) => !PANEL_TABS.has(tab.key)).map((tab) => [tab.key, elements.filter((el) => el.type === tab.key).length]),
        )}
        codeOpen={codeOpen}
        venueOpen={!trial && !!scene.canManageVenue}
        trial={trial}
        onLocked={askSceneSignUp}
      />

      {/* Moderation tab */}
      {activeTab === 'moderation' && (
        <ModerationPanel sendMessage={sendMessage} />
      )}

      {/* Interactive Packs tab (LIV-304) */}
      {activeTab === 'packs' && !trial && (
        <ScenePacksTab sceneId={sceneId} presetId={activePreset?.id ?? null} onChanged={reloadScene} />
      )}

      {/* Open Mic tab (LIV-288) */}
      {activeTab === 'open_mic' && !trial && (
        <SceneOpenMicTab sceneId={sceneId} sceneName={scene.name} />
      )}

      {/* Roles tab */}
      {activeTab === 'roles' && <SceneRoles sceneId={sceneId} />}

      {/* Raffles tab, with the scene's BEATs below (LIV-11; hidden while BEATs are off) */}
      {activeTab === 'raffles' && (
        <div className="space-y-6">
          <Raffles sceneId={sceneId} sceneName={scene.name} />
          <SceneBeats sceneId={sceneId} />
        </div>
      )}

      {/* 3D Library & Storage tab */}
      {activeTab === 'library' && (
        <SceneAssetLibrary
          sceneId={sceneId}
          presets={scene.presets}
          activePresetId={activePreset?.id ?? scene.activePresetId}
          canEdit={!trial}
          onPlaceModel={async (model) => {
            await handleAddModelsFromLibrary([model])
          }}
        />
      )}

      {/* AR spaces tab */}
      {activeTab === 'ar' && <ArSpaces sceneId={sceneId} />}

      {/* Performance tab: the scene against Decentraland's limits (LIV-41) */}
      {activeTab === 'performance' && <SceneHealth sceneId={sceneId} />}

      {/* Activity tab: who changed what (LIV-32) */}
      {activeTab === 'activity' && <SceneActivity sceneId={sceneId} />}

      {/* Code tab: the scene's own code (LIV-256), while it's open to this account */}
      {activeTab === 'code' && codeOpen && <SceneCode sceneId={sceneId} />}

      {/* Venue tab (LIV-291): owners and admins only */}
      {activeTab === 'venue' && !trial && scene.canManageVenue && (
        <SceneVenueTab sceneId={sceneId} sceneName={scene.name} />
      )}

      {/* Settings tab: the scene's thumbnail (LIV-88), plot size, Privacy button placement & state */}
      {activeTab === 'settings' && (
        <>
          <SceneThumbnail sceneId={sceneId} url={scene.thumbnailUrl ?? null} source={scene.thumbnailSource ?? null} api={api}
            onChange={(url, source) => setScene(prev => prev && { ...prev, thumbnailUrl: url, thumbnailSource: source })} />
          {!trial && !scene.editAreas?.length && (
            <ScenePlotSizePanel sceneId={sceneId} onLayoutShifted={reloadScene} />
          )}
          <ScenePrivacyButtonPanel
            sceneId={sceneId}
            sceneOverride={scene.privacyButton}
            accountDefault={scene.accountPrivacyButtonDefault}
            updateScene={(id, data) => api.updateScene(id, data)}
            onSaved={(nextOverride) => setScene(prev => prev && { ...prev, privacyButton: nextOverride })}
          />
          <SceneStatePanel sceneId={sceneId} />
          {scene.canDelete && <DeleteSceneSection sceneId={sceneId} />}
        </>
      )}

      {/* Widget tab */}
      {activeTab === 'widget' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-sm text-gray-400">{t('sceneEd.core.widgetsCount', { count: filteredElements.length })}</p>
            <button onClick={handleAddWidget} className="rounded bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-500 transition-colors">
              {t('sceneEd.core.addWidget')}
            </button>
          </div>
          {filteredElements.length === 0 ? (
            <p className="text-gray-500 text-sm py-8 text-center">{t('sceneEd.core.noWidgets')}</p>
          ) : (
            filteredElements
              .sort((a, b) => (a.properties?.order ?? 0) - (b.properties?.order ?? 0))
              .map(el => (
                <WidgetElementEditor key={el.id} element={el}
                  onUpdateElement={handleUpdateElement}
                  onDelete={handleDeleteElement} />
              ))
          )}
          {activePreset && <SceneRules presetId={activePreset.id} elements={elements} presets={scene.presets.map(p => ({ id: p.id, name: p.name }))} />}
        </div>
      )}

      {/* Element list (video/image/model/sound) */}
      {!PANEL_TABS.has(activeTab) && activeTab !== 'widget' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <p className="text-sm text-gray-400">
              {t('sceneEd.core.elHeaderCount', { plural: t(ELEMENT_PLURAL_KEYS[activeTab as ElementType]), count: filteredElements.length })}
            </p>
            <div className="flex items-center gap-2">
              {activeTab === 'model' && !sceneTabLocked('library', trial) && (
                <button
                  type="button"
                  onClick={() => setActiveTab('library')}
                  className="rounded border border-gray-700 bg-gray-900 px-3 py-1.5 text-sm font-medium text-gray-200 transition-colors hover:bg-gray-800"
                >
                  {t('sceneLib.viewSceneLibraryBtn')}
                </button>
              )}
              {activeTab === 'model' && !sceneTabLocked('media-library', trial) && (
                <button
                  type="button"
                  onClick={() => setShowModelLibraryPicker(true)}
                  className="rounded border border-gray-700 bg-gray-800 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-gray-700"
                >
                  + Add from Library
                </button>
              )}
              <button onClick={() => handleAddElement(activeTab as ElementType)}
                className="rounded bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-500 transition-colors">
                {t('sceneEd.core.addElType', { type: t(ELEMENT_TYPE_KEYS[activeTab as ElementType]) })}
              </button>
            </div>
          </div>
          {showModelLibraryPicker && (
            <LibraryModelPicker
              api={api}
              onAddModels={handleAddModelsFromLibrary}
              onClose={() => setShowModelLibraryPicker(false)}
            />
          )}
          {filteredElements.length === 0 ? (
            <p className="text-gray-500 text-sm py-8 text-center">
              {t('sceneEd.core.noElType', { type: t(ELEMENT_TYPE_KEYS[activeTab as ElementType]).toLowerCase() })}
            </p>
          ) : (
            filteredElements.map(el => {
              const editorProps = {
                element: el,
                onUpdateElement: handleUpdateElement,
                onUpdateInstance: handleUpdateInstance,
                onDeleteInstance: handleDeleteInstance,
                onAddInstance: handleAddInstance,
                onDeleteAllInstances: handleDeleteAllInstances,
                onDeleteElement: handleDeleteElement,
              }

              switch (el.type) {
                case 'video': return <VideoElementEditor key={el.id} {...editorProps} sceneId={sceneId} screens={filteredElements} api={api} />
                case 'image': return <ImageElementEditor key={el.id} {...editorProps} onDuplicateInstance={handleDuplicateInstance} onDuplicateElement={handleDuplicateElement} sceneId={sceneId} api={api} />
                case 'model': return <ModelElementEditor key={el.id} {...editorProps} onDuplicateInstance={handleDuplicateInstance} onDuplicateElement={handleDuplicateElement} onRoomSetSaved={handleRoomSetSaved} api={api} />
                case 'sound': return <SoundElementEditor key={el.id} {...editorProps} onDuplicateInstance={handleDuplicateInstance} onDuplicateElement={handleDuplicateElement} sceneId={sceneId} api={api} />
                case 'ad_space': return <AdSpaceElementEditor key={el.id} {...editorProps} sceneId={sceneId} api={api} />
                case 'claim_point': return <KioskElementEditor key={el.id} {...editorProps} sceneId={sceneId} api={api} />
                default: return null
              }
            })
          )}
        </div>
      )}

      {/* Collaborators */}
      {sceneTabLocked('collaborators', trial)
        ? <LockedSection tab="collaborators" label={t('sceneEd.core.collabHeading')} detail={t('sceneEd.core.lockedCollabDetail')} />
        : <CollaboratorsSection sceneId={sceneId} api={api} currentUserId={user?.id || ''} />}
    </div>
  )
}
