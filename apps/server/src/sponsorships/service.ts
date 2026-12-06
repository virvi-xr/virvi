import { isIP } from 'node:net'
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { ZeroAddress, getAddress } from 'ethers'
import { isPrivateAddress, isPrivateHostname } from '../net/public-url.js'
import { db } from '../db/connection.js'
import {
  identities,
  projectSponsorships,
  splitContracts,
  studioDesigns,
  studioFinalizeCredits,
  studioPromptCredits,
  trustLedgerEvents,
  trustProfiles,
  users,
} from '../db/schema.js'
import { resolveSplitRecipientInput } from '../contracts/resolver.js'
import { ContractsError } from '../contracts/validation.js'

export type SponsorshipProjectType = 'wearable' | 'emote' | 'scene' | 'event' | 'other'
export type SponsorshipPlatform = 'decentraland' | 'hyperfy' | 'ar' | 'multi'
export type SponsorshipTermsModel = 'grant' | 'recoup_then_keep' | 'recoup_then_split'
export type SponsorshipStatus =
  | 'submitted'
  | 'in_review'
  | 'approved'
  | 'ready_to_publish'
  | 'published'
  | 'declined'
  | 'withdrawn'

const PROJECT_TYPES = new Set<SponsorshipProjectType>(['wearable', 'emote', 'scene', 'event', 'other'])
const PLATFORMS = new Set<SponsorshipPlatform>(['decentraland', 'hyperfy', 'ar', 'multi'])
const TERMS_MODELS = new Set<SponsorshipTermsModel>(['grant', 'recoup_then_keep', 'recoup_then_split'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ETH_ADDR_RE = /^0x[0-9a-fA-F]{40}$/
const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/

export class SponsorshipError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export interface SponsorshipApplicantInfo {
  userId: string
  displayName: string
  proofHandle: string | null
  avatarUrl: string | null
  karma: number
  uniqueEndorsersCount: number
  dclTrustBadgesCount: number
}

export interface SponsorshipLinkedDesign {
  id: string
  name: string
  kind: string
  status: string
  finalizedAt: string | null
}

export interface SponsorshipLinkedContract {
  id: string
  kind: 'split' | 'waterfall'
  name: string
  chain: string
  status: string
  primaryAddress: string | null
}

export interface SponsorshipView {
  id: string
  projectType: SponsorshipProjectType
  platform: SponsorshipPlatform
  title: string
  concept: string
  referenceUrls: string[]
  studioDesignId: string | null
  linkedDesign: SponsorshipLinkedDesign | null
  payoutWallet: string
  payoutInputLabel: string
  payoutResolvedSource: 'address' | 'dcl' | 'ens'
  requestedStudioSupport: boolean
  requestedSubmissionFee: boolean
  publicPitch: boolean
  status: SponsorshipStatus
  sponsorName: string | null
  termsModel: SponsorshipTermsModel | null
  creatorShareBps: number
  approvedPrompts: number
  approvedFinalizations: number
  coverSubmissionFee: boolean
  estimatedSubmissionFeeUsdCents: number
  recoupMultiplierPct: number
  creditsGrantedAt: string | null
  termsAcceptedAt: string | null
  reviewerNote: string
  creatorSubmissionNote: string
  splitContractId: string | null
  linkedContract: SponsorshipLinkedContract | null
  publishedCollectionAddress: string | null
  publishedMarketplaceUrl: string | null
  publishTxHash: string | null
  creatorshipTransferredTxHash: string | null
  reviewedAt: string | null
  publishedAt: string | null
  createdAt: string
  updatedAt: string
  applicant: SponsorshipApplicantInfo
}

export interface PublicSponsorshipPitch {
  id: string
  projectType: SponsorshipProjectType
  platform: SponsorshipPlatform
  title: string
  concept: string
  referenceUrls: string[]
  requestedStudioSupport: boolean
  requestedSubmissionFee: boolean
  status: SponsorshipStatus
  createdAt: string
  applicant: Omit<SponsorshipApplicantInfo, 'userId'>
}

const SINGLE_LINE_CTRL_RE = /[\x00-\x1f\x7f]/g
const MULTILINE_CTRL_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g

function normalizeHttpUrl(raw: string, fieldName: string): string {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048 || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new SponsorshipError(400, 'invalid_url', `${fieldName} must be a valid https:// URL.`)
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new SponsorshipError(400, 'invalid_url', `${fieldName} must be a valid https:// URL.`)
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new SponsorshipError(400, 'invalid_url', `${fieldName} must start with https:// and contain no credentials.`)
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
  if (!host || isPrivateHostname(host) || (isIP(host) !== 0 && isPrivateAddress(host))) {
    throw new SponsorshipError(400, 'invalid_url', `${fieldName} must point to a public https:// host.`)
  }
  return parsed.toString()
}

function parseStrictNumber(raw: unknown, defaultValue: number): number {
  if (raw === undefined) return defaultValue
  if (typeof raw === 'number') return raw
  if (typeof raw === 'string' && raw.trim() !== '') return Number(raw.trim())
  return Number.NaN
}

function parseReferenceUrls(raw: unknown): string[] {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) {
    throw new SponsorshipError(400, 'invalid_reference_urls', 'Reference links must be a list of URLs.')
  }
  const clean: string[] = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const t = item.trim()
    if (!t) continue
    if (clean.length >= 5) {
      throw new SponsorshipError(400, 'too_many_links', 'Provide at most 5 reference or portfolio links.')
    }
    clean.push(normalizeHttpUrl(t, 'Reference link'))
  }
  return clean
}

