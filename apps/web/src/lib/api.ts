'use client'
import type { EmailStatus } from './email-verification'
import type { SceneActivityEntry } from './scene-activity'
import type { StatusPage } from './status'
import type { SceneHealth } from './scene-health'
import type { Collection } from './collection'
import { createContext, useCallback, useContext, useMemo } from 'react'
import { useAuth } from './auth'
import { API_URL } from './config'
import { safeApiPath } from './safe-url'
import type { Plan } from './billing'
import { requestHeaders } from './request-headers'
import { reporter } from './errors/reporter'
import type { ErrorDetail, ErrorSettings, ErrorsOverview, ErrorThresholds } from './errors/admin'
import { accountRequired, openSignUp, readTextRecovering, sendRecovering, type BlockedCtx } from './trial'
import { backupPath } from './backup'
import { parseRetryAfterHeader } from './upload-queue'
import type {
  DclCreatorCollectionsResponse,
  DclHolderSnapshotDto,
  DclHolderSnapshotPublicMode,
  DclHistoryResponse,
  DclHoldersResponse,
  DclItemRefreshResponse,
  EditArea,
  HoldersNetwork,
  InteractivePackManifest,
  ParsedDclItemRef,
  ParsedNftLookupRef,
  Plot,
  PlotResizePlan,
  PrivacyButtonConfig,
  RoomSetOptions,
  SceneLibraryItemData,
} from '@virvixr/shared'
import {
  buildExportCsvPath,
  buildHistoryQueryString,
  buildHoldersQueryString,
  type HistoryFilterState,
  type HoldersFilterState,
} from './dcl-holders'
import type { RoomNudge } from './room-set'
import type { MediaNames } from './media-names'
import type { AuthChain } from '@dcl/crypto'
import type { ParcelGrant, ParcelRevoke } from './parcel-grant'
import type { ArFileFormat, ArMarkerStyle, ArMounting } from './ar'
import { adminDesignsQuery, type AdminDesign } from './studio-support'
import type { AdminWallEntry, WallState, AdminManaRefund, AdminManaRefundQuote, AdminManaTransfer, AdminGiftCode, AdminMistakeReport, AdminHelpRequest, AdminStudioFlag, CheckoutMethod, CheckoutResult, Quote, RenderView, SceneShape, StudioDesign, StudioDetail, StudioKind, StudioMember, StudioMessage, StudioSet, StudioUpload, StudioUsage } from './studio'
import type { PromptHelp } from './studio-prompt'
import type { GiveawayAvailability, CreatorItem as GiveawayCreatorItem, GiveawayClaimsPage, GiveawaySendBack, GiveawaySummary } from './drops'
import type { GiveawayChain, HostGiveaway } from '@virvixr/shared'
import type { NotificationItem } from './notifications'
import type { InviteLinkView, InviteRole, InviteTarget, MyInvite, PastPackage, StudioInvite } from './studio-people'
import type { AdminIdeaCounts, PromptIdeas } from './studio-ideas'
import type { FirstReplyStats } from './studio-wait'
import type { SponsorshipsOverviewResponse, SponsorshipView } from './sponsorships'
import type {
  BeatContractView,
  BrandedBeatDeployPrep,
  ContractInspectionResult,
  CustomBeatContractsListResponse,
} from './beat-contracts'
import type { AdminCostEntryView, AdminMonthlyCostsReport } from './admin-costs'
import type { SceneImportMove, SceneImportView } from '@virvixr/shared'
import type { ArDeviceKind, ArDeviceSummary, ArPairApprovalInfo, ArFloorView, ArMarkerView, ArSpaceView, AdContent, AdAudience, AdFormats, AdVenueType, AdminAd, AdminAdSpace, OwnerAdSpace, OwnerAdSpaceReport, EventAttendanceReport, AdminAdvertiserLead, AdminSummitSignup, AdminSummitSignups, AdminAppLaunchSignups, SummitInPersonStatus, AdReport, AdShape, BeatChain, CatalogPack, HyperfyPairingSummary, HyperfyWorldSummary } from '@virvixr/shared'
import { overlayDemoApi, type DemoApi } from './demo/store'
import type { DeletePlan, DeletedScene, DeleteResult, Removal, RemovalSignRequest } from './scene-delete'
import type { AnalyticsLocation, AnalyticsRangeQuery, AnalyticsSession, AnalyticsSummary, HeatCell, HeatmapData, LayoutItem, LiveData, TimeseriesPoint } from './analytics/types'
import { ratingsQuery, type AdminLesson, type AdminRating, type Digest, type KindDefaults, type LessonsList, type ratingBody, type ReviewFilters, type StudioRevision } from './studio-ratings'
import type { HostRaffle, MyRaffleEntry, RaffleDetail, RaffleSnapshotRow, RaffleWinner, drawBody, editBody, raffleBody } from './raffles'
import type { AdminBeatsOverview } from './admin-beats'
import type { TermsStatus } from './terms'
import { PRIVACY_NOTICE_VERSION, type PrivacyDecision, type PrivacyDecisionVia, type PrivacyStatus } from '@virvixr/shared'
import type { AdminReissueRequest, ProposedReissueFile, ReissueRequest, SafeBatchPreview } from './reissue'
import { beatApiPath, sceneBeatsPath, type BeatAvailability, type BeatCheckoutResult, type BeatClaimant, type BeatCollection, type BeatQuote, type PublicBeat, type WalletBeats, type beatBody, type beatEditBody, type payBody } from './beats'
import type { AdminWelcomeBackInvite, AdminWelcomeBackList, BulkInviteRow, PublicWelcomeBackInvite, WelcomeBackCardStyle, WelcomeBackInviteKind, WelcomeBackRsvpStatus } from './welcome-back'
import type {
  ContractShareLinkView,
  ContractsConfigResponse,
  ContractsListResponse,
  CreatorVaultKind,
  CreatorVaultView,
  EncodedVaultActionResponse,
  PreparedSplitUpdateResponse,
  PublicSharedContractResponse,
  ResolvedRecipientResponse,
  SplitChain,
  SplitChainStateResponse,
  SplitContractDetail,
  VaultOnChainState,
} from './contracts'

export type AdCampaignBuyKind = 'network' | 'specific_spaces' | 'weekly_rental'
export type AdCampaignStatus = 'pending_payment' | 'pending_review' | 'active' | 'paused' | 'completed' | 'refunded'

export interface PublicAdInventorySpace {
  elementId: string
  sceneName: string
  elementName: string
  venueType: AdVenueType
  shape: AdShape
  formats: AdFormats
  content: AdContent
  specificCpmCents: number
  weeklyRentalCents: number | null
  rentalEligible: boolean
  weeklyOnScreenViews: number
}

export interface PublicAdInventoryVenue {
  venueType: AdVenueType
  label: string
  networkCpmCents: number
  spaceCount: number
  weeklyOnScreenViews: number
}

export interface PublicAdInventory {
  computedAt: string
  startingNetworkCpmCents: number
  floorCpmCents: number
  ownerShare: number
  minBudgetCents: number
  maxBudgetCents: number
  minRentalWeeks: number
  maxRentalWeeks: number
  totalSpaces: number
  totalWeeklyOnScreenViews: number
  shapesAvailable: AdShape[]
  venues: PublicAdInventoryVenue[]
  spaces: PublicAdInventorySpace[]
}

export interface BuyerAdCampaign {
  id: string
  adId: string
  name: string
  clickUrl: string
  buyKind: AdCampaignBuyKind
  venueTypes: AdVenueType[]
  targetElementIds: string[]
  placementCount: number
  audience: AdAudience
  budgetCents: number
  cpmCents: number
  estimatedViews: number
  rentalWeeks: number | null
  status: AdCampaignStatus
  adStatus: 'active' | 'paused'
  reviewStatus: 'pending' | 'approved' | 'rejected'
  rejectReason: string | null
  startsAt: string | null
  endsAt: string | null
  paidAt: string | null
  createdAt: string
  creatives: Array<{ id: string; shape: AdShape; kind: 'image' | 'video'; url: string }>
  deliveredViews: number
  spentEstimateCents: number
  report: AdReport
}

export interface CreateAdCampaignBody {
  name: string
  clickUrl: string
  buyKind: AdCampaignBuyKind
  venueTypes?: AdVenueType[]
  targetElementIds?: string[]
  audience: AdAudience
  budgetCents?: number
  rentalWeeks?: number
  startsAt?: string | null
  endsAt?: string | null
  creatives: Array<{ shape: AdShape; kind: 'image' | 'video'; url: string }>
}

export interface AdCampaignCheckoutResult {
  campaignId: string
  adId: string
  url: string
  budgetCents: number
  cpmCents: number
  estimatedViews: number
  currency: string
}

export type CityZone = 'storefront' | 'music_venue' | 'club' | 'gallery' | 'studio' | 'office'

export interface CityZoneRules {
  allowAudio: boolean
  allowVideo: boolean
  allowModels: boolean
  allowImages: boolean
  maxItems: number
}

export interface PublicCityBuilding {
  id: string
  sceneId: string
  sceneName: string
  name: string
  slug: string
  description: string | null
  zone: CityZone
  area: EditArea
  widthM: number
  depthM: number
  zoneRules: CityZoneRules
  monthlyPriceCents: number | null
  leaseTermDays: number
  status: 'available' | 'leased' | 'maintenance'
  leasedUntil: string | null
}

export interface MyCityLease {
  id: string
  buildingId: string
  sceneId: string
  sceneName: string
  buildingName: string
  zone: CityZone
  area: EditArea
  zoneRules: CityZoneRules
  monthlyPriceCents: number | null
  leaseTermDays: number
  status: 'pending_payment' | 'active' | 'expired' | 'released' | 'cancelled'
  priceCents: number
  startsAt: string
  endsAt: string
  renewedCount: number
  releasedAt: string | null
}

export interface SceneCityBuildingRecord {
  id: string
  sceneId: string
  name: string
  slug: string
  description: string | null
  zone: CityZone
  area: EditArea
  zoneRules: CityZoneRules
  monthlyPriceCents: number | null
  leaseTermDays: number
  status: 'available' | 'leased' | 'maintenance'
  isListed: boolean
  createdAt: string
}

export interface CreateSceneCityBuildingBody {
  name: string
  description?: string
  zone: CityZone
  area: EditArea
  zoneRules?: Partial<CityZoneRules>
  monthlyPriceCents?: number | null
  leaseTermDays?: number
  isListed?: boolean
}

export type VideoEditOperation =
  | { id: string; kind: 'trim'; startSec: number; endSec: number }
  | { id: string; kind: 'aspect'; preset: '16:9' | '9:16' | '1:1' | '2:1'; fit: 'crop' | 'pad' }
  | { id: string; kind: 'caption'; text: string; position: 'bottom' | 'top' | 'center' }
  | { id: string; kind: 'logo'; logoAssetId: string; corner: 'top_left' | 'top_right' | 'bottom_left' | 'bottom_right'; scalePct: number }
  | { id: string; kind: 'mute'; enabled: true }
  | { id: string; kind: 'speed'; factor: number }
  | { id: string; kind: 'fade'; inSec: number; outSec: number }

export interface VideoEditPlan {
  summary: string
  operations: VideoEditOperation[]
  sourceMeta: { durationSec: number; width: number; height: number; hasAudio: boolean }
}

export interface MyCityArchive {
  id: string
  buildingName: string
  zone: string
  itemCount: number
  restoredAt: string | null
  createdAt: string
}

// ── New Scene Wizard and Decentraland Worlds ────────────────────────────────

/** One notice group in Settings (LIV-30). */
import type { Onboarding } from './onboarding'
import type { RuleAction, RuleTrigger, SceneRule } from './scene-rules'
/** LIV-37: where new accounts stop, for admins. */
/** LIV-39 */
export interface Webhook { id: string; url: string; events: string[]; createdAt: string }
export interface WebhookDelivery { id: string; event: string; status: 'pending' | 'delivered' | 'failed'; attempts: number; responseStatus: number | null; lastError: string | null; createdAt: string; deliveredAt: string | null }

export interface OnboardingFunnel { days: number; accounts: number; dismissed: number; steps: Array<{ id: string; accounts: number }> }

export type NotificationEmailMode = 'off' | 'instant' | 'daily'
export interface NotificationGroupSetting {
  id: string
  label: string
  description: string
  on: boolean
  inApp: boolean
  inWorld: boolean
  supportsInWorld: boolean
  email: NotificationEmailMode
}
export interface NotificationSettingsResponse {
  emailDigestEnabled: boolean
  groups: NotificationGroupSetting[]
}

export interface WizardAsset {
  id: string
  name: string
  thumbnailUrl: string | null
  cdnUrl: string | null
  dimensions: { x: number; y: number; z: number } | null
  triangleCount: number | null
  fileSizeBytes: number
}

export interface WizardCatalog {
  themes: Array<{ id: string; name: string; items: Array<{ asset: WizardAsset; x: number; z: number; rotationY: number }> }>
  chips: Array<{ id: string; label: string; categories: string[]; assets: WizardAsset[] }>
}

export interface WizardOptions {
  dcl: { virviDeploys: boolean; virviAddress: string | null }
  hyperfy: { allowed: boolean; requiredTier: string }
  scenes: { used: number; limit: number | null }
  /** Set for a trial session: it walks the wizard up to Deploy. */
  trial?: true
}

export interface WizardSceneBody {
  name: string
  plot: Plot
  spawn: { x: number; z: number }
  items: Array<{ assetId: string; x: number; z: number; rotationY: number }>
  /** True with a Decentraland destination; false (Hyperfy/AR only) skips the per-parcel budget. */
  dcl: boolean
  /** Start from one of the caller's room scans; `plot` must be the scan's size. */
  roomSet?: { scanId: string; options: RoomSetOptions }
}

/** One of the caller's room scans. `plot` is the smallest plot that holds it, null when none does. */
export interface RoomScanSummary {
  id: string
  name: string
  source: 'quest-mruk' | 'ios-roomplan'
  roomCount: number
  footprint: { minX: number; minZ: number; maxX: number; maxZ: number }
  plot: Plot | null
  createdAt: string
}

/**
 * One room set (owner only). `rooms` holds its scan's room labels, null once the scan is deleted (it can't be
 * restyled then). `nudges` has one entry per room once adjusted, and is empty or `{}` before.
 */
export interface RoomSetDetail {
  id: string
  scanId: string | null
  options: RoomSetOptions
  nudges: RoomNudge[] | Record<string, never>
  glbUrl: string
  triangles: number
  plot: Plot
  sceneElementId: string | null
  assetItemId: string | null
  rooms: string[] | null
}

/** The preview GLB of a scan with these options (the route needs the bearer header: fetch it, don't link it). */
export function roomScanPreviewUrl(id: string, options: RoomSetOptions): string {
  const q = new URLSearchParams({
    style: options.style,
    wallColor: options.wallColor,
    floorColor: options.floorColor,
    ceiling: String(options.ceiling),
    furniture: String(options.furniture),
  })
  return `${API_URL}/api/room-scans/${encodeURIComponent(id)}/preview.glb?${q}`
}

/** A World as the server describes it; `footprint` is the parcels of its live scene(s), null when it has none. */
export interface DclWorld {
  world: string
  hasScene: boolean
  footprint: { base: string; parcels: string[] } | null
  storage: { maxAllowedBytes: number; usedBytes: number } | null
  /** The Virvi scene the World is connected to, as the caller may see it; null when none (absent on older responses). */
  connectedScene?: ConnectedScene | null
}

/** Genesis City parcels check returned by GET /api/dcl/parcels. */
export interface DclParcelCheck {
  base: string
  parcels: string[]
  controlled: boolean
  wallet: string | null
  missing: string | null
  hasScene: boolean
  footprint: { base: string; parcels: string[] } | null
  connectedScene: ConnectedScene | null
}

/**
 * Who holds a World in Virvi: named only for someone with access to that scene, and disconnectable (with the
 * destination to remove) only with full access. Otherwise just "another Virvi account".
 */
export type ConnectedScene =
  | { sceneId: string; name: string; canDisconnect: true; destinationId: string }
  | { sceneId: string; name: string; canDisconnect: false }
  | { name: null; canDisconnect: false }

export type DclDestinationMode = 'virvi' | 'sign'

export interface WorldLayoutStatus {
  layout: import('@virvixr/shared').MultiSceneWorld | null
  live: { name: string; base: string; sceneId: string }[]
  verified: import('@virvixr/shared').MultiSceneWorld | null
}

/** Safe for the dashboard. Cast credentials never pass through this API. */
export interface WorldRelayStatus {
  available: boolean
  canManage: boolean
  enabled: boolean
  state: 'disabled' | 'pairing' | 'starting' | 'waiting' | 'live' | 'failed' | 'paused'
  parts: {
    id: string
    state: 'missing' | 'paired' | 'connected' | 'live' | 'busy' | 'failed'
    expiresAt: string | null
  }[]
}

export interface DclLinkedLocation {
  worldLayout?: import('@virvixr/shared').MultiSceneWorld | null
  id: string
  kind: 'world' | 'parcels'
  locationKey: string
  worldName: string | null
  base: string | null
  parcels: string[]
  deploymentEntityId: string | null
  startedAt: string
  adoptable: boolean
}

export interface DclDestination {
  id: string
  /** Absent on older responses: a World. */
  kind?: 'world' | 'parcels'
  sceneId: string
  ownerUserId: string
  ownerWallet: string
  worldName: string
  base: string
  parcels: string[]
  mode: DclDestinationMode
  grantedAt: string | null
  status: string
  statusDetail: string | null
  lastEntityId: string | null
  deployedFiles: string[]
  pendingSince: string | null
  adopted: boolean
  pendingImportId?: string | null
  spawn: { x: number; y: number; z: number; editedFor?: string } | null
  /** LIV-135: whether Decentraland built a map snapshot for `mapEntityId` (absent on older responses: unknown). */
  mapStatus?: DclMapStatus
  mapEntityId?: string | null
  mapAssets?: number | null
  mapCheckedAt?: string | null
  createdAt: string
  updatedAt: string
}

export type DclMapStatus = 'pending' | 'ready' | 'none' | 'unknown'

/** Live code state inspected directly from Decentraland for a destination. */
export interface DclLiveStatus {
  reachable: boolean
  entityId: string | null
  codeSource: 'virvi_runtime' | 'custom_code' | 'creator_hub' | 'empty' | 'unknown'
  liveRuntime: number | null
  latestRuntime: number
  runtimeBehind: boolean
  customCodeVersion: number | null
  matchesRecordedEntity: boolean | null
  managedSpawn?: { x: number; y: number; z: number } | null
  liveParcels?: string[] | null
  plotOutOfDate?: boolean
}

export interface LayoutShiftSummary {
  dx: number
  dz: number
  instancesShifted: number
  buildingsShifted: number
  roleAreasShifted: number
}

export interface ResizeDclDestinationResult {
  destination: DclDestination
  plan: PlotResizePlan
  shifted: LayoutShiftSummary
  needsRegrant: boolean
}

/** A model in the scene that the World doesn't have yet. */
export interface DclPendingModel {
  elementId: string
  name: string
  url: string
  file: string
  triangles: number | null
  bytes: number | null
  /** The scene's thumbnail rather than a model (LIV-88); `removed` when it was taken off since the last deploy. */
  kind?: 'thumbnail'
  removed?: true
}

/** A deployment row (the Hyperfy admin code never reaches the browser). */
export interface DclDeployment {
  id: string
  sceneId: string
  status: string
  [key: string]: any
}

/** A request the owner's wallet must sign for Decentraland's Worlds server. */
export interface DclSignRequest {
  method: 'PUT' | 'POST' | 'DELETE'
  path: string
  metadata: string
  timestamp: number
  body?: unknown
  /** What to sign (personal-sign payload for the signed fetch). */
  payload: string
}

export type DclGrantPurpose = 'reset' | 'grant' | 'scope' | 'rollback'

export interface DclGrantRequests {
  virviAddress: string
  /** Every request shares one timestamp: submit `requests[0].timestamp`. */
  requests: Array<DclSignRequest & { purpose: DclGrantPurpose }>
}

export interface DclRevokeRequests {
  requests: DclSignRequest[]
}

/** Sign every request's `payload`, in order; Decentraland rejects them after ~60 s (the server after 50 s). */
export interface DclSignedSubmission {
  chains: AuthChain[]
  timestamp: number
}

/** Read a File as base64 (no `data:…;base64,` prefix) for JSON upload bodies. */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error || new Error('Could not read file'))
    reader.readAsDataURL(file)
  })
}

/** Content type to send for a media upload; browsers often leave `type` empty for .glb or some audio files. */
export function mediaContentType(file: File): string {
  if (file.type) return file.type
  const name = file.name.toLowerCase()
  if (name.endsWith('.glb')) return 'model/gltf-binary'
  if (name.endsWith('.mp3')) return 'audio/mpeg'
  if (name.endsWith('.ogg') || name.endsWith('.oga')) return 'audio/ogg'
  if (name.endsWith('.wav')) return 'audio/wav'
  if (name.endsWith('.m4a')) return 'audio/mp4'
  if (name.endsWith('.aac')) return 'audio/aac'
  return 'application/octet-stream'
}

export type { AdminAdSpace } from '@virvixr/shared'

/** A visitor's report of a Virvi Spaces space, as the admin page lists it. */
/** An open report of a shared model (LIV-20), as the admin page lists it. */
/** The owner's appeal of a takedown (LIV-34). */
export type AssetAppeal = { id: string; status: 'open' | 'restored' | 'rejected'; response: string | null; createdAt: string; resolvedAt: string | null }
export type AdminModeration = {
  appeals: { id: string; message: string; createdAt: string; asset: { id: string; name: string; thumbnailUrl: string | null; takedownReason: string | null }; owner: { id: string; displayName: string } | null }[]
  log: { id: string; targetType: string; targetId: string; action: string; reason: string | null; createdAt: string; actor: string | null; owner: string | null }[]
}

export type AdminAssetReport = {
  id: string
  reason: string
  details: string | null
  createdAt: string
  asset: { id: string; name: string; thumbnailUrl: string | null; author: string | null; license: string | null }
  owner: { id: string; displayName: string | null; email: string | null } | null
}

export interface AdminArReport {
  id: string
  spaceId: string
  spaceName: string
  sceneId: string
  sceneName: string
  reason: string
  platform: string
  status: 'open' | 'resolved'
  createdAt: string
}

// Images & Video's rules and messages live with the libraries' wording
export { MEDIA_UPLOAD_RULES, uploadErrorMessage } from './libraries'

/** True if a media asset is a GLB model (old uploads may be stored as octet-stream). */
export function isGlbAsset(asset: { contentType?: string; filename?: string }): boolean {
  return asset.contentType === 'model/gltf-binary' || !!asset.filename?.toLowerCase().endsWith('.glb')
}

/**
 * The Worlds of the session `bearer` belongs to. Deploy uses it right after a trial's wallet sign-in, with the token the
 * sign-in returned: the page's own `api` still holds the trial's until it re-renders.
 */
export async function fetchDclNames(bearer: string): Promise<{ wallets: Array<{ address: string; names: DclWorld[] }> }> {
  const res = await fetch(`${API_URL}/api/dcl/names`, { headers: requestHeaders(bearer, {}) })
  if (res.ok) return res.json()
  const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
  throw Object.assign(new Error(err.error || `API error ${res.status}`), { status: res.status, body: err })
}

/**
 * Set by `<DemoApiProvider>` (the guest demos under `/demo/*`): `useApi()` inside it answers from the in-browser demo and
 * refuses everything else, and `useDemoPrefix()` keeps the pages' own links under `/demo`. Null everywhere else.
 */
export const DemoApiContext = createContext<{ api: DemoApi; onRefused: (action: string) => void } | null>(null)

/** `/demo` inside a demo, else ''. Pages that link to themselves (`/events?id=`) put it in front. */
export function useDemoPrefix(): '' | '/demo' {
  return useContext(DemoApiContext) ? '/demo' : ''
}

/** The api `useApi()` returns: the real one's shape, which a demo keeps. */
export type Api = ReturnType<typeof useRealApi>

/** What the approval page shows about a local preview's request. `label` is text the preview reported: show it as plain text only. */
export interface PreviewRequestInfo {
  /** `name` is null for an account that can't edit the scene (`reason: 'no_access'`) */
  scene: { id: string; name: string | null }
  label: string
  wallet: string
  canApprove: boolean
  reason: null | 'no_access' | 'wallet_not_linked'
  hours: number
}

export interface PreviewApproval {
  id: string
  label: string
  wallet: string
  role: string
  approvedAt: string
  expiresAt: string
  lastSeenAt: string | null
}

export function useApi(): Api {
  const real = useRealApi()
  const demo = useContext(DemoApiContext)
  return useMemo(() => (demo ? overlayDemoApi(real, demo.api, demo.onRefused) : real), [real, demo])
}

