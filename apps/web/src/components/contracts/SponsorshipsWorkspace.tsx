'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { safeHttpUrl } from '@/lib/safe-url'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { shortAddr, type SplitContractSummary } from '@/lib/contracts'
import {
  PLATFORM_LABELS,
  PROJECT_TYPE_LABELS,
  sponsorshipStatusClasses,
  sponsorshipStatusLabel,
  termsSummaryLabel,
  type PublicSponsorshipPitch,
  type SponsorshipPlatform,
  type SponsorshipProjectType,
  type SponsorshipsOverviewResponse,
  type SponsorshipTermsModel,
  type SponsorshipView,
} from '@/lib/sponsorships'

type SubView = 'mine' | 'public' | 'review'

const PIPELINE_STEPS: Array<{ key: string; labelKey: MessageKey }> = [
  { key: 'submitted', labelKey: 'contracts.spStepSubmitted' },
  { key: 'approved', labelKey: 'contracts.spStepApproved' },
  { key: 'ready_to_publish', labelKey: 'contracts.spStepReady' },
  { key: 'published', labelKey: 'contracts.spStepPublished' },
]

function stepRank(status: SponsorshipView['status']): number {
  switch (status) {
    case 'submitted':
    case 'in_review':
      return 0
    case 'approved':
      return 1
    case 'ready_to_publish':
      return 2
    case 'published':
      return 3
    default:
      return -1
  }
}