async function enrichSponsorshipRows(
  rows: Array<typeof projectSponsorships.$inferSelect>,
): Promise<SponsorshipView[]> {
  if (rows.length === 0) return []

  const userIds = Array.from(new Set(rows.map((r) => r.applicantUserId)))
  const designIds = Array.from(new Set(rows.map((r) => r.studioDesignId).filter((x): x is string => Boolean(x))))
  const contractIds = Array.from(new Set(rows.map((r) => r.splitContractId).filter((x): x is string => Boolean(x))))

  const [userRows, identRows, designRows, contractRows] = await Promise.all([
    db
      .select({ id: users.id, displayName: users.displayName })
      .from(users)
      .where(inArray(users.id, userIds)),
    db
      .select({
        id: identities.id,
        ownerUserId: identities.ownerUserId,
        handle: identities.handle,
        displayName: identities.displayName,
        avatarUrl: identities.avatarUrl,
      })
      .from(identities)
      .where(and(inArray(identities.ownerUserId, userIds), eq(identities.status, 'active')))
      .orderBy(identities.createdAt),
    designIds.length > 0
      ? db
          .select({
            id: studioDesigns.id,
            name: studioDesigns.name,
            kind: studioDesigns.kind,
            status: studioDesigns.status,
            finalizedAt: studioDesigns.finalizedAt,
          })
          .from(studioDesigns)
          .where(inArray(studioDesigns.id, designIds))
      : Promise.resolve([]),
    contractIds.length > 0
      ? db
          .select({
            id: splitContracts.id,
            kind: splitContracts.kind,
            name: splitContracts.name,
            chain: splitContracts.chain,
            status: splitContracts.status,
            contractAddress: splitContracts.contractAddress,
            waterfallAddress: splitContracts.waterfallAddress,
          })
          .from(splitContracts)
          .where(inArray(splitContracts.id, contractIds))
      : Promise.resolve([]),
  ])

  const userById = new Map(userRows.map((u) => [u.id, u]))
  // First (oldest) active Virvi Proof identity per user
  const primaryIdentByUser = new Map<string, (typeof identRows)[number]>()
  for (const idRow of identRows) {
    if (!primaryIdentByUser.has(idRow.ownerUserId)) {
      primaryIdentByUser.set(idRow.ownerUserId, idRow)
    }
  }

  const primaryIdentIds = Array.from(primaryIdentByUser.values()).map((i) => i.id)
  const [trustRows, badgeCountRows] = primaryIdentIds.length > 0
    ? await Promise.all([
        db
          .select({
            identityId: trustProfiles.identityId,
            karmaBalance: trustProfiles.karmaBalance,
            uniqueEndorsersCount: trustProfiles.uniqueEndorsersCount,
          })
          .from(trustProfiles)
          .where(inArray(trustProfiles.identityId, primaryIdentIds)),
        db
          .select({
            toIdentityId: trustLedgerEvents.toIdentityId,
            cnt: sql<number>`count(*)::int`,
          })
          .from(trustLedgerEvents)
          .where(
            and(
              inArray(trustLedgerEvents.toIdentityId, primaryIdentIds),
              eq(trustLedgerEvents.kind, 'contribution_award'),
              sql`${trustLedgerEvents.sourceKey} LIKE 'dcl_badge:%'`,
            ),
          )
          .groupBy(trustLedgerEvents.toIdentityId),
      ])
    : [[], []]

  const trustByIdent = new Map(trustRows.map((t) => [t.identityId, t] as const))
  const badgesByIdent = new Map(badgeCountRows.map((b) => [b.toIdentityId, Number(b.cnt)] as const))
  const designById = new Map(designRows.map((d) => [d.id, d] as const))
  const contractById = new Map(contractRows.map((c) => [c.id, c] as const))

  return rows.map((row) => {
    const u = userById.get(row.applicantUserId)
    const ident = primaryIdentByUser.get(row.applicantUserId)
    const tp = ident ? trustByIdent.get(ident.id) : undefined
    const dclBadges = ident ? (badgesByIdent.get(ident.id) ?? 0) : 0
    const d = row.studioDesignId ? designById.get(row.studioDesignId) : undefined
    const c = row.splitContractId ? contractById.get(row.splitContractId) : undefined

    return {
      id: row.id,
      projectType: row.projectType,
      platform: row.platform,
      title: row.title,
      concept: row.concept,
      referenceUrls: Array.isArray(row.referenceUrls) ? row.referenceUrls : [],
      studioDesignId: row.studioDesignId,
      linkedDesign: d
        ? {
            id: d.id,
            name: d.name,
            kind: d.kind,
            status: d.status,
            finalizedAt: d.finalizedAt ? d.finalizedAt.toISOString() : null,
          }
        : null,
      payoutWallet: row.payoutWallet,
      payoutInputLabel: row.payoutInputLabel,
      payoutResolvedSource: row.payoutResolvedSource,
      requestedStudioSupport: row.requestedStudioSupport,
      requestedSubmissionFee: row.requestedSubmissionFee,
      publicPitch: row.publicPitch,
      status: row.status,
      sponsorName: row.sponsorName,
      termsModel: row.termsModel,
      creatorShareBps: row.creatorShareBps,
      approvedPrompts: row.approvedPrompts,
      approvedFinalizations: row.approvedFinalizations,
      coverSubmissionFee: row.coverSubmissionFee,
      estimatedSubmissionFeeUsdCents: row.estimatedSubmissionFeeUsdCents,
      recoupMultiplierPct: row.recoupMultiplierPct,
      creditsGrantedAt: row.creditsGrantedAt ? row.creditsGrantedAt.toISOString() : null,
      termsAcceptedAt: row.termsAcceptedAt ? row.termsAcceptedAt.toISOString() : null,
      reviewerNote: row.reviewerNote,
      creatorSubmissionNote: row.creatorSubmissionNote,
      splitContractId: row.splitContractId,
      linkedContract: c
        ? {
            id: c.id,
            kind: c.kind,
            name: c.name,
            chain: c.chain,
            status: c.status,
            primaryAddress: c.kind === 'waterfall' ? c.waterfallAddress : c.contractAddress,
          }
        : null,
      publishedCollectionAddress: row.publishedCollectionAddress,
      publishedMarketplaceUrl: row.publishedMarketplaceUrl,
      publishTxHash: row.publishTxHash,
      creatorshipTransferredTxHash: row.creatorshipTransferredTxHash,
      reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
      publishedAt: row.publishedAt ? row.publishedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      applicant: {
        userId: row.applicantUserId,
        displayName: ident?.displayName || u?.displayName || 'Virvi Creator',
        proofHandle: ident?.handle ?? null,
        avatarUrl: ident?.avatarUrl ?? null,
        karma: Math.round((Number(tp?.karmaBalance ?? 0)) * 100) / 100,
        uniqueEndorsersCount: Number(tp?.uniqueEndorsersCount ?? 0),
        dclTrustBadgesCount: dclBadges,
      },
    }
  })
}

