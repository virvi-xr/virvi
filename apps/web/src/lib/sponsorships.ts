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

export interface SponsorshipsOverviewResponse {
  isAdmin: boolean
  mine: SponsorshipView[]
  publicPitches: PublicSponsorshipPitch[]
  reviewQueue: SponsorshipView[]
  myDesigns: SponsorshipLinkedDesign[]
}

export const PROJECT_TYPE_LABELS: Record<SponsorshipProjectType, string> = {
  wearable: 'Wearable',
  emote: 'Emote',
  scene: 'Scene / Space',
  event: 'Live Event',
  other: 'Creative Project',
}

export const PLATFORM_LABELS: Record<SponsorshipPlatform, string> = {
  decentraland: 'Decentraland',
  hyperfy: 'Hyperfy',
  ar: 'Virvi AR',
  multi: 'Multi-World',
}

export function sponsorshipStatusLabel(status: SponsorshipStatus): string {
  switch (status) {
    case 'submitted':
      return 'Submitted'
    case 'in_review':
      return 'In Review'
    case 'approved':
      return 'Approved · Building'
    case 'ready_to_publish':
      return 'Ready to Publish'
    case 'published':
      return 'Published'
    case 'declined':
      return 'Declined'
    case 'withdrawn':
      return 'Withdrawn'
  }
}

export function sponsorshipStatusClasses(status: SponsorshipStatus): string {
  switch (status) {
    case 'published':
      return 'border-emerald-700/80 bg-emerald-950/60 text-emerald-200'
    case 'ready_to_publish':
      return 'border-cyan-700/80 bg-cyan-950/60 text-cyan-200'
    case 'approved':
      return 'border-blue-700/80 bg-blue-950/60 text-blue-200'
    case 'in_review':
      return 'border-amber-700/80 bg-amber-950/60 text-amber-200'
    case 'declined':
      return 'border-red-800/80 bg-red-950/50 text-red-200'
    case 'withdrawn':
      return 'border-gray-700 bg-gray-900 text-gray-400'
    default:
      return 'border-purple-700/70 bg-purple-950/50 text-purple-200'
  }
}

export function termsSummaryLabel(sp: Pick<SponsorshipView, 'termsModel' | 'creatorShareBps' | 'recoupMultiplierPct'>): string {
  if (!sp.termsModel) return 'Terms pending approval'
  if (sp.termsModel === 'grant') {
    return '100% Grant · Creator keeps all proceeds'
  }
  if (sp.termsModel === 'recoup_then_keep') {
    return `Pay-Back (${sp.recoupMultiplierPct}%) → 100% Creator`
  }
  const creatorPct = (sp.creatorShareBps / 100).toFixed(sp.creatorShareBps % 100 === 0 ? 0 : 1)
  const sponsorPct = ((10_000 - sp.creatorShareBps) / 100).toFixed((10_000 - sp.creatorShareBps) % 100 === 0 ? 0 : 1)
  return `Pay-Back (${sp.recoupMultiplierPct}%) → ${creatorPct}% Creator / ${sponsorPct}% Sponsor`
}