export default function SponsorshipsWorkspace({
  availableContracts = [],
}: {
  availableContracts?: SplitContractSummary[]
}) {
  const { t } = useI18n()
  const api = useApi()
  const [data, setData] = useState<SponsorshipsOverviewResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [subView, setSubView] = useState<SubView>('mine')
  const [applyOpen, setApplyOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  // Application form state
  const [projectType, setProjectType] = useState<SponsorshipProjectType>('wearable')
  const [platform, setPlatform] = useState<SponsorshipPlatform>('decentraland')
  const [title, setTitle] = useState('')
  const [concept, setConcept] = useState('')
  const [referenceText, setReferenceText] = useState('')
  const [studioDesignId, setStudioDesignId] = useState('')
  const [walletInput, setWalletInput] = useState('')
  const [resolvedWallet, setResolvedWallet] = useState<{ address: string; label: string } | null>(null)
  const [resolvingWallet, setResolvingWallet] = useState(false)
  const [requestedStudioSupport, setRequestedStudioSupport] = useState(true)
  const [requestedSubmissionFee, setRequestedSubmissionFee] = useState(true)
  const [publicPitch, setPublicPitch] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  // Creator "ready to publish" note drawer
  const [readyTargetId, setReadyTargetId] = useState<string | null>(null)
  const [readyNote, setReadyNote] = useState('')

  // Admin review form state (per sponsorship card)
  const [reviewTargetId, setReviewTargetId] = useState<string | null>(null)
  const [reviewDecision, setReviewDecision] = useState<'approved' | 'in_review' | 'declined'>('approved')
  const [reviewTermsModel, setReviewTermsModel] = useState<SponsorshipTermsModel>('grant')
  const [reviewCreatorShare, setReviewCreatorShare] = useState('70')
  const [reviewPrompts, setReviewPrompts] = useState('30')
  const [reviewFinalizations, setReviewFinalizations] = useState('1')
  const [reviewCoverFee, setReviewCoverFee] = useState(true)
  const [reviewFeeUsd, setReviewFeeUsd] = useState('100')
  const [reviewRecoupPct, setReviewRecoupPct] = useState('110')
  const [reviewSponsorName, setReviewSponsorName] = useState('Virvi')
  const [reviewNote, setReviewNote] = useState('')

  // Admin publish form state
  const [publishTargetId, setPublishTargetId] = useState<string | null>(null)
  const [publishContractId, setPublishContractId] = useState('')
  const [publishCollectionAddr, setPublishCollectionAddr] = useState('')
  const [publishMarketplaceUrl, setPublishMarketplaceUrl] = useState('')
  const [publishTxHash, setPublishTxHash] = useState('')
  const [publishTransferTxHash, setPublishTransferTxHash] = useState('')
  const [publishNote, setPublishNote] = useState('')

  const loadAll = useCallback(async () => {
    try {
      setError(null)
      const res = await api.getSponsorshipsOverview()
      setData(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.spLoadErr'))
    } finally {
      setLoading(false)
    }
  }, [api, t])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  async function handleResolveWallet() {
    if (!walletInput.trim()) return
    setResolvingWallet(true)
    setError(null)
    try {
      const res = await api.resolveContractRecipient(walletInput.trim())
      setResolvedWallet({ address: res.address, label: res.inputLabel || res.address })
    } catch (err) {
      setResolvedWallet(null)
      setError(err instanceof Error ? err.message : t('contracts.spResolveErr'))
    } finally {
      setResolvingWallet(false)
    }
  }

  async function handleSubmitApplication(e: FormEvent) {
    e.preventDefault()
    setSubmitting(true)
    setError(null)
    setNotice(null)
    try {
      const referenceUrls = referenceText
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean)

      await api.createSponsorship({
        projectType,
        platform,
        title,
        concept,
        referenceUrls,
        studioDesignId: studioDesignId || undefined,
        payoutWallet: walletInput.trim(),
        requestedStudioSupport,
        requestedSubmissionFee,
        publicPitch,
      })

      setNotice(t('contracts.spSubmitSuccess'))
      setApplyOpen(false)
      setTitle('')
      setConcept('')
      setReferenceText('')
      setStudioDesignId('')
      setWalletInput('')
      setResolvedWallet(null)
      setPublicPitch(false)
      setSubView('mine')
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.spSubmitErr'))
    } finally {
      setSubmitting(false)
    }
  }

  async function handleApplicantPatch(id: string, body: Record<string, unknown>, successMsg: string) {
    setBusyId(id)
    setError(null)
    setNotice(null)
    try {
      await api.updateSponsorship(id, body)
      setNotice(successMsg)
      setReadyTargetId(null)
      setReadyNote('')
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.spUpdateErr'))
    } finally {
      setBusyId(null)
    }
  }

  function openReviewForm(sp: SponsorshipView) {
    setPublishTargetId(null)
    setReviewTargetId(sp.id)
    setReviewDecision('approved')
    setReviewTermsModel(sp.termsModel ?? 'grant')
    setReviewCreatorShare(sp.termsModel === 'recoup_then_split' ? String(Math.round(sp.creatorShareBps / 100)) : '70')
    setReviewPrompts(String(sp.approvedPrompts || 30))
    setReviewFinalizations(String(sp.approvedFinalizations || 1))
    setReviewCoverFee(sp.requestedSubmissionFee)
    setReviewFeeUsd(String(sp.estimatedSubmissionFeeUsdCents ? sp.estimatedSubmissionFeeUsdCents / 100 : 100))
    setReviewRecoupPct(String(sp.recoupMultiplierPct || 110))
    setReviewSponsorName(sp.sponsorName || 'Virvi')
    setReviewNote(sp.reviewerNote || '')
  }

  async function handleSubmitReview(e: FormEvent, spId: string) {
    e.preventDefault()
    setBusyId(spId)
    setError(null)
    setNotice(null)
    try {
      await api.reviewSponsorship(spId, {
        decision: reviewDecision,
        termsModel: reviewDecision === 'approved' ? reviewTermsModel : undefined,
        creatorSharePercent:
          reviewDecision === 'approved' && reviewTermsModel === 'recoup_then_split'
            ? Number(reviewCreatorShare)
            : undefined,
        approvedPrompts: reviewDecision === 'approved' ? Number(reviewPrompts) : undefined,
        approvedFinalizations: reviewDecision === 'approved' ? Number(reviewFinalizations) : undefined,
        coverSubmissionFee: reviewDecision === 'approved' ? reviewCoverFee : undefined,
        estimatedSubmissionFeeUsd: reviewDecision === 'approved' ? Number(reviewFeeUsd) : undefined,
        recoupMultiplierPct:
          reviewDecision === 'approved' && reviewTermsModel !== 'grant' ? Number(reviewRecoupPct) : undefined,
        sponsorName: reviewSponsorName,
        reviewerNote: reviewNote,
      })
      setNotice(
        reviewDecision === 'approved'
          ? t('contracts.spReviewApproved')
          : reviewDecision === 'declined'
            ? t('contracts.spReviewDeclined')
            : t('contracts.spReviewInReview'),
      )
      setReviewTargetId(null)
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.spReviewErr'))
    } finally {
      setBusyId(null)
    }
  }

  function openPublishForm(sp: SponsorshipView) {
    setReviewTargetId(null)
    setPublishTargetId(sp.id)
    setPublishContractId(sp.splitContractId ?? '')
    setPublishCollectionAddr(sp.publishedCollectionAddress ?? '')
    setPublishMarketplaceUrl(sp.publishedMarketplaceUrl ?? '')
    setPublishTxHash(sp.publishTxHash ?? '')
    setPublishTransferTxHash(sp.creatorshipTransferredTxHash ?? '')
    setPublishNote(sp.reviewerNote ?? '')
  }

  async function handleSubmitPublish(e: FormEvent, spId: string) {
    e.preventDefault()
    setBusyId(spId)
    setError(null)
    setNotice(null)
    try {
      await api.publishSponsorship(spId, {
        splitContractId: publishContractId || null,
        publishedCollectionAddress: publishCollectionAddr.trim() || null,
        publishedMarketplaceUrl: publishMarketplaceUrl.trim() || null,
        publishTxHash: publishTxHash.trim() || null,
        creatorshipTransferredTxHash: publishTransferTxHash.trim() || null,
        reviewerNote: publishNote.trim() || undefined,
      })
      setNotice(t('contracts.spPublishSuccess'))
      setPublishTargetId(null)
      await loadAll()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.spPublishErr'))
    } finally {
      setBusyId(null)
    }
  }

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="h-24 animate-pulse rounded-2xl border border-gray-800 bg-gray-900/50" />
        <div className="h-52 animate-pulse rounded-2xl border border-gray-800 bg-gray-900/50" />
      </div>
    )
  }

  const mine = data?.mine ?? []
  const publicPitches = data?.publicPitches ?? []
  const reviewQueue = data?.reviewQueue ?? []
  const myDesigns = data?.myDesigns ?? []
  const isAdmin = Boolean(data?.isAdmin)
  const pendingReviewCount = reviewQueue.filter(
    (r) => r.status === 'submitted' || r.status === 'in_review' || r.status === 'ready_to_publish',
  ).length

  function renderApplicantBadge(applicant: PublicSponsorshipPitch['applicant']) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs text-gray-300">
        <span className="font-medium text-white">{applicant.displayName}</span>
        {applicant.proofHandle && (
          <Link
            href={`/proof/${encodeURIComponent(applicant.proofHandle)}/`}
            className="font-mono text-blue-300 underline underline-offset-2 hover:text-white"
          >
            @{applicant.proofHandle}
          </Link>
        )}
        {applicant.karma > 0 && (
          <span className="rounded border border-emerald-800/80 bg-emerald-950/50 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
            {applicant.karma.toFixed(1)} Karma
          </span>
        )}
        {applicant.dclTrustBadgesCount > 0 && (
          <span className="rounded border border-purple-800/80 bg-purple-950/50 px-1.5 py-0.5 font-mono text-[10px] text-purple-200">
            {applicant.dclTrustBadgesCount === 1
              ? t('contracts.spDclBadgeOne')
              : t('contracts.spDclBadgeMany', { count: String(applicant.dclTrustBadgesCount) })}
          </span>
        )}
      </div>
    )
  }

  function renderSponsorshipCard(sp: SponsorshipView, mode: 'creator' | 'admin') {
    const rank = stepRank(sp.status)
    const isBusy = busyId === sp.id
    const isReviewOpen = reviewTargetId === sp.id
    const isPublishOpen = publishTargetId === sp.id
    const isReadyOpen = readyTargetId === sp.id

    return (
      <article key={sp.id} className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-base font-semibold text-white">{sp.title}</h3>
              <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${sponsorshipStatusClasses(sp.status)}`}>
                {sponsorshipStatusLabel(sp.status)}
              </span>
              <span className="rounded-full border border-gray-700 bg-gray-800 px-2 py-0.5 text-[10px] font-medium text-gray-200">
                {PROJECT_TYPE_LABELS[sp.projectType]} · {PLATFORM_LABELS[sp.platform]}
              </span>
              {sp.publicPitch && (
                <span className="rounded-full border border-cyan-800/80 bg-cyan-950/50 px-2 py-0.5 text-[10px] font-medium text-cyan-200">
                  {t('contracts.spPublicPitchBadge')}
                </span>
              )}
            </div>
            {mode === 'admin' && renderApplicantBadge(sp.applicant)}
          </div>
          <span className="text-[11px] text-gray-500">
            {t('contracts.spAppliedDate', { date: new Date(sp.createdAt).toLocaleDateString() })}
          </span>
        </div>

        {/* Visual lifecycle pipeline (for active/published items) */}
        {rank >= 0 && (
          <ol className="grid grid-cols-4 gap-1.5 text-[11px]">
            {PIPELINE_STEPS.map((st, idx) => {
              const done = idx <= rank
              return (
                <li
                  key={st.key}
                  className={`rounded-lg border px-2.5 py-1.5 text-center font-medium ${
                    done
                      ? 'border-blue-800/80 bg-blue-950/40 text-blue-200'
                      : 'border-gray-800 bg-gray-950/40 text-gray-500'
                  }`}
                >
                  {idx < rank ? '✓ ' : ''}
                  {t(st.labelKey)}
                </li>
              )
            })}
          </ol>
        )}

        <p className="whitespace-pre-line text-sm leading-relaxed text-gray-300">{sp.concept}</p>

        {/* Metadata row */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-gray-400">
          <span>
            {t('contracts.spPayoutWallet')}{' '}
            <span className="font-mono text-gray-200">
              {sp.payoutInputLabel && sp.payoutInputLabel !== sp.payoutWallet
                ? `${sp.payoutInputLabel} (${shortAddr(sp.payoutWallet)})`
                : shortAddr(sp.payoutWallet)}
            </span>
          </span>
          {sp.linkedDesign && (
            <Link
              href={`/studio/${sp.linkedDesign.id}`}
              className="text-blue-300 underline underline-offset-2 hover:text-white"
            >
              {t('contracts.spDesignStudioLink', { name: sp.linkedDesign.name })}
            </Link>
          )}
          {sp.referenceUrls.map((url, idx) => {
            const safe = safeHttpUrl(url)
            if (!safe) return null
            return (
              <a
                key={url}
                href={safe}
                target="_blank"
                rel="noreferrer"
                className="text-blue-300 underline underline-offset-2 hover:text-white"
              >
                {t('contracts.spReferenceLink', { n: String(idx + 1) })}
              </a>
            )
          })}
        </div>

        {/* Approved Terms & Support Summary */}
        {sp.termsModel && (
          <div className="rounded-xl border border-blue-900/60 bg-blue-950/20 p-4 text-xs space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-white">
                {t('contracts.spSponsoredBy', { sponsor: sp.sponsorName || 'Virvi', terms: termsSummaryLabel(sp) })}
              </span>
              {sp.termsAcceptedAt ? (
                <span className="rounded border border-emerald-800 bg-emerald-950 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                  {t('contracts.spTermsAccepted')}
                </span>
              ) : (
                <span className="rounded border border-amber-800 bg-amber-950/60 px-2 py-0.5 text-[10px] font-medium text-amber-200">
                  {t('contracts.spAwaitingAcceptance')}
                </span>
              )}
            </div>
            <div className="flex flex-wrap gap-3 text-gray-300">
              {sp.approvedPrompts > 0 && (
                <span>
                  {t('contracts.spStudioPrompts')} <strong className="text-white">{sp.approvedPrompts}</strong>
                </span>
              )}
              {sp.approvedFinalizations > 0 && (
                <span>
                  {t('contracts.spFreeFinalizations')}{' '}
                  <strong className="text-white">{sp.approvedFinalizations}</strong>
                </span>
              )}
              {sp.coverSubmissionFee && (
                <span>
                  {t('contracts.spSubmissionFeeCovered')}{' '}
                  <strong className="text-emerald-300">
                    {t('contracts.spSubmissionFeeYes', { usd: (sp.estimatedSubmissionFeeUsdCents / 100).toFixed(0) })}
                  </strong>
                </span>
              )}
            </div>
            {sp.reviewerNote && (
              <p className="text-gray-300">{t('contracts.spSponsorNote', { note: sp.reviewerNote })}</p>
            )}
          </div>
        )}

        {!sp.termsModel && sp.reviewerNote && (
          <p className="rounded-xl border border-gray-800 bg-gray-950/60 p-3 text-xs text-gray-300">
            {t('contracts.spReviewerNote', { note: sp.reviewerNote })}
          </p>
        )}

        {sp.creatorSubmissionNote && (
          <p className="rounded-xl border border-cyan-900/60 bg-cyan-950/20 p-3 text-xs text-cyan-100">
            {t('contracts.spCreatorNote', { note: sp.creatorSubmissionNote })}
          </p>
        )}

        {/* Linked On-Chain Contract & Publication Links */}
        {(sp.linkedContract || sp.publishedMarketplaceUrl || sp.publishedCollectionAddress || sp.publishTxHash) && (
          <div className="rounded-xl border border-emerald-900/60 bg-emerald-950/15 p-3.5 text-xs space-y-1.5">
            <p className="font-semibold text-emerald-200">{t('contracts.spOnChainPubTitle')}</p>
            <div className="flex flex-wrap items-center gap-3">
              {sp.linkedContract && (
                <Link
                  href={`/contracts?id=${sp.linkedContract.id}`}
                  className="font-medium text-blue-300 underline underline-offset-2 hover:text-white"
                >
                  {sp.linkedContract.kind === 'waterfall'
                    ? t('contracts.spOpenWaterfallContract', { name: sp.linkedContract.name })
                    : t('contracts.spOpenSplitContract', { name: sp.linkedContract.name })}
                </Link>
              )}
              {(() => {
                const marketplaceHref = safeHttpUrl(sp.publishedMarketplaceUrl)
                return marketplaceHref ? (
                  <a
                    href={marketplaceHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-medium text-emerald-300 underline underline-offset-2 hover:text-white"
                  >
                    {t('contracts.spViewMarketplace')}
                  </a>
                ) : null
              })()}
              {sp.publishedCollectionAddress && (
                <a
                  href={`https://polygonscan.com/address/${sp.publishedCollectionAddress}`}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono text-gray-300 underline underline-offset-2 hover:text-white"
                >
                  {t('contracts.spCollectionLink', { addr: shortAddr(sp.publishedCollectionAddress) })}
                </a>
              )}
              {sp.publishTxHash && (
                <a
                  href={`https://polygonscan.com/tx/${sp.publishTxHash}`}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono text-gray-300 underline underline-offset-2 hover:text-white"
                >
                  {t('contracts.spSubmissionFeeTx')}
                </a>
              )}
              {sp.creatorshipTransferredTxHash && (
                <a
                  href={`https://polygonscan.com/tx/${sp.creatorshipTransferredTxHash}`}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono text-emerald-300 underline underline-offset-2 hover:text-white"
                >
                  {t('contracts.spCreatorshipTransferred')}
                </a>
              )}
            </div>
          </div>
        )}

        {/* Creator Actions */}
        {mode === 'creator' && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {(sp.status === 'submitted' || sp.status === 'in_review') && (
              <>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() =>
                    handleApplicantPatch(
                      sp.id,
                      { publicPitch: !sp.publicPitch },
                      !sp.publicPitch
                        ? t('contracts.spPitchPublicNotice')
                        : t('contracts.spPitchPrivateNotice'),
                    )
                  }
                  className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                >
                  {sp.publicPitch ? t('contracts.spMakePrivate') : t('contracts.spListPublic')}
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => handleApplicantPatch(sp.id, { withdraw: true }, t('contracts.spWithdrawnNotice'))}
                  className="rounded-lg border border-gray-800 bg-gray-950 px-3 py-1.5 text-xs text-gray-400 hover:border-red-800 hover:text-red-300 disabled:opacity-50"
                >
                  {t('contracts.spWithdraw')}
                </button>
              </>
            )}

            {sp.status === 'approved' && !sp.termsAcceptedAt && (
              <button
                type="button"
                disabled={isBusy}
                onClick={() =>
                  handleApplicantPatch(
                    sp.id,
                    { acceptTerms: true },
                    t('contracts.spAcceptedNotice'),
                  )
                }
                className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
              >
                {t('contracts.spAcceptTerms')}
              </button>
            )}

            {sp.status === 'approved' && sp.termsAcceptedAt && (
              <>
                <Link
                  href={sp.studioDesignId ? `/studio/${sp.studioDesignId}` : '/studio'}
                  className="rounded-lg border border-blue-800 bg-blue-950/50 px-3.5 py-1.5 text-xs font-semibold text-blue-200 hover:bg-blue-900/60"
                >
                  {t('contracts.spOpenStudio')}
                </Link>
                <button
                  type="button"
                  onClick={() => {
                    setReadyTargetId(isReadyOpen ? null : sp.id)
                    setReadyNote(sp.creatorSubmissionNote || '')
                  }}
                  className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                >
                  {isReadyOpen ? t('contracts.cancel') : t('contracts.spMarkReady')}
                </button>
              </>
            )}
          </div>
        )}

        {/* Creator Ready-to-Publish Note Form */}
        {mode === 'creator' && isReadyOpen && (
          <div className="rounded-xl border border-emerald-900/70 bg-gray-950/90 p-4 space-y-3 text-xs">
            <label htmlFor={`ready-note-${sp.id}`} className="block font-medium text-white">
              {t('contracts.spReadyNotesLabel')}
            </label>
            <textarea
              id={`ready-note-${sp.id}`}
              rows={2}
              value={readyNote}
              onChange={(e) => setReadyNote(e.target.value)}
              placeholder={t('contracts.spReadyNotesPlaceholder')}
              className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white placeholder-gray-500"
            />
            <button
              type="button"
              disabled={isBusy}
              onClick={() =>
                handleApplicantPatch(
                  sp.id,
                  { markReadyToPublish: true, creatorSubmissionNote: readyNote },
                  t('contracts.spReadySuccess'),
                )
              }
              className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {t('contracts.spConfirmReady')}
            </button>
          </div>
        )}

        {/* Admin Actions */}
        {mode === 'admin' && sp.status !== 'withdrawn' && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {sp.status !== 'published' && (
              <button
                type="button"
                onClick={() => (isReviewOpen ? setReviewTargetId(null) : openReviewForm(sp))}
                className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
              >
                {isReviewOpen
                  ? t('contracts.spCloseReview')
                  : sp.status === 'approved' || sp.status === 'ready_to_publish'
                    ? t('contracts.spEditTerms')
                    : t('contracts.spReviewApprove')}
              </button>
            )}
            {(sp.status === 'approved' || sp.status === 'ready_to_publish' || sp.status === 'published') && (
              <button
                type="button"
                onClick={() => (isPublishOpen ? setPublishTargetId(null) : openPublishForm(sp))}
                className="rounded-lg border border-emerald-700 bg-emerald-950/60 px-3.5 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-900/60"
              >
                {isPublishOpen
                  ? t('contracts.spClosePublishing')
                  : sp.status === 'published'
                    ? t('contracts.spUpdatePubLinks')
                    : t('contracts.spPublishCoverFee')}
              </button>
            )}
          </div>
        )}

        {/* Admin Review Form */}
        {mode === 'admin' && isReviewOpen && (
          <form
            onSubmit={(e) => handleSubmitReview(e, sp.id)}
            className="space-y-3 rounded-xl border border-blue-900/70 bg-gray-950/90 p-4 text-xs"
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor={`rev-decision-${sp.id}`} className="block text-gray-300">
                  {t('contracts.spDecisionLabel')}
                </label>
                <select
                  id={`rev-decision-${sp.id}`}
                  value={reviewDecision}
                  onChange={(e) => setReviewDecision(e.target.value as 'approved' | 'in_review' | 'declined')}
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-white"
                >
                  <option value="approved">{t('contracts.spDecisionApprove')}</option>
                  <option value="in_review">{t('contracts.spDecisionInReview')}</option>
                  <option value="declined">{t('contracts.spDecisionDecline')}</option>
                </select>
              </div>
              <div>
                <label htmlFor={`rev-sponsor-${sp.id}`} className="block text-gray-300">
                  {t('contracts.spSponsorLabel')}
                </label>
                <input
                  id={`rev-sponsor-${sp.id}`}
                  type="text"
                  value={reviewSponsorName}
                  onChange={(e) => setReviewSponsorName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-white"
                />
              </div>
            </div>

            {reviewDecision === 'approved' && (
              <>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <label htmlFor={`rev-terms-${sp.id}`} className="block text-gray-300">
                      {t('contracts.spTermsModelLabel')}
                    </label>
                    <select
                      id={`rev-terms-${sp.id}`}
                      value={reviewTermsModel}
                      onChange={(e) => setReviewTermsModel(e.target.value as SponsorshipTermsModel)}
                      className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-white"
                    >
                      <option value="grant">{t('contracts.spTermsGrant')}</option>
                      <option value="recoup_then_keep">{t('contracts.spTermsRecoupKeep')}</option>
                      <option value="recoup_then_split">{t('contracts.spTermsRecoupSplit')}</option>
                    </select>
                  </div>
                  {reviewTermsModel !== 'grant' && (
                    <div>
                      <label htmlFor={`rev-mult-${sp.id}`} className="block text-gray-300">
                        {t('contracts.spRecoupTarget')}
                      </label>
                      <input
                        id={`rev-mult-${sp.id}`}
                        type="number"
                        min={100}
                        max={200}
                        value={reviewRecoupPct}
                        onChange={(e) => setReviewRecoupPct(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 font-mono text-white"
                      />
                    </div>
                  )}
                </div>

                {reviewTermsModel === 'recoup_then_split' && (
                  <div className="w-48">
                    <label htmlFor={`rev-share-${sp.id}`} className="block text-gray-300">
                      {t('contracts.spCreatorShareAfter')}
                    </label>
                    <input
                      id={`rev-share-${sp.id}`}
                      type="number"
                      min={1}
                      max={99}
                      value={reviewCreatorShare}
                      onChange={(e) => setReviewCreatorShare(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 font-mono text-white"
                    />
                  </div>
                )}

                <div className="grid gap-3 sm:grid-cols-3">
                  <div>
                    <label htmlFor={`rev-prompts-${sp.id}`} className="block text-gray-300">
                      {t('contracts.spPromptsLabel', {
                        granted: sp.creditsGrantedAt ? t('contracts.spAlreadyGranted') : '',
                      })}
                    </label>
                    <input
                      id={`rev-prompts-${sp.id}`}
                      type="number"
                      min={0}
                      max={500}
                      disabled={Boolean(sp.creditsGrantedAt)}
                      value={reviewPrompts}
                      onChange={(e) => setReviewPrompts(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 font-mono text-white disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label htmlFor={`rev-fin-${sp.id}`} className="block text-gray-300">
                      {t('contracts.spFinalizationsLabel', {
                        granted: sp.creditsGrantedAt ? t('contracts.spAlreadyGranted') : '',
                      })}
                    </label>
                    <input
                      id={`rev-fin-${sp.id}`}
                      type="number"
                      min={0}
                      max={10}
                      disabled={Boolean(sp.creditsGrantedAt)}
                      value={reviewFinalizations}
                      onChange={(e) => setReviewFinalizations(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 font-mono text-white disabled:opacity-50"
                    />
                  </div>
                  <div>
                    <label htmlFor={`rev-fee-${sp.id}`} className="block text-gray-300">
                      {t('contracts.spEstFeeLabel')}
                    </label>
                    <input
                      id={`rev-fee-${sp.id}`}
                      type="number"
                      min={0}
                      max={2000}
                      disabled={!reviewCoverFee}
                      value={reviewFeeUsd}
                      onChange={(e) => setReviewFeeUsd(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 font-mono text-white disabled:opacity-50"
                    />
                  </div>
                </div>

                <label className="flex items-center gap-2 text-gray-200">
                  <input
                    type="checkbox"
                    checked={reviewCoverFee}
                    onChange={(e) => setReviewCoverFee(e.target.checked)}
                    className="h-4 w-4 rounded border-gray-700 bg-gray-900"
                  />
                  {t('contracts.spCoverFeeCheckbox')}
                </label>
              </>
            )}

            <div>
              <label htmlFor={`rev-note-${sp.id}`} className="block text-gray-300">
                {t('contracts.spNoteToCreator')}
              </label>
              <textarea
                id={`rev-note-${sp.id}`}
                rows={2}
                value={reviewNote}
                onChange={(e) => setReviewNote(e.target.value)}
                placeholder={t('contracts.spNotePlaceholder')}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-white placeholder-gray-500"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={isBusy}
                className="rounded-lg bg-blue-600 px-3.5 py-1.5 font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
              >
                {isBusy
                  ? t('contracts.saving')
                  : reviewDecision === 'approved'
                    ? t('contracts.spApproveGrantCredits')
                    : t('contracts.spSaveDecision')}
              </button>
              <button
                type="button"
                onClick={() => setReviewTargetId(null)}
                className="rounded-lg bg-gray-800 px-3 py-1.5 text-gray-300 hover:bg-gray-700"
              >
                {t('contracts.cancel')}
              </button>
            </div>
          </form>
        )}

        {/* Admin Publish & Cover Submission Fee Panel */}
        {mode === 'admin' && isPublishOpen && (
          <form
            onSubmit={(e) => handleSubmitPublish(e, sp.id)}
            className="space-y-3 rounded-xl border border-emerald-900/70 bg-gray-950/90 p-4 text-xs"
          >
            <div className="rounded-lg border border-gray-800 bg-gray-900/80 p-3 space-y-1 text-gray-300">
              <p className="font-semibold text-emerald-200">{t('contracts.spChecklistTitle')}</p>
              <p>
                {t('contracts.spChecklist1a')}{' '}
                <code className="text-cyan-300">CollectionManager</code> {t('contracts.spChecklist1b')}
              </p>
              <p>
                {t('contracts.spChecklist2a')} <strong className="text-white">{t('contracts.spChecklist2b')}</strong>{' '}
                {t('contracts.spChecklist2c')}{' '}
                <code className="font-mono text-white">
                  {sp.termsModel === 'grant'
                    ? sp.payoutWallet
                    : sp.linkedContract?.primaryAddress || t('contracts.spChecklist2Fallback')}
                </code>
              </p>
              {sp.termsModel === 'grant' && (
                <p>
                  {t('contracts.spChecklist3a')} <code className="text-cyan-300">transferCreatorship</code>{' '}
                  {t('contracts.spChecklist3b')}
                </p>
              )}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor={`pub-contract-${sp.id}`} className="block text-gray-300">
                  {t('contracts.spLinkedContractLabel')}
                </label>
                <select
                  id={`pub-contract-${sp.id}`}
                  value={publishContractId}
                  onChange={(e) => setPublishContractId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-white"
                >
                  <option value="">{t('contracts.spLinkedContractNone')}</option>
                  {availableContracts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.kind} · {c.chainLabel})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`pub-coll-${sp.id}`} className="block text-gray-300">
                  {t('contracts.spDclCollectionLabel')}
                </label>
                <input
                  id={`pub-coll-${sp.id}`}
                  type="text"
                  value={publishCollectionAddr}
                  onChange={(e) => setPublishCollectionAddr(e.target.value)}
                  placeholder="0x…"
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 font-mono text-white"
                />
              </div>
            </div>

            <div>
              <label htmlFor={`pub-url-${sp.id}`} className="block text-gray-300">
                {t('contracts.spMarketplaceUrlLabel')}
              </label>
              <input
                id={`pub-url-${sp.id}`}
                type="url"
                value={publishMarketplaceUrl}
                onChange={(e) => setPublishMarketplaceUrl(e.target.value)}
                placeholder="https://decentraland.org/marketplace/contracts/…"
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-white"
              />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor={`pub-tx-${sp.id}`} className="block text-gray-300">
                  {t('contracts.spFeeTxLabel')}
                </label>
                <input
                  id={`pub-tx-${sp.id}`}
                  type="text"
                  value={publishTxHash}
                  onChange={(e) => setPublishTxHash(e.target.value)}
                  placeholder="0x…"
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 font-mono text-white"
                />
              </div>
              <div>
                <label htmlFor={`pub-xfer-${sp.id}`} className="block text-gray-300">
                  {t('contracts.spTransferTxLabel')}
                </label>
                <input
                  id={`pub-xfer-${sp.id}`}
                  type="text"
                  value={publishTransferTxHash}
                  onChange={(e) => setPublishTransferTxHash(e.target.value)}
                  placeholder="0x…"
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 font-mono text-white"
                />
              </div>
            </div>

            <div>
              <label htmlFor={`pub-note-${sp.id}`} className="block text-gray-300">
                {t('contracts.spPubNoteLabel')}
              </label>
              <input
                id={`pub-note-${sp.id}`}
                type="text"
                value={publishNote}
                onChange={(e) => setPublishNote(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1.5 text-white"
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="submit"
                disabled={isBusy}
                className="rounded-lg bg-emerald-600 px-3.5 py-1.5 font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {isBusy ? t('contracts.saving') : t('contracts.spMarkPublished')}
              </button>
              <button
                type="button"
                onClick={() => setPublishTargetId(null)}
                className="rounded-lg bg-gray-800 px-3 py-1.5 text-gray-300 hover:bg-gray-700"
              >
                {t('contracts.cancel')}
              </button>
            </div>
          </form>
        )}
      </article>
    )
  }

  return (
    <div className="space-y-6">
      {error && (
        <p role="alert" className="rounded-xl border border-red-800 bg-red-950/50 p-3.5 text-sm text-red-200">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-xl border border-emerald-800 bg-emerald-950/50 p-3.5 text-sm text-emerald-200">
          {notice}
        </p>
      )}

      {/* Top Banner + Sub-view Switcher */}
      <div className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <h2 className="text-lg font-semibold text-white">{t('contracts.spHeaderTitle')}</h2>
            <p className="mt-1 text-sm text-gray-300">
              {t('contracts.spHeaderDesc1')} <strong className="text-white">Virvi</strong>{' '}
              {t('contracts.spHeaderDesc2')}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setApplyOpen((v) => !v)
              setError(null)
              setNotice(null)
            }}
            className="shrink-0 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
          >
            {applyOpen ? t('contracts.spCloseApp') : t('contracts.spApplyBtn')}
          </button>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-gray-800 pt-4">
          <button
            type="button"
            onClick={() => setSubView('mine')}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              subView === 'mine' ? 'bg-white/[0.1] text-white' : 'text-gray-400 hover:text-white'
            }`}
          >
            {t('contracts.spTabMine', { count: String(mine.length) })}
          </button>
          <button
            type="button"
            onClick={() => setSubView('public')}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              subView === 'public' ? 'bg-white/[0.1] text-white' : 'text-gray-400 hover:text-white'
            }`}
          >
            {t('contracts.spTabPublic', { count: String(publicPitches.length) })}
          </button>
          {isAdmin && (
            <button
              type="button"
              onClick={() => setSubView('review')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                subView === 'review' ? 'bg-blue-600/30 text-blue-200 border border-blue-800' : 'text-gray-400 hover:text-white'
              }`}
            >
              {t('contracts.spTabReview', { open: String(pendingReviewCount), total: String(reviewQueue.length) })}
            </button>
          )}
        </div>
      </div>

      {/* Application Form */}
      {applyOpen && (
        <form
          onSubmit={handleSubmitApplication}
          className="rounded-2xl border border-blue-900/70 bg-gray-900/80 p-5 sm:p-6 space-y-4 text-xs"
        >
          <div>
            <h3 className="text-base font-semibold text-white">{t('contracts.spFormTitle')}</h3>
            <p className="mt-0.5 text-xs text-gray-400">
              {t('contracts.spFormDesc')}
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="sp-type" className="block text-gray-300">
                {t('contracts.spProjectType')}
              </label>
              <select
                id="sp-type"
                value={projectType}
                onChange={(e) => setProjectType(e.target.value as SponsorshipProjectType)}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
              >
                <option value="wearable">{t('contracts.spTypeWearable')}</option>
                <option value="emote">{t('contracts.spTypeEmote')}</option>
                <option value="scene">{t('contracts.spTypeScene')}</option>
                <option value="event">{t('contracts.spTypeEvent')}</option>
                <option value="other">{t('contracts.spTypeOther')}</option>
              </select>
            </div>
            <div>
              <label htmlFor="sp-platform" className="block text-gray-300">
                {t('contracts.spTargetPlatform')}
              </label>
              <select
                id="sp-platform"
                value={platform}
                onChange={(e) => setPlatform(e.target.value as SponsorshipPlatform)}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
              >
                <option value="decentraland">Decentraland</option>
                <option value="hyperfy">Hyperfy</option>
                <option value="ar">Virvi AR</option>
                <option value="multi">{t('contracts.spPlatMulti')}</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="sp-title" className="block text-gray-300">
              {t('contracts.spProjectTitle')}
            </label>
            <input
              id="sp-title"
              type="text"
              required
              minLength={3}
              maxLength={120}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t('contracts.spProjectTitlePlaceholder')}
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white placeholder-gray-500"
            />
          </div>

          <div>
            <label htmlFor="sp-concept" className="block text-gray-300">
              {t('contracts.spConceptLabel')}
            </label>
            <textarea
              id="sp-concept"
              required
              minLength={20}
              maxLength={2500}
              rows={4}
              value={concept}
              onChange={(e) => setConcept(e.target.value)}
              placeholder={t('contracts.spConceptPlaceholder')}
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white placeholder-gray-500"
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="sp-wallet" className="block text-gray-300">
                {t('contracts.spWalletLabel')}
              </label>
              <div className="mt-1 flex gap-2">
                <input
                  id="sp-wallet"
                  type="text"
                  required
                  value={walletInput}
                  onChange={(e) => {
                    setWalletInput(e.target.value)
                    setResolvedWallet(null)
                  }}
                  placeholder={t('contracts.spWalletPlaceholder')}
                  className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-white placeholder-gray-500"
                />
                <button
                  type="button"
                  disabled={resolvingWallet || !walletInput.trim()}
                  onClick={handleResolveWallet}
                  className="shrink-0 rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                >
                  {resolvingWallet ? t('contracts.spChecking') : t('contracts.spVerify')}
                </button>
              </div>
              {resolvedWallet && (
                <p className="mt-1 font-mono text-[11px] text-emerald-300">
                  {t('contracts.spResolvedTo', { addr: shortAddr(resolvedWallet.address) })}
                </p>
              )}
            </div>

            <div>
              <label htmlFor="sp-design" className="block text-gray-300">
                {t('contracts.spDesignLabel')}
              </label>
              <select
                id="sp-design"
                value={studioDesignId}
                onChange={(e) => setStudioDesignId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
              >
                <option value="">{t('contracts.spDesignNone')}</option>
                {myDesigns.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.kind})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="sp-refs" className="block text-gray-300">
              {t('contracts.spRefsLabel')}
            </label>
            <textarea
              id="sp-refs"
              rows={2}
              value={referenceText}
              onChange={(e) => setReferenceText(e.target.value)}
              placeholder="https://…"
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white placeholder-gray-500"
            />
          </div>

          <div className="space-y-2 rounded-xl border border-gray-800 bg-gray-950/60 p-3.5">
            <label className="flex items-center gap-2 text-gray-200">
              <input
                type="checkbox"
                checked={requestedStudioSupport}
                onChange={(e) => setRequestedStudioSupport(e.target.checked)}
                className="h-4 w-4 rounded border-gray-700 bg-gray-900"
              />
              {t('contracts.spCheckStudio')}
            </label>
            <label className="flex items-center gap-2 text-gray-200">
              <input
                type="checkbox"
                checked={requestedSubmissionFee}
                onChange={(e) => setRequestedSubmissionFee(e.target.checked)}
                className="h-4 w-4 rounded border-gray-700 bg-gray-900"
              />
              {t('contracts.spCheckFee')}
            </label>
            <label className="flex items-center gap-2 text-cyan-200 pt-1 border-t border-gray-800">
              <input
                type="checkbox"
                checked={publicPitch}
                onChange={(e) => setPublicPitch(e.target.checked)}
                className="h-4 w-4 rounded border-gray-700 bg-gray-900"
              />
              {t('contracts.spCheckPublic')}
            </label>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="submit"
              disabled={submitting}
              className="rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {submitting ? t('contracts.spSubmitting') : t('contracts.spSubmitApp')}
            </button>
            <button
              type="button"
              onClick={() => setApplyOpen(false)}
              className="rounded-lg bg-gray-800 px-4 py-2 text-gray-300 hover:bg-gray-700"
            >
              {t('contracts.cancel')}
            </button>
          </div>
        </form>
      )}

      {/* Sub-view: My Applications */}
      {subView === 'mine' && (
        <section className="space-y-4">
          {mine.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-gray-800 bg-gray-900/40 p-8 text-center text-sm text-gray-400">
              <p className="text-gray-200">{t('contracts.spEmptyMineTitle')}</p>
              <p className="mt-1 text-xs text-gray-400">
                {t('contracts.spEmptyMineDesc')}
              </p>
              {!applyOpen && (
                <button
                  type="button"
                  onClick={() => setApplyOpen(true)}
                  className="mt-4 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500"
                >
                  {t('contracts.spApplyCta')}
                </button>
              )}
            </div>
          ) : (
            mine.map((sp) => renderSponsorshipCard(sp, 'creator'))
          )}
        </section>
      )}

      {/* Sub-view: Public Pitches (Opt-In Board) */}
      {subView === 'public' && (
        <section className="space-y-4">
          <div className="rounded-xl border border-cyan-900/60 bg-cyan-950/20 p-4 text-xs text-cyan-100">
            <strong className="text-white">{t('contracts.spPublicBoardStrong')}</strong>{' '}
            {t('contracts.spPublicBoardDesc')}
          </div>

          {publicPitches.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-gray-800 bg-gray-900/40 p-8 text-center text-sm text-gray-400">
              {t('contracts.spEmptyPublic')}
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              {publicPitches.map((pitch) => (
                <article
                  key={pitch.id}
                  className="flex flex-col justify-between rounded-2xl border border-gray-800 bg-gray-900/60 p-5 space-y-3"
                >
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="rounded-full border border-gray-700 bg-gray-800 px-2.5 py-0.5 text-[10px] font-medium text-gray-200">
                        {PROJECT_TYPE_LABELS[pitch.projectType]} · {PLATFORM_LABELS[pitch.platform]}
                      </span>
                      <span className="text-[11px] text-gray-500">
                        {new Date(pitch.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                    <h3 className="text-base font-semibold text-white">{pitch.title}</h3>
                    {renderApplicantBadge(pitch.applicant)}
                    <p className="line-clamp-5 whitespace-pre-line text-xs leading-relaxed text-gray-300">
                      {pitch.concept}
                    </p>
                  </div>

                  <div className="space-y-2 border-t border-gray-800 pt-3 text-[11px] text-gray-400">
                    <div className="flex flex-wrap gap-2">
                      {pitch.requestedStudioSupport && (
                        <span className="rounded bg-gray-800 px-2 py-0.5 text-gray-200">
                          {t('contracts.spBadgeStudioCreation')}
                        </span>
                      )}
                      {pitch.requestedSubmissionFee && (
                        <span className="rounded bg-gray-800 px-2 py-0.5 text-gray-200">
                          {t('contracts.spBadgeFeeCoverage')}
                        </span>
                      )}
                    </div>
                    {pitch.referenceUrls.length > 0 && (
                      <div className="flex flex-wrap gap-3">
                        {pitch.referenceUrls.map((url, idx) => {
                          const safe = safeHttpUrl(url)
                          if (!safe) return null
                          return (
                            <a
                              key={url}
                              href={safe}
                              target="_blank"
                              rel="noreferrer"
                              className="text-blue-300 underline underline-offset-2 hover:text-white"
                            >
                              {t('contracts.spReferenceLink', { n: String(idx + 1) })}
                            </a>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Sub-view: Admin Review Queue */}
      {subView === 'review' && isAdmin && (
        <section className="space-y-4">
          {reviewQueue.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-gray-800 bg-gray-900/40 p-8 text-center text-sm text-gray-400">
              {t('contracts.spEmptyReview')}
            </div>
          ) : (
            reviewQueue.map((sp) => renderSponsorshipCard(sp, 'admin'))
          )}
        </section>
      )}
    </div>
  )
}