function toPublicPitch(view: SponsorshipView): PublicSponsorshipPitch {
  return {
    id: view.id,
    projectType: view.projectType,
    platform: view.platform,
    title: view.title,
    concept: view.concept,
    referenceUrls: view.referenceUrls,
    requestedStudioSupport: view.requestedStudioSupport,
    requestedSubmissionFee: view.requestedSubmissionFee,
    status: view.status,
    createdAt: view.createdAt,
    applicant: {
      displayName: view.applicant.displayName,
      proofHandle: view.applicant.proofHandle,
      avatarUrl: view.applicant.avatarUrl,
      karma: view.applicant.karma,
      uniqueEndorsersCount: view.applicant.uniqueEndorsersCount,
      dclTrustBadgesCount: view.applicant.dclTrustBadgesCount,
    },
  }
}

export async function listPublicSponsorshipPitches(): Promise<PublicSponsorshipPitch[]> {
  const rows = await db
    .select({ sp: projectSponsorships })
    .from(projectSponsorships)
    .innerJoin(users, eq(users.id, projectSponsorships.applicantUserId))
    .where(
      and(
        eq(projectSponsorships.publicPitch, true),
        inArray(projectSponsorships.status, ['submitted', 'in_review']),
        isNull(users.suspendedAt),
      ),
    )
    .orderBy(desc(projectSponsorships.createdAt))
    .limit(50)

  const enriched = await enrichSponsorshipRows(rows.map((r) => r.sp))
  return enriched.map(toPublicPitch)
}