function useRealApi() {
  const { token, user, logout, renew, swapToStoredAccount } = useAuth()

  /** A kind-less (pre-scene-pass) session, or a scene pass used outside its scope: drop it so the
   *  dashboard layout sends the user to sign-in once (with `next`), instead of showing an error. */
  const dropDeadSession = useCallback((status: number, err: any) => {
    if ((status === 401 && err.message === 'Session expired — sign in again') || (status === 403 && err.error === 'scene_pass_not_allowed')) logout()
    // LIV-34: a suspended account's session is over; the sign-in page says why
    if (status === 403 && err.error === 'account_suspended') {
      logout()
      if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/signin')) window.location.assign('/signin/?suspended=1')
    }
  }, [logout])

  /**
   * `userAction`: the call is something the user asked for (a save, deploy, upload or payment), so its failure broke
   * what they were doing and may offer a report (LIV-66 §4). Every other call is background: recorded, never prompted.
   */
  const apiFetch = useCallback(async <T = any>(path: string, options: RequestInit & { signUpCtx?: BlockedCtx; userAction?: boolean } = {}): Promise<T> => {
    const safePath = safeApiPath(path)
    const { signUpCtx, userAction, ...init } = options
    const send = async (bearer: string | null) => {
      const started = performance.now()
      const method = init.method ?? 'GET'
      // The access token ran out: renew it with the stored refresh token (or follow the account a trial became) and send once more
      const res = await sendRecovering((b) => fetch(`${API_URL}${safePath}`, { ...init, headers: requestHeaders(b, init) }), bearer, { swapToStoredAccount, renew })
      const done = { method, path: safePath, status: res.status, ms: performance.now() - started, requestId: res.headers.get('x-request-id') }
      if (res.ok) {
        reporter.apiDone({ ...done, ok: true })
        return { res, err: null as any }
      }
      // Non-JSON error bodies (proxy pages, e.g. a 413 from the edge) become `HTTP <status>`.
      const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
      // LIV-66: every non-OK response is recorded, with the error body only (never the request's)
      reporter.apiDone({ ...done, ok: false, body: err, userAction })
      dropDeadSession(res.status, err)
      return { res, err }
    }
    const fail = (res: Response, err: any) =>
      Object.assign(new Error(err.error || `API error ${res.status}`), {
        status: res.status,
        body: err,
        retryAfter: parseRetryAfterHeader(res.headers.get('retry-after'), err?.retryAfter),
      })
    let { res, err } = await send(token)
    if (!res.ok && user?.trial) {
      const blocked = accountRequired(fail(res, err))
      if (blocked) {
        // A trial hit an account-only action: ask for a sign-up in the page, then carry on with the new session once
        let fresh: string
        try {
          fresh = await openSignUp({ action: blocked.action, ctx: signUpCtx ?? {} })
        } catch {
          throw fail(res, err)
        }
        ;({ res, err } = await send(fresh))
      }
    }
    if (!res.ok) throw fail(res, err)
    if (res.status === 204) return undefined as T
    return res.json()
  }, [token, user?.trial, dropDeadSession, renew, swapToStoredAccount])

  /** An authenticated file download. A trial refused with `account_required` is asked to sign up, then the download is tried once more. */
  const downloadBlob = useCallback(async (path: string, fallbackName: string, signUpCtx?: BlockedCtx): Promise<{ blob: Blob; filename: string }> => {
    const safePath = safeApiPath(path)
    let res = await fetch(`${API_URL}${safePath}`, { headers: requestHeaders(token, {}) })
    if (!res.ok) {
      let err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
      const blocked = user?.trial ? accountRequired({ status: res.status, body: err }) : null
      if (blocked) {
        let fresh: string | null = null
        try { fresh = await openSignUp({ action: blocked.action, ctx: signUpCtx ?? {} }) } catch {}
        if (fresh) {
          res = await fetch(`${API_URL}${safePath}`, { headers: requestHeaders(fresh, {}) })
          if (!res.ok) err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
        }
      }
      if (!res.ok) {
        reporter.apiDone({ method: 'GET', path: safePath, status: res.status, ms: 0, requestId: res.headers.get('x-request-id'), ok: false, body: err })
        dropDeadSession(res.status, err)
        throw Object.assign(new Error(err.error || `API error ${res.status}`), { status: res.status, body: err })
      }
    }
    const m = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')
    const rawName = m?.[1]?.replace(/[/\\\u0000-\u001f\u007f]/g, '_').trim()
    return { blob: await res.blob(), filename: rawName || fallbackName }
  }, [token, user?.trial, dropDeadSession])

  // One object per session: effects and callbacks that depend on `api` (or one of its functions) run once, not on
  // every render, which would refetch in a loop
  return useMemo(() => ({
    // Linked wallets
    getWallets: () => apiFetch<{ wallets: { address: string; linkedAt: string; blocked?: boolean }[] }>('/api/auth/wallets'),
    linkWallet: (proof: { address: string; nonce: string; signature: string }) =>
      apiFetch<{ linked: boolean }>('/api/auth/wallet/verify', { method: 'POST', body: JSON.stringify(proof) }),

    // Scenes
    getScenes: () => apiFetch<{ scenes: any[] }>('/api/scenes'),
    getScene: (id: string) => apiFetch<{ scene: any }>(`/api/scenes/${id}`),
    createScene: (name: string, description?: string) =>
      apiFetch<{ scene: any; preset: any }>('/api/scenes', { method: 'POST', userAction: true, body: JSON.stringify({ name, description }) }),
    updateScene: (id: string, data: Record<string, any>) =>
      apiFetch<{ scene: any }>(`/api/scenes/${id}`, { method: 'PUT', userAction: true, body: JSON.stringify(data) }),
    // Deleting a scene (LIV-83): soft delete, Recently deleted, restore, delete forever, removals
    getDeletePlan: (id: string) => apiFetch<DeletePlan>(`/api/scenes/${id}/delete-plan`),
    /** `remove`: ids from the plan's `running` to shut down or remove. */
    deleteScene: (id: string, remove: string[] = [], seen: Record<string, string | null> = {}) =>
      apiFetch<DeleteResult>(`/api/scenes/${id}`, { method: 'DELETE', body: JSON.stringify({ remove, seen }) }),
    getDeletedScenes: () => apiFetch<{ scenes: DeletedScene[] }>('/api/scenes/deleted'),
    restoreScene: (id: string) => apiFetch<{ scene: any; notRestored: Removal[] }>(`/api/scenes/${id}/restore`, { method: 'POST', body: '{}' }),
    /** "Delete forever now": `name` must be the scene's. */
    purgeScene: (id: string, name: string) => apiFetch(`/api/scenes/${id}/purge`, { method: 'POST', body: JSON.stringify({ name }) }),
    /** `confirm`: "Remove anyway" for a removal whose live content changed. */
    retryRemoval: (sceneId: string, removalId: string, confirm = false) =>
      apiFetch<{ removal: Removal }>(`/api/scenes/${sceneId}/removals/${removalId}/retry`, { method: 'POST', body: JSON.stringify(confirm ? { confirm: true } : {}) }),
    getRemovalSign: (sceneId: string, removalId: string) => apiFetch<RemovalSignRequest>(`/api/scenes/${sceneId}/removals/${removalId}/sign`),
    submitRemovalSignature: (sceneId: string, removalId: string, body: { chain: unknown; timestamp?: number }) =>
      apiFetch<{ removal: Removal }>(`/api/scenes/${sceneId}/removals/${removalId}/signature`, { method: 'POST', body: JSON.stringify(body) }),
    /** The scene's thumbnail (LIV-88): the cropped 16:9 PNG or JPEG, base64. */
    setSceneThumbnail: (id: string, fileData: string) =>
      apiFetch<{ scene: any }>(`/api/scenes/${id}/thumbnail`, { method: 'PUT', userAction: true, body: JSON.stringify({ fileData }) }),
    removeSceneThumbnail: (id: string) =>
      apiFetch<{ scene: any }>(`/api/scenes/${id}/thumbnail`, { method: 'DELETE' }),

    // Scene Collaborators
    getSceneCollaborators: (sceneId: string) =>
      apiFetch<{ collaborators: any[] }>(`/api/scenes/${sceneId}/collaborators`),
    addSceneCollaborator: (sceneId: string, email: string, role: string) =>
      apiFetch<{ collaborator: any }>(`/api/scenes/${sceneId}/collaborators`, { method: 'POST', body: JSON.stringify({ email, role }) }),
    updateSceneCollaborator: (sceneId: string, userId: string, role: string) =>
      apiFetch<{ collaborator: any }>(`/api/scenes/${sceneId}/collaborators/${userId}`, { method: 'PUT', body: JSON.stringify({ role }) }),
    removeSceneCollaborator: (sceneId: string, userId: string) =>
      apiFetch(`/api/scenes/${sceneId}/collaborators/${userId}`, { method: 'DELETE' }),

    // AR spaces
    getArSpaces: (sceneId: string) => apiFetch<ArSpaceView[]>(`/api/scenes/${sceneId}/ar/spaces`),
    createArSpace: (sceneId: string, body: { name: string; place?: string | null }) =>
      apiFetch<ArSpaceView>(`/api/scenes/${sceneId}/ar/spaces`, { method: 'POST', body: JSON.stringify(body) }),
    updateArSpace: (id: string, patch: { name?: string; place?: string | null; lat?: number | null; lng?: number | null; published?: boolean }) =>
      apiFetch<ArSpaceView>(`/api/ar/spaces/${id}`, { method: 'PUT', body: JSON.stringify(patch) }),
    deleteArSpace: (id: string) => apiFetch(`/api/ar/spaces/${id}`, { method: 'DELETE' }),
    addArFloor: (spaceId: string, body: { name: string; heightM: number }) =>
      apiFetch<ArFloorView>(`/api/ar/spaces/${spaceId}/floors`, { method: 'POST', body: JSON.stringify(body) }),
    updateArFloor: (id: string, patch: { name?: string; heightM?: number; sortOrder?: number }) =>
      apiFetch<ArFloorView>(`/api/ar/floors/${id}`, { method: 'PUT', body: JSON.stringify(patch) }),
    deleteArFloor: (id: string) => apiFetch(`/api/ar/floors/${id}`, { method: 'DELETE' }),
    addArMarker: (floorId: string, body: { diameterMm?: number; whereText?: string | null }) =>
      apiFetch<ArMarkerView>(`/api/ar/floors/${floorId}/markers`, { method: 'POST', body: JSON.stringify(body) }),
    updateArMarker: (id: string, patch: { diameterMm?: number; whereText?: string | null }) =>
      apiFetch<ArMarkerView>(`/api/ar/markers/${id}`, { method: 'PUT', body: JSON.stringify(patch) }),
    deleteArMarker: (id: string) => apiFetch(`/api/ar/markers/${id}`, { method: 'DELETE' }),
    arMarkerFileUrl: (id: string, format: ArFileFormat, mounting: ArMounting = 'none', style: ArMarkerStyle = 'normal') =>
      `${API_URL}/api/ar/markers/${id}/files?format=${format}&mounting=${mounting}&style=${style}`,
    /** Authenticated download (a plain link can't send the bearer header). Filename comes from Content-Disposition. */
    downloadArMarkerFile: async (id: string, format: ArFileFormat, mounting: ArMounting = 'none', style: ArMarkerStyle = 'normal'): Promise<{ blob: Blob; filename: string }> => {
      const res = await fetch(`${API_URL}/api/ar/markers/${id}/files?format=${format}&mounting=${mounting}&style=${style}`, { headers: requestHeaders(token, {}) })
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
        dropDeadSession(res.status, err)
        throw Object.assign(new Error(err.error || `API error ${res.status}`), { status: res.status, body: err })
      }
      const m = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')
      return { blob: await res.blob(), filename: m?.[1] ?? `virvi-arc-${id}.${format}` }
    },

    // Raffles (LIV-55)
    myRaffleEntries: () => apiFetch<{ entries: MyRaffleEntry[] }>('/api/me/raffle-entries'),
    withdrawRaffleEntry: (raffleId: string) => apiFetch<void>(`/api/raffles/${raffleId}/entry`, { method: 'DELETE', userAction: true }),
    listRaffles: (sceneId: string) => apiFetch<{ raffles: HostRaffle[] }>(`/api/scenes/${sceneId}/raffles`),
    createRaffle: (sceneId: string, body: ReturnType<typeof raffleBody>) =>
      apiFetch<{ raffle: HostRaffle }>(`/api/scenes/${sceneId}/raffles`, { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    getRaffle: (raffleId: string) => apiFetch<RaffleDetail>(`/api/raffles/${raffleId}`),
    raffleAction: (raffleId: string, action: 'open' | 'snapshot' | 'close' | 'cancel') =>
      apiFetch<{ raffle?: HostRaffle; snapshot?: RaffleSnapshotRow }>(`/api/raffles/${raffleId}/${action}`, { method: 'POST', userAction: true }),
    updateRaffle: (raffleId: string, body: ReturnType<typeof editBody>) =>
      apiFetch<{ raffle: HostRaffle }>(`/api/raffles/${raffleId}`, { method: 'PATCH', userAction: true, body: JSON.stringify(body) }),
    drawRaffle: (raffleId: string, body: ReturnType<typeof drawBody> | Record<string, never> = {}) =>
      apiFetch<{ draw: any; winners: RaffleWinner[] }>(`/api/raffles/${raffleId}/draw`, { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    getRaffleDraw: (raffleId: string, drawId: string) => apiFetch<any>(`/api/raffles/${raffleId}/draws/${drawId}`),

    // BEATs (LIV-11): availability answers even while BEATs are dark; everything else 404s then
    getBeatAvailability: () => apiFetch<BeatAvailability>('/api/beats/availability'),
    listBeats: () => apiFetch<PublicBeat[]>('/api/beats'),
    getBeatCollection: () => apiFetch<BeatCollection>('/api/beats/collection'),
    getWalletBeats: (address: string) => apiFetch<WalletBeats>(`/api/wallets/${encodeURIComponent(address)}/beats`),
    listSceneBeats: (sceneId: string) => apiFetch<PublicBeat[]>(sceneBeatsPath(sceneId)),
    getBeat: (beatId: string) => apiFetch<PublicBeat>(beatApiPath(beatId)),
    createBeat: (body: ReturnType<typeof beatBody>) =>
      apiFetch<PublicBeat>('/api/beats', { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    updateBeat: (beatId: string, body: Partial<ReturnType<typeof beatEditBody>>) =>
      apiFetch<PublicBeat>(beatApiPath(beatId), { method: 'PATCH', userAction: true, body: JSON.stringify(body) }),
    /** A suggested venue pin for an address; `pin` is null when the geocoder found nothing. */
    suggestBeatPin: (parts: { venue?: string; address?: string; city?: string; country: string }) =>
      apiFetch<{ pin: { lat: number; lng: number } | null }>('/api/beats/geocode', { method: 'POST', body: JSON.stringify(parts) }),
    /** The in-person BEAT's printable ARC (PDF). `style`: normal (black on white) or inverted. */
    downloadBeatArc: async (beatId: string, style: 'normal' | 'inverted'): Promise<{ blob: Blob; filename: string }> => {
      // As apiFetch sends: an access token that ran out is renewed and the download sent once more
      const res = await sendRecovering((b) => fetch(`${API_URL}${beatApiPath(beatId, 'arc/files')}?style=${style}`, { headers: requestHeaders(b, {}) }), token, { swapToStoredAccount, renew })
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
        dropDeadSession(res.status, err)
        throw Object.assign(new Error(err.error || `API error ${res.status}`), { status: res.status, body: err })
      }
      const m = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')
      return { blob: await res.blob(), filename: m?.[1] ?? `virvi-arc-beat-${beatId}.pdf` }
    },
    getBeatClaimants: (beatId: string) => apiFetch<BeatClaimant[]>(beatApiPath(beatId, 'claimants')),
    /** Scan attendees (LIV-181): claim this BEAT for the wallet in a scanned QR code. */
    /** Show a claim code (LIV-181): the door's current code, its link and its QR as SVG. */
    getBeatClaimCode: (beatId: string) => apiFetch<{ code: string; url: string; svg: string; refreshInMs: number }>(beatApiPath(beatId, 'claim-code')),
    openBeatClaimCode: (code: string) => apiFetch<{ ticket: string; beat: { name: string; description: string; imageUrl: string | null; walletRequired: boolean } }>('/api/beats/claim-code/open', { method: 'POST', body: JSON.stringify({ code }) }),
    claimBeatWithTicket: (ticket: string, consentVersion: number, wallet?: string) =>
      apiFetch<{ status: 'claimed' | 'waiting'; wallet: string | null }>('/api/beats/claim-code/claim', { method: 'POST', body: JSON.stringify({ ticket, consentVersion, ...(wallet ? { wallet } : {}) }) }),
    getBeatPass: () => apiFetch<{ svg: string; refreshInMs: number }>('/api/beats/pass'),
    scanBeatAttendee: (beatId: string, code: string) => apiFetch<{ result: 'claimed'; wallet: string | null; name?: string | null; waiting?: boolean }>(beatApiPath(beatId, 'scan'), { method: 'POST', body: JSON.stringify({ code }) }),
    cancelBeat: (beatId: string) => apiFetch<PublicBeat>(beatApiPath(beatId, 'cancel'), { method: 'POST', userAction: true }),
    endBeatEarly: (beatId: string) => apiFetch<PublicBeat>(beatApiPath(beatId, 'end-early'), { method: 'POST', userAction: true }),
    getBeatQuote: (beatId: string, cap?: number, method?: 'credit' | 'admin') =>
      apiFetch<BeatQuote>(`${beatApiPath(beatId, 'quote')}?${new URLSearchParams({ ...(cap === undefined ? {} : { cap: String(cap) }), ...(method ? { method } : {}) })}`),
    checkoutBeat: (beatId: string, body: ReturnType<typeof payBody>) =>
      apiFetch<BeatCheckoutResult>(beatApiPath(beatId, 'checkout'), { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    raiseBeatCap: (beatId: string, supplyCap: number, body: ReturnType<typeof payBody>) =>
      apiFetch<BeatCheckoutResult>(beatApiPath(beatId, 'cap'), { method: 'POST', userAction: true, body: JSON.stringify({ ...body, supplyCap }) }),
    releaseBeatMints: (beatId: string) => apiFetch<PublicBeat>(beatApiPath(beatId, 'release'), { method: 'POST', userAction: true, body: '{}' }),
    reconcileIndependentBeatMints: (beatId: string, body: { txHashes?: string[]; receipt?: Record<string, unknown>; checkOnChain?: boolean }) =>
      apiFetch<import('./beats').BeatIndependentReconcileResult>(beatApiPath(beatId, 'reconcile-independent'), { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    removeBeatClaim: (beatId: string, claimId: string) =>
      apiFetch<{ removed: true }>(beatApiPath(beatId, `claims/${encodeURIComponent(claimId)}`), { method: 'DELETE', userAction: true }),
    // BEAT reissue (LIV-11): the person's own requests
    listMyReissueRequests: () => apiFetch<ReissueRequest[]>('/api/beats/reissue-requests'),
    createReissueRequest: (body: { oldWallet: string; newWallet: string; loss: 'lost' | 'stolen'; reason: string }) =>
      apiFetch<ReissueRequest>('/api/beats/reissue-requests', { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    cancelReissueRequest: (id: string) =>
      apiFetch<ReissueRequest>(`/api/beats/reissue-requests/${encodeURIComponent(id)}`, { method: 'DELETE', userAction: true }),

    // Scene roles (wallet-based)
    getSceneRoles: (sceneId: string) =>
      apiFetch<{ host: { userId: string; displayName: string | null; wallets: string[] }; roles: { wallet: string; role: 'cohost' | 'editor' | 'viewer'; area: EditArea | null; userId: string | null; displayName: string | null; createdAt: string }[] }>(`/api/scenes/${sceneId}/roles`),
    getCollection: () => apiFetch<Collection>('/api/collection'),
    // Item Holders & Buyers Lookup (Decentraland Polygon v2 + EVM ERC-721 / ERC-1155 NFT collections)
    getDclCreatorCollections: () => apiFetch<DclCreatorCollectionsResponse>('/api/dcl/creator/collections'),
    resolveDclItem: (input: string, network?: string, tokenId?: string) => {
      const sp = new URLSearchParams({ input })
      if (network) sp.set('network', network)
      if (tokenId) sp.set('tokenId', tokenId)
      return apiFetch<ParsedNftLookupRef>(`/api/dcl/items/resolve?${sp.toString()}`)
    },
    getDclItemHolders: (
      contractAddress: string,
      itemId: string,
      filters: Partial<HoldersFilterState> = {},
      network?: HoldersNetwork,
    ) =>
      apiFetch<DclHoldersResponse>(
        `/api/dcl/items/${encodeURIComponent(contractAddress)}/${encodeURIComponent(itemId)}/holders${buildHoldersQueryString(filters, network)}`,
      ),
    getDclItemHistory: (
      contractAddress: string,
      itemId: string,
      filters: Partial<HistoryFilterState> = {},
      network?: HoldersNetwork,
    ) =>
      apiFetch<DclHistoryResponse>(
        `/api/dcl/items/${encodeURIComponent(contractAddress)}/${encodeURIComponent(itemId)}/history${buildHistoryQueryString(filters, network)}`,
      ),
    refreshDclItem: (contractAddress: string, itemId: string, network?: HoldersNetwork) => {
      const qs = network && network !== 'MATIC' ? `?network=${encodeURIComponent(network)}` : ''
      return apiFetch<DclItemRefreshResponse>(
        `/api/dcl/items/${encodeURIComponent(contractAddress)}/${encodeURIComponent(itemId)}/refresh${qs}`,
        { method: 'POST', userAction: true, body: JSON.stringify(network && network !== 'MATIC' ? { network } : {}) },
      )
    },
    downloadDclItemCsv: (
      contractAddress: string,
      itemId: string,
      view: 'holders' | 'history',
      holdersFilters: HoldersFilterState,
      historyFilters: HistoryFilterState,
      network?: HoldersNetwork,
    ) =>
      downloadBlob(
        buildExportCsvPath(contractAddress, itemId, view, holdersFilters, historyFilters, network),
        `nft-${itemId}-${view}.csv`,
      ),
    // Item Holders Allowlist Snapshots & Shareable Eligibility (LIV-332)
    createDclHolderSnapshot: (
      contractAddress: string,
      itemId: string,
      body: Record<string, unknown>,
      network?: HoldersNetwork,
    ) => {
      const payload = network && network !== 'MATIC' ? { ...body, network } : body
      return apiFetch<{ snapshot: DclHolderSnapshotDto }>(
        `/api/dcl/items/${encodeURIComponent(contractAddress)}/${encodeURIComponent(itemId)}/snapshots`,
        { method: 'POST', userAction: true, body: JSON.stringify(payload) },
      )
    },
    listDclHolderSnapshots: (opts?: { network?: string; contractAddress?: string; itemId?: string }) => {
      const sp = new URLSearchParams()
      if (opts?.network) sp.set('network', opts.network)
      if (opts?.contractAddress) sp.set('contractAddress', opts.contractAddress)
      if (opts?.itemId) sp.set('itemId', opts.itemId)
      const qs = sp.toString()
      return apiFetch<{ snapshots: DclHolderSnapshotDto[] }>(`/api/dcl/snapshots${qs ? `?${qs}` : ''}`)
    },
    updateDclHolderSnapshot: (
      snapshotId: string,
      patch: { title?: string; isPublic?: boolean; publicMode?: DclHolderSnapshotPublicMode; rotateSlug?: boolean },
    ) =>
      apiFetch<{ snapshot: DclHolderSnapshotDto }>(
        `/api/dcl/snapshots/${encodeURIComponent(snapshotId)}`,
        { method: 'PATCH', userAction: true, body: JSON.stringify(patch) },
      ),
    revokeDclHolderSnapshot: (snapshotId: string) =>
      apiFetch<{ revoked: true }>(
        `/api/dcl/snapshots/${encodeURIComponent(snapshotId)}`,
        { method: 'DELETE', userAction: true },
      ),
    /** LIV-37: the getting-started checklist. */
    getOnboarding: () => apiFetch<Onboarding>('/api/me/onboarding'),
    dismissOnboarding: (dismissed: boolean) => apiFetch<Onboarding>('/api/me/onboarding/dismiss', { method: 'POST', body: JSON.stringify({ dismissed }) }),
    getOnboardingFunnel: (days = 90) => apiFetch<OnboardingFunnel>(`/api/admin/onboarding?days=${days}`),
    getSceneHealth: (sceneId: string) => apiFetch<SceneHealth>(`/api/scenes/${sceneId}/health`),
    getPresetRules: (presetId: string) => apiFetch<{ rules: SceneRule[]; limit: number }>(`/api/presets/${presetId}/rules`),
    createRule: (presetId: string, rule: { name?: string; trigger: RuleTrigger; actions: RuleAction[] }) =>
      apiFetch<{ rule: SceneRule }>(`/api/presets/${presetId}/rules`, { method: 'POST', body: JSON.stringify(rule) }),
    updateRule: (ruleId: string, patch: Partial<Pick<SceneRule, 'name' | 'enabled' | 'trigger' | 'actions'>>) =>
      apiFetch<{ rule: SceneRule }>(`/api/rules/${ruleId}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    deleteRule: (ruleId: string) => apiFetch(`/api/rules/${ruleId}`, { method: 'DELETE' }),
    getSceneState: (sceneId: string) =>
      apiFetch<{ state: Record<string, unknown>; writes: 'staff' | 'everyone'; limits: { keys: number; valueBytes: number } }>(`/api/scenes/${sceneId}/state`),
    deleteSceneStateKey: (sceneId: string, key: string) => apiFetch(`/api/scenes/${sceneId}/state/${encodeURIComponent(key)}`, { method: 'DELETE' }),
    setSceneStateWrites: (sceneId: string, writes: 'staff' | 'everyone') =>
      apiFetch<{ writes: string }>(`/api/scenes/${sceneId}/state-settings`, { method: 'PUT', body: JSON.stringify({ writes }) }),
    getSceneActivity: (sceneId: string, before?: string) =>
      apiFetch<{ entries: SceneActivityEntry[]; more: boolean }>(`/api/scenes/${sceneId}/activity${before ? `?before=${encodeURIComponent(before)}` : ''}`),
    /** `area` limits an editor to part of the scene (LIV-32); left out keeps an editor's area, null removes it. */
    addSceneRole: (sceneId: string, wallet: string, role: 'cohost' | 'editor' | 'viewer', area?: EditArea | null) =>
      apiFetch(`/api/scenes/${sceneId}/roles`, { method: 'POST', body: JSON.stringify(area === undefined ? { wallet, role } : { wallet, role, area }) }),
    removeSceneRole: (sceneId: string, wallet: string) => apiFetch(`/api/scenes/${sceneId}/roles/${wallet}`, { method: 'DELETE' }),
    transferHost: (sceneId: string, wallet: string) =>
      apiFetch<{ host: string }>(`/api/scenes/${sceneId}/transfer-host`, { method: 'POST', body: JSON.stringify({ wallet }) }),

    // Elements
    createElement: (presetId: string, data: Record<string, any>) =>
      apiFetch<{ element: any }>(`/api/presets/${presetId}/elements`, { method: 'POST', userAction: true, body: JSON.stringify(data) }),
    createElementsBatch: (presetId: string, elements: Array<Record<string, any>>) =>
      apiFetch<{ elements: any[] }>(`/api/presets/${presetId}/elements/batch`, { method: 'POST', userAction: true, body: JSON.stringify({ elements }) }),
    updateElement: (id: string, data: Record<string, any>) =>
      apiFetch<{ element: any }>(`/api/elements/${id}`, { method: 'PUT', userAction: true, body: JSON.stringify(data) }),
    duplicateElement: (id: string, opts?: { mode?: 'element' | 'instance'; offset?: { x?: number; y?: number; z?: number } }) =>
      apiFetch<{ element?: any; instance?: any }>(`/api/elements/${id}/duplicate`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(opts ?? {}),
      }),
    deleteElement: (id: string) =>
      apiFetch(`/api/elements/${id}`, { method: 'DELETE' }),

    // Instances
    createInstance: (elementId: string, data: Record<string, any>) =>
      apiFetch<{ instance: any }>(`/api/elements/${elementId}/instances`, { method: 'POST', userAction: true, body: JSON.stringify(data) }),
    duplicateInstance: (
      id: string,
      data?: {
        position?: { x: number; y: number; z: number }
        rotation?: { x: number; y: number; z: number }
        scale?: { x: number; y: number; z: number }
        offset?: { x?: number; y?: number; z?: number }
      },
    ) =>
      apiFetch<{ instance: any }>(`/api/instances/${id}/duplicate`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(data ?? {}),
      }),
    updateInstance: (id: string, data: Record<string, any>) =>
      apiFetch<{ instance: any }>(`/api/instances/${id}`, { method: 'PUT', userAction: true, body: JSON.stringify(data) }),
    deleteInstance: (id: string) =>
      apiFetch(`/api/instances/${id}`, { method: 'DELETE' }),
    deleteElementInstances: (elementId: string) =>
      apiFetch<{ deleted: number }>(`/api/elements/${elementId}/instances`, { method: 'DELETE' }),

    // Media
    getMedia: () => apiFetch<{ assets: any[] }>('/api/media'),
    uploadMedia: (
      filename: string,
      contentType: string,
      data: string,
      metadata?: Record<string, unknown>,
      folderId?: string | null,
    ) =>
      apiFetch<{ asset: any }>('/api/media/upload', {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({
          filename,
          contentType,
          data,
          ...(metadata ? { metadata } : {}),
          ...(folderId ? { folderId } : {}),
        }),
      }),

    // Library Folders (nested folders & subfolders for media and 3D models)
    getLibraryFolders: () =>
      apiFetch<{
        folders: Array<{
          id: string
          parentId: string | null
          name: string
          createdAt: string
          updatedAt: string
        }>
      }>('/api/library/folders'),
    createLibraryFolder: (name: string, parentId?: string | null) =>
      apiFetch<{
        folder: { id: string; parentId: string | null; name: string; createdAt: string; updatedAt: string }
      }>('/api/library/folders', {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({ name, parentId: parentId ?? null }),
      }),
    updateLibraryFolder: (folderId: string, data: { name?: string; parentId?: string | null }) =>
      apiFetch<{
        folder: { id: string; parentId: string | null; name: string; createdAt: string; updatedAt: string }
      }>(`/api/library/folders/${encodeURIComponent(folderId)}`, {
        method: 'PATCH',
        userAction: true,
        body: JSON.stringify(data),
      }),
    deleteLibraryFolder: (folderId: string) =>
      apiFetch<{ deletedId: string; movedToParentId: string | null }>(
        `/api/library/folders/${encodeURIComponent(folderId)}`,
        { method: 'DELETE', userAction: true },
      ),
    moveLibraryItems: (payload: { mediaIds?: string[]; assetIds?: string[]; folderId: string | null }) =>
      apiFetch<{ movedMedia: number; movedAssets: number; folderId: string | null; folderPath: string }>(
        '/api/library/folders/move',
        {
          method: 'POST',
          userAction: true,
          body: JSON.stringify(payload),
        },
      ),
    getAiMediaConfig: () =>
      apiFetch<{
        imageEnabled: boolean
        videoEnabled: boolean
        imageProvider: string | null
        imageModel: string | null
        videoProvider: string | null
        videoModel: string | null
        imageProviders?: Array<{ id: string; label: string; model: string }>
        videoProviders?: Array<{ id: string; label: string; model: string }>
        presets: Array<{ id: 'screen' | 'billboard' | 'beat' | 'vertical' | 'texture'; aspectRatio: string; width: number; height: number; supportsVideo: boolean }>
        pricing: { imageCents: number; videoCents: number; maxVariants: number; trialVideoAllowed: boolean }
        account: { trial: boolean; isAdmin: boolean; creditCents: number; used: number; limit: number; remaining: number }
      }>('/api/media/generate/config'),
    generateAiMedia: (data: {
      kind?: 'image' | 'video'
      prompt: string
      preset?: 'screen' | 'billboard' | 'beat' | 'vertical' | 'texture'
      style?: string
      count?: number
      provider?: string
      referenceAssetId?: string
      autoSave?: boolean
    }) =>
      apiFetch<{
        generation: { id: string; kind: 'image' | 'video'; preset: string; prompt: string; provider: string; model: string; costCents: number; chargedCents: number; generatedAt: string }
        creditCents: number
        candidates: Array<{ id: string; contentType: string; width: number; height: number; sizeBytes: number; dataUrl: string }>
        savedAssets: any[]
      }>('/api/media/generate', {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(data),
      }),
    saveAiMediaCandidates: (generationId: string, candidateIds?: string[]) =>
      apiFetch<{ assets: any[] }>(`/api/media/generate/${encodeURIComponent(generationId)}/save`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(candidateIds ? { candidateIds } : {}),
      }),
    editMediaImage: (
      assetId: string,
      data: {
        operation: 'crop' | 'upscale' | 'remove_background' | 'variations' | 'ai_extend'
        preset?: 'screen' | 'billboard' | 'beat' | 'vertical' | 'og'
        fit?: 'cover' | 'contain'
        tolerance?: number
        prompt?: string
      },
    ) =>
      apiFetch<{ asset: any; chargedCents: number; creditCents?: number }>(`/api/media/${encodeURIComponent(assetId)}/edit`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(data),
      }),
    deleteMedia: (assetId: string) =>
      apiFetch(`/api/media/${assetId}`, { method: 'DELETE' }),
    /** Discover (LIV-90): events on other platforms, and the calendars behind them. */
    getExternalEvents: (query = '') => apiFetch<{ events: import('./discover').DiscoverEvent[]; platforms?: Record<string, number> }>(`/api/external-events${query}`),
    getEventFeeds: () => apiFetch<{ feeds: import('./discover').EventFeed[] }>('/api/event-feeds'),
    addEventFeed: (body: { name: string; url: string; platform: string }) =>
      apiFetch<{ feed: import('./discover').EventFeed; events: number }>('/api/event-feeds', { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    setEventFeedPublic: (id: string, isPublic: boolean) => apiFetch(`/api/event-feeds/${id}`, { method: 'PATCH', userAction: true, body: JSON.stringify({ public: isPublic }) }),
    deleteEventFeed: (id: string) => apiFetch(`/api/event-feeds/${id}`, { method: 'DELETE' }),
    createEventFromListing: (externalEventId: string) => apiFetch<{ event: any }>(`/api/external-events/${externalEventId}/create-event`, { method: 'POST', userAction: true }),
    getEventListings: (eventId: string) => apiFetch<{ links: import('./discover').ListingLink[] }>(`/api/events/${eventId}/external-links`),
    linkEventListing: (eventId: string, body: { externalEventId?: string; url?: string; relation?: string; platform?: string; manual?: boolean }) => apiFetch(`/api/events/${eventId}/external-links`, { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    unlinkEventListing: (eventId: string, linkId: string) => apiFetch(`/api/events/${eventId}/external-links/${linkId}`, { method: 'DELETE' }),
    matchEventListing: (eventId: string, linkId: string) => apiFetch(`/api/events/${eventId}/external-links/${linkId}/match`, { method: 'POST', userAction: true }),
    getEventListing: (eventId: string) => apiFetch<import('./whats-on').EventListing>(`/api/events/${eventId}/listing`),
    setEventListing: (eventId: string, body: { listed?: boolean; goUrl?: string }) => apiFetch<import('./whats-on').EventListing>(`/api/events/${eventId}/listing`, { method: 'PUT', userAction: true, body: JSON.stringify(body) }),
    getDclPublish: (eventId: string) => apiFetch<import('./dcl-events').DclPublishPrep>(`/api/events/${eventId}/decentraland`),
    publishToDcl: (eventId: string, headers: Record<string, string>) => apiFetch<{ published: { externalId: string; status: string; url: string | null } }>(`/api/events/${eventId}/decentraland`, { method: 'POST', userAction: true, body: JSON.stringify({ headers }) }),
    updateDclEvent: (eventId: string, headers: Record<string, string>) => apiFetch<{ published: { externalId: string; status: string; url: string | null; needsModeration: boolean } }>(`/api/events/${eventId}/decentraland`, { method: 'PATCH', userAction: true, body: JSON.stringify({ headers }) }),
    keepEventListing: (eventId: string, linkId: string) => apiFetch(`/api/events/${eventId}/external-links/${linkId}/keep`, { method: 'POST', userAction: true }),
    /** Community streams (LIV-163). */
    listCommunityStreams: (maxRating?: string) => apiFetch<{ streams: import('@virvixr/shared').CommunityStreamListing[] }>(`/api/community-streams${maxRating ? `?maxRating=${encodeURIComponent(maxRating)}` : ''}`),
    myCommunityStreams: () => apiFetch<{ streams: import('./community-streams').MyCommunityStream[] }>('/api/community-streams/mine'),
    submitCommunityStream: (body: Record<string, unknown>) =>
      apiFetch<{ stream: import('./community-streams').MyCommunityStream }>('/api/community-streams', { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    editCommunityStream: (id: string, body: Record<string, unknown>) =>
      apiFetch<{ stream: import('./community-streams').MyCommunityStream }>(`/api/community-streams/${id}`, { method: 'PATCH', userAction: true, body: JSON.stringify(body) }),
    withdrawCommunityStream: (id: string) =>
      apiFetch<{ stream: import('./community-streams').MyCommunityStream }>(`/api/community-streams/${id}/withdraw`, { method: 'POST', userAction: true }),
    getCommunityQueue: () => apiFetch<{ queue: import('./community-streams').QueuedCommunityStream[] }>('/api/admin/community-streams'),
    reviewCommunityStream: (id: string, action: 'approve' | 'reject' | 'changes' | 'suspend', note: string) =>
      apiFetch<{ stream: import('./community-streams').MyCommunityStream }>(`/api/admin/community-streams/${id}/review`, { method: 'POST', userAction: true, body: JSON.stringify({ action, note }) }),
    /** Captions for a video (LIV-42): one WebVTT or SRT file per language, sent as text. */
    addCaption: (assetId: string, body: { lang: string; label: string; text: string }) =>
      apiFetch<{ caption: import('./captions').CaptionTrackRow }>(`/api/media/${assetId}/captions`, { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    deleteCaption: (assetId: string, captionId: string) =>
      apiFetch(`/api/media/${assetId}/captions/${captionId}`, { method: 'DELETE' }),
    /** Scheduled showings on a video screen (LIV-87). */
    getShowings: (elementId: string) => apiFetch<{ showings: import('./showings').Showing[]; events?: import('./showings').ShowingEvent[] }>(`/api/elements/${elementId}/showings`),
    createShowing: (elementId: string, body: Record<string, unknown>) =>
      apiFetch<{ showing: import('./showings').Showing }>(`/api/elements/${elementId}/showings`, { method: 'POST', body: JSON.stringify(body) }),
    updateShowing: (showingId: string, body: Record<string, unknown>) =>
      apiFetch<{ showing: import('./showings').Showing }>(`/api/showings/${showingId}`, { method: 'PATCH', body: JSON.stringify(body) }),
    deleteShowing: (showingId: string) => apiFetch<void>(`/api/showings/${showingId}`, { method: 'DELETE' }),
    /** Host controls for single shows: delay the next by `minutes`, end the one on now, or play the programme now. */
    controlShowing: (showingId: string, control: 'delay' | 'end' | 'play-now', minutes?: number) =>
      apiFetch<{ showing: import('./showings').Showing }>(`/api/showings/${showingId}/${control}`, { method: 'POST', body: JSON.stringify(control === 'delay' ? { minutes } : {}) }),
    /** Scheduled presets (LIV-86). */
    getPresetSchedules: (sceneId: string) =>
      apiFetch<{ schedules: import('./preset-schedules').PresetSchedule[]; runs: import('./preset-schedules').ScheduleRun[]; status: import('./preset-schedules').LiveStatus; week: import('./preset-schedules').WeekOccurrence[] }>(`/api/scenes/${sceneId}/preset-schedules`),
    createPresetSchedule: (sceneId: string, body: Record<string, unknown>) =>
      apiFetch<{ schedule: import('./preset-schedules').PresetSchedule }>(`/api/scenes/${sceneId}/preset-schedules`, { method: 'POST', body: JSON.stringify(body) }),
    updatePresetSchedule: (scheduleId: string, body: Record<string, unknown>) =>
      apiFetch<{ schedule: import('./preset-schedules').PresetSchedule }>(`/api/preset-schedules/${scheduleId}`, { method: 'PATCH', body: JSON.stringify(body) }),
    deletePresetSchedule: (scheduleId: string) => apiFetch<void>(`/api/preset-schedules/${scheduleId}`, { method: 'DELETE' }),
    /** Skip one upcoming run (the next one when `occurrenceStart` is left out). */
    skipPresetScheduleRun: (scheduleId: string, occurrenceStart?: string) =>
      apiFetch<{ skipped: string; schedule: import('./preset-schedules').PresetSchedule }>(`/api/preset-schedules/${scheduleId}/skip`, { method: 'POST', body: JSON.stringify(occurrenceStart ? { occurrenceStart } : {}) }),
    unskipPresetScheduleRun: (scheduleId: string, occurrenceStart: string) =>
      apiFetch<{ schedule: import('./preset-schedules').PresetSchedule }>(`/api/preset-schedules/${scheduleId}/skip?occurrenceStart=${encodeURIComponent(occurrenceStart)}`, { method: 'DELETE' }),
    /** Scene presets (LIV-84): blank, or a copy of `fromPresetId`. */
    createPreset: (sceneId: string, body: { name: string; fromPresetId?: string }) =>
      apiFetch<{ preset: { id: string; name: string } }>(`/api/scenes/${sceneId}/presets`, { method: 'POST', body: JSON.stringify(body) }),
    renamePreset: (presetId: string, name: string) =>
      apiFetch<{ preset: { id: string; name: string } }>(`/api/presets/${presetId}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
    deletePreset: (presetId: string) => apiFetch<void>(`/api/presets/${presetId}`, { method: 'DELETE' }),
    activatePreset: (presetId: string) =>
      apiFetch<{ activePresetId: string }>(`/api/presets/${presetId}/activate`, { method: 'POST' }),
    /** Self-hosted branding (instance admins). undefined keeps a field, null clears it; images are base64. */
    updateBranding: (body: { name?: string | null; logo?: string | null; favicon?: string | null }) =>
      apiFetch<{ name: string | null; logoUrl: string | null; faviconUrl: string | null }>('/api/instance/branding', { method: 'PUT', userAction: true, body: JSON.stringify(body) }),
    resetBranding: () => apiFetch<void>('/api/instance/branding', { method: 'DELETE' }),
    getDclStream: (sceneId: string) => apiFetch<import('./dcl-stream').DclStreamState>(`/api/scenes/${sceneId}/dcl-stream`),
    getSceneCodePreviews: (sceneId: string) => apiFetch<{ available: boolean; previews: import('./scene-code').CodePreview[] }>(`/api/scenes/${sceneId}/code/previews`),
    startSceneCodePreview: (sceneId: string, version: number) => apiFetch<{ preview: import('./scene-code').CodePreview }>(`/api/scenes/${sceneId}/code/versions/${version}/preview`, { method: 'POST', userAction: true }),
    endSceneCodePreview: (sceneId: string, previewId: string) => apiFetch<void>(`/api/scenes/${sceneId}/code/previews/${previewId}`, { method: 'DELETE', userAction: true }),
    setSceneCodeLive: (sceneId: string, version: number | null) => apiFetch<{ live: number | null }>(`/api/scenes/${sceneId}/code/live`, { method: 'POST', userAction: true, body: JSON.stringify({ version }) }),
    getSceneCode: (sceneId: string) => apiFetch<import('./scene-code').SceneCode>(`/api/scenes/${sceneId}/code`),
    getSceneCodeVersions: (sceneId: string) => apiFetch<{ versions: import('./scene-code').CodeVersion[] }>(`/api/scenes/${sceneId}/code/versions`),
    getSceneCodeVersion: (sceneId: string, version: number) => apiFetch<{ version: import('./scene-code').CodeVersion }>(`/api/scenes/${sceneId}/code/versions/${version}`),
    saveSceneCode: (sceneId: string, body: { files: Record<string, string>; message: string }) => apiFetch<{ version: import('./scene-code').CodeVersion }>(`/api/scenes/${sceneId}/code`, { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    getSceneStreams: (sceneId: string) =>
      apiFetch<{ streams: import('./streams').SceneStream[] }>(`/api/scenes/${sceneId}/streams`),
    /** Current Images & Video names for media URLs placed in a scene (a playlist stores URLs only). */
    getMediaNames: (sceneId: string, urls: string[]) =>
      apiFetch<MediaNames>(`/api/scenes/${sceneId}/media-names`, { method: 'POST', body: JSON.stringify({ urls }) }),

    // Organizations
    getOrgs: () => apiFetch<{ organizations: import('./orgs').OrgSummary[] }>('/api/orgs'),
    createOrg: (name: string) => apiFetch<{ organization: import('./orgs').OrgSummary }>('/api/orgs', { method: 'POST', body: JSON.stringify({ name }) }),
    getOrgMembers: (orgId: string) => apiFetch<{ members: import('./orgs').OrgMember[] }>(`/api/orgs/${orgId}/members`),
    inviteToOrg: (orgId: string, email: string, role?: string) => apiFetch<{ invite: any }>(`/api/orgs/${orgId}/invites`, { method: 'POST', body: JSON.stringify({ email, role }) }),
    removeOrgMember: (orgId: string, userId: string) => apiFetch(`/api/orgs/${orgId}/members/${userId}`, { method: 'DELETE' }),
    setActiveOrg: (orgId: string) => apiFetch<{ activeOrgId: string }>(`/api/orgs/${orgId}/active`, { method: 'PUT' }),
    acceptInvite: (token: string) => apiFetch<{ accepted: boolean; orgId: string }>('/api/orgs/accept-invite', { method: 'POST', body: JSON.stringify({ token }) }),

    // Platform Hooks
    getHooks: () => apiFetch<{ hooks: any[] }>('/api/hooks'),
    deleteHook: (hookId: string) => apiFetch(`/api/hooks/${hookId}`, { method: 'DELETE' }),

    // API Keys
    getApiKeys: () => apiFetch<{ keys: any[] }>('/api/keys'),
    /** The key comes back once, with its row's fields; `access: 'read'` makes a read-only key (LIV-170). */
    createApiKey: (name: string, access: 'read' | 'full' = 'full', sceneIds: string[] = []) =>
      apiFetch<{ id: string; name: string; key: string; keyPrefix: string; expiresAt: string | null; createdAt: string; access: 'read' | 'full'; sceneIds: string[] }>('/api/keys', {
        method: 'POST', body: JSON.stringify({ name, access, ...(sceneIds.length ? { sceneIds } : {}) }),
      }),
    deleteApiKey: (keyId: string) => apiFetch(`/api/keys/${keyId}`, { method: 'DELETE' }),
    /** LIV-39: the account's webhooks. The secret comes back once, when one is made. */
    getWebhooks: () => apiFetch<{ webhooks: Webhook[]; events: string[] }>('/api/webhooks'),
    createWebhook: (url: string, events: string[]) =>
      apiFetch<{ webhook: Webhook; secret: string }>('/api/webhooks', { method: 'POST', body: JSON.stringify({ url, events }) }),
    deleteWebhook: (id: string) => apiFetch<void>(`/api/webhooks/${id}`, { method: 'DELETE' }),
    testWebhook: (id: string) => apiFetch<{ delivery: WebhookDelivery | null }>(`/api/webhooks/${id}/test`, { method: 'POST' }),
    getWebhookDeliveries: (id: string) => apiFetch<{ deliveries: WebhookDelivery[] }>(`/api/webhooks/${id}/deliveries`),
    /** LIV-170 & LIV-307: approve an MCP OAuth or "Sign in with Virvi" OIDC request; reply is where to redirect the browser. */
    approveOAuth: (body: {
      clientId: string
      redirectUri: string
      codeChallenge?: string | null
      codeChallengeMethod?: 'S256'
      state: string | null
      access?: 'read' | 'full'
      sceneIds?: string[]
      scopes?: string[]
      nonce?: string | null
    }) =>
      apiFetch<{ redirect: string }>('/api/oauth/authorize', {
        method: 'POST',
        body: JSON.stringify({
          ...body,
          codeChallenge: body.codeChallenge ?? undefined,
          codeChallengeMethod: body.codeChallenge ? 'S256' : undefined,
          state: body.state ?? undefined,
          nonce: body.nonce ?? undefined,
        }),
      }),
    /** LIV-307: Developer OAuth / "Sign in with Virvi" OIDC Apps CRUD & Connected Sign-In Grants. */
    getOAuthApps: () =>
      apiFetch<{
        apps: Array<{
          id: string
          clientId: string
          name: string
          description: string | null
          homepageUrl: string | null
          logoUrl: string | null
          clientType: 'public' | 'confidential'
          clientSecretPrefix: string | null
          redirectUris: string[]
          allowedScopes: string[]
          createdAt: string
          updatedAt: string
        }>
        discoveryUrl: string
        jwksUrl: string
        supportedScopes: string[]
      }>('/api/oauth/apps'),
    createOAuthApp: (body: {
      name: string
      description?: string
      homepageUrl?: string
      logoUrl?: string
      clientType: 'public' | 'confidential'
      redirectUris: string[]
      allowedScopes: string[]
    }) =>
      apiFetch<{
        app: {
          id: string
          clientId: string
          name: string
          description: string | null
          homepageUrl: string | null
          logoUrl: string | null
          clientType: 'public' | 'confidential'
          clientSecretPrefix: string | null
          redirectUris: string[]
          allowedScopes: string[]
          createdAt: string
          updatedAt: string
        }
        clientSecret: string | null
      }>('/api/oauth/apps', { method: 'POST', body: JSON.stringify(body) }),
    updateOAuthApp: (
      id: string,
      body: {
        name?: string
        description?: string
        homepageUrl?: string
        logoUrl?: string
        redirectUris?: string[]
        allowedScopes?: string[]
      },
    ) =>
      apiFetch<{
        app: {
          id: string
          clientId: string
          name: string
          description: string | null
          homepageUrl: string | null
          logoUrl: string | null
          clientType: 'public' | 'confidential'
          clientSecretPrefix: string | null
          redirectUris: string[]
          allowedScopes: string[]
          createdAt: string
          updatedAt: string
        }
      }>(`/api/oauth/apps/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) }),
    rotateOAuthAppSecret: (id: string) =>
      apiFetch<{ clientSecret: string; clientSecretPrefix: string }>(`/api/oauth/apps/${encodeURIComponent(id)}/rotate-secret`, { method: 'POST' }),
    deleteOAuthApp: (id: string) =>
      apiFetch<{ deleted: boolean }>(`/api/oauth/apps/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    getOAuthGrants: () =>
      apiFetch<{
        grants: Array<{
          clientId: string
          appName: string
          homepageUrl: string | null
          scopes: string[]
          firstConnectedAt: string
          lastUsedAt: string | null
        }>
      }>('/api/oauth/grants'),
    revokeOAuthGrant: (clientId: string) =>
      apiFetch<{ revoked: boolean; count: number }>(`/api/oauth/grants/${encodeURIComponent(clientId)}`, { method: 'DELETE' }),
    /** LIV-170: the key's recent MCP tool calls, newest first. */
    getApiKeyCalls: (keyId: string) =>
      apiFetch<{ calls: Array<{ tool: string; sceneId: string | null; sceneName: string | null; ok: boolean; error: string | null; at: string }> }>(`/api/keys/${keyId}/calls`),

    // Analytics (locations)
    getAnalyticsLocations: () => apiFetch<{ scenes: AnalyticsLocation[] }>('/api/analytics/locations'),
    getAnalyticsSummary: (id: string, q: AnalyticsRangeQuery) =>
      apiFetch<AnalyticsSummary>(`/api/analytics/locations/${id}/summary?${new URLSearchParams({ ...q })}`),
    getAnalyticsTimeseries: (id: string, q: AnalyticsRangeQuery & { bucket: 'hour' | 'day' }) =>
      apiFetch<{ points: TimeseriesPoint[] }>(`/api/analytics/locations/${id}/timeseries?${new URLSearchParams({ ...q })}`),
    getAnalyticsLive: (id: string) => apiFetch<LiveData>(`/api/analytics/locations/${id}/live`),
    getAnalyticsHeatmap: async (id: string, q: AnalyticsRangeQuery): Promise<HeatmapData> => {
      const r = await apiFetch<{ cells: HeatCell[]; heatmap3d?: boolean }>(`/api/analytics/locations/${id}/heatmap?${new URLSearchParams({ ...q })}`)
      return { cells: r.cells, heatmap3d: r.heatmap3d === true }
    },
    getAnalyticsLayout: (id: string) => apiFetch<{ layout: { items: LayoutItem[] } | null }>(`/api/analytics/locations/${id}/layout`),
    getAnalyticsSessions: (id: string, cursor?: string) => {
      const query = new URLSearchParams({ limit: '50' })
      if (cursor) query.set('cursor', cursor)
      return apiFetch<{ sessions: AnalyticsSession[]; nextCursor: string | null }>(`/api/analytics/locations/${id}/sessions?${query}`)
    },
    setAnalyticsWalletVisibility: (id: string, on: boolean) =>
      apiFetch<{ scene: { id: string; walletVisibility: boolean } }>(`/api/analytics/locations/${id}`, { method: 'PATCH', body: JSON.stringify({ walletVisibility: on }) }),

    // Automatic giveaways (Drops, LIV-194)
    getGiveawayAvailability: () => apiFetch<GiveawayAvailability>('/api/giveaways/availability'),
    getGiveaways: () => apiFetch<{ giveaways: GiveawaySummary[] }>('/api/giveaways'),
    getGiveaway: (id: string) => apiFetch<HostGiveaway>(`/api/giveaways/${encodeURIComponent(id)}`),
    createGiveaway: (data: { name: string; chain?: GiveawayChain; allowlistSnapshotId?: string | null }) =>
      apiFetch<{ giveaway: GiveawaySummary }>('/api/giveaways', { method: 'POST', userAction: true, body: JSON.stringify(data) }),
    updateGiveaway: (id: string, data: { name?: string; enabled?: boolean; startsAt?: string | null; endsAt?: string | null; claimCap?: number | null; minPresentSeconds?: number; allowlistSnapshotId?: string | null }) =>
      apiFetch<HostGiveaway>(`/api/giveaways/${encodeURIComponent(id)}`, { method: 'PATCH', userAction: true, body: JSON.stringify(data) }),
    deleteGiveaway: (id: string) =>
      apiFetch<{ id: string; deleteState: 'returning' }>(`/api/giveaways/${encodeURIComponent(id)}`, { method: 'DELETE', userAction: true }),
    /** The items the giveaway's owner can give away on its chain (an admin acting on it sees the owner's). */
    getGiveawayCreatorItems: (giveawayId: string) =>
      apiFetch<{ items: GiveawayCreatorItem[] }>(`/api/giveaways/creator-items?giveawayId=${encodeURIComponent(giveawayId)}`),
    setGiveawayItems: (id: string, items: { contractAddress: string; itemId: string }[]) =>
      apiFetch<HostGiveaway>(`/api/giveaways/${encodeURIComponent(id)}/items`, { method: 'PUT', userAction: true, body: JSON.stringify({ items }) }),
    setGiveawayScenes: (id: string, sceneIds: string[]) =>
      apiFetch<HostGiveaway>(`/api/giveaways/${encodeURIComponent(id)}/scenes`, { method: 'PUT', userAction: true, body: JSON.stringify({ sceneIds }) }),
    getGiveawayClaims: (id: string, cursor?: string | null) =>
      apiFetch<GiveawayClaimsPage>(`/api/giveaways/${encodeURIComponent(id)}/claims${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`),
    sendBackGiveaway: (id: string, toWallet: string) =>
      apiFetch<GiveawaySendBack>(`/api/giveaways/${encodeURIComponent(id)}/send-back`, { method: 'POST', userAction: true, body: JSON.stringify({ toWallet }) }),
    /** The wallets this giveaway's POL can go back to: its owner's verified wallets (an admin acting on it sees the owner's). */
    getGiveawaySendBackWallets: (id: string) =>
      apiFetch<{ wallets: string[] }>(`/api/giveaways/${encodeURIComponent(id)}/send-back-wallets`),

    // Account
    updateProfile: (displayName: string) =>
      apiFetch<{ user: any }>('/api/auth/profile', { method: 'PUT', userAction: true, body: JSON.stringify({ displayName }) }),
    getLocale: () => apiFetch<{ locale: string | null }>('/api/auth/locale'),
    updateLocale: (locale: string | null) =>
      apiFetch<{ locale: string | null }>('/api/auth/locale', { method: 'PUT', userAction: true, body: JSON.stringify({ locale }) }),
    changePassword: (currentPassword: string, newPassword: string) =>
      apiFetch<{ success: boolean }>('/api/auth/password', { method: 'PUT', body: JSON.stringify({ currentPassword, newPassword }) }),
    // Email verification (LIV-161)
    getEmailStatus: () => apiFetch<EmailStatus>('/api/auth/email'),
    resendEmailVerification: () => apiFetch<EmailStatus>('/api/auth/email/resend', { method: 'POST', userAction: true }),
    // Terms of Service agreement
    getTermsStatus: () => apiFetch<TermsStatus>('/api/auth/terms'),
    acceptTerms: (version: string) =>
      apiFetch<TermsStatus>('/api/auth/terms', { method: 'POST', body: JSON.stringify({ version }), userAction: true }),
    // The dashboard privacy notice (GDPR notice)
    getPrivacyStatus: () => apiFetch<PrivacyStatus>('/api/auth/privacy'),
    decidePrivacy: (decision: PrivacyDecision, via: PrivacyDecisionVia) =>
      apiFetch<PrivacyStatus>('/api/auth/privacy', { method: 'POST', body: JSON.stringify({ decision, version: PRIVACY_NOTICE_VERSION, via }), userAction: true }),
    // Account-wide default for the in-scene "Privacy" button
    getPrivacyButtonDefault: () => apiFetch<{ privacyButton: PrivacyButtonConfig; customized: boolean }>('/api/auth/privacy-button'),
    updatePrivacyButtonDefault: (privacyButton: PrivacyButtonConfig | null) =>
      apiFetch<{ privacyButton: PrivacyButtonConfig; customized: boolean }>('/api/auth/privacy-button', {
        method: 'PUT',
        body: JSON.stringify({ privacyButton }),
        userAction: true,
      }),
    /** Whether deleting the account asks for its password or for the typed DELETE. */
    getAccount: () => apiFetch<{ hasPassword: boolean }>('/api/auth/account'),
    getLinkedAccounts: () =>
      apiFetch<{
        discord: { id: string; username: string | null } | null
        google: { email: string | null } | null
        apple: boolean
        providers: { discord: boolean; google: boolean; apple: boolean }
      }>('/api/auth/linked-accounts'),
    startDiscordLink: (returnTo = '/settings') =>
      apiFetch<{ url: string }>('/api/auth/discord/link/start', {
        method: 'POST',
        body: JSON.stringify({ returnTo }),
        userAction: true,
      }),
    unlinkDiscord: () =>
      apiFetch<{ disconnected: boolean }>('/api/auth/discord/link', {
        method: 'DELETE',
        userAction: true,
      }),
    deleteAccount: (body: { password?: string; confirm?: string }) =>
      apiFetch('/api/auth/account', { method: 'DELETE', body: JSON.stringify(body) }),

    // Admin
    getAdminStats: () => apiFetch<{
      totalUsers: number; trialGuests?: number; totalOrgs: number; totalScenes: number;
      totalMedia: number; totalStorageBytes: number;
      activeSubscriptionsByTier: Record<string, number>;
    }>('/api/admin/stats'),
    getAdminUsers: (params?: { limit?: number; offset?: number; search?: string }) => {
      const query = new URLSearchParams()
      if (params?.limit) query.set('limit', String(params.limit))
      if (params?.offset) query.set('offset', String(params.offset))
      if (params?.search) query.set('search', params.search)
      const qs = query.toString()
      return apiFetch<{ users: any[]; total: number; limit: number; offset: number }>(
        `/api/admin/users${qs ? `?${qs}` : ''}`,
      )
    },
    getAdminUser: (id: string) => apiFetch<{ user: any; subscription: any }>(`/api/admin/users/${id}`),
    updateUserRole: (userId: string, role: string) =>
      apiFetch<{ user: any }>(`/api/admin/users/${userId}/role`, { method: 'PUT', body: JSON.stringify({ role }) }),
    deleteUser: (userId: string) =>
      apiFetch(`/api/admin/users/${userId}`, { method: 'DELETE' }),
    // LIV-34: warn, suspend and lift a suspension (each with a reason the person sees)
    warnUser: (userId: string, reason: string) => apiFetch<{ warned: true }>(`/api/admin/users/${userId}/warn`, { method: 'POST', userAction: true, body: JSON.stringify({ reason }) }),
    suspendUser: (userId: string, reason: string) => apiFetch<{ suspended: true; suspendedAt: string }>(`/api/admin/users/${userId}/suspend`, { method: 'POST', userAction: true, body: JSON.stringify({ reason }) }),
    unsuspendUser: (userId: string) => apiFetch<{ suspended: false }>(`/api/admin/users/${userId}/unsuspend`, { method: 'POST', userAction: true }),
    getAdminOrgs: (params?: { limit?: number; offset?: number; search?: string }) => {
      const query = new URLSearchParams()
      if (params?.limit) query.set('limit', String(params.limit))
      if (params?.offset) query.set('offset', String(params.offset))
      if (params?.search) query.set('search', params.search)
      const qs = query.toString()
      return apiFetch<{ organizations: any[]; total: number; limit: number; offset: number }>(
        `/api/admin/orgs${qs ? `?${qs}` : ''}`,
      )
    },
    deleteOrg: (orgId: string) =>
      apiFetch(`/api/admin/orgs/${orgId}`, { method: 'DELETE' }),

    // Billing
    getBillingUsage: () => apiFetch<{ tier: string; limits: any; usage: any }>('/api/billing/usage'),
    getBillingSubscription: () => apiFetch<{ tier: string; status: string; billingEnabled?: boolean; limits: any; items?: Array<{ key: string; quantity: number }>; stripeSubscriptionId?: string | null }>('/api/billing/subscription'),
    getBillingPlans: () => apiFetch<{ billingEnabled: boolean; plans: Plan[] }>('/api/billing/plans'),
    getBillingCatalogue: () => apiFetch<{
      billingEnabled: boolean
      modularEnabled: boolean
      base: { key: string; label: string; limits: any; features: Record<string, boolean>; price: { amountCents: number; currency: string; interval: string | null } | null; available: boolean } | null
      addons: Array<{ key: string; label: string; limits: any; features: Record<string, boolean>; price: { amountCents: number; currency: string; interval: string | null } | null; available: boolean }>
      bundles: Array<{ key: string; label: string; items: Array<{ key: string; quantity: number }>; limits: any; features: Record<string, boolean>; price: { amountCents: number; currency: string; interval: string | null } | null; available: boolean }>
    }>('/api/billing/catalogue'),
    createCheckout: (tier: 'creator' | 'pro' | 'studio') => apiFetch<{ url: string }>('/api/billing/checkout', { method: 'POST', userAction: true, body: JSON.stringify({ tier }) }),
    createModularCheckout: (payload: { bundle?: string; items?: Array<{ key: string; quantity: number }> }) =>
      apiFetch<{ url: string }>('/api/billing/checkout', { method: 'POST', userAction: true, body: JSON.stringify(payload) }),
    previewSubscriptionItems: (items: Array<{ key: string; quantity: number }>) =>
      apiFetch<{
        preview: { amountDueCents: number; subtotalCents: number; currency: string; prorationDate: number; lines: Array<{ description: string; amountCents: number; proration: boolean }> }
        resultingLimits: any
        resultingFeatures: Record<string, boolean>
      }>('/api/billing/subscription/preview', { method: 'POST', userAction: true, body: JSON.stringify({ items }) }),
    updateSubscriptionItems: (items: Array<{ key: string; quantity: number }>, prorationDate?: number) =>
      apiFetch<{ tier: string; status: string; limits: any; items?: Array<{ key: string; quantity: number }> }>('/api/billing/subscription/items', {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({ items, ...(prorationDate !== undefined ? { prorationDate } : {}) }),
      }),
    getPortalUrl: () => apiFetch<{ url: string }>('/api/billing/portal', { method: 'POST', body: JSON.stringify({}) }),

    // New Scene Wizard
    getWizardCatalog: () => apiFetch<WizardCatalog>('/api/wizard/catalog'),
    getWizardOptions: () => apiFetch<WizardOptions>('/api/wizard/options'),
    /** 400 (incl. `unmeasured_asset`, `invalid_plot`), 403 `scene_limit_reached`, 422 `over_budget` ({ message, triangles, limit } on err.body). */
    /** The wizard's save. A trial is asked to sign up first; `ctx.sceneName` names the scene on the sheet. */
    bootstrapWizardScene: (data: WizardSceneBody, signUpCtx?: BlockedCtx) =>
      apiFetch<{ sceneId: string }>('/api/wizard/scenes', { method: 'POST', body: JSON.stringify(data), signUpCtx }),

    // Room scans and room sets
    getRoomScans: () => apiFetch<{ scans: RoomScanSummary[] }>('/api/room-scans'),
    roomScanPreviewUrl,
    /** The preview GLB and its triangle count (`X-Triangles`). 422 `too_big`. */
    getRoomScanPreview: async (id: string, options: RoomSetOptions, signal?: AbortSignal): Promise<{ blob: Blob; triangles: number | null }> => {
      const res = await fetch(roomScanPreviewUrl(id, options), { headers: requestHeaders(token, {}), signal })
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
        dropDeadSession(res.status, err)
        throw Object.assign(new Error(err.error || `API error ${res.status}`), { status: res.status, body: err })
      }
      const triangles = Number(res.headers.get('x-triangles'))
      return { blob: await res.blob(), triangles: res.headers.has('x-triangles') && Number.isFinite(triangles) ? triangles : null }
    },
    /** A private library asset made from a scan. 422 `too_big`. */
    createRoomSetAsset: (data: { scanId: string; name: string; options: RoomSetOptions }) =>
      apiFetch<{ asset: any; set: any }>('/api/room-sets/asset', { method: 'POST', body: JSON.stringify(data) }),
    /** 404 unless it's yours. */
    getRoomSet: (id: string) => apiFetch<{ set: RoomSetDetail }>(`/api/room-sets/${encodeURIComponent(id)}`),
    /** Restyle and/or nudge (one per room; `snap` lines doors up first). 409 `scan_deleted`, 422 `too_big`. */
    updateRoomSet: (id: string, data: { options?: Partial<RoomSetOptions>; nudges?: RoomNudge[]; snap?: boolean }) =>
      apiFetch<{ set: Omit<RoomSetDetail, 'rooms'> }>(`/api/room-sets/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(data) }),

    // Decentraland Worlds & Genesis City Land
    getDclNames: () => apiFetch<{ wallets: Array<{ address: string; names: DclWorld[] }> }>('/api/dcl/names'),
    getDclWorld: (world: string) => apiFetch<DclWorld & { owner: boolean; canDeploy?: boolean }>(`/api/dcl/worlds/${encodeURIComponent(world)}`),
    checkDclParcels: (parcels: string[], base?: string) => {
      const qs = new URLSearchParams({ parcels: parcels.join(';') })
      if (base) qs.set('base', base)
      return apiFetch<DclParcelCheck>(`/api/dcl/parcels?${qs}`)
    },
    /** Pass `plot` (and `spawn`) to build a new World scene there, omit both to adopt a live World scene, or pass `kind: 'parcels'` for Genesis City LAND. */
    createDclDestination: (
      data:
        | { sceneId: string; kind?: 'world'; world: string; mode: DclDestinationMode; plot?: Plot; spawn?: { x: number; z: number } }
        | { sceneId: string; kind: 'parcels'; parcels: string[]; base?: string; mode: 'sign'; spawn?: { x: number; z: number } },
    ) =>
      apiFetch<{ destination: DclDestination; replaces?: { parcels: string[] } }>('/api/dcl/destinations', { method: 'POST', userAction: true, body: JSON.stringify(data) }),
    /** The scene's World destinations, self-deployed SDK linked locations, and Worlds set up in-world for it it can adopt. */
    getSceneDclDestinations: (sceneId: string) =>
      apiFetch<{
        destinations: DclDestination[]
        linkedLocations?: DclLinkedLocation[]
        adoptable: Array<{ world: string }>
        otherPlatforms?: Array<'hyperfy' | 'second_life'>
      }>(`/api/scenes/${sceneId}/dcl/destinations`),
    /** Link a self-deployed Decentraland World or Genesis City parcels to this scene without Virvi deploying anything. */
    linkSceneDclLocation: (
      sceneId: string,
      data:
        | { kind: 'world'; world: string; replace?: boolean }
        | { kind: 'parcels'; parcels: string[]; base?: string; replace?: boolean },
    ) =>
      apiFetch<{ linkedLocation: DclLinkedLocation }>(`/api/scenes/${sceneId}/dcl/linked-locations`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(data),
      }),
    worldLayout: (sceneId: string, setupId: string) =>
      apiFetch<WorldLayoutStatus>(`/api/scenes/${sceneId}/dcl/linked-locations/${setupId}/multi-scene`),
    saveWorldLayout: (sceneId: string, setupId: string, layout: WorldLayoutStatus['layout']) =>
      apiFetch<Pick<WorldLayoutStatus, 'layout'>>(`/api/scenes/${sceneId}/dcl/linked-locations/${setupId}/multi-scene`, {
        method: 'PUT', userAction: true, body: JSON.stringify({ layout }),
      }),
    worldRelay: (sceneId: string, setupId: string, signal?: AbortSignal) =>
      apiFetch<WorldRelayStatus>(`/api/scenes/${sceneId}/dcl/linked-locations/${setupId}/multi-scene/relay`, {
        signal, cache: 'no-store',
      }),
    saveWorldRelay: (sceneId: string, setupId: string, enabled: boolean) =>
      apiFetch<WorldRelayStatus>(`/api/scenes/${sceneId}/dcl/linked-locations/${setupId}/multi-scene/relay`, {
        method: 'PUT', userAction: true, body: JSON.stringify({ enabled }),
      }),
    /** Unlink a self-deployed Decentraland World or Genesis City parcels from this scene without touching what is live. */
    unlinkSceneDclLocation: (sceneId: string, setupId: string) =>
      apiFetch<{ ok: true; id: string; locationKey: string; worldName: string | null; baseParcel: string | null }>(
        `/api/scenes/${sceneId}/dcl/linked-locations/${encodeURIComponent(setupId)}`,
        { method: 'DELETE', userAction: true },
      ),
    /**
     * Disconnects the World from its scene: nothing changes in Decentraland. `grantKept`: Virvi still holds the owner's
     * deploy permission there (`message` says how to remove it). 409 `deploy_in_progress`, 409 `not_a_world`, 403 without full access.
     */
    disconnectDclDestination: (id: string) =>
      apiFetch<{ world: string; sceneId: string; grantKept: boolean; message?: string }>(`/api/dcl/destinations/${id}`, { method: 'DELETE' }),
    getDclDestination: (id: string) =>
      apiFetch<{
        destination: DclDestination; kind: 'world' | 'parcels'; parcels: string[]
        /** Genesis City parcels Virvi doesn't redeploy by itself whose layout changed since the last deploy (LIV-135). */
        mapOutOfDate?: boolean
        /** Wallets that may sign this destination's deploys; null when Decentraland couldn't be reached. */
        signers: string[] | null
        pending: DclPendingModel[]; refused: Array<{ name: string; reason: string }>; lastDeployment: DclDeployment | null; warning?: string | null
        liveStatus?: DclLiveStatus
      }>(`/api/dcl/destinations/${id}`),
    /** Genesis City parcels: whether Virvi may be made an operator, and the owner's transactions that do it. */
    getParcelGrant: (id: string) => apiFetch<ParcelGrant>(`/api/dcl/destinations/${id}/parcel-grant`),
    /** Reads the rights fresh. 409 `aetheria_managed`. */
    checkParcelGrant: (id: string) =>
      apiFetch<{ granted: true } | { granted: false; missing: string }>(`/api/dcl/destinations/${id}/parcel-grant/check`, { method: 'POST' }),
    getParcelRevoke: (id: string) => apiFetch<ParcelRevoke>(`/api/dcl/destinations/${id}/parcel-grant/revoke`),
    checkParcelRevoke: (id: string) =>
      apiFetch<{ revoked: boolean; still?: string }>(`/api/dcl/destinations/${id}/parcel-grant/revoke/check`, { method: 'POST' }),
    patchDclDestination: (id: string, data: { mode: DclDestinationMode }) =>
      apiFetch<{ destination: DclDestination; message?: string }>(`/api/dcl/destinations/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    setDclSpawn: (id: string, point: { x: number; z: number }) =>
      apiFetch<{ destination: DclDestination }>(`/api/dcl/destinations/${id}/spawn`, {
        method: 'PATCH', userAction: true, body: JSON.stringify(point),
      }),
    resizeDclDestination: (
      id: string,
      data: { north?: number; south?: number; east?: number; west?: number; shiftContent?: boolean },
    ) =>
      apiFetch<ResizeDclDestinationResult>(`/api/dcl/destinations/${id}/resize`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(data),
      }),
    shiftSceneLayout: (sceneId: string, data: { dx: number; dz: number }) =>
      apiFetch<{ shifted: LayoutShiftSummary }>(`/api/scenes/${sceneId}/shift-layout`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(data),
      }),
    getDclGrant: (id: string) => apiFetch<DclGrantRequests>(`/api/dcl/destinations/${id}/grant`),
    submitDclGrant: (id: string, data: DclSignedSubmission) =>
      apiFetch<{ destination: DclDestination }>(`/api/dcl/destinations/${id}/grant`, { method: 'POST', body: JSON.stringify(data) }),
    getDclRevoke: (id: string) => apiFetch<DclRevokeRequests>(`/api/dcl/destinations/${id}/grant`, { method: 'DELETE' }),
    submitDclRevoke: (id: string, data: DclSignedSubmission) =>
      apiFetch<{ destination: DclDestination }>(`/api/dcl/destinations/${id}/revoke`, { method: 'POST', body: JSON.stringify(data) }),
    /** Mode virvi answers 202 with just the deployment; mode sign adds the `payload` to sign (then `submitDeploySignature`). */
    deployDclDestination: (id: string, opts?: { replaceLive?: boolean; force?: boolean }) => {
      const payload: Record<string, boolean> = {}
      if (opts?.replaceLive) payload.replaceLive = true
      if (opts?.force) payload.force = true
      return apiFetch<{ deployment: DclDeployment; payload?: string; expiresAt?: string }>(
        `/api/dcl/destinations/${id}/deploy`,
        { method: 'POST', userAction: true, ...(Object.keys(payload).length ? { body: JSON.stringify(payload) } : {}) },
      )
    },
    /** 409 `expired`: prepare the deploy again. */
    submitDeploySignature: (deploymentId: string, chain: AuthChain) =>
      apiFetch<{ deployment: DclDeployment }>(`/api/deploy/${deploymentId}/signature`, { method: 'POST', userAction: true, body: JSON.stringify({ chain }) }),
    rebaseDclDestination: (id: string) =>
      apiFetch<{ destination: DclDestination }>(`/api/dcl/destinations/${id}/rebase`, { method: 'POST' }),

    // Scene imports (a Creator Hub or SDK7 scene built and deployed by Virvi)
    /** The scene zip as the raw body. Errors carry `{ error, message, importId? }` (the import made, for its build log). */
    uploadSceneImport: (zip: Blob) =>
      apiFetch<{ import: SceneImportView }>('/api/imports', { method: 'POST', userAction: true, body: zip, headers: { 'Content-Type': 'application/zip' } }),
    getSceneImport: (id: string) => apiFetch<{ import: SceneImportView }>(`/api/imports/${id}`),
    /** The caller's own last 10 imports, any scene, newest first. */
    listMySceneImports: () => apiFetch<{ imports: SceneImportView[] }>('/api/imports'),
    /** The whole build log, as text. */
    getSceneImportLog: (id: string): Promise<string> =>
      readTextRecovering((b) => fetch(`${API_URL}/api/imports/${id}/log`, { headers: requestHeaders(b, {}) }), token, { swapToStoredAccount, renew }, dropDeadSession),
    /** 200 with the `payload` to sign (then `submitDeploySignature`), or 202 with just the deployment: Virvi deploys. */
    deploySceneImport: (id: string) =>
      apiFetch<{ deployment: DclDeployment; payload?: string; expiresAt?: string; usesScene?: SceneImportMove }>(`/api/imports/${id}/deploy`, { method: 'POST', userAction: true }),
    /** What a World deployment put live, as a zip: through the authenticated route, never a plain link. */
    downloadDeployFiles: async (deploymentId: string): Promise<{ blob: Blob; filename: string }> => {
      const res = await fetch(`${API_URL}/api/deploy/${deploymentId}/files.zip`, { headers: requestHeaders(token, {}) })
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
        dropDeadSession(res.status, err)
        throw Object.assign(new Error(err.error || `API error ${res.status}`), { status: res.status, body: err })
      }
      const m = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')
      return { blob: await res.blob(), filename: m?.[1] ?? `deploy-${deploymentId}.zip` }
    },

    // LIV-34: What's on reports
    getListingReports: () => apiFetch<{ reports: Array<{ id: string; listingId: string; title: string; reason: string; details: string | null; createdAt: string }>; hidden: Array<{ listingId: string; title: string; reason: string; hiddenAt: string }> }>('/api/admin/listing-reports'),
    hideListing: (reportId: string, reason: string) => apiFetch<{ hidden: true }>(`/api/admin/listing-reports/${reportId}/hide`, { method: 'POST', userAction: true, body: JSON.stringify({ reason }) }),
    dismissListingReport: (reportId: string) => apiFetch<{ dismissed: true }>(`/api/admin/listing-reports/${reportId}/dismiss`, { method: 'POST', userAction: true }),
    unhideListing: (listingId: string) => apiFetch<{ hidden: false }>(`/api/admin/whats-on/${listingId}/unhide`, { method: 'POST', userAction: true }),

    // LIV-36: delete what Virvi recorded about you as a visitor in scenes (the endpoint the privacy page names)
    deleteVisitorData: () => apiFetch<{ deleted: Record<string, number> }>('/api/analytics/me/delete', { method: 'POST', userAction: true }),

    // LIV-248: automatic backups to the owner's own storage
    getBackup: () => apiFetch<import('./account-backups').BackupStatus>('/api/me/backup'),
    saveBackup: (body: { endpoint: string; bucket: string; region: string; prefix: string; accessKeyId: string; secretAccessKey?: string }) =>
      apiFetch<import('./account-backups').BackupStatus>('/api/me/backup', { method: 'PUT', userAction: true, body: JSON.stringify(body) }),
    runBackup: () => apiFetch<import('./account-backups').BackupStatus>('/api/me/backup/run', { method: 'POST', userAction: true }),
    stopBackup: () => apiFetch<{ configured: false }>('/api/me/backup', { method: 'DELETE', userAction: true }),

    /** LIV-249: a Virvi export, imported as this account's own (self-hosted servers only). */
    importAccountExport: async (file: Blob): Promise<{ scenes: number; events: number; elements: number; skipped: string[] }> => {
      const res = await fetch(`${API_URL}/api/me/import`, { method: 'POST', headers: requestHeaders(token, { headers: { 'Content-Type': 'application/zip' } }), body: file })
      const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
      if (!res.ok) {
        dropDeadSession(res.status, body)
        throw Object.assign(new Error(body.error || `API error ${res.status}`), { status: res.status, body })
      }
      return body
    },

    /** LIV-249: everything the account owns, as JSON and CSV with a SHA-256 manifest. */
    downloadAccountExport: async (): Promise<{ blob: Blob; filename: string }> => {
      const res = await fetch(`${API_URL}/api/me/export.zip`, { headers: requestHeaders(token, {}) })
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
        dropDeadSession(res.status, err)
        throw Object.assign(new Error(err.error || `API error ${res.status}`), { status: res.status, body: err })
      }
      const m = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')
      return { blob: await res.blob(), filename: m?.[1] ?? 'virvi-export.zip' }
    },

    /** A scene's Virvi-free Decentraland project as a zip, placed at `destinationId` when Virvi built it (errors: `backup_too_big`, `not_decentraland`, `backup_busy`, `backup_timeout`, `destination_not_found`). */
    downloadSceneBackup: async (sceneId: string, destinationId?: string): Promise<{ blob: Blob; filename: string }> => {
      const res = await fetch(`${API_URL}${backupPath(sceneId, destinationId)}`, { headers: requestHeaders(token, {}) })
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
        dropDeadSession(res.status, err)
        throw Object.assign(new Error(err.error || `API error ${res.status}`), { status: res.status, body: err })
      }
      const m = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')
      return { blob: await res.blob(), filename: m?.[1] ?? `scene-${sceneId}-backup.zip` }
    },

    // Deployments
    getDeployments: (sceneId: string) =>
      apiFetch<{ deployments: any[] }>(`/api/deploy/scene/${sceneId}`),
    getDeployment: (id: string) =>
      apiFetch<{ deployment: any }>(`/api/deploy/${id}`),
    cancelDeployment: (id: string) =>
      apiFetch<{ deployment: any }>(`/api/deploy/${id}/cancel`, { method: 'POST' }),
    getDeployPlatforms: () => apiFetch<{ platforms: { decentraland: boolean; hyperfy: boolean } }>('/api/deploy/platforms'),

    // Hyperfy HUD pairings
    getHyperfyPairingInfo: (code: string) =>
      apiFetch<{ pairingId: string; worldName: string; sceneId: string; sceneName: string; playerName: string | null }>(`/api/hyperfy/pair/${encodeURIComponent(code)}`),
    approveHyperfyPairing: (code: string) =>
      apiFetch<{ result: 'approved' }>(`/api/hyperfy/pair/${encodeURIComponent(code)}/approve`, { method: 'POST' }),
    getHyperfyPairings: () => apiFetch<{ pairings: HyperfyPairingSummary[] }>('/api/hyperfy/pairings'),
    revokeHyperfyPairing: (id: string) => apiFetch<{ revoked: true }>(`/api/hyperfy/pairings/${encodeURIComponent(id)}`, { method: 'DELETE' }),

    // AR headset pairing
    getHeadsetPairingInfo: (code: string) =>
      apiFetch<ArPairApprovalInfo>(`/api/ar/pair/${encodeURIComponent(code)}`),
    approveHeadsetPairing: (code: string, kind: ArDeviceKind) =>
      apiFetch<{ result: string }>(`/api/ar/pair/${encodeURIComponent(code)}/approve`, { method: 'POST', body: JSON.stringify({ kind }) }),
    /** The Virvi app's sign-in: a short-lived code the app trades for a session (accounts only; a trial or scene pass is refused). */
    createAppHandoff: () => apiFetch<{ code: string; expiresAt: string }>('/api/auth/app-handoff', { method: 'POST' }),
    getHeadsets: () => apiFetch<ArDeviceSummary[]>('/api/ar/devices'),
    revokeHeadset: (id: string) => apiFetch<void>(`/api/ar/devices/${encodeURIComponent(id)}`, { method: 'DELETE' }),

    // Hyperfy worlds (self-run and Virvi-hosted)
    getHyperfyWorlds: (sceneId: string) =>
      apiFetch<{ worlds: HyperfyWorldSummary[] }>(`/api/hyperfy/worlds?sceneId=${encodeURIComponent(sceneId)}`),
    createHyperfyWorld: (data: { sceneId: string; name: string }) =>
      apiFetch<{ world: HyperfyWorldSummary; key: string }>('/api/hyperfy/worlds', { method: 'POST', body: JSON.stringify(data) }),
    createHostedHyperfyWorld: (data: { sceneId: string; name: string; endsAt?: string | null }) =>
      apiFetch<{ world: HyperfyWorldSummary; adminCode: string }>('/api/hyperfy/worlds', { method: 'POST', body: JSON.stringify({ ...data, kind: 'hosted' }) }),
    getHyperfySlots: () =>
      apiFetch<{ used: number; limit: number | null; hostingAvailable: boolean }>('/api/hyperfy/slots'),
    /** The display name only: a hosted world's address stays as it is. */
    renameHyperfyWorld: (id: string, name: string) =>
      apiFetch<{ world: HyperfyWorldSummary }>(`/api/hyperfy/worlds/${id}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
    setHyperfyWorldEndDate: (id: string, endsAt: string | null) =>
      apiFetch<{ world: HyperfyWorldSummary }>(`/api/hyperfy/worlds/${id}`, { method: 'PATCH', body: JSON.stringify({ endsAt }) }),
    setHyperfyWorldAuthPolicy: (id: string, authPolicy: 'open' | 'virvi_required') =>
      apiFetch<{ world: HyperfyWorldSummary }>(`/api/hyperfy/worlds/${id}`, { method: 'PATCH', body: JSON.stringify({ authPolicy }) }),
    getHyperfyWorldAuthInfo: (params: { world: string; redirectUri: string; codeChallenge: string; state?: string }) => {
      const qs = new URLSearchParams({
        world: params.world,
        redirect_uri: params.redirectUri,
        code_challenge: params.codeChallenge,
      })
      if (params.state) qs.set('state', params.state)
      return apiFetch<{
        world: { id: string; name: string; slug: string | null; address: string | null; sceneName: string; authPolicy: 'open' | 'virvi_required' }
        redirectOrigin: string
      }>(`/api/hyperfy/auth/world?${qs.toString()}`)
    },
    authorizeHyperfyWorldLogin: (data: { world: string; redirectUri: string; codeChallenge: string; state?: string }) =>
      apiFetch<{ redirectUrl: string; expiresAt: string }>('/api/hyperfy/auth/authorize', {
        method: 'POST',
        body: JSON.stringify(data),
      }),
    restoreHyperfyWorld: (id: string) =>
      apiFetch<{ world: HyperfyWorldSummary }>(`/api/hyperfy/worlds/${id}/restore`, { method: 'POST' }),
    getHyperfyAdminCode: (id: string) =>
      apiFetch<{ adminCode: string }>(`/api/hyperfy/worlds/${id}/admin-code`, { method: 'POST' }),
    rotateHyperfyWorldKey: (id: string) =>
      apiFetch<{ world: HyperfyWorldSummary; key: string }>(`/api/hyperfy/worlds/${id}/rotate-key`, { method: 'POST' }),
    deleteHyperfyWorld: (id: string) =>
      apiFetch<{ deleted: boolean }>(`/api/hyperfy/worlds/${id}`, { method: 'DELETE' }),

    // Streaming
    getStreamingServers: () => apiFetch<{ servers: any[] }>('/api/streaming'),
    getStreamingQuota: () => apiFetch<{
      unlimited: boolean
      streamingAllowed: boolean
      limitMinutes: number | null
      usedMinutes: number
      packMinutes: number
      remainingMinutes: number | null
      pctUsed: number
      liveConcurrent: number
      maxConcurrent: number
      periodStart: string
    }>('/api/streaming/quota'),
    getStreamingServer: (id: string) => apiFetch<{ server: any }>(`/api/streaming/${id}`),
    provisionStreamingServer: (data: { name: string; type?: 'shared' | 'dedicated'; region?: string; sceneId?: string }) =>
      apiFetch<{ server: any; instructions: any }>('/api/streaming/provision', { method: 'POST', body: JSON.stringify(data) }),
    deleteStreamingServer: (id: string) =>
      apiFetch<{ terminated: boolean }>(`/api/streaming/${id}`, { method: 'DELETE' }),
    getStreamingSessions: (serverId: string) =>
      apiFetch<{ sessions: any[] }>(`/api/streaming/${serverId}/sessions`),

    // 3D Models (the asset library)
    getAssets: (params?: { q?: string; category?: string; tag?: string; style?: string; venue?: string; pack?: string; author?: string; mine?: string; scope?: string; maxTriangles?: string; maxFileSize?: string; limit?: string; offset?: string }) => {
      const query = new URLSearchParams()
      if (params?.q) query.set('q', params.q)
      if (params?.mine) query.set('mine', params.mine)
      if (params?.scope) query.set('scope', params.scope)
      if (params?.style) query.set('style', params.style)
      if (params?.venue) query.set('venue', params.venue)
      if (params?.pack) query.set('pack', params.pack)
      if (params?.author) query.set('author', params.author)
      if (params?.category) query.set('category', params.category)
      if (params?.tag) query.set('tag', params.tag)
      if (params?.maxTriangles) query.set('maxTriangles', params.maxTriangles)
      if (params?.maxFileSize) query.set('maxFileSize', params.maxFileSize)
      if (params?.limit) query.set('limit', params.limit)
      if (params?.offset) query.set('offset', params.offset)
      const qs = query.toString()
      return apiFetch<{ assets: any[]; total: number; limit: number; offset: number }>(
        `/api/assets${qs ? `?${qs}` : ''}`,
      )
    },
    getAsset: (id: string) => apiFetch<{ asset: any }>(`/api/assets/${id}`),
    getAssetCategories: () => apiFetch<{ categories: string[] }>('/api/assets/categories'),
    // Catalog packs: public list (credits, pack filter); admins switch packs on and off
    getCatalogPacks: () => apiFetch<{ packs: CatalogPack[] }>('/api/catalog/packs'),
    getAdminCatalogPacks: () => apiFetch<{ packs: CatalogPack[] }>('/api/admin/catalog/packs'),
    // Errors (admin, LIV-66)
    getAdminErrors: () => apiFetch<ErrorsOverview>('/api/admin/errors'),
    getStatus: () => apiFetch<StatusPage>('/api/status'),
    createStatusIncident: (body: { title: string; body: string; status: string; kind: 'incident' | 'maintenance'; components: string[] }) =>
      apiFetch('/api/admin/status/incidents', { method: 'POST', body: JSON.stringify(body) }),
    addStatusUpdate: (id: string, body: { status: string; body: string }) =>
      apiFetch(`/api/admin/status/incidents/${id}/updates`, { method: 'POST', body: JSON.stringify(body) }),
    deleteStatusIncident: (id: string) => apiFetch(`/api/admin/status/incidents/${id}`, { method: 'DELETE' }),
    getAdminBeats: () => apiFetch<AdminBeatsOverview>('/api/admin/beats'),
    retryAdminBeatsFailed: (beatId?: string) =>
      apiFetch<{ retried: number; skippedClosed: number }>('/api/admin/beats/retry-failed', { method: 'POST', userAction: true, body: JSON.stringify(beatId ? { beatId } : {}) }),
    /** "Stop retrying and close": a BEAT's retryable failed claims become final, so it can close on chain. */
    giveUpAdminBeat: (beatId: string) =>
      apiFetch<{ givenUp: number }>(`/api/admin/beats/${encodeURIComponent(beatId)}/give-up`, { method: 'POST', userAction: true, body: '{}' }),
    clearAdminBeatPause: (chain: BeatChain) =>
      apiFetch<{ ok: boolean }>('/api/admin/beats/clear-pause', { method: 'POST', userAction: true, body: JSON.stringify({ chain }) }),
    // BEAT reissue (LIV-11): the admin queue
    listAdminReissueRequests: (status: string, offset = 0) =>
      apiFetch<AdminReissueRequest[]>(`/api/admin/beats/reissue-requests?status=${encodeURIComponent(status)}&offset=${offset}`),
    reviewAdminReissue: (id: string, decision: 'approve' | 'reject', body: { note?: string; wallets?: { wallet: string; action: 'keep' | 'unlink' }[] }) =>
      apiFetch<AdminReissueRequest>(`/api/admin/beats/reissue-requests/${encodeURIComponent(id)}/${decision}`, { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    previewAdminReissue: (id: string, chain: BeatChain) =>
      apiFetch<SafeBatchPreview>(`/api/admin/beats/reissue-requests/${encodeURIComponent(id)}/safe-batch?chain=${encodeURIComponent(chain)}`),
    proposeAdminReissue: (id: string, chain: BeatChain) =>
      apiFetch<{ files: ProposedReissueFile[] }>(`/api/admin/beats/reissue-requests/${encodeURIComponent(id)}/propose`, { method: 'POST', userAction: true, body: JSON.stringify({ chain }) }),
    downloadAdminReissueFile: (id: string, fileId: string, fallbackName: string) =>
      downloadBlob(`/api/admin/beats/reissue-requests/${encodeURIComponent(id)}/files/${encodeURIComponent(fileId)}`, fallbackName),
    withdrawAdminReissue: (id: string, body: { fileId?: string; note?: string }) =>
      apiFetch<AdminReissueRequest>(`/api/admin/beats/reissue-requests/${encodeURIComponent(id)}/withdraw`, { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    unlinkAdminReissueWallet: (id: string, wallet: string) =>
      apiFetch<AdminReissueRequest>(`/api/admin/beats/reissue-requests/${encodeURIComponent(id)}/unlink-wallet`, { method: 'POST', userAction: true, body: JSON.stringify({ wallet }) }),
    liftAdminWalletBlock: (wallet: string, note: string) =>
      apiFetch<{ wallet: string; lifted: true }>('/api/admin/beats/wallet-blocks/lift', { method: 'POST', userAction: true, body: JSON.stringify({ wallet, note }) }),
    /** "Re-open for filing": forget a Linear issue closed without a fix, so the data can file it again. */
    reopenAdminErrorForFiling: (id: string) =>
      apiFetch<{ id: string; reopened: true }>(`/api/admin/errors/${id}`, { method: 'PATCH', body: JSON.stringify({ reopenForFiling: true }) }),
    /** A report's screenshot (admin; the route needs the bearer, so it is fetched, never linked). */
    getAdminErrorScreenshot: (reportId: string) => downloadBlob(`/api/admin/errors/reports/${reportId}/screenshot`, 'screenshot'),
    // "Ask me about errors" (accounts; guests and trials keep theirs in the browser)
    getErrorPromptSettings: () => apiFetch<{ askAboutErrors: boolean }>('/api/errors/prompt-settings'),
    setErrorPromptSettings: (askAboutErrors: boolean) =>
      apiFetch<{ askAboutErrors: boolean }>('/api/errors/prompt-settings', { method: 'PUT', body: JSON.stringify({ askAboutErrors }) }),
    getAdminError: (id: string, days = 7) => apiFetch<ErrorDetail>(`/api/admin/errors/${id}?days=${days}`),
    setAdminErrorResolved: (id: string, resolved: boolean) =>
      apiFetch<{ id: string; resolvedAt: string | null }>(`/api/admin/errors/${id}`, { method: 'PATCH', body: JSON.stringify({ resolved }) }),
    getAdminErrorSettings: () => apiFetch<ErrorSettings>('/api/admin/error-settings'),
    saveAdminErrorSettings: (change: Partial<ErrorThresholds>) =>
      apiFetch<{ thresholds: ErrorThresholds }>('/api/admin/error-settings', { method: 'PUT', body: JSON.stringify(change) }),
    setCatalogPackEnabled: (id: string, enabled: boolean) =>
      apiFetch<{ pack: CatalogPack }>(`/api/admin/catalog/packs/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify({ enabled }) }),

    // Everyone's designs (admin: Virvi support opens them on the design page)
    getAdminStudioDesigns: (query: { q?: string; kind?: string; cursor?: string | null } = {}) =>
      apiFetch<{ designs: AdminDesign[]; nextCursor: string | null }>(`/api/admin/studio/designs${adminDesignsQuery(query)}`),
    // Ratings (admin, LIV-142): the 👎 queue, the weekly digest, lessons for the agent and the default agent per kind
    getAdminStudioRatings: (f: ReviewFilters = {}) => apiFetch<{ ratings: AdminRating[]; nextCursor: string | null }>(`/api/admin/studio/ratings${ratingsQuery(f)}`),
    markAdminStudioRating: (id: string, change: { handled?: boolean; autoCheck?: boolean }) =>
      apiFetch<{ id: string; handledAt: string | null; autoCheck: boolean }>(`/api/admin/studio/ratings/${id}`, { method: 'PATCH', body: JSON.stringify(change) }),
    getAdminStudioDigest: (week?: string) => apiFetch<Digest>(`/api/admin/studio/digest${week ? `?week=${week}` : ''}`),
    getAdminStudioLessons: () => apiFetch<LessonsList>('/api/admin/studio/lessons'),
    createAdminStudioLesson: (body: { kind: string; text: string; sourceRatingIds?: string[] }) =>
      apiFetch<AdminLesson>('/api/admin/studio/lessons', { method: 'POST', body: JSON.stringify(body) }),
    draftAdminStudioLesson: (ratingIds: string[]) =>
      apiFetch<AdminLesson>('/api/admin/studio/lessons/draft', { method: 'POST', body: JSON.stringify({ ratingIds }) }),
    updateAdminStudioLesson: (id: string, change: { text?: string; enabled?: boolean; status?: 'approved' }) =>
      apiFetch<AdminLesson>(`/api/admin/studio/lessons/${id}`, { method: 'PATCH', body: JSON.stringify(change) }),
    deleteAdminStudioLesson: (id: string) => apiFetch<void>(`/api/admin/studio/lessons/${id}`, { method: 'DELETE' }),
    getAdminStudioDefaults: () => apiFetch<KindDefaults>('/api/admin/studio/defaults'),
    getAdminStudioIdeas: () => apiFetch<AdminIdeaCounts>('/api/admin/studio/ideas'),
    getAdminStudioFirstReply: () => apiFetch<FirstReplyStats>('/api/admin/studio/first-reply'),
    setAdminStudioDefault: (kind: string, agent: string) =>
      apiFetch<{ defaults: KindDefaults['defaults'] }>(`/api/admin/studio/defaults/${kind}`, { method: 'PUT', body: JSON.stringify({ agent }) }),
    // Studio flags (admin)
    getAdminStudioFlags: (status: 'open' | 'closed') => apiFetch<{ flags: AdminStudioFlag[] }>(`/api/admin/studio/flags?status=${status}`),
    dismissAdminStudioFlag: (id: string) => apiFetch<void>(`/api/admin/studio/flags/${id}/dismiss`, { method: 'POST' }),
    pauseStudioUser: (userId: string) => apiFetch<void>(`/api/admin/studio/users/${userId}/pause`, { method: 'POST' }),
    resumeStudioUser: (userId: string) => apiFetch<void>(`/api/admin/studio/users/${userId}/pause`, { method: 'DELETE' }),
    createGiftCode: (body: { prompts: number; finalizes: number; maxUses: number; expiresAt?: string | null; note?: string | null }) =>
      apiFetch<{ id: string; code: string }>('/api/admin/studio/gift-codes', { method: 'POST', body: JSON.stringify(body) }),
    listGiftCodes: () => apiFetch<{ codes: AdminGiftCode[] }>('/api/admin/studio/gift-codes'),
    disableGiftCode: (id: string) => apiFetch<void>(`/api/admin/studio/gift-codes/${id}/off`, { method: 'POST' }),
    getAdminStudioHelp: () => apiFetch<{ requests: AdminHelpRequest[] }>('/api/admin/studio/help'),
    resolveAdminStudioHelp: (id: string) => apiFetch<void>(`/api/admin/studio/help/${id}/resolve`, { method: 'POST' }),
    getAdminStudioReports: () => apiFetch<{ reports: AdminMistakeReport[] }>('/api/admin/studio/reports'),
    approveAdminStudioReport: (id: string) =>
      apiFetch<{ status: 'refunded'; refundCents: number; creditedCents: number; manaCents: number }>(`/api/admin/studio/reports/${id}/approve`, { method: 'POST' }),
    declineAdminStudioReport: (id: string) => apiFetch<void>(`/api/admin/studio/reports/${id}/decline`, { method: 'POST' }),

    // MANA the owner sends back, and transfers that matched no payment (admin)
    getAdminManaRefunds: () => apiFetch<{ refunds: AdminManaRefund[] }>('/api/admin/studio/mana-refunds?status=requested'),
    getAdminManaRefundQuote: (id: string) => apiFetch<AdminManaRefundQuote>(`/api/admin/studio/mana-refunds/${id}/quote`),
    markAdminManaRefundSent: (id: string, txHash: string, amountWei: string) =>
      apiFetch<unknown>(`/api/admin/studio/mana-refunds/${id}/sent`, { method: 'POST', body: JSON.stringify({ txHash, amountWei }) }),
    declineAdminManaRefund: (id: string) => apiFetch<unknown>(`/api/admin/studio/mana-refunds/${id}/decline`, { method: 'POST' }),
    getAdminManaTransfers: () => apiFetch<{ transfers: AdminManaTransfer[] }>('/api/admin/studio/mana-transfers?status=unmatched'),
    settleAdminManaTransfer: (txHash: string, logIndex: number, paymentId: string) =>
      apiFetch<unknown>(`/api/admin/studio/mana-transfers/${txHash}/${logIndex}/settle`, { method: 'POST', body: JSON.stringify({ paymentId }) }),
    returnAdminManaTransfer: (txHash: string, logIndex: number, returnTxHash: string) =>
      apiFetch<unknown>(`/api/admin/studio/mana-transfers/${txHash}/${logIndex}/returned`, { method: 'POST', body: JSON.stringify({ returnTxHash }) }),

    // The wall of fame (admin)
    getAdminStudioWall: () => apiFetch<{ entries: AdminWallEntry[] }>('/api/admin/studio/wall'),
    hideAdminStudioWallEntry: (designId: string, hidden: boolean) =>
      apiFetch<{ hidden: boolean }>(`/api/admin/studio/wall/${designId}/hide`, { method: 'POST', body: JSON.stringify({ hidden }) }),

    // Ads (admin)
    getAdminAdvertiserLeads: () => apiFetch<{ leads: AdminAdvertiserLead[] }>('/api/admin/advertiser-leads'),

    // Virvi Summit sign-ups (admin)
    getAdminSummitSignups: () => apiFetch<AdminSummitSignups>('/api/admin/summit/signups'),
    getAdminAppLaunchSignups: () => apiFetch<AdminAppLaunchSignups>('/api/admin/app-launch-signups'),
    deleteAdminAppLaunchSignup: (id: string) => apiFetch<void>(`/api/admin/app-launch-signups/${encodeURIComponent(id)}`, { method: 'DELETE', userAction: true }),
    setAdminSummitInPerson: (id: string, status: SummitInPersonStatus) =>
      apiFetch<{ signup: AdminSummitSignup }>(`/api/admin/summit/signups/${encodeURIComponent(id)}/in-person`, { method: 'PUT', body: JSON.stringify({ status }), userAction: true }),

    // Welcome Back apology & VIP invites (redeemer & admin)
    redeemWelcomeBack: (code: string) =>
      apiFetch<{
        ok: true
        alreadyRedeemedByMe: boolean
        invite: PublicWelcomeBackInvite
        subscription: { tier: string; tierLabel: string; currentPeriodEnd: string | null; hasStripeSubscription: boolean }
      }>(`/api/welcome-back/${encodeURIComponent(code)}/redeem`, { method: 'POST', userAction: true }),
    rsvpWelcomeBack: (code: string, body: { attendance: WelcomeBackRsvpStatus; partySize?: number; travelReimbursementRequested?: boolean; contactEmail?: string }) =>
      apiFetch<{ ok: true; invite: PublicWelcomeBackInvite }>(`/api/welcome-back/${encodeURIComponent(code)}/rsvp`, {
        method: 'POST',
        body: JSON.stringify(body),
        userAction: true,
      }),
    getAdminWelcomeBackInvites: () => apiFetch<AdminWelcomeBackList>('/api/admin/welcome-back'),
    createAdminWelcomeBackInvite: (body: {
      recipientName: string
      recipientOrg?: string
      recipientEmail?: string
      personalNote?: string
      code?: string
      tier?: string
      durationMonths?: number
      summitVip?: boolean
      travelReimbursementUsd?: number
      cardStyle?: WelcomeBackCardStyle
      inviteKind?: WelcomeBackInviteKind
    }) => apiFetch<{ invite: AdminWelcomeBackInvite }>('/api/admin/welcome-back', { method: 'POST', body: JSON.stringify(body), userAction: true }),
    bulkCreateAdminWelcomeBackInvites: (body: {
      items: BulkInviteRow[]
      defaults?: {
        tier?: string
        durationMonths?: number
        summitVip?: boolean
        travelReimbursementUsd?: number
        cardStyle?: WelcomeBackCardStyle
        inviteKind?: WelcomeBackInviteKind
      }
    }) => apiFetch<{ created: AdminWelcomeBackInvite[]; errors: Array<{ index: number; recipientName: string; error: string }> }>('/api/admin/welcome-back/bulk', {
      method: 'POST',
      body: JSON.stringify(body),
      userAction: true,
    }),
    updateAdminWelcomeBackInvite: (id: string, body: {
      recipientName?: string
      recipientOrg?: string | null
      recipientEmail?: string | null
      personalNote?: string | null
      cardStyle?: WelcomeBackCardStyle
      inviteKind?: WelcomeBackInviteKind
      summitVip?: boolean
      travelReimbursementUsd?: number
      revoked?: boolean
    }) => apiFetch<{ invite: AdminWelcomeBackInvite }>(`/api/admin/welcome-back/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body), userAction: true }),
    deleteAdminWelcomeBackInvite: (id: string) =>
      apiFetch<{ ok: true }>(`/api/admin/welcome-back/${encodeURIComponent(id)}`, { method: 'DELETE', userAction: true }),
    getAdminWelcomeBackQrSvg: async (id: string): Promise<string> => {
      const res = await fetch(`${API_URL}/api/admin/welcome-back/${encodeURIComponent(id)}/qr.svg`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      })
      if (!res.ok) throw new Error('Could not generate QR code')
      return res.text()
    },
    getAdminAds: (review?: 'pending') => apiFetch<{ ads: AdminAd[] }>(`/api/admin/ads${review ? `?review=${review}` : ''}`),
    reviewAdminAd: (id: string, body: { decision: 'approved'; audience: AdAudience } | { decision: 'rejected'; reason: string }) =>
      apiFetch<{ ad: AdminAd }>(`/api/admin/ads/${id}/review`, { method: 'POST', body: JSON.stringify(body) }),
    getAdSpace: (elementId: string) => apiFetch<{ space: OwnerAdSpace }>(`/api/ad-spaces/${encodeURIComponent(elementId)}`),
    getAdSpaceReport: (elementId: string, days: 7 | 30 | 90) =>
      apiFetch<{ report: OwnerAdSpaceReport }>(`/api/ad-spaces/${encodeURIComponent(elementId)}/report?days=${days}`),
    setAdSpaceContent: (elementId: string, content: AdContent, allowHouseAds?: boolean) =>
      apiFetch<{ space: OwnerAdSpace }>(`/api/ad-spaces/${encodeURIComponent(elementId)}/content`, {
        method: 'PUT',
        body: JSON.stringify(allowHouseAds !== undefined ? { content, allowHouseAds } : { content }),
      }),
    getOwnerHouseEarnings: () =>
      apiFetch<{ earnings: import('@virvixr/shared').OwnerHouseEarningsSummary }>('/api/ad-spaces/house-earnings'),
    decideAdSpaceAd: (elementId: string, adId: string, decision: 'approved' | 'declined') =>
      apiFetch<{ space: OwnerAdSpace }>(`/api/ad-spaces/${encodeURIComponent(elementId)}/approvals/${encodeURIComponent(adId)}`, { method: 'PUT', body: JSON.stringify({ decision }) }),
    createAdminAd: (data: { name: string; kind: 'house' | 'partner'; clickUrl: string; startsAt?: string | null; endsAt?: string | null }) =>
      apiFetch<{ ad: AdminAd }>('/api/admin/ads', { method: 'POST', body: JSON.stringify(data) }),
    updateAdminAd: (id: string, data: { name?: string; clickUrl?: string; status?: 'active' | 'paused'; startsAt?: string | null; endsAt?: string | null }) =>
      apiFetch<{ ad: AdminAd }>(`/api/admin/ads/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
    addAdminAdCreative: (id: string, mediaAssetId: string, shape: AdShape) =>
      apiFetch<{ creative: AdminAd['creatives'][number] }>(`/api/admin/ads/${id}/creatives`, { method: 'POST', body: JSON.stringify({ mediaAssetId, shape }) }),
    deleteAdminAdCreative: (id: string, creativeId: string) =>
      apiFetch<{ ok: true }>(`/api/admin/ads/${id}/creatives/${creativeId}`, { method: 'DELETE' }),
    setAdminAdPlacements: (id: string, elementIds: string[]) =>
      apiFetch<{ ad: AdminAd }>(`/api/admin/ads/${id}/placements`, { method: 'PUT', body: JSON.stringify({ elementIds }) }),
    getAdminAdSpaces: () => apiFetch<{ spaces: AdminAdSpace[] }>('/api/admin/ads/spaces'),
    getAdminAdPricing: () => apiFetch<{ pricing: import('@virvixr/shared').AdPricingOverview }>('/api/admin/ads/pricing'),
    updateAdminAdPricing: (config: import('@virvixr/shared').AdPricingConfig) =>
      apiFetch<{ pricing: import('@virvixr/shared').AdPricingOverview }>('/api/admin/ads/pricing', {
        method: 'PUT',
        userAction: true,
        body: JSON.stringify({ config }),
      }),
    snapshotAdminAdPricing: (reason?: string) =>
      apiFetch<{ snapshot: import('@virvixr/shared').AdPricingSnapshotSummary; pricing: import('@virvixr/shared').AdPricingOverview }>(
        '/api/admin/ads/pricing/snapshot',
        { method: 'POST', userAction: true, body: JSON.stringify(reason ? { reason } : {}) },
      ),
    getAdminHouseEarnings: () =>
      apiFetch<{ house: import('@virvixr/shared').AdminHouseEarningsOverview }>('/api/admin/ads/house-earnings'),
    settleAdminHouseEarnings: (day?: string) =>
      apiFetch<{
        settlement: { day: string; rateCpmCents: number; rateSource: string; settledRows: number; accruedCents: number; heldCents: number; budgetExhaustedRows: number }
        house: import('@virvixr/shared').AdminHouseEarningsOverview
      }>('/api/admin/ads/house-earnings/settle', {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(day ? { day } : {}),
      }),
    reviewAdminHouseEarning: (id: number, decision: 'approve' | 'reject') =>
      apiFetch<{ row: import('@virvixr/shared').HouseEarningRow }>(`/api/admin/ads/house-earnings/${id}/review`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({ decision }),
      }),
    getAdminArReports: (status: 'open' | 'resolved' | 'all' = 'open') =>
      apiFetch<{ reports: AdminArReport[] }>(`/api/admin/ar-reports?status=${status}`),
    setAdminArReportStatus: (id: string, status: 'open' | 'resolved') =>
      apiFetch<{ report: { id: string; status: string } }>(`/api/admin/ar-reports/${id}`, { method: 'PATCH', body: JSON.stringify({ status }) }),
    getAdminContinuity: () =>
      apiFetch<import('./continuity').AdminContinuityStatus>('/api/admin/continuity'),
    recordAdminContinuityCheckIn: (note?: string) =>
      apiFetch<import('./continuity').AdminContinuityStatus>('/api/admin/continuity/check-in', {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({ note }),
      }),
    updateAdminContinuitySettings: (patch: { enabled?: boolean; reminderDays?: number; warningDays?: number }) =>
      apiFetch<import('./continuity').AdminContinuityStatus>('/api/admin/continuity/settings', {
        method: 'PATCH',
        userAction: true,
        body: JSON.stringify(patch),
      }),
    sendAdminContinuityTestReminder: () =>
      apiFetch<{ sent: boolean; to: string | null }>('/api/admin/continuity/test-reminder', {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({}),
      }),
    getAdminAdReport: (id: string) => apiFetch<AdReport>(`/api/admin/ads/${id}/report`),
    /** Lists all 3D models and media linked in a scene's library/storage. */
    getSceneLibrary: (sceneId: string) =>
      apiFetch<{ items: SceneLibraryItemData[] }>(`/api/scenes/${sceneId}/library`),
    /** Links a model you uploaded, or a catalog model, into a scene's library (no storage used for catalog models). */
    addModelToSceneLibrary: (sceneId: string, assetItemId: string) =>
      apiFetch<{ id: string }>(`/api/scenes/${sceneId}/library`, { method: 'POST', body: JSON.stringify({ assetItemId }) }),
    /** Batch-links multiple models from Library/Catalog into a scene's library in one request. */
    addModelsToSceneLibrary: (sceneId: string, assetItemIds: string[]) =>
      apiFetch<{ added: Array<{ assetItemId: string; id: string }> }>(`/api/scenes/${sceneId}/library/batch`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({ assetItemIds }),
      }),
    /** Renames an owned file in a scene's library. */
    renameSceneLibraryItem: (sceneId: string, linkId: string, name: string) =>
      apiFetch<{ item: SceneLibraryItemData }>(`/api/scenes/${sceneId}/library/${linkId}`, {
        method: 'PATCH',
        userAction: true,
        body: JSON.stringify({ name }),
      }),
    /** Unlinks an item from a scene's library (does not delete the file from your account library). */
    removeFromSceneLibrary: (sceneId: string, linkId: string) =>
      apiFetch<void>(`/api/scenes/${sceneId}/library/${linkId}`, { method: 'DELETE', userAction: true }),
    uploadAsset: (data: {
      name: string
      description?: string
      category?: string
      tags?: string[]
      fileData: string
      contentType: string
      filename: string
      triangleCount?: number
      textureCount?: number
      materialCount?: number
      dimensions?: { width: number; height: number; depth: number }
      author?: string
      thumbnailData?: string
      thumbnailContentType?: string
      folderId?: string | null
    }) => apiFetch<{ asset: any }>('/api/assets', { method: 'POST', userAction: true, body: JSON.stringify(data) }),
    updateAssetThumbnail: (
      id: string,
      payload: { thumbnailData?: string; thumbnailContentType?: string; remove?: boolean },
    ) =>
      apiFetch<{ asset: any }>(`/api/assets/${encodeURIComponent(id)}/thumbnail`, {
        method: 'PUT',
        userAction: true,
        body: JSON.stringify(payload),
      }),
    replaceAssetFile: (
      id: string,
      data: {
        fileData: string
        contentType: string
        filename: string
        triangleCount?: number
        textureCount?: number
        materialCount?: number
        dimensions?: { width: number; height: number; depth: number }
        thumbnailData?: string
        thumbnailContentType?: string
      },
    ) =>
      apiFetch<{ asset: any; updatedElements: number; updatedScenes: number }>(
        `/api/assets/${encodeURIComponent(id)}/file`,
        {
          method: 'PUT',
          userAction: true,
          body: JSON.stringify(data),
        },
      ),
    fetchAssetFileBuffer: async (id: string): Promise<ArrayBuffer> => {
      const { blob } = await downloadBlob(`/api/assets/${encodeURIComponent(id)}/file`, `${id}.glb`)
      return blob.arrayBuffer()
    },
    // Sharing & Marketplace pricing (LIV-20 + LIV-21): public, license, and optional price change only here
    shareAsset: (id: string, data: { license: string; rightsConfirmed: boolean; credit?: string; priceCents?: number | null }) =>
      apiFetch<{ asset: any }>(`/api/assets/${id}/share`, { method: 'POST', userAction: true, body: JSON.stringify(data) }),
    unshareAsset: (id: string) =>
      apiFetch<{ asset: any }>(`/api/assets/${id}/unshare`, { method: 'POST', userAction: true }),
    checkoutMarketplaceAsset: (id: string) =>
      apiFetch<{ purchaseId: string; url: string; priceCents: number; currency: string }>(`/api/assets/${encodeURIComponent(id)}/checkout`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({}),
      }),
    getMarketplacePurchases: () =>
      apiFetch<{ purchases: Array<{ id: string; assetItemId: string; priceCents: number; currency: string; receiptNumber: string | null; purchasedAt: string | null; asset: any }> }>('/api/assets/purchases'),
    getAssetReviews: (id: string) =>
      apiFetch<{
        average: number | null
        count: number
        myReview: { id: string; reviewerName: string; rating: number; comment: string | null; verifiedPurchase: boolean; isMine: boolean; createdAt: string; updatedAt: string } | null
        reviews: Array<{ id: string; reviewerName: string; rating: number; comment: string | null; verifiedPurchase: boolean; isMine: boolean; createdAt: string; updatedAt: string }>
      }>(`/api/assets/${encodeURIComponent(id)}/reviews`),
    saveAssetReview: (id: string, body: { rating: number; comment?: string }) =>
      apiFetch<{
        average: number | null
        count: number
        myReview: any
        reviews: any[]
      }>(`/api/assets/${encodeURIComponent(id)}/reviews`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(body),
      }),
    deleteMyAssetReview: (id: string) =>
      apiFetch<{ deleted: boolean }>(`/api/assets/${encodeURIComponent(id)}/reviews/mine`, {
        method: 'DELETE',
        userAction: true,
      }),
    reportAsset: (id: string, data: { reason: string; details?: string }) =>
      apiFetch<{ reported: boolean }>(`/api/assets/${id}/report`, { method: 'POST', userAction: true, body: JSON.stringify(data) }),
    getAdminAssetReports: () => apiFetch<{ reports: AdminAssetReport[] }>('/api/admin/asset-reports'),
    dismissAdminAssetReport: (id: string) =>
      apiFetch<{ dismissed: boolean }>(`/api/admin/asset-reports/${id}/dismiss`, { method: 'POST' }),
    getAssetAppeal: (id: string) => apiFetch<{ appeal: AssetAppeal | null }>(`/api/assets/${id}/appeal`),
    appealAsset: (id: string, message: string) =>
      apiFetch<{ appeal: { id: string; status: string } }>(`/api/assets/${id}/appeal`, { method: 'POST', userAction: true, body: JSON.stringify({ message }) }),
    getAdminModeration: () => apiFetch<AdminModeration>('/api/admin/moderation'),
    decideAppeal: (id: string, decision: 'restore' | 'reject', response: string) =>
      apiFetch<{ appeal: { id: string; status: string } }>(`/api/admin/appeals/${id}/${decision}`, { method: 'POST', body: JSON.stringify({ response }) }),
    // Second Life HUD Pairing (LIV-199)
    getSlPairingForCode: (code: string) =>
      apiFetch<{
        pairing: {
          sceneId: string
          sceneName: string
          avatarKey: string
          avatarName: string
          approved: boolean
          canApprove: boolean
          role: 'host' | 'cohost' | 'editor' | null
          expiresAt: string
        }
      }>(`/api/sl/pair/${encodeURIComponent(code)}`),
    approveSlPairing: (code: string) =>
      apiFetch<{ approved: boolean; role: string; avatarName: string }>(`/api/sl/pair/${encodeURIComponent(code)}/approve`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({}),
      }),
    getSlPairings: () =>
      apiFetch<{
        pairings: Array<{
          id: string
          sceneId: string
          sceneName: string
          avatarKey: string
          avatarName: string
          role: string | null
          approvedAt: string | null
          lastSeenAt: string | null
        }>
      }>('/api/sl/pairings'),
    revokeSlPairing: (id: string) =>
      apiFetch<{ revoked: boolean }>(`/api/sl/pairings/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    // Local preview editing: a preview asks in-world, the signed-in scene owner approves for 24 hours
    preview: {
      request: (code: string) =>
        apiFetch<PreviewRequestInfo>(`/api/preview/requests/${encodeURIComponent(code)}`),
      approve: (code: string) =>
        apiFetch<{ approval: { id: string; expiresAt: string } }>(`/api/preview/requests/${encodeURIComponent(code)}/approve`, {
          method: 'POST',
          userAction: true,
          body: JSON.stringify({}),
        }),
      list: (sceneId: string) =>
        apiFetch<{ approvals: PreviewApproval[] }>(`/api/scenes/${encodeURIComponent(sceneId)}/preview-approvals`),
      revoke: (sceneId: string, id: string) =>
        apiFetch<void>(`/api/scenes/${encodeURIComponent(sceneId)}/preview-approvals/${encodeURIComponent(id)}`, { method: 'DELETE', userAction: true }),
    },
    // Unified Content Reports (LIV-34: scenes, ads, automated upload flags)
    reportScene: (sceneId: string, body: { reason: string; details?: string }) =>
      apiFetch<{ reported: boolean; duplicate?: boolean }>(`/api/scenes/${encodeURIComponent(sceneId)}/report`, { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    reportAd: (adId: string, body: { reason: string; details?: string }) =>
      apiFetch<{ reported: boolean; duplicate?: boolean }>(`/api/ads/${encodeURIComponent(adId)}/report`, { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    getAdminContentReports: () =>
      apiFetch<{
        reports: Array<{
          id: string
          targetType: 'scene' | 'ad' | 'media'
          targetId: string
          targetName: string
          ownerId: string | null
          ownerName: string | null
          reporterName: string
          source: 'user' | 'automated'
          reason: string
          details: string | null
          status: string
          createdAt: string
        }>
      }>('/api/admin/content-reports'),
    resolveAdminContentReport: (id: string, body: { decision: 'dismiss' | 'hide' | 'remove' | 'warn'; note?: string }) =>
      apiFetch<{ report: { id: string; status: string } }>(`/api/admin/content-reports/${encodeURIComponent(id)}/resolve`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(body),
      }),
    // IP & DMCA Takedown Process (LIV-35)
    getDmcaPolicy: () => apiFetch<{ policy: import('./dmca').DmcaPolicyInfo }>('/api/dmca/policy'),
    submitDmcaNotice: (body: Record<string, unknown>) =>
      apiFetch<{ notice: { id: string; caseNumber: string; status: string; createdAt: string } }>('/api/dmca/notices', { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    getMyDmcaNotices: () =>
      apiFetch<{ activeStrikes: number; strikeThreshold: number; notices: import('./dmca').MyDmcaNotice[] }>('/api/me/dmca-notices'),
    submitDmcaCounterNotice: (body: Record<string, unknown>) =>
      apiFetch<{ counterNotice: { id: string; noticeId: string; caseNumber: string; status: string } }>('/api/dmca/counter-notices', { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    getAdminDmca: () => apiFetch<import('./dmca').AdminDmcaQueue>('/api/admin/dmca'),
    decideAdminDmcaNotice: (id: string, decision: 'uphold' | 'dismiss', body: Record<string, unknown> = {}) =>
      apiFetch<{ notice: { id: string; caseNumber: string; status: string; strikeActive: boolean }; activeStrikes: number; autoSuspended: boolean }>(`/api/admin/dmca/notices/${id}/${decision}`, { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    decideAdminDmcaCounterNotice: (id: string, decision: 'forward' | 'restore' | 'reject', adminNotes?: string) =>
      apiFetch<{ counterNotice: { id: string; status: string }; notice: { id: string; status: string; strikeActive: boolean; restoreEligibleAt: string | null } }>(`/api/admin/dmca/counter-notices/${id}/${decision}`, { method: 'POST', userAction: true, body: JSON.stringify({ adminNotes }) }),
    takeDownAsset: (id: string, reason: string) =>
      apiFetch<{ takenDown: boolean }>(`/api/admin/assets/${id}/takedown`, { method: 'POST', body: JSON.stringify({ reason }) }),
    updateAsset: (id: string, data: Record<string, any>) =>
      apiFetch<{ asset: any }>(`/api/assets/${id}`, { method: 'PUT', userAction: true, body: JSON.stringify(data) }),
    deleteAsset: (id: string) =>
      apiFetch<{ deleted: boolean }>(`/api/assets/${id}`, { method: 'DELETE' }),

    // Command Center
    getCommandCenterStatus: (eventId: string) =>
      apiFetch<{ event: any; worlds: import('./colyseus').CommandCenterWorld[]; aggregate: { totalVisitors?: number; worldCount: number; deployedCount: number } }>(`/api/command-center/${eventId}/status`),
    broadcastToEvent: (eventId: string, data: { action: Record<string, unknown>; targetScenes?: string[] | 'all' }) =>
      apiFetch<{ dispatched: number; sceneIds: string[]; appliedScenes?: string[] }>(`/api/command-center/${eventId}/broadcast`, { method: 'POST', body: JSON.stringify(data) }),

    // Assistant (LIV-155). The streaming calls (send a message, approve a plan) go through assistant/sse.ts instead.
    getAssistantStatus: () => apiFetch<import('@virvixr/shared').AssistantAccess>('/api/assistant/status'),
    listAssistantConversations: () => apiFetch<import('@virvixr/shared').AssistantConversationSummary[]>('/api/assistant/conversations'),
    createAssistantConversation: () => apiFetch<import('@virvixr/shared').AssistantConversationSummary>('/api/assistant/conversations', { method: 'POST' }),
    deleteAssistantConversation: (id: string) => apiFetch<void>(`/api/assistant/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    getAssistantMessages: (id: string) => apiFetch<import('@virvixr/shared').AssistantMessageView[]>(`/api/assistant/conversations/${encodeURIComponent(id)}/messages`),
    cancelAssistantPlan: (planId: string) => apiFetch<void>(`/api/assistant/plans/${encodeURIComponent(planId)}/cancel`, { method: 'POST' }),
    undoAssistantAction: (id: string) => apiFetch<import('@virvixr/shared').AssistantActionView>(`/api/assistant/actions/${encodeURIComponent(id)}/undo`, { method: 'POST' }),
    undoAssistantPlan: (planId: string) => apiFetch<import('@virvixr/shared').AssistantActionView[]>(`/api/assistant/plans/${encodeURIComponent(planId)}/undo`, { method: 'POST' }),
    getAssistantShows: (eventId: string) => apiFetch<{ shows: import('@virvixr/shared').ShowView[] }>(`/api/assistant/shows?eventId=${encodeURIComponent(eventId)}`),
    getAssistantActivity: (before?: string) =>
      apiFetch<{ items: import('@virvixr/shared').AssistantActivityItem[]; next: string | null }>(`/api/assistant/activity?limit=25${before ? `&before=${encodeURIComponent(before)}` : ''}`),

    // Events
    getEvents: () => apiFetch<{ events: any[] }>('/api/events'),
    getEventAttendance: (id: string) => apiFetch<EventAttendanceReport>(`/api/events/${encodeURIComponent(id)}/attendance`),
    getEventReport: (id: string) => apiFetch<import('./command-center').EventReport>(`/api/events/${encodeURIComponent(id)}/report`),
    // Virvi City / Venues & Bookings (IA-6 / LIV-265 + LIV-291)
    getPublicVenues: () => apiFetch<{ venues: import('./virvi-city').PublicVenue[] }>('/api/public/venues'),
    getSceneVenue: (sceneId: string) =>
      apiFetch<import('./virvi-city').SceneVenueOverview>(`/api/scenes/${encodeURIComponent(sceneId)}/venue`),
    createVenue: (data: {
      sceneId: string
      name: string
      slug: string
      description?: string
      timezone?: string
      rules?: Partial<import('@virvixr/shared').VenueRules>
      rentableElementIds?: string[]
      isListed?: boolean
    }) =>
      apiFetch<{ venue: import('./virvi-city').SceneVenueRecord }>('/api/venues', {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(data),
      }),
    updateVenue: (
      venueId: string,
      data: Partial<{
        name: string
        slug: string
        description: string
        timezone: string
        rules: Partial<import('@virvixr/shared').VenueRules>
        rentableElementIds: string[]
        isListed: boolean
      }>,
    ) =>
      apiFetch<{ venue: import('./virvi-city').SceneVenueRecord }>(`/api/venues/${encodeURIComponent(venueId)}`, {
        method: 'PATCH',
        userAction: true,
        body: JSON.stringify(data),
      }),
    getMyVenueBookings: () => apiFetch<{ bookings: import('./virvi-city').MyVenueBooking[] }>('/api/venues/bookings/mine'),
    bookVenue: (venueId: string, data: { title: string; description?: string; startsAt: string; endsAt: string; timezone?: string; createEvent?: boolean }) =>
      apiFetch<{ booking: any; hostGrant: any; event: { id: string; name: string } | null }>(`/api/venues/${encodeURIComponent(venueId)}/book`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(data),
      }),
    cancelVenueBooking: (bookingId: string) =>
      apiFetch<{ booking: any }>(`/api/venues/bookings/${encodeURIComponent(bookingId)}/cancel`, { method: 'POST', userAction: true }),
    getBookingPreset: (bookingId: string) =>
      apiFetch<{ preset: import('./booking-preset').BookingPreset }>(`/api/venues/bookings/${encodeURIComponent(bookingId)}/preset`, { cache: 'no-store' }),
    updateBookingElement: (bookingId: string, elementId: string, patch: import('./booking-preset').BookingElementPatch) =>
      apiFetch<{ element: import('./booking-preset').BookingElement }>(`/api/venues/bookings/${encodeURIComponent(bookingId)}/preset/${encodeURIComponent(elementId)}`, {
        method: 'PATCH',
        userAction: true,
        body: JSON.stringify(patch),
      }),
    // A booking's crew (LIV-341)
    getBookingCrew: (bookingId: string) =>
      apiFetch<{ grants: import('./venue-crew').BookingGrant[] }>(`/api/venues/bookings/${encodeURIComponent(bookingId)}/grants`),
    addBookingCrew: (bookingId: string, data: { walletAddress: string; role: string; scopes?: string[] }) =>
      apiFetch<{ grant: import('./venue-crew').BookingGrant }>(`/api/venues/bookings/${encodeURIComponent(bookingId)}/grants`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(data),
      }),
    updateBookingCrew: (grantId: string, data: { role?: string; scopes?: string[] }) =>
      apiFetch<{ grant: import('./venue-crew').BookingGrant }>(`/api/venues/grants/${encodeURIComponent(grantId)}`, {
        method: 'PATCH',
        userAction: true,
        body: JSON.stringify(data),
      }),
    removeBookingCrew: (grantId: string) =>
      apiFetch(`/api/venues/grants/${encodeURIComponent(grantId)}`, { method: 'DELETE', userAction: true }),
    // Open Mic for Venues & Scenes (LIV-288)
    listSceneOpenMic: (sceneId: string) =>
      apiFetch<{ series: any[]; sessions: any[]; videoScreens: Array<{ id: string; name: string }> }>(`/api/scenes/${encodeURIComponent(sceneId)}/open-mic`),
    createOpenMicSeries: (sceneId: string, data: Record<string, unknown>) =>
      apiFetch<{ series: any; sessions: any[] }>(`/api/scenes/${encodeURIComponent(sceneId)}/open-mic/series`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(data),
      }),
    updateOpenMicSeries: (seriesId: string, data: Record<string, unknown>) =>
      apiFetch<{ series: any }>(`/api/open-mic/series/${encodeURIComponent(seriesId)}`, {
        method: 'PATCH',
        userAction: true,
        body: JSON.stringify(data),
      }),
    deleteOpenMicSeries: (seriesId: string) =>
      apiFetch<{ deleted: boolean; seriesId: string; deletedSessions: number; deletedEvents: number }>(
        `/api/open-mic/series/${encodeURIComponent(seriesId)}`,
        {
          method: 'DELETE',
          userAction: true,
        },
      ),
    startOwnOpenMicSlot: (sessionId: string) =>
      apiFetch<{ slot: any; serverNow: string }>(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/my-slot/start`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({}),
      }),
    endOwnOpenMicSlot: (sessionId: string) =>
      apiFetch<{ slot: any; nextUpSlotId: string | null; serverNow: string }>(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/my-slot/end`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({}),
      }),
    getOpenMicConsole: (sessionId: string) =>
      apiFetch<any>(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/console`),
    getOpenMicBackstage: (sessionId: string) =>
      apiFetch<any>(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/backstage`),
    signUpOpenMic: (sessionId: string, data: { stageName: string; setTitle?: string; requestedMinutes: number }) =>
      apiFetch<{ slot: any }>(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/signup`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(data),
      }),
    cancelOpenMicSlot: (sessionId: string) =>
      apiFetch<{ cancelled: boolean; promotedSlotId: string | null }>(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/my-slot`, {
        method: 'DELETE',
        userAction: true,
      }),
    sendOpenMicMessage: (sessionId: string, data: { slotId?: string | null; kind?: 'chat' | 'cue'; cueCode?: string; body?: string }) =>
      apiFetch<{ message: any }>(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/messages`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(data),
      }),
    markOpenMicSoundcheck: (sessionId: string, slotId: string, data: { passed?: boolean; moveOnDeck?: boolean }) =>
      apiFetch<{ slot: any }>(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/slots/${encodeURIComponent(slotId)}/soundcheck`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(data),
      }),
    goLiveOpenMicSlot: (sessionId: string, slotId: string) =>
      apiFetch<{ slot: any; serverNow: string }>(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/slots/${encodeURIComponent(slotId)}/go-live`, {
        method: 'POST',
        userAction: true,
      }),
    setOpenMicSlotStatus: (sessionId: string, slotId: string, data: { status?: string; approved?: boolean }) =>
      apiFetch<{ slot: any }>(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/slots/${encodeURIComponent(slotId)}/status`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(data),
      }),
    reorderOpenMicSlots: (sessionId: string, slotIds: string[]) =>
      apiFetch<{ ok: boolean }>(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/reorder`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({ slotIds }),
      }),
    controlOpenMicTimer: (sessionId: string, data: { action: 'extend' | 'pause' | 'resume' | 'end_set'; minutes?: number }) =>
      apiFetch<any>(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/timer`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(data),
      }),
    setOpenMicSessionStatus: (sessionId: string, status: string) =>
      apiFetch<{ session: any }>(`/api/open-mic/sessions/${encodeURIComponent(sessionId)}/status`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({ status }),
      }),
    getEvent: (id: string) => apiFetch<{ event: any; presetSchedules?: import('./event-presets').EventPresetSchedule[]; scenePresets?: import('./event-presets').ScenePresetOption[]; showings?: import('./event-presets').EventShowing[]; locations?: import('./event-locations').EventLocationsBundle }>(`/api/events/${id}`),
    createEvent: (data: { name: string; description?: string; startTime?: string; endTime?: string; timezone?: string; locations?: Array<Record<string, unknown>> }) =>
      apiFetch<{ event: any; locations?: import('./event-locations').EventLocationsBundle }>('/api/events', { method: 'POST', userAction: true, body: JSON.stringify(data) }),
    updateEvent: (id: string, data: { name?: string; description?: string; startTime?: string; endTime?: string; timezone?: string }) =>
      apiFetch<{ event: any }>(`/api/events/${id}`, { method: 'PUT', userAction: true, body: JSON.stringify(data) }),
    deleteEvent: (id: string) =>
      apiFetch(`/api/events/${id}`, { method: 'DELETE' }),
    uploadEventImage: (eventId: string, body: { data?: string; mediaAssetId?: string; variant?: 'primary' | 'vertical' }) =>
      apiFetch<{ event: any }>(`/api/events/${eventId}/image`, { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    deleteEventImage: (eventId: string, variant: 'primary' | 'vertical' | 'all' = 'primary') =>
      apiFetch<{ event: any }>(`/api/events/${eventId}/image?variant=${variant}`, { method: 'DELETE', userAction: true }),
    getEventLocations: (eventId: string) =>
      apiFetch<import('./event-locations').EventLocationsBundle>(`/api/events/${eventId}/locations`),
    saveEventLocations: (eventId: string, body: { locations?: Array<Record<string, unknown>>; hiddenDerived?: string[] }) =>
      apiFetch<import('./event-locations').EventLocationsBundle>(`/api/events/${eventId}/locations`, { method: 'PUT', userAction: true, body: JSON.stringify(body) }),
    getPlatforms: (includeUnverified = false) =>
      apiFetch<{ platforms: import('./event-locations').MetaversePlatform[] }>(`/api/platforms${includeUnverified ? '?includeUnverified=1' : ''}`),
    createPlatform: (body: { name: string; homepageUrl: string; category?: string; accentColor?: string; joinHint?: string }) =>
      apiFetch<{ platform: import('./event-locations').MetaversePlatform }>('/api/platforms', { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    updatePlatform: (id: string, body: { name?: string; category?: string; homepageUrl?: string | null; accentColor?: string; joinHint?: string; verified?: boolean }) =>
      apiFetch<{ platform: import('./event-locations').MetaversePlatform }>(`/api/platforms/${id}`, { method: 'PATCH', userAction: true, body: JSON.stringify(body) }),
    deletePlatform: (id: string) =>
      apiFetch<void>(`/api/platforms/${id}`, { method: 'DELETE', userAction: true }),
    linkSceneToEvent: (eventId: string, sceneId: string) =>
      apiFetch<{ link: any }>(`/api/events/${eventId}/link-scene`, { method: 'POST', body: JSON.stringify({ sceneId }) }),
    unlinkSceneFromEvent: (eventId: string, sceneId: string) =>
      apiFetch(`/api/events/${eventId}/unlink-scene/${sceneId}`, { method: 'DELETE' }),
    linkGiveawayToEvent: (eventId: string, giveawayId: string) =>
      apiFetch<{ link: any }>(`/api/events/${eventId}/link-giveaway`, { method: 'POST', body: JSON.stringify({ giveawayId }) }),
    unlinkGiveawayFromEvent: (eventId: string, giveawayId: string) =>
      apiFetch(`/api/events/${eventId}/unlink-giveaway/${giveawayId}`, { method: 'DELETE' }),

    // Design Studio
    getStudioUsage: () => apiFetch<StudioUsage>('/api/studio/usage'),
    getStudioDesigns: (archived = false) => apiFetch<StudioDesign[]>(`/api/studio/designs${archived ? '?archived=true' : ''}`),
    createStudioDesign: (body: { kind: StudioKind; sceneShape?: SceneShape; agent: string; name?: string }) =>
      apiFetch<StudioDesign>('/api/studio/designs', { method: 'POST', body: JSON.stringify(body) }),
    getStudioDesign: (id: string) => apiFetch<StudioDetail>(`/api/studio/designs/${id}`),
    // 👍 / 👎 on a revision (LIV-142), and a 👎's free try-again
    rateStudioRevision: (id: string, jobId: string, body: ReturnType<typeof ratingBody>) =>
      apiFetch<StudioRevision>(`/api/studio/designs/${id}/revisions/${jobId}/rating`, { method: 'PUT', body: JSON.stringify(body) }),
    clearStudioRating: (id: string, jobId: string) => apiFetch<void>(`/api/studio/designs/${id}/revisions/${jobId}/rating`, { method: 'DELETE' }),
    tryStudioRevisionAgain: (id: string, jobId: string) =>
      apiFetch<{ jobId: string }>(`/api/studio/designs/${id}/revisions/${jobId}/try-again`, { method: 'POST' }),
    getStudioDefaults: () => apiFetch<{ agents: Record<StudioKind, string | null> }>('/api/studio/defaults'),
    updateStudioDesign: (id: string, patch: { name?: string; agent?: string; archived?: boolean }) =>
      apiFetch<StudioDesign>(`/api/studio/designs/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
    setStudioWall: (id: string, body: { shown: boolean; marketplaceUrl?: string | null }) =>
      apiFetch<WallState>(`/api/studio/designs/${id}/wall`, { method: 'PUT', body: JSON.stringify(body) }),
    // "Improve my prompt": a rewrite of the draft, never sent to the agent
    studioPromptHelp: (id: string, body: { text: string; selectedSlots?: string[]; answers?: Record<string, string> }) =>
      apiFetch<PromptHelp>(`/api/studio/designs/${id}/prompt-help`, { method: 'POST', body: JSON.stringify(body) }),
    // Starting the design's machine while the person writes a prompt: always 204, fire and forget
    warmStudioDesign: (id: string) => apiFetch<void>(`/api/studio/designs/${id}/warm`, { method: 'POST' }),
    /** `query`: ideaParams (studio-ideas.ts). */
    studioPromptIdeas: (id: string, query: string) => apiFetch<PromptIdeas>(`/api/studio/designs/${id}/prompt-ideas?${query}`),
    sendStudioPrompt: (id: string, body: { text?: string; selectedSlots?: string[]; continue?: boolean; fixChecks?: boolean; ideaId?: string; selection?: import('@virvixr/shared').StudioVertexSelection }) =>
      apiFetch<{ jobId: string }>(`/api/studio/designs/${id}/prompts`, { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    /** Free manual vertex edit on a wearable piece (LIV-179 Phase 2). */
    submitStudioVertexEdit: (id: string, body: import('@virvixr/shared').StudioVertexEdit) =>
      apiFetch<{ jobId: string }>(`/api/studio/designs/${id}/vertex-edits`, { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    /** Virvi support's note to the people on a design: starts no agent (support only). */
    askStudioHelp: (id: string, text: string) =>
      apiFetch<{ help: { id: string } }>(`/api/studio/designs/${id}/help`, { method: 'POST', userAction: true, body: JSON.stringify({ text }) }),
    sendStudioSupportNote: (id: string, text: string) =>
      apiFetch<{ message: StudioMessage }>(`/api/studio/designs/${id}/support-notes`, { method: 'POST', userAction: true, body: JSON.stringify({ text }) }),
    /** Team chat on a shared design (LIV-159): starts no agent; read as context on the next prompt. */
    sendStudioTeamMessage: (id: string, text: string) =>
      apiFetch<{ message: StudioMessage }>(`/api/studio/designs/${id}/team-messages`, { method: 'POST', userAction: true, body: JSON.stringify({ text }) }),
    requestStudioRender: (id: string, body: ({ category: string } & RenderView) | { category: string; bodyShape: 'male' | 'female'; mode: 'orbit' }
      | { category: string; mode: 'orbit' | 'scale' }) =>
      apiFetch<{ status: 'ready'; frames: number; urls: string[] } | { status: 'queued' }>(`/api/studio/designs/${id}/renders`, { method: 'POST', body: JSON.stringify(body) }),
    /**
     * An emote view with every piece worn (or, with `categories`, Finalize's selection and the finalized pieces); a
     * scene design's walk-through takes no view.
     */
    requestStudioSetRender: (id: string, view?: RenderView, categories: string[] | null = null) =>
      apiFetch<{ status: 'ready'; frames: number; fps: number | null; urls: string[] } | { status: 'queued' }>(`/api/studio/designs/${id}/set-renders`, { method: 'POST', body: JSON.stringify({ ...view, ...(categories ? { categories } : {}) }) }),
    /** A set view's frames when rendered already, never asking for a render (what a viewer may read, LIV-159). */
    getStudioSetFrames: (id: string, view?: RenderView, categories: string[] | null = null) => {
      const q = new URLSearchParams()
      if (view) {
        q.set('bodyShape', view.bodyShape)
        q.set('outfit', view.outfit)
        if (view.emote) q.set('emote', view.emote)
      }
      if (categories?.length) q.set('categories', categories.join(','))
      const qs = q.toString()
      return apiFetch<{ status: 'ready'; frames: number; fps: number | null; urls: string[] } | { status: string }>(`/api/studio/designs/${id}/set-frames${qs ? `?${qs}` : ''}`)
    },
    checkStudioEmote: (id: string, body: { emote: string; bodyShape: 'male' | 'female' }, categories: string[] | null = null) =>
      apiFetch<void>(`/api/studio/designs/${id}/emote-checks`, { method: 'POST', body: JSON.stringify({ ...body, state: 'fine', ...(categories ? { categories } : {}) }) }),
    reportStudioClipping: (id: string, body: { emote: string; bodyShape: 'male' | 'female'; outfit: string }, categories: string[] | null = null) =>
      apiFetch<{ jobId: string }>(`/api/studio/designs/${id}/clipping`, { method: 'POST', body: JSON.stringify({ ...body, ...(categories ? { categories } : {}) }) }),
    requestStudioFinalizeRenders: (id: string, categories: string[] | null = null) =>
      apiFetch<{ queued: number }>(`/api/studio/designs/${id}/finalize-renders`, categories ? { method: 'POST', body: JSON.stringify({ categories }) } : { method: 'POST' }),
    /** The emote step for Finalize's selection: the chosen and finalized pieces worn together. */
    getStudioSet: (id: string, categories: string[]) =>
      apiFetch<StudioSet>(`/api/studio/designs/${id}/set?categories=${categories.join(',')}`),
    /** The finalize quote: every payable piece, or only `categories`, priced by the server. */
    getStudioQuote: (id: string, categories: string[] | null = null) =>
      apiFetch<Quote>(`/api/studio/designs/${id}/finalize${categories?.length ? `?categories=${categories.join(',')}` : ''}`),
    finalizeStudio: (id: string, body: { categories?: string[]; reports?: Record<string, string>; method: CheckoutMethod }, signUpCtx?: BlockedCtx) =>
      apiFetch<CheckoutResult>(`/api/studio/designs/${id}/finalize`, { method: 'POST', userAction: true, body: JSON.stringify(body), signUpCtx }),
    redeemGiftCode: (code: string) =>
      apiFetch<{ prompts: number; finalizes: number }>('/api/studio/gift-codes/redeem', { method: 'POST', body: JSON.stringify({ code }) }),
    buyStudioPrompts: (packs: number, method: CheckoutMethod, signUpCtx?: BlockedCtx) =>
      apiFetch<CheckoutResult>('/api/studio/topups', { method: 'POST', body: JSON.stringify({ packs, method }), signUpCtx }),
    // MANA: report the transaction that pays a quote, then poll the payment until Polygon confirms it
    reportStudioManaTx: (paymentId: string, txHash: string) =>
      apiFetch<{ status: 'granted' | 'confirming' }>(`/api/studio/payments/${paymentId}/mana-tx`, { method: 'POST', body: JSON.stringify({ txHash }) }),
    getStudioPayment: (paymentId: string) =>
      apiFetch<{ status: 'pending' | 'paid' | 'expired' | string; method: string; expiresAt: string | null; manaTxHash: string | null }>(`/api/studio/payments/${paymentId}`),
    requestStudioManaRefund: (reportId: string) =>
      apiFetch<{ id: string; status: 'requested'; usdCents: number }>('/api/studio/mana-refunds', { method: 'POST', body: JSON.stringify({ reportId }) }),
    reportStudioMistake: (id: string, category: string, n: number, text: string) =>
      apiFetch<{ status: 'refunded'; refundCents: number; creditedCents: number; manaCents: number } | { status: 'in_review' }>(`/api/studio/designs/${id}/pieces/${category}/revisions/${n}/report`, { method: 'POST', body: JSON.stringify({ text }) }),
    retryStudioPackage: (id: string, category: string, n: number, signUpCtx?: BlockedCtx) =>
      apiFetch<{ jobId: string }>(`/api/studio/designs/${id}/pieces/${category}/revisions/${n}/package/retry`, { method: 'POST', signUpCtx }),
    /** A file for the agent: the body is the file itself (the server reads its contents to tell its type). */
    uploadStudioFile: async (id: string, file: File, signUpCtx?: BlockedCtx): Promise<StudioUpload> => {
      const send = async (bearer: string | null) => {
        const res = await fetch(`${API_URL}/api/studio/designs/${id}/uploads?name=${encodeURIComponent(file.name)}`, {
          method: 'POST', body: file, headers: { ...requestHeaders(bearer, {}), 'Content-Type': 'application/octet-stream' },
        })
        return { res, body: await res.json().catch(() => ({ error: `HTTP ${res.status}` })) }
      }
      let { res, body } = await send(token)
      // The access token ran out: renew it (or follow a trial converted in another tab) and send once more
      if (res.status === 401 && token) {
        const fresh = body.error === 'trial_ended' ? swapToStoredAccount(token) : await renew()
        if (fresh) ({ res, body } = await send(fresh))
      }
      // A trial at its upload limit: ask for a sign-up in the page, then upload once more with the new session
      const blocked = !res.ok && user?.trial ? accountRequired({ status: res.status, body }) : null
      if (blocked) {
        let fresh: string | null = null
        try { fresh = await openSignUp({ action: blocked.action, ctx: signUpCtx ?? {} }) } catch {}
        if (fresh) ({ res, body } = await send(fresh))
      }
      if (!res.ok) {
        dropDeadSession(res.status, body)
        throw Object.assign(new Error(body.error || `API error ${res.status}`), { status: res.status, body })
      }
      return body
    },
    deleteStudioUpload: (id: string, uploadId: string) => apiFetch(`/api/studio/designs/${id}/uploads/${uploadId}`, { method: 'DELETE' }),
    /** An uploaded image's bytes, for its thumbnail (the route needs the bearer header, so no plain <img src>). */
    getStudioUploadBlob: async (id: string, uploadId: string): Promise<Blob> => {
      const res = await fetch(`${API_URL}/api/studio/designs/${id}/uploads/${uploadId}`, { headers: requestHeaders(token, {}) })
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status })
      return res.blob()
    },
    /** The paid revision's package, through the authenticated route: no package URL is ever put in the page. */
    downloadStudioPackage: async (id: string, category: string, n: number, signUpCtx?: BlockedCtx): Promise<{ blob: Blob; filename: string }> =>
      downloadBlob(`/api/studio/designs/${id}/pieces/${category}/revisions/${n}/package`, `${category}-r${n}.zip`, signUpCtx),
    /** Every piece's newest ready package in one zip ("Download all"), through the same kind of authenticated route. */
    downloadStudioPackages: (id: string, signUpCtx?: BlockedCtx): Promise<{ blob: Blob; filename: string }> =>
      downloadBlob(`/api/studio/designs/${id}/packages`, 'design.zip', signUpCtx),
    // Sharing a design (LIV-159): its people and invites, my invites, and packages kept from designs I've left
    /** `invites` (with their links) for the owner alone. */
    getStudioPeople: (id: string) => apiFetch<{ members: StudioMember[]; invites?: StudioInvite[] }>(`/api/studio/designs/${id}/people`),
    getStudioPool: (id: string) => apiFetch<import('./studio-pool').StudioPoolState>(`/api/studio/designs/${id}/pool`),
    addStudioPool: (id: string, kind: import('./studio-pool').PoolKind, amount: number) =>
      apiFetch<import('./studio-pool').StudioPoolState>(`/api/studio/designs/${id}/pool/add`, { method: 'POST', userAction: true, body: JSON.stringify({ kind, amount }) }),
    takeBackStudioPool: (id: string, body: { contributionId?: string; amount?: number } = {}) =>
      apiFetch<import('./studio-pool').StudioPoolState & { returned: number }>(`/api/studio/designs/${id}/pool/take-back`, { method: 'POST', userAction: true, body: JSON.stringify(body) }),
    inviteToStudioDesign: (id: string, to: InviteTarget, role: InviteRole) =>
      apiFetch<{ invite: StudioInvite }>(`/api/studio/designs/${id}/invites`, { method: 'POST', body: JSON.stringify({ ...to, role }) }),
    cancelStudioInvite: (id: string, inviteId: string) => apiFetch<void>(`/api/studio/designs/${id}/invites/${inviteId}/cancel`, { method: 'POST' }),
    resendStudioInvite: (id: string, inviteId: string) =>
      apiFetch<{ invite: StudioInvite }>(`/api/studio/designs/${id}/invites/${inviteId}/resend`, { method: 'POST' }),
    setStudioMemberRole: (id: string, userId: string, role: InviteRole) =>
      apiFetch<{ userId: string; role: InviteRole }>(`/api/studio/designs/${id}/members/${userId}`, { method: 'PATCH', body: JSON.stringify({ role }) }),
    /** The owner removing someone, or a member leaving (their own id). */
    removeStudioMember: (id: string, userId: string) => apiFetch<void>(`/api/studio/designs/${id}/members/${userId}`, { method: 'DELETE' }),
    // The bell (LIV-159): my notifications; `before` is the last item's updatedAt
    getNotifications: (before?: string) =>
      apiFetch<{ items: NotificationItem[]; more: boolean }>(`/api/notifications?limit=20${before ? `&before=${encodeURIComponent(before)}` : ''}`),
    getUnreadNotifications: () => apiFetch<{ count: number }>('/api/notifications/unread-count'),
    markNotificationRead: (id: string) => apiFetch<void>(`/api/notifications/${id}/read`, { method: 'POST' }),
    markAllNotificationsRead: () => apiFetch<void>('/api/notifications/read-all', { method: 'POST' }),
    /** LIV-30: which notice groups reach the bell. */
    getNotificationSettings: () => apiFetch<NotificationSettingsResponse>('/api/notifications/settings'),
    setNotificationGroup: (group: string, on: boolean) =>
      apiFetch<NotificationSettingsResponse>('/api/notifications/settings', { method: 'PUT', body: JSON.stringify({ group, on }) }),
    setNotificationChannels: (patch: { group?: string; inApp?: boolean; inWorld?: boolean; email?: NotificationEmailMode; emailDigestEnabled?: boolean }) =>
      apiFetch<NotificationSettingsResponse>('/api/notifications/settings', { method: 'PUT', body: JSON.stringify(patch) }),
    getMyStudioInvites: () => apiFetch<MyInvite[]>('/api/studio/invites'),
    acceptStudioInvite: (inviteId: string) =>
      apiFetch<{ designId: string; role: InviteRole }>(`/api/studio/invites/${inviteId}/accept`, { method: 'POST' }),
    declineStudioInvite: (inviteId: string) => apiFetch<void>(`/api/studio/invites/${inviteId}/decline`, { method: 'POST' }),
    getStudioInviteLink: (token: string) => apiFetch<InviteLinkView>(`/api/studio/invite-links/${token}`),
    acceptStudioInviteLink: (token: string) =>
      apiFetch<{ designId: string; role: InviteRole }>(`/api/studio/invite-links/${token}/accept`, { method: 'POST' }),
    getStudioPastPackages: () => apiFetch<PastPackage[]>('/api/studio/past-packages'),
    downloadStudioPastPackage: (entitlementId: string): Promise<{ blob: Blob; filename: string }> =>
      downloadBlob(`/api/studio/past-packages/${entitlementId}/package`, 'package.zip'),
    // Revenue-sharing split contracts (LIV-164)
    getContractsConfig: () => apiFetch<ContractsConfigResponse>('/api/contracts/config'),
    listContracts: () => apiFetch<ContractsListResponse>('/api/contracts'),
    resolveContractRecipient: (input: string) =>
      apiFetch<ResolvedRecipientResponse>('/api/contracts/resolve-recipient', { method: 'POST', body: JSON.stringify({ input }) }),
    createSplitContract: (body: {
      kind?: 'split' | 'waterfall'
      name: string
      description: string
      chain: SplitChain
      recipients: Array<{ address: string; percent: string; inputLabel: string; resolvedSource: 'address' | 'dcl' | 'ens' }>
      waterfall?: {
        paybackRecipient?: string
        paybackInputLabel?: string
        paybackResolvedSource?: 'address' | 'dcl' | 'ens'
        paybackToken: string
        paybackAmount?: string
        tranches?: Array<{
          recipient: string
          inputLabel: string
          resolvedSource: 'address' | 'dcl' | 'ens'
          amount: string
        }>
      }
      isMutable?: boolean
      controller?: {
        address: string
        inputLabel: string
        resolvedSource: 'address' | 'dcl' | 'ens'
      }
      autoDistribute?: boolean
    }) => apiFetch<{ contract: SplitContractDetail }>('/api/contracts/splits', { method: 'POST', body: JSON.stringify(body) }),
    updateSplitContractSettings: (contractId: string, body: { autoDistribute: boolean }) =>
      apiFetch<{ contract: SplitContractDetail }>(`/api/contracts/splits/${contractId}/settings`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
    prepareSplitUpdate: (
      contractId: string,
      recipients: Array<{ address: string; percent: string; inputLabel: string; resolvedSource: 'address' | 'dcl' | 'ens' }>,
    ) =>
      apiFetch<PreparedSplitUpdateResponse>(`/api/contracts/splits/${contractId}/update-split/prepare`, {
        method: 'POST',
        body: JSON.stringify({ recipients }),
      }),
    syncSplitUpdate: (
      contractId: string,
      recipients: Array<{ address: string; percent: string; inputLabel: string; resolvedSource: 'address' | 'dcl' | 'ens' }>,
    ) =>
      apiFetch<{ contract: SplitContractDetail }>(`/api/contracts/splits/${contractId}/update-split/sync`, {
        method: 'POST',
        body: JSON.stringify({ recipients }),
      }),
    enableContractShareLink: (contractId: string, body: { role?: 'viewer' | 'distributor'; rotate?: boolean }) =>
      apiFetch<{ shareLink: ContractShareLinkView }>(`/api/contracts/splits/${contractId}/share-link`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    revokeContractShareLink: (contractId: string) =>
      apiFetch<void>(`/api/contracts/splits/${contractId}/share-link`, { method: 'DELETE' }),
    getPublicSharedContract: (token: string, opts?: { customToken?: string; distributor?: string }) => {
      const qs = new URLSearchParams()
      if (opts?.customToken?.trim()) qs.set('token', opts.customToken.trim())
      if (opts?.distributor?.trim()) qs.set('distributor', opts.distributor.trim())
      const suffix = qs.toString() ? `?${qs.toString()}` : ''
      return apiFetch<PublicSharedContractResponse>(
        `/api/contracts/public/share/${encodeURIComponent(token.trim())}${suffix}`,
      )
    },
    // Creator Smart-Contract Vaults (Vesting/Retainer, Auto-Swap USDC, Event Prize Pool, Milestone Escrow)
    listCreatorVaults: () =>
      apiFetch<{ created: CreatorVaultView[]; participating: CreatorVaultView[] }>('/api/contracts/vaults'),
    createCreatorVault: (body: {
      kind: CreatorVaultKind
      name: string
      description?: string
      chain: SplitChain
      token: string
      linkedEventId?: string
      config: Record<string, unknown>
    }) => apiFetch<{ vault: CreatorVaultView }>('/api/contracts/vaults', { method: 'POST', body: JSON.stringify(body) }),
    getCreatorVault: (vaultId: string) => apiFetch<{ vault: CreatorVaultView }>(`/api/contracts/vaults/${vaultId}`),
    confirmCreatorVaultDeploy: (vaultId: string, body: { contractAddress: string; txHash?: string }) =>
      apiFetch<{ vault: CreatorVaultView }>(`/api/contracts/vaults/${vaultId}/confirm-deploy`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    getCreatorVaultChain: (vaultId: string) =>
      apiFetch<VaultOnChainState>(`/api/contracts/vaults/${vaultId}/chain`),
    encodeCreatorVaultAction: (vaultId: string, body: Record<string, unknown>) =>
      apiFetch<EncodedVaultActionResponse>(`/api/contracts/vaults/${vaultId}/encode-action`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    deleteCreatorVault: (vaultId: string) =>
      apiFetch<void>(`/api/contracts/vaults/${vaultId}`, { method: 'DELETE' }),
    getPublicCreatorVault: (token: string) =>
      apiFetch<{ vault: CreatorVaultView; chainState: VaultOnChainState | null }>(
        `/api/contracts/vaults/public/${encodeURIComponent(token.trim())}`,
      ),
    getSplitContract: (contractId: string) => apiFetch<{ contract: SplitContractDetail }>(`/api/contracts/splits/${contractId}`),
    getSplitContractChain: (contractId: string, tokenAddr?: string) => {
      const qs = tokenAddr?.trim() ? `?token=${encodeURIComponent(tokenAddr.trim())}` : ''
      return apiFetch<SplitChainStateResponse>(`/api/contracts/splits/${contractId}/chain${qs}`)
    },
    checkoutSplitContract: (contractId: string, body: { method: 'card' | 'credit' | 'admin'; confirmImmutable: boolean }) =>
      apiFetch<
        | { kind: 'stripe_redirect'; url: string }
        | { kind: 'deployed'; contractAddress: string; waterfallAddress?: string | null; primaryAddress?: string; txHash: string }
      >(
        `/api/contracts/splits/${contractId}/checkout`,
        { method: 'POST', userAction: true, body: JSON.stringify(body) },
      ),
    retrySplitContractDeploy: (contractId: string) =>
      apiFetch<{ contractAddress: string; waterfallAddress?: string | null; primaryAddress?: string }>(
        `/api/contracts/splits/${contractId}/retry-deploy`,
        { method: 'POST' },
      ),
    deleteSplitContract: (contractId: string) =>
      apiFetch<void>(`/api/contracts/splits/${contractId}`, { method: 'DELETE' }),
    listContractShares: (contractId: string) =>
      apiFetch<import('./contracts').ContractSharesResponse>(`/api/contracts/splits/${contractId}/shares`),
    addContractShare: (
      contractId: string,
      body: { userId?: string; identifier?: string; role: 'distributor' | 'viewer'; matchedWallet?: string | null },
    ) =>
      apiFetch<{ share: import('./contracts').ContractShareView }>(`/api/contracts/splits/${contractId}/shares`, {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    removeContractShare: (contractId: string, targetUserId: string) =>
      apiFetch<void>(`/api/contracts/splits/${contractId}/shares/${targetUserId}`, { method: 'DELETE' }),
    recommendContractShares: (
      wallets: Array<{ address: string; inputLabel?: string; percentBps?: number; isPaybackRecipient?: boolean }>,
    ) =>
      apiFetch<{ recommendations: import('./contracts').ContractShareRecommendation[] }>(
        '/api/contracts/share-recommendations',
        { method: 'POST', body: JSON.stringify({ wallets }) },
      ),
    // Creator Project Sponsorships (LIV-168)
    getSponsorshipsOverview: () => apiFetch<SponsorshipsOverviewResponse>('/api/sponsorships'),
    createSponsorship: (body: Record<string, unknown>) =>
      apiFetch<{ sponsorship: SponsorshipView }>('/api/sponsorships', { method: 'POST', body: JSON.stringify(body) }),
    updateSponsorship: (id: string, body: Record<string, unknown>) =>
      apiFetch<{ sponsorship: SponsorshipView }>(`/api/sponsorships/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    reviewSponsorship: (id: string, body: Record<string, unknown>) =>
      apiFetch<{ sponsorship: SponsorshipView }>(`/api/sponsorships/${id}/review`, { method: 'POST', body: JSON.stringify(body) }),
    publishSponsorship: (id: string, body: Record<string, unknown>) =>
      apiFetch<{ sponsorship: SponsorshipView }>(`/api/sponsorships/${id}/publish`, { method: 'POST', body: JSON.stringify(body) }),
    // Custom & Imported Attendance Token Contracts (LIV-247)
    listCustomBeatContracts: () => apiFetch<CustomBeatContractsListResponse>('/api/beats/contracts'),
    inspectCustomBeatContract: (body: { chain: string; address: string; tokenId?: string; vaultWallet?: string }) =>
      apiFetch<{ inspection: ContractInspectionResult }>('/api/beats/contracts/inspect', { method: 'POST', body: JSON.stringify(body) }),
    prepareBrandedBeatDeploy: (body: { chain: string; collectionName: string; collectionSymbol: string; adminAddress: string; deployerAddress?: string; deployerNonce?: number; baseUri?: string }) =>
      apiFetch<{ deployment: BrandedBeatDeployPrep }>('/api/beats/contracts/deploy-prepare', { method: 'POST', body: JSON.stringify(body) }),
    getBeatContractOwnershipChallenge: (body: { chain: string; address: string; vaultWallet?: string }) =>
      apiFetch<{ message: string }>('/api/beats/contracts/ownership-challenge', { method: 'POST', body: JSON.stringify(body) }),
    registerDeployedBrandedBeat: (body: { chain: string; address: string; name?: string; ownershipSignature?: string }) =>
      apiFetch<{ contract: BeatContractView }>('/api/beats/contracts/register-deployed', { method: 'POST', body: JSON.stringify(body) }),
    importCustomBeatContract: (body: Record<string, unknown>) =>
      apiFetch<{ contract: BeatContractView }>('/api/beats/contracts', { method: 'POST', body: JSON.stringify(body) }),
    verifyCustomBeatContractDelegation: (id: string) =>
      apiFetch<{ contract: BeatContractView; inspection: ContractInspectionResult }>(`/api/beats/contracts/${id}/verify-delegation`, { method: 'POST' }),
    updateCustomBeatContract: (id: string, body: Record<string, unknown>) =>
      apiFetch<{ contract: BeatContractView }>(`/api/beats/contracts/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    deleteCustomBeatContract: (id: string) =>
      apiFetch<void>(`/api/beats/contracts/${id}`, { method: 'DELETE' }),
    exportCustomBeatContractMetadata: (id: string) =>
      apiFetch<Record<string, unknown>>(`/api/beats/contracts/${id}/metadata-export`),
    // Admin Monthly Costs & P&L Tracker
    getAdminCosts: (month?: string, live = false) => {
      const qs = new URLSearchParams()
      if (month) qs.set('month', month)
      if (live) qs.set('live', '1')
      const suffix = qs.toString() ? `?${qs.toString()}` : ''
      return apiFetch<AdminMonthlyCostsReport>(`/api/admin/costs${suffix}`)
    },
    exportAdminCostsCsv: (month: string) =>
      downloadBlob(`/api/admin/costs/export.csv?month=${encodeURIComponent(month)}`, `virvi-costs-${month}.csv`),
    createAdminCostEntry: (body: Record<string, unknown>) =>
      apiFetch<{ entry: AdminCostEntryView }>('/api/admin/costs/entries', { method: 'POST', body: JSON.stringify(body) }),
    updateAdminCostEntry: (id: string, body: Record<string, unknown>) =>
      apiFetch<{ entry: AdminCostEntryView }>(`/api/admin/costs/entries/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    deleteAdminCostEntry: (id: string) =>
      apiFetch<void>(`/api/admin/costs/entries/${id}`, { method: 'DELETE' }),
    // Resonite worlds & ProtoFlux connector (LIV-210)
    getResoniteWorlds: (sceneId: string) =>
      apiFetch<{ worlds: import('@virvixr/shared').ResoniteWorldSummary[]; latestConnectorVersion: string }>(
        `/api/resonite/worlds?sceneId=${encodeURIComponent(sceneId)}`,
      ),
    createResoniteWorld: (body: { sceneId: string; name: string }) =>
      apiFetch<{ world: import('@virvixr/shared').ResoniteWorldSummary; key: string }>('/api/resonite/worlds', {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(body),
      }),
    updateResoniteWorld: (id: string, body: { name: string }) =>
      apiFetch<{ world: import('@virvixr/shared').ResoniteWorldSummary }>(`/api/resonite/worlds/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        userAction: true,
        body: JSON.stringify(body),
      }),
    rotateResoniteWorldKey: (id: string) =>
      apiFetch<{ world: import('@virvixr/shared').ResoniteWorldSummary; key: string }>(`/api/resonite/worlds/${encodeURIComponent(id)}/rotate-key`, {
        method: 'POST',
        userAction: true,
      }),
    deleteResoniteWorld: (id: string) =>
      apiFetch<{ ok: boolean }>(`/api/resonite/worlds/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        userAction: true,
      }),
    // Account Passkeys & passwordless migration (LIV-293)
    getPasskeys: () =>
      apiFetch<{
        passkeys: Array<{
          id: string
          label: string
          deviceType: 'singleDevice' | 'multiDevice'
          backedUp: boolean
          transports: string[]
          lastUsedAt: string | null
          createdAt: string
          proofIdentities?: Array<{ identityId: string; handle: string }>
        }>
        hasPassword: boolean
        canRemovePassword: boolean
      }>('/api/auth/passkeys'),
    startAddPasskey: () =>
      apiFetch<{ challengeId: string; options: any }>('/api/auth/passkeys/add/options', {
        method: 'POST',
        userAction: true,
      }),
    finishAddPasskey: (body: { challengeId: string; response: unknown; label?: string }) =>
      apiFetch<{ passkey: { id: string; label: string; deviceType: 'singleDevice' | 'multiDevice'; backedUp: boolean; transports: string[]; lastUsedAt: string | null; createdAt: string } }>('/api/auth/passkeys/add/verify', {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(body),
      }),
    renamePasskey: (id: string, label: string) =>
      apiFetch<{ passkey: { id: string; label: string; deviceType: 'singleDevice' | 'multiDevice'; backedUp: boolean; transports: string[]; lastUsedAt: string | null; createdAt: string } }>(`/api/auth/passkeys/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        userAction: true,
        body: JSON.stringify({ label }),
      }),
    deletePasskey: (id: string) =>
      apiFetch<{ ok: boolean }>(`/api/auth/passkeys/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        userAction: true,
      }),
    removePassword: () =>
      apiFetch<{ ok: boolean; hasPassword: boolean }>('/api/auth/password', {
        method: 'DELETE',
        userAction: true,
      }),
    // Virvi Proof Welcome Drop (LIV-294)
    getProofWelcomeDropStatus: () =>
      apiFetch<{
        enabled: boolean
        chain?: 'polygon' | 'polygon-amoy'
        contractAddress?: string
        explorerBaseUrl?: string
        amountMana?: number
        maxClaims?: number
        slotsClaimed?: number
        slotsRemaining?: number
        paused?: boolean
        olderWalletEnabled?: boolean
        excluded?: boolean
        identifierCollision?: boolean
        entry?: {
          id: string
          status: 'queued' | 'sent' | 'paid' | 'failed' | 'blocked'
          walletAddress: string
          qualifyingKind: 'github' | 'discord' | 'domain' | 'older_wallet'
          txHash: string | null
          explorerUrl: string | null
          paidAt: string | null
          createdAt: string
        } | null
        checklist?: {
          hasVerifiedWallet: boolean
          walletAddress: string | null
          hasSecondProof: boolean
          github: { linked: boolean; qualified: boolean; tooNew: boolean; retryPending: boolean }
          discord: { linked: boolean; qualified: boolean; tooNew: boolean }
          domain: { linked: boolean; qualified: boolean; privateSuffixRejected: boolean }
        } | null
      }>('/api/proof/welcome-drop'),
    getAdminProofWelcomeDrop: () =>
      apiFetch<{
        configured: boolean
        enabled: boolean
        enabledFlag: boolean
        chain: 'polygon' | 'polygon-amoy'
        contractAddress: string | null
        explorerBaseUrl: string
        amountMana: number
        maxClaims: number
        olderWalletEnabled: boolean
        counts: {
          queued: number
          sent: number
          paid: number
          failed: number
          blocked: number
          activeSlots: number
          slotsRemaining: number
        }
        contract: {
          claimsPaid: number
          claimsLeft: number
          maxClaims: number
          paused: boolean
          signer: string
          configuredSignerMatches: boolean
        } | null
        contractRpcError: string | null
        gasTank: {
          configured: boolean
          address: string | null
          balanceWei: string | null
          minWei: string
          low: boolean
        }
        entries: Array<{
          id: string
          userId: string
          userEmail: string | null
          userDisplayName: string | null
          walletAddress: string
          qualifyingKind: 'github' | 'discord' | 'domain' | 'older_wallet'
          qualifyingIdentifier: string
          status: 'queued' | 'sent' | 'paid' | 'failed' | 'blocked'
          txHash: string | null
          explorerUrl: string | null
          attempts: number
          lastError: string | null
          blockedReason: string | null
          blockedAt: string | null
          paidAt: string | null
          createdAt: string
          identifiers: Array<{ kind: string; identifier: string; displayLabel: string | null }>
        }>
      }>('/api/admin/proof/welcome-drop'),
    blockAdminProofWelcomeDropEntry: (id: string, reason?: string) =>
      apiFetch<{ entry: { id: string; status: string } }>(`/api/admin/proof/welcome-drop/${encodeURIComponent(id)}/block`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({ reason: reason?.trim() || undefined }),
      }),

    // Interactive Scene Packs (LIV-304)
    listInteractivePacks: () =>
      apiFetch<{ packs: InteractivePackManifest[] }>('/api/interactive-packs'),
    listScenePacks: (sceneId: string, presetId?: string | null) =>
      apiFetch<{
        sceneId: string
        presetId: string
        packs: Array<{
          elementId: string
          instanceId: string | null
          presetId: string
          name: string
          enabled: boolean
          packId: string
          packName: string
          packVersion: string
          variantId: string
          variantName: string
          config: Record<string, boolean | number | string>
          position: { x: number; y: number; z: number }
          rotation: { x: number; y: number; z: number }
          scale: { x: number; y: number; z: number }
          createdAt: string
          updatedAt: string
        }>
      }>(`/api/scenes/${encodeURIComponent(sceneId)}/packs${presetId ? `?presetId=${encodeURIComponent(presetId)}` : ''}`),
    installScenePack: (
      sceneId: string,
      body: {
        packId: string
        variantId: string
        name?: string
        presetId?: string | null
        config?: Record<string, boolean | number | string>
        position?: { x: number; y: number; z: number }
      },
    ) =>
      apiFetch<{ pack: any }>(`/api/scenes/${encodeURIComponent(sceneId)}/packs`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(body),
      }),
    updateScenePack: (
      sceneId: string,
      elementId: string,
      body: {
        name?: string
        enabled?: boolean
        config?: Record<string, boolean | number | string>
        position?: { x: number; y: number; z: number }
      },
    ) =>
      apiFetch<{ pack: any }>(`/api/scenes/${encodeURIComponent(sceneId)}/packs/${encodeURIComponent(elementId)}`, {
        method: 'PATCH',
        userAction: true,
        body: JSON.stringify(body),
      }),
    removeScenePack: (sceneId: string, elementId: string) =>
      apiFetch<void>(`/api/scenes/${encodeURIComponent(sceneId)}/packs/${encodeURIComponent(elementId)}`, {
        method: 'DELETE',
        userAction: true,
      }),

    // ── Unified Creator Payouts & Stripe Connect (LIV-31) ────────────────────
    getPayoutSummary: () =>
      apiFetch<{
        connectConfigured: boolean
        account: {
          id: string
          provider: 'stripe_connect'
          connected: boolean
          country: string
          currency: string
          onboardingStatus: 'not_started' | 'pending' | 'complete' | 'restricted'
          chargesEnabled: boolean
          payoutsEnabled: boolean
          detailsSubmitted: boolean
          taxFormStatus: 'unsubmitted' | 'pending' | 'verified'
          requirementsDue: string[]
          payoutHold: boolean
          payoutHoldReason: string | null
        } | null
        balance: {
          availableCents: number
          pendingCents: number
          paidOutCents: number
          lifetimeGrossCents: number
          lifetimePlatformFeeCents: number
          lifetimeNetCents: number
          currency: string
          platformFeeBps: number
          creatorSharePct: number
          minPayoutCents: number
          canRequestPayout: boolean
          blockedReason: string | null
        }
        ledger: Array<{
          id: string
          source: string
          referenceType: string
          referenceId: string | null
          grossCents: number
          platformFeeBps: number
          platformFeeCents: number
          netCents: number
          currency: string
          status: string
          availableAt: string
          receiptNumber: string
          description: string
          createdAt: string
        }>
        payouts: Array<{
          id: string
          amountCents: number
          currency: string
          status: string
          stripeTransferId: string | null
          failureReason: string | null
          receiptNumber: string
          requestedAt: string
          processedAt: string | null
          completedAt: string | null
        }>
      }>('/api/payouts/summary'),
    startConnectOnboarding: (country?: string) =>
      apiFetch<{ url: string; onboardingStatus: string }>('/api/payouts/connect/onboard', {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(country ? { country } : {}),
      }),
    refreshConnectStatus: () =>
      apiFetch<{
        onboardingStatus: string
        chargesEnabled: boolean
        payoutsEnabled: boolean
        detailsSubmitted: boolean
        taxFormStatus: string
        requirementsDue: string[]
      }>('/api/payouts/connect/refresh', {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({}),
      }),
    openConnectDashboard: () =>
      apiFetch<{ url: string }>('/api/payouts/connect/dashboard', {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({}),
      }),
    requestCreatorPayout: (amountCents?: number) =>
      apiFetch<{
        payout: { id: string; amountCents: number; currency: string; status: string; receiptNumber: string; requestedAt: string }
        remainingAvailableCents: number
      }>('/api/payouts/request', {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(amountCents !== undefined ? { amountCents } : {}),
      }),
    getAdminPayouts: () =>
      apiFetch<{
        config: { connectConfigured: boolean; platformFeeBps: number; creatorSharePct: number; minPayoutCents: number }
        payouts: Array<{
          id: string
          userId: string
          displayName: string
          email: string | null
          amountCents: number
          currency: string
          status: string
          stripeTransferId: string | null
          failureReason: string | null
          receiptNumber: string
          requestedAt: string
          processedAt: string | null
          completedAt: string | null
        }>
        accounts: Array<{
          id: string
          userId: string
          displayName: string
          email: string | null
          connected: boolean
          country: string
          currency: string
          onboardingStatus: string
          payoutsEnabled: boolean
          taxFormStatus: string
          payoutHold: boolean
          payoutHoldReason: string | null
          updatedAt: string
        }>
        ledger: Array<{
          id: string
          userId: string
          displayName: string
          email: string | null
          source: string
          grossCents: number
          platformFeeCents: number
          netCents: number
          currency: string
          status: string
          receiptNumber: string
          description: string
          createdAt: string
        }>
      }>('/api/admin/payouts'),
    processAdminPayout: (payoutId: string) =>
      apiFetch<{ payout: any }>(`/api/admin/payouts/${encodeURIComponent(payoutId)}/process`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({}),
      }),
    cancelAdminPayout: (payoutId: string, reason?: string) =>
      apiFetch<{ payout: any }>(`/api/admin/payouts/${encodeURIComponent(payoutId)}/cancel`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({ reason }),
      }),
    setAdminPayoutHold: (userId: string, hold: boolean, reason?: string) =>
      apiFetch<{ account: any }>(`/api/admin/payouts/accounts/${encodeURIComponent(userId)}/hold`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({ hold, reason }),
      }),
    reverseAdminLedgerEntry: (entryId: string, kind: 'refund' | 'dispute', reason?: string) =>
      apiFetch<{ reversal: any }>(`/api/admin/payouts/ledger/${encodeURIComponent(entryId)}/reverse`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({ kind, reason }),
      }),

    // ── Self-serve Ad Campaigns (LIV-25 Step 3) ─────────────────────────────
    getPublicAdInventory: () =>
      apiFetch<{ inventory: PublicAdInventory }>('/api/ads/inventory'),
    listMyAdCampaigns: () =>
      apiFetch<{ campaigns: BuyerAdCampaign[] }>('/api/ads/campaigns'),
    createAdCampaignCheckout: (body: CreateAdCampaignBody) =>
      apiFetch<AdCampaignCheckoutResult>('/api/ads/campaigns', {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(body),
      }),
    pauseAdCampaign: (campaignId: string) =>
      apiFetch<{ campaign: BuyerAdCampaign }>(`/api/ads/campaigns/${encodeURIComponent(campaignId)}/pause`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({}),
      }),
    resumeAdCampaign: (campaignId: string) =>
      apiFetch<{ campaign: BuyerAdCampaign }>(`/api/ads/campaigns/${encodeURIComponent(campaignId)}/resume`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({}),
      }),

    // ── Virvi City Zoned Buildings & Tenant Leases (LIV-19) ─────────────────
    listPublicCityBuildings: (zone?: CityZone) =>
      apiFetch<{ buildings: PublicCityBuilding[] }>(
        zone ? `/api/city/buildings?zone=${encodeURIComponent(zone)}` : '/api/city/buildings',
      ),
    listSceneCityBuildings: (sceneId: string) =>
      apiFetch<{ buildings: SceneCityBuildingRecord[] }>(`/api/scenes/${encodeURIComponent(sceneId)}/city-buildings`),
    createSceneCityBuilding: (sceneId: string, body: CreateSceneCityBuildingBody) =>
      apiFetch<{ building: SceneCityBuildingRecord }>(`/api/scenes/${encodeURIComponent(sceneId)}/city-buildings`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(body),
      }),
    updateCityBuilding: (
      buildingId: string,
      body: Partial<CreateSceneCityBuildingBody> & { status?: 'available' | 'maintenance' },
    ) =>
      apiFetch<{ building: SceneCityBuildingRecord }>(`/api/city/buildings/${encodeURIComponent(buildingId)}`, {
        method: 'PATCH',
        userAction: true,
        body: JSON.stringify(body),
      }),
    deleteCityBuilding: (buildingId: string) =>
      apiFetch<{ ok: boolean }>(`/api/city/buildings/${encodeURIComponent(buildingId)}`, {
        method: 'DELETE',
        userAction: true,
      }),
    getMyCityLeases: () =>
      apiFetch<{ leases: MyCityLease[]; archives: MyCityArchive[] }>('/api/city/my-leases'),
    leaseCityBuilding: (buildingId: string) =>
      apiFetch<
        | { mode: 'claimed'; lease: any }
        | { mode: 'checkout'; leaseId: string; url: string; priceCents: number; currency: string }
      >(`/api/city/buildings/${encodeURIComponent(buildingId)}/lease`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({}),
      }),
    renewCityLease: (leaseId: string) =>
      apiFetch<
        | { mode: 'renewed'; lease: any }
        | { mode: 'checkout'; leaseId: string; url: string; priceCents: number; currency: string }
      >(`/api/city/leases/${encodeURIComponent(leaseId)}/renew`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify({}),
      }),
    releaseCityLease: (leaseId: string) =>
      apiFetch<{ lease: any; archive: any; archivedItems: number }>(
        `/api/city/leases/${encodeURIComponent(leaseId)}/release`,
        {
          method: 'POST',
          userAction: true,
          body: JSON.stringify({}),
        },
      ),
    restoreCityArchive: (leaseId: string, archiveId: string) =>
      apiFetch<{ restoredCount: number; skippedCount: number }>(
        `/api/city/leases/${encodeURIComponent(leaseId)}/restore-archive/${encodeURIComponent(archiveId)}`,
        {
          method: 'POST',
          userAction: true,
          body: JSON.stringify({}),
        },
      ),

    // ── AI Video Editing Agent (LIV-188) ────────────────────────────────────
    planVideoEdit: (assetId: string, body: { prompt: string; defaultLogoAssetId?: string | null }) =>
      apiFetch<{ plan: VideoEditPlan }>(`/api/media/${encodeURIComponent(assetId)}/video-edit/plan`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(body),
      }),
    renderVideoEdit: (
      assetId: string,
      body: { operations: VideoEditOperation[]; mode: 'new' | 'replace'; outputName?: string; prompt?: string },
    ) =>
      apiFetch<{
        asset: any
        mode: 'new' | 'replace'
        syncedScenes: number
        meta: { durationSec: number; width: number; height: number; hasAudio: boolean }
      }>(`/api/media/${encodeURIComponent(assetId)}/video-edit/render`, {
        method: 'POST',
        userAction: true,
        body: JSON.stringify(body),
      }),
  }), [apiFetch, downloadBlob, token, user?.trial, dropDeadSession, renew, swapToStoredAccount])
}