export async function listSponsorshipsForUser(userId: string, isAdmin: boolean) {
  if (!UUID_RE.test(userId)) {
    return { isAdmin: false, mine: [], publicPitches: await listPublicSponsorshipPitches(), reviewQueue: [], myDesigns: [] }
  }
  const [mineRows, publicRows, reviewRows, myDesigns] = await Promise.all([
    db
      .select()
      .from(projectSponsorships)
      .where(eq(projectSponsorships.applicantUserId, userId))
      .orderBy(desc(projectSponsorships.createdAt))
      .limit(50),
    db
      .select({ sp: projectSponsorships })
      .from(projectSponsorships)
      .innerJoin(users, eq(users.id, projectSponsorships.applicantUserId))
      .where(
        and(
          eq(projectSponsorships.publicPitch, true),
          inArray(projectSponsorships.status, ['submitted', 'in_review']),
          isNull(users.suspendedAt),
        ),
      )
      .orderBy(desc(projectSponsorships.createdAt))
      .limit(50),
    isAdmin
      ? db
          .select()
          .from(projectSponsorships)
          .orderBy(desc(projectSponsorships.createdAt))
          .limit(100)
      : Promise.resolve([]),
    db
      .select({
        id: studioDesigns.id,
        name: studioDesigns.name,
        kind: studioDesigns.kind,
        status: studioDesigns.status,
        finalizedAt: studioDesigns.finalizedAt,
      })
      .from(studioDesigns)
      .where(and(eq(studioDesigns.ownerId, userId), isNull(studioDesigns.archivedAt)))
      .orderBy(desc(studioDesigns.createdAt))
      .limit(40),
  ])

  const [mine, publicEnriched, reviewQueue] = await Promise.all([
    enrichSponsorshipRows(mineRows),
    enrichSponsorshipRows(publicRows.map((r) => r.sp)),
    enrichSponsorshipRows(reviewRows),
  ])

  return {
    isAdmin,
    mine,
    publicPitches: publicEnriched.map(toPublicPitch),
    reviewQueue,
    myDesigns: myDesigns.map((d) => ({
      id: d.id,
      name: d.name,
      kind: d.kind,
      status: d.status,
      finalizedAt: d.finalizedAt ? d.finalizedAt.toISOString() : null,
    })),
  }
}

export interface CreateSponsorshipInput {
  projectType?: unknown
  platform?: unknown
  title?: unknown
  concept?: unknown
  referenceUrls?: unknown
  studioDesignId?: unknown
  payoutWallet?: unknown
  requestedStudioSupport?: unknown
  requestedSubmissionFee?: unknown
  publicPitch?: unknown
}

export async function createSponsorshipApplication(
  userId: string,
  input: CreateSponsorshipInput,
): Promise<SponsorshipView> {
  const projectType: SponsorshipProjectType =
    input.projectType === undefined
      ? 'wearable'
      : typeof input.projectType === 'string' && PROJECT_TYPES.has(input.projectType as SponsorshipProjectType)
        ? (input.projectType as SponsorshipProjectType)
        : (() => {
            throw new SponsorshipError(400, 'invalid_project_type', 'Project type must be wearable, emote, scene, event, or other.')
          })()

  const platform: SponsorshipPlatform =
    input.platform === undefined
      ? 'decentraland'
      : typeof input.platform === 'string' && PLATFORMS.has(input.platform as SponsorshipPlatform)
        ? (input.platform as SponsorshipPlatform)
        : (() => {
            throw new SponsorshipError(400, 'invalid_platform', 'Platform must be decentraland, hyperfy, ar, or multi.')
          })()

  const title = typeof input.title === 'string' ? input.title.replace(SINGLE_LINE_CTRL_RE, '').trim() : ''
  if (title.length < 3 || title.length > 120) {
    throw new SponsorshipError(400, 'invalid_title', 'Give your project a title between 3 and 120 characters.')
  }

  const concept = typeof input.concept === 'string' ? input.concept.replace(MULTILINE_CTRL_RE, '').trim() : ''
  if (concept.length < 20 || concept.length > 2500) {
    throw new SponsorshipError(400, 'invalid_concept', 'Describe your concept in 20 to 2,500 characters.')
  }

  const referenceUrls = parseReferenceUrls(input.referenceUrls)

  let studioDesignId: string | null = null
  if (typeof input.studioDesignId === 'string' && input.studioDesignId.trim()) {
    const rawId = input.studioDesignId.trim()
    if (!UUID_RE.test(rawId)) {
      throw new SponsorshipError(400, 'invalid_design_id', 'Invalid Design Studio project selected.')
    }
    const [design] = await db
      .select({ id: studioDesigns.id })
      .from(studioDesigns)
      .where(and(eq(studioDesigns.id, rawId), eq(studioDesigns.ownerId, userId), isNull(studioDesigns.archivedAt)))
      .limit(1)
    if (!design) {
      throw new SponsorshipError(404, 'design_not_found', 'Linked Design Studio project was not found on your account.')
    }
    studioDesignId = design.id
  }

  if (typeof input.payoutWallet !== 'string' || !input.payoutWallet.trim()) {
    throw new SponsorshipError(400, 'payout_wallet_required', 'Enter your payout wallet (0x address, .dcl.eth, or .eth).')
  }
  let resolvedWallet
  try {
    resolvedWallet = await resolveSplitRecipientInput(input.payoutWallet)
  } catch (err) {
    if (err instanceof ContractsError) {
      throw new SponsorshipError(err.status, err.code, err.message)
    }
    throw err
  }
  if (resolvedWallet.address === ZeroAddress) {
    throw new SponsorshipError(400, 'invalid_wallet', 'Payout wallet cannot be the zero address.')
  }

  const requestedStudioSupport = input.requestedStudioSupport !== false
  const requestedSubmissionFee = input.requestedSubmissionFee !== false
  if (!requestedStudioSupport && !requestedSubmissionFee) {
    throw new SponsorshipError(
      400,
      'support_required',
      'Select at least one kind of sponsorship support (Design Studio creation or submission fee coverage).',
    )
  }

  const publicPitch = input.publicPitch === true

  const [created] = await db
    .insert(projectSponsorships)
    .values({
      applicantUserId: userId,
      projectType,
      platform,
      title,
      concept,
      referenceUrls,
      studioDesignId,
      payoutWallet: resolvedWallet.address,
      payoutWalletLower: resolvedWallet.address.toLowerCase(),
      payoutInputLabel: resolvedWallet.inputLabel,
      payoutResolvedSource: resolvedWallet.resolvedSource,
      requestedStudioSupport,
      requestedSubmissionFee,
      publicPitch,
      status: 'submitted',
    })
    .returning()

  const [view] = await enrichSponsorshipRows([created])
  return view
}

export interface ApplicantUpdateInput {
  publicPitch?: unknown
  studioDesignId?: unknown
  acceptTerms?: unknown
  markReadyToPublish?: unknown
  creatorSubmissionNote?: unknown
  withdraw?: unknown
}

export async function updateSponsorshipAsApplicant(
  userId: string,
  sponsorshipId: string,
  input: ApplicantUpdateInput,
): Promise<SponsorshipView> {
  if (!UUID_RE.test(userId) || !UUID_RE.test(sponsorshipId)) {
    throw new SponsorshipError(404, 'sponsorship_not_found', 'Sponsorship application not found.')
  }

  let validatedDesignId: string | null | undefined = undefined
  if (input.studioDesignId !== undefined) {
    if (input.studioDesignId === null || input.studioDesignId === '') {
      validatedDesignId = null
    } else if (typeof input.studioDesignId === 'string' && UUID_RE.test(input.studioDesignId.trim())) {
      const [design] = await db
        .select({ id: studioDesigns.id })
        .from(studioDesigns)
        .where(and(eq(studioDesigns.id, input.studioDesignId.trim()), eq(studioDesigns.ownerId, userId), isNull(studioDesigns.archivedAt)))
        .limit(1)
      if (!design) {
        throw new SponsorshipError(404, 'design_not_found', 'Linked Design Studio project not found on your account.')
      }
      validatedDesignId = design.id
    } else {
      throw new SponsorshipError(400, 'invalid_design_id', 'Invalid Design Studio project ID.')
    }
  }

  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(projectSponsorships)
      .where(and(eq(projectSponsorships.id, sponsorshipId), eq(projectSponsorships.applicantUserId, userId)))
      .for('update')

    if (!row) {
      throw new SponsorshipError(404, 'sponsorship_not_found', 'Sponsorship application not found.')
    }

    const isTerminal = row.status === 'published' || row.status === 'declined' || row.status === 'withdrawn'
    const now = new Date()
    const patch: Partial<typeof projectSponsorships.$inferInsert> = { updatedAt: now }

    if (typeof input.publicPitch === 'boolean') {
      if (row.status !== 'submitted' && row.status !== 'in_review') {
        throw new SponsorshipError(400, 'cannot_change_visibility', 'Public pitch visibility can only be changed while an application is open.')
      }
      patch.publicPitch = input.publicPitch
    }

    if (validatedDesignId !== undefined) {
      if (isTerminal) {
        throw new SponsorshipError(400, 'already_finalized', `Cannot update a sponsorship that is already ${row.status}.`)
      }
      patch.studioDesignId = validatedDesignId
    }

    if (input.withdraw === true) {
      if (row.status !== 'submitted' && row.status !== 'in_review') {
        throw new SponsorshipError(400, 'cannot_withdraw', 'Only submitted or in-review applications can be withdrawn.')
      }
      patch.status = 'withdrawn'
      patch.publicPitch = false
    }

    if (input.acceptTerms === true) {
      if (row.status !== 'approved' && row.status !== 'ready_to_publish') {
        throw new SponsorshipError(400, 'not_approved', 'Sponsorship terms can only be accepted after approval.')
      }
      if (!row.termsAcceptedAt) {
        patch.termsAcceptedAt = now
      }
    }

    if (input.markReadyToPublish === true) {
      if (row.status !== 'approved') {
        throw new SponsorshipError(400, 'not_approved', 'Only approved sponsorships can be marked ready to publish.')
      }
      if (!row.termsAcceptedAt && input.acceptTerms !== true) {
        throw new SponsorshipError(400, 'terms_not_accepted', 'Accept the sponsorship terms before marking your project ready to publish.')
      }
      patch.status = 'ready_to_publish'
      if (typeof input.creatorSubmissionNote === 'string') {
        patch.creatorSubmissionNote = input.creatorSubmissionNote.replace(MULTILINE_CTRL_RE, '').trim().slice(0, 1000)
      }
    } else if (typeof input.creatorSubmissionNote === 'string') {
      if (isTerminal) {
        throw new SponsorshipError(400, 'already_finalized', `Cannot update a sponsorship that is already ${row.status}.`)
      }
      patch.creatorSubmissionNote = input.creatorSubmissionNote.replace(MULTILINE_CTRL_RE, '').trim().slice(0, 1000)
    }

    const [saved] = await tx
      .update(projectSponsorships)
      .set(patch)
      .where(and(eq(projectSponsorships.id, row.id), eq(projectSponsorships.applicantUserId, userId)))
      .returning()
    return saved
  })

  const [view] = await enrichSponsorshipRows([updated])
  return view
}

export interface ReviewSponsorshipInput {
  decision?: unknown
  termsModel?: unknown
  creatorSharePercent?: unknown
  approvedPrompts?: unknown
  approvedFinalizations?: unknown
  coverSubmissionFee?: unknown
  estimatedSubmissionFeeUsd?: unknown
  recoupMultiplierPct?: unknown
  sponsorName?: unknown
  reviewerNote?: unknown
}

export async function reviewSponsorshipApplication(
  adminUserId: string,
  sponsorshipId: string,
  input: ReviewSponsorshipInput,
): Promise<SponsorshipView> {
  if (!UUID_RE.test(sponsorshipId)) {
    throw new SponsorshipError(404, 'sponsorship_not_found', 'Sponsorship application not found.')
  }

  const decision = input.decision
  if (decision !== 'in_review' && decision !== 'approved' && decision !== 'declined') {
    throw new SponsorshipError(400, 'invalid_decision', 'Decision must be in_review, approved, or declined.')
  }

  const reviewerNote = typeof input.reviewerNote === 'string' ? input.reviewerNote.replace(MULTILINE_CTRL_RE, '').trim().slice(0, 1000) : ''
  const sponsorNameRaw = typeof input.sponsorName === 'string' ? input.sponsorName.replace(SINGLE_LINE_CTRL_RE, '').trim().slice(0, 80) : ''
  const sponsorName = sponsorNameRaw || 'Virvi'
  const now = new Date()

  let termsModel: SponsorshipTermsModel | null = null
  let creatorShareBps = 10_000
  let approvedPrompts = 0
  let approvedFinalizations = 0
  let coverSubmissionFee = false
  let estimatedSubmissionFeeUsdCents = 0
  let recoupMultiplierPct = 100

  if (decision === 'approved') {
    const rawTerms = input.termsModel ?? 'grant'
    if (typeof rawTerms !== 'string' || !TERMS_MODELS.has(rawTerms as SponsorshipTermsModel)) {
      throw new SponsorshipError(400, 'invalid_terms_model', 'Terms model must be grant, recoup_then_keep, or recoup_then_split.')
    }
    termsModel = rawTerms as SponsorshipTermsModel

    if (termsModel === 'recoup_then_split') {
      const pct = parseStrictNumber(input.creatorSharePercent, 70)
      if (!Number.isFinite(pct) || pct < 1 || pct > 99) {
        throw new SponsorshipError(400, 'invalid_creator_share', 'Creator split share must be between 1% and 99%.')
      }
      creatorShareBps = Math.round(pct * 100)
    } else {
      creatorShareBps = 10_000
    }

    const promptsNum = parseStrictNumber(input.approvedPrompts, 30)
    if (!Number.isInteger(promptsNum) || promptsNum < 0 || promptsNum > 500) {
      throw new SponsorshipError(400, 'invalid_prompts', 'Approved Studio prompts must be an integer between 0 and 500.')
    }
    approvedPrompts = promptsNum

    const finNum = parseStrictNumber(input.approvedFinalizations, 1)
    if (!Number.isInteger(finNum) || finNum < 0 || finNum > 10) {
      throw new SponsorshipError(400, 'invalid_finalizations', 'Approved Studio finalizations must be an integer between 0 and 10.')
    }
    approvedFinalizations = finNum

    coverSubmissionFee = input.coverSubmissionFee !== false
    const feeUsd = parseStrictNumber(input.estimatedSubmissionFeeUsd, coverSubmissionFee ? 100 : 0)
    if (!Number.isFinite(feeUsd) || feeUsd < 0 || feeUsd > 2000) {
      throw new SponsorshipError(400, 'invalid_submission_fee', 'Estimated submission fee must be between $0 and $2,000.')
    }
    estimatedSubmissionFeeUsdCents = Math.round(feeUsd * 100)

    const multRaw = parseStrictNumber(input.recoupMultiplierPct, termsModel === 'grant' ? 100 : 110)
    if (!Number.isInteger(multRaw) || multRaw < 100 || multRaw > 200) {
      throw new SponsorshipError(400, 'invalid_recoup_multiplier', 'Recoupment multiplier must be between 100% and 200%.')
    }
    recoupMultiplierPct = termsModel === 'grant' ? 100 : multRaw
  }

  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(projectSponsorships)
      .where(eq(projectSponsorships.id, sponsorshipId))
      .for('update')

    if (!row) {
      throw new SponsorshipError(404, 'sponsorship_not_found', 'Sponsorship application not found.')
    }
    if (row.status === 'published' || row.status === 'withdrawn') {
      throw new SponsorshipError(400, 'already_finalized', `Cannot review a sponsorship that is already ${row.status}.`)
    }

    if (decision === 'in_review') {
      if (row.status !== 'submitted' && row.status !== 'in_review') {
        throw new SponsorshipError(400, 'invalid_transition', `Cannot move a ${row.status} sponsorship back to in_review.`)
      }
      const [next] = await tx
        .update(projectSponsorships)
        .set({
          status: 'in_review',
          sponsorUserId: adminUserId,
          sponsorName,
          reviewerNote: reviewerNote || row.reviewerNote,
          reviewedAt: now,
          updatedAt: now,
        })
        .where(eq(projectSponsorships.id, row.id))
        .returning()
      return next
    }

    if (decision === 'declined') {
      const [next] = await tx
        .update(projectSponsorships)
        .set({
          status: 'declined',
          sponsorUserId: adminUserId,
          sponsorName,
          reviewerNote,
          publicPitch: false,
          reviewedAt: now,
          updatedAt: now,
        })
        .where(eq(projectSponsorships.id, row.id))
        .returning()
      return next
    }

    if (row.status === 'ready_to_publish') {
      throw new SponsorshipError(
        400,
        'invalid_transition',
        'Cannot re-review or overwrite terms after the creator has accepted terms and marked ready to publish.',
      )
    }

    // If financial terms changed on an already-approved sponsorship, clear termsAcceptedAt so the creator must re-accept.
    const termsChanged =
      row.status === 'approved' &&
      (row.termsModel !== termsModel ||
        row.creatorShareBps !== creatorShareBps ||
        row.coverSubmissionFee !== coverSubmissionFee ||
        row.estimatedSubmissionFeeUsdCents !== estimatedSubmissionFeeUsdCents ||
        row.recoupMultiplierPct !== recoupMultiplierPct)

    // Approved: idempotently grant Studio prompts + finalizations once per sponsorship
    let creditsGrantedAt = row.creditsGrantedAt
    if (!creditsGrantedAt && (approvedPrompts > 0 || approvedFinalizations > 0)) {
      if (approvedPrompts > 0) {
        await tx
          .insert(studioPromptCredits)
          .values({ userId: row.applicantUserId, balance: 0, gifted: approvedPrompts, updatedAt: now })
          .onConflictDoUpdate({
            target: studioPromptCredits.userId,
            set: { gifted: sql`${studioPromptCredits.gifted} + ${approvedPrompts}`, updatedAt: now },
          })
      }
      if (approvedFinalizations > 0) {
        await tx
          .insert(studioFinalizeCredits)
          .values({ userId: row.applicantUserId, balance: approvedFinalizations, updatedAt: now })
          .onConflictDoUpdate({
            target: studioFinalizeCredits.userId,
            set: { balance: sql`${studioFinalizeCredits.balance} + ${approvedFinalizations}`, updatedAt: now },
          })
      }
      creditsGrantedAt = now
    }

    const [next] = await tx
      .update(projectSponsorships)
      .set({
        status: 'approved',
        sponsorUserId: adminUserId,
        sponsorName,
        termsModel,
        creatorShareBps,
        approvedPrompts: row.creditsGrantedAt ? row.approvedPrompts : approvedPrompts,
        approvedFinalizations: row.creditsGrantedAt ? row.approvedFinalizations : approvedFinalizations,
        coverSubmissionFee,
        estimatedSubmissionFeeUsdCents,
        recoupMultiplierPct,
        creditsGrantedAt,
        termsAcceptedAt: termsChanged ? null : row.termsAcceptedAt,
        reviewerNote,
        reviewedAt: now,
        updatedAt: now,
      })
      .where(eq(projectSponsorships.id, row.id))
      .returning()
    return next
  })

  const [view] = await enrichSponsorshipRows([updated])
  return view
}

export interface PublishSponsorshipInput {
  splitContractId?: unknown
  publishedCollectionAddress?: unknown
  publishedMarketplaceUrl?: unknown
  publishTxHash?: unknown
  creatorshipTransferredTxHash?: unknown
  reviewerNote?: unknown
}

export async function publishSponsorship(
  adminUserId: string,
  sponsorshipId: string,
  input: PublishSponsorshipInput,
): Promise<SponsorshipView> {
  if (!UUID_RE.test(adminUserId) || !UUID_RE.test(sponsorshipId)) {
    throw new SponsorshipError(404, 'sponsorship_not_found', 'Sponsorship application not found.')
  }

  let validatedSplitContractId: string | null | undefined = undefined
  if (input.splitContractId !== undefined) {
    if (input.splitContractId === null || input.splitContractId === '') {
      validatedSplitContractId = null
    } else if (typeof input.splitContractId === 'string' && UUID_RE.test(input.splitContractId.trim())) {
      const [c] = await db
        .select({ id: splitContracts.id })
        .from(splitContracts)
        .where(eq(splitContracts.id, input.splitContractId.trim()))
        .limit(1)
      if (!c) {
        throw new SponsorshipError(404, 'contract_not_found', 'Linked split/waterfall contract not found.')
      }
      validatedSplitContractId = c.id
    } else {
      throw new SponsorshipError(400, 'invalid_contract_id', 'Invalid contract ID.')
    }
  }

  let validatedCollectionAddress: string | null | undefined = undefined
  if (input.publishedCollectionAddress !== undefined) {
    if (input.publishedCollectionAddress === null || input.publishedCollectionAddress === '') {
      validatedCollectionAddress = null
    } else if (typeof input.publishedCollectionAddress === 'string' && ETH_ADDR_RE.test(input.publishedCollectionAddress.trim())) {
      try {
        validatedCollectionAddress = getAddress(input.publishedCollectionAddress.trim())
      } catch {
        throw new SponsorshipError(400, 'invalid_collection_address', 'Collection address has an invalid checksum.')
      }
      if (validatedCollectionAddress === ZeroAddress) {
        throw new SponsorshipError(400, 'invalid_collection_address', 'Collection address cannot be the zero address.')
      }
    } else {
      throw new SponsorshipError(400, 'invalid_collection_address', 'Collection address must be a valid 0x Polygon address.')
    }
  }

  let validatedMarketplaceUrl: string | null | undefined = undefined
  if (input.publishedMarketplaceUrl !== undefined) {
    if (input.publishedMarketplaceUrl === null || input.publishedMarketplaceUrl === '') {
      validatedMarketplaceUrl = null
    } else if (typeof input.publishedMarketplaceUrl === 'string') {
      validatedMarketplaceUrl = normalizeHttpUrl(input.publishedMarketplaceUrl, 'Marketplace URL')
    } else {
      throw new SponsorshipError(400, 'invalid_url', 'Marketplace URL must be a valid https:// URL.')
    }
  }

  let validatedPublishTxHash: string | null | undefined = undefined
  if (input.publishTxHash !== undefined) {
    if (input.publishTxHash === null || input.publishTxHash === '') {
      validatedPublishTxHash = null
    } else if (typeof input.publishTxHash === 'string' && TX_HASH_RE.test(input.publishTxHash.trim())) {
      validatedPublishTxHash = input.publishTxHash.trim()
    } else {
      throw new SponsorshipError(400, 'invalid_tx_hash', 'Publish transaction hash must be a 0x-prefixed 64-byte hex hash.')
    }
  }

  let validatedCreatorshipTxHash: string | null | undefined = undefined
  if (input.creatorshipTransferredTxHash !== undefined) {
    if (input.creatorshipTransferredTxHash === null || input.creatorshipTransferredTxHash === '') {
      validatedCreatorshipTxHash = null
    } else if (
      typeof input.creatorshipTransferredTxHash === 'string' &&
      TX_HASH_RE.test(input.creatorshipTransferredTxHash.trim())
    ) {
      validatedCreatorshipTxHash = input.creatorshipTransferredTxHash.trim()
    } else {
      throw new SponsorshipError(
        400,
        'invalid_tx_hash',
        'Creatorship transfer tx hash must be a 0x-prefixed 64-byte hex hash.',
      )
    }
  }

  const now = new Date()
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(projectSponsorships)
      .where(eq(projectSponsorships.id, sponsorshipId))
      .for('update')

    if (!row) {
      throw new SponsorshipError(404, 'sponsorship_not_found', 'Sponsorship application not found.')
    }
    if (row.status !== 'approved' && row.status !== 'ready_to_publish' && row.status !== 'published') {
      throw new SponsorshipError(400, 'not_ready', 'Approve the sponsorship before recording publication details.')
    }

    const cleanNote =
      typeof input.reviewerNote === 'string'
        ? input.reviewerNote.replace(MULTILINE_CTRL_RE, '').trim().slice(0, 1000)
        : ''

    const [saved] = await tx
      .update(projectSponsorships)
      .set({
        status: 'published',
        sponsorUserId: row.sponsorUserId ?? adminUserId,
        splitContractId: validatedSplitContractId !== undefined ? validatedSplitContractId : row.splitContractId,
        publishedCollectionAddress:
          validatedCollectionAddress !== undefined ? validatedCollectionAddress : row.publishedCollectionAddress,
        publishedMarketplaceUrl:
          validatedMarketplaceUrl !== undefined ? validatedMarketplaceUrl : row.publishedMarketplaceUrl,
        publishTxHash: validatedPublishTxHash !== undefined ? validatedPublishTxHash : row.publishTxHash,
        creatorshipTransferredTxHash:
          validatedCreatorshipTxHash !== undefined ? validatedCreatorshipTxHash : row.creatorshipTransferredTxHash,
        reviewerNote: cleanNote || row.reviewerNote,
        publishedAt: row.publishedAt ?? now,
        updatedAt: now,
      })
      .where(eq(projectSponsorships.id, row.id))
      .returning()
    return saved
  })

  const [view] = await enrichSponsorshipRows([updated])
  return view
}
