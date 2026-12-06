import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import {
  identities,
  studioFinalizeCredits,
  studioPromptCredits,
  trustProfiles,
  users,
} from '../src/db/schema.js'
import { setDclNameResolverForTest } from '../src/contracts/resolver.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

const CREATOR_WALLET = '0x1111111111111111111111111111111111111111'

describe('Creator Project Sponsorships (LIV-168)', () => {
  let app: Awaited<ReturnType<typeof testApp>>

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
    setDclNameResolverForTest(async (name) => (name === 'pixelartist' ? CREATOR_WALLET : null))
  })

  afterEach(async () => {
    setDclNameResolverForTest(null)
    await app.close()
  })

  it('supports creator application, opt-in public pitch board, admin approval with idempotent Studio credits, terms acceptance, and publication', async () => {
    const creator = await createUser({ displayName: 'Pixel Artist' })
    const admin = await createUser({ displayName: 'Virvi Admin', role: 'admin' })
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, admin.id))

    const creatorJwt = tokenFor(creator)
    const adminJwt = tokenFor({ ...admin, role: 'admin' })

    // Seed creator's Virvi Proof identity & Reputation so reviewers + public board see trust signals
    const identId = crypto.randomUUID()
    const fp = crypto.createHash('sha384').update(identId).digest('hex')
    await db.insert(identities).values({
      id: identId,
      urn: `urn:virvi:identity:${identId}`,
      ownerUserId: creator.id,
      handle: 'pixelartist',
      displayName: 'Pixel Artist',
      genesisFingerprint: fp,
    })
    await db.insert(trustProfiles).values({
      identityId: identId,
      karmaBalance: 14.5,
      uniqueEndorsersCount: 4,
    })

    // 1. Submit one private pitch and one opted-in public pitch (resolving .dcl.eth wallet)
    const privRes = await app.inject({
      method: 'POST',
      url: '/api/sponsorships',
      headers: { authorization: `Bearer ${creatorJwt}` },
      payload: {
        projectType: 'emote',
        platform: 'decentraland',
        title: 'Private Stealth Emote',
        concept: 'A stealth backflip emote designed specifically for Decentraland dance floors.',
        payoutWallet: CREATOR_WALLET,
        publicPitch: false,
      },
    })
    expect(privRes.statusCode).toBe(201)

    const pubRes = await app.inject({
      method: 'POST',
      url: '/api/sponsorships',
      headers: { authorization: `Bearer ${creatorJwt}` },
      payload: {
        projectType: 'wearable',
        platform: 'decentraland',
        title: 'Neon Samurai Jacket',
        concept: 'A cyber-samurai upper body jacket with emissive trim and clean LODs for Decentraland.',
        referenceUrls: ['https://example.com/portfolio'],
        payoutWallet: 'pixelartist.dcl.eth',
        requestedStudioSupport: true,
        requestedSubmissionFee: true,
        publicPitch: true,
      },
    })
    expect(pubRes.statusCode).toBe(201)
    const sp = pubRes.json().sponsorship
    expect(sp.payoutWallet).toBe(CREATOR_WALLET)
    expect(sp.payoutResolvedSource).toBe('dcl')
    expect(sp.applicant.proofHandle).toBe('pixelartist')
    expect(sp.applicant.karma).toBe(14.5)

    // 2. Public pitch board lists ONLY the opted-in public pitch
    const publicBoard = (await app.inject({ method: 'GET', url: '/api/sponsorships/public' })).json()
    expect(publicBoard.pitches).toHaveLength(1)
    expect(publicBoard.pitches[0].title).toBe('Neon Samurai Jacket')
    expect(publicBoard.pitches[0].applicant.proofHandle).toBe('pixelartist')

    // 3. Non-admin cannot review or publish
    const denied = await app.inject({
      method: 'POST',
      url: `/api/sponsorships/${sp.id}/review`,
      headers: { authorization: `Bearer ${creatorJwt}` },
      payload: { decision: 'approved', termsModel: 'grant' },
    })
    expect(denied.statusCode).toBe(403)

    // 4. Admin approves with 100% Grant + 30 Studio prompts + 1 finalization + submission fee coverage
    const approveRes = await app.inject({
      method: 'POST',
      url: `/api/sponsorships/${sp.id}/review`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: {
        decision: 'approved',
        termsModel: 'grant',
        approvedPrompts: 30,
        approvedFinalizations: 1,
        coverSubmissionFee: true,
        estimatedSubmissionFeeUsd: 100,
        reviewerNote: 'Love this concept — Virvi is covering creation and the DCL submission fee, keep 100% of proceeds!',
      },
    })
    expect(approveRes.statusCode).toBe(200)
    const approved = approveRes.json().sponsorship
    expect(approved.status).toBe('approved')
    expect(approved.termsModel).toBe('grant')
    expect(approved.creatorShareBps).toBe(10_000)
    expect(approved.approvedPrompts).toBe(30)
    expect(approved.approvedFinalizations).toBe(1)
    expect(approved.creditsGrantedAt).toBeTruthy()

    // Verify Studio prompts & finalization were credited to creator's account
    const [promptRow] = await db
      .select()
      .from(studioPromptCredits)
      .where(eq(studioPromptCredits.userId, creator.id))
    const [finRow] = await db
      .select()
      .from(studioFinalizeCredits)
      .where(eq(studioFinalizeCredits.userId, creator.id))
    expect(promptRow.gifted).toBe(30)
    expect(finRow.balance).toBe(1)

    // Re-approving/updating terms later does NOT double-grant Studio credits
    const reReview = await app.inject({
      method: 'POST',
      url: `/api/sponsorships/${sp.id}/review`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: {
        decision: 'approved',
        termsModel: 'recoup_then_split',
        creatorSharePercent: 75,
        approvedPrompts: 99,
        approvedFinalizations: 5,
        coverSubmissionFee: true,
        estimatedSubmissionFeeUsd: 100,
        recoupMultiplierPct: 110,
      },
    })
    expect(reReview.statusCode).toBe(200)
    expect(reReview.json().sponsorship.creatorShareBps).toBe(7500)
    const [promptRowAfter] = await db
      .select()
      .from(studioPromptCredits)
      .where(eq(studioPromptCredits.userId, creator.id))
    expect(promptRowAfter.gifted).toBe(30) // still 30, never double-granted!

    // 5. Creator cannot mark ready_to_publish before accepting terms
    const prematureReady = await app.inject({
      method: 'PATCH',
      url: `/api/sponsorships/${sp.id}`,
      headers: { authorization: `Bearer ${creatorJwt}` },
      payload: { markReadyToPublish: true },
    })
    expect(prematureReady.statusCode).toBe(400)
    expect(prematureReady.json().error).toBe('terms_not_accepted')

    // Creator accepts terms & marks ready to publish
    const readyRes = await app.inject({
      method: 'PATCH',
      url: `/api/sponsorships/${sp.id}`,
      headers: { authorization: `Bearer ${creatorJwt}` },
      payload: {
        acceptTerms: true,
        markReadyToPublish: true,
        creatorSubmissionNote: 'Final GLB & thumbnail ready for Decentraland submission!',
      },
    })
    expect(readyRes.statusCode).toBe(200)
    expect(readyRes.json().sponsorship.status).toBe('ready_to_publish')
    expect(readyRes.json().sponsorship.termsAcceptedAt).toBeTruthy()

    // 6. Admin records Decentraland publication & direct submission fee tx
    const publishRes = await app.inject({
      method: 'POST',
      url: `/api/sponsorships/${sp.id}/publish`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: {
        publishedCollectionAddress: '0x2222222222222222222222222222222222222222',
        publishedMarketplaceUrl: 'https://decentraland.org/marketplace/contracts/0x2222222222222222222222222222222222222222/items/0',
        publishTxHash: '0x' + 'aa'.repeat(32),
        creatorshipTransferredTxHash: '0x' + 'bb'.repeat(32),
      },
    })
    expect(publishRes.statusCode).toBe(200)
    const published = publishRes.json().sponsorship
    expect(published.status).toBe('published')
    expect(published.publishedCollectionAddress).toBe('0x2222222222222222222222222222222222222222')
    expect(published.publishTxHash).toBe('0x' + 'aa'.repeat(32))
  })

  it('enforces live DB admin role on review and admin queue (demotion revoked, promotion active immediately)', async () => {
    const creator = await createUser({ name: 'Maker' })
    const reviewer = await createUser({ role: 'admin', name: 'Lead' })
    const reviewerJwt = tokenFor(reviewer)
    const promoted = await createUser({ role: 'creator', name: 'NewAdmin' })
    const promotedJwt = tokenFor(promoted)

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/sponsorships',
      headers: { authorization: `Bearer ${tokenFor(creator)}` },
      payload: {
        projectType: 'wearable',
        platform: 'decentraland',
        title: 'Holo Visor',
        concept: 'A transparent neon visor built for live music venues in Decentraland.',
        payoutWallet: CREATOR_WALLET,
      },
    })
    expect(createRes.statusCode).toBe(201)
    const spId = createRes.json().sponsorship.id

    // Demote reviewer: unexpired JWT immediately loses review rights
    await db.update(users).set({ role: 'creator' }).where(eq(users.id, reviewer.id))
    const demotedReview = await app.inject({
      method: 'POST',
      url: `/api/sponsorships/${spId}/review`,
      headers: { authorization: `Bearer ${reviewerJwt}` },
      payload: { decision: 'in_review' },
    })
    expect(demotedReview.statusCode).toBe(403)

    // Promote user: existing JWT gains admin queue + review rights immediately
    await db.update(users).set({ role: 'admin' }).where(eq(users.id, promoted.id))
    const promotedReview = await app.inject({
      method: 'POST',
      url: `/api/sponsorships/${spId}/review`,
      headers: { authorization: `Bearer ${promotedJwt}` },
      payload: { decision: 'in_review' },
    })
    expect(promotedReview.statusCode).toBe(200)
  })

  it('rejects credentialed reference URLs, BiDi-spoofed wallets, and invalid EIP-55 collection checksums with 400', async () => {
    const creator = await createUser({ name: 'Builder' })
    const admin = await createUser({ role: 'admin', name: 'Admin' })

    const badUrl = await app.inject({
      method: 'POST',
      url: '/api/sponsorships',
      headers: { authorization: `Bearer ${tokenFor(creator)}` },
      payload: {
        title: 'Cred URL Test',
        concept: 'Testing that reference URLs with embedded credentials are rejected cleanly.',
        referenceUrls: ['https://user:pass@example.com/portfolio'],
        payoutWallet: CREATOR_WALLET,
      },
    })
    expect(badUrl.statusCode).toBe(400)

    const bidiWallet = await app.inject({
      method: 'POST',
      url: '/api/sponsorships',
      headers: { authorization: `Bearer ${tokenFor(creator)}` },
      payload: {
        title: 'BiDi Wallet Test',
        concept: 'Testing that Unicode BiDi override chars in payoutWallet are rejected cleanly.',
        payoutWallet: `${CREATOR_WALLET}\u202E`,
      },
    })
    expect(bidiWallet.statusCode).toBe(400)

    const ok = await app.inject({
      method: 'POST',
      url: '/api/sponsorships',
      headers: { authorization: `Bearer ${tokenFor(creator)}` },
      payload: {
        title: 'Checksum Test',
        concept: 'Testing invalid EIP-55 mixed-case checksum on publishedCollectionAddress.',
        payoutWallet: CREATOR_WALLET,
      },
    })
    expect(ok.statusCode).toBe(201)
    const spId = ok.json().sponsorship.id
    await app.inject({
      method: 'POST',
      url: `/api/sponsorships/${spId}/review`,
      headers: { authorization: `Bearer ${tokenFor(admin)}` },
      payload: { decision: 'approved', termsModel: 'grant', approvedPrompts: 0, approvedFinalizations: 0 },
    })
    const badChecksum = await app.inject({
      method: 'POST',
      url: `/api/sponsorships/${spId}/publish`,
      headers: { authorization: `Bearer ${tokenFor(admin)}` },
      payload: { publishedCollectionAddress: '0xAbCdEf1234567890123456789012345678901234' },
    })
    expect(badChecksum.statusCode).toBe(400)
    expect(badChecksum.json().error).toBe('invalid_collection_address')
  })

  it('requires https reference URLs, hides suspended accounts from public pitches, locks terminal sponsorships, and sends private no-store', async () => {
    const creator = await createUser({ name: 'Maker' })
    const jwt = tokenFor(creator)

    const httpRef = await app.inject({
      method: 'POST',
      url: '/api/sponsorships',
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        title: 'HTTP Test',
        concept: 'Testing that insecure http:// reference URLs are rejected cleanly.',
        referenceUrls: ['http://insecure.example/work'],
        payoutWallet: CREATOR_WALLET,
      },
    })
    expect(httpRef.statusCode).toBe(400)
    expect(httpRef.json().error).toBe('invalid_url')

    const created = await app.inject({
      method: 'POST',
      url: '/api/sponsorships',
      headers: { authorization: `Bearer ${jwt}` },
      payload: {
        title: 'Clean\x07Pitch',
        concept: 'A public wearable pitch with control chars stripped from its title cleanly.',
        payoutWallet: CREATOR_WALLET,
        publicPitch: true,
      },
    })
    expect(created.statusCode).toBe(201)
    expect(created.json().sponsorship.title).toBe('CleanPitch')
    const spId = created.json().sponsorship.id

    const overview = await app.inject({ method: 'GET', url: '/api/sponsorships', headers: { authorization: `Bearer ${jwt}` } })
    expect(overview.statusCode).toBe(200)
    expect(overview.headers['cache-control']).toBe('private, no-store')

    // Suspending creator immediately removes their pitch from the public board
    await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, creator.id))
    const boardWhileSuspended = (await app.inject({ method: 'GET', url: '/api/sponsorships/public' })).json()
    expect(boardWhileSuspended.pitches).toHaveLength(0)
    await db.update(users).set({ suspendedAt: null }).where(eq(users.id, creator.id))

    // Withdrawing makes sponsorship terminal: subsequent creatorSubmissionNote edits fail with 400 already_finalized
    const withdrew = await app.inject({
      method: 'PATCH',
      url: `/api/sponsorships/${spId}`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { withdraw: true },
    })
    expect(withdrew.statusCode).toBe(200)

    const afterTerminal = await app.inject({
      method: 'PATCH',
      url: `/api/sponsorships/${spId}`,
      headers: { authorization: `Bearer ${jwt}` },
      payload: { creatorSubmissionNote: 'Late edit' },
    })
    expect(afterTerminal.statusCode).toBe(400)
    expect(afterTerminal.json().error).toBe('already_finalized')
  })

  it('blocks API keys, private/ZeroAddress inputs, boolean numeric coercion, and illegal review transitions while clearing termsAcceptedAt on terms change', async () => {
    const creator = await createUser({ name: 'Creator' })
    const admin = await createUser({ role: 'admin', name: 'Admin' })
    const creatorJwt = tokenFor(creator)
    const adminJwt = tokenFor(admin)
    const apiKeyJwt = tokenFor(creator, { viaApiKey: true })
    const adminApiKeyJwt = tokenFor(admin, { viaApiKey: true })

    // 1. API keys are rejected from sponsorship endpoints
    const apiKeyGet = await app.inject({
      method: 'GET',
      url: '/api/sponsorships',
      headers: { authorization: `Bearer ${apiKeyJwt}` },
    })
    expect(apiKeyGet.statusCode).toBe(403)
    expect(apiKeyGet.json().error).toBe('account_required')

    // 2. Rejects ZeroAddress payoutWallet & localhost/private reference URLs
    const zeroWallet = await app.inject({
      method: 'POST',
      url: '/api/sponsorships',
      headers: { authorization: `Bearer ${creatorJwt}` },
      payload: {
        title: 'Zero Payout',
        concept: 'Attempting to submit a sponsorship application with a zero payout address.',
        payoutWallet: '0x0000000000000000000000000000000000000000',
      },
    })
    expect(zeroWallet.statusCode).toBe(400)

    const privateRef = await app.inject({
      method: 'POST',
      url: '/api/sponsorships',
      headers: { authorization: `Bearer ${creatorJwt}` },
      payload: {
        title: 'Private Ref URL',
        concept: 'Attempting to submit a sponsorship application with a loopback reference URL.',
        referenceUrls: ['https://127.0.0.1/internal'],
        payoutWallet: CREATOR_WALLET,
      },
    })
    expect(privateRef.statusCode).toBe(400)
    expect(privateRef.json().error).toBe('invalid_url')

    // 3. Create a valid sponsorship for review/state-machine checks
    const created = await app.inject({
      method: 'POST',
      url: '/api/sponsorships',
      headers: { authorization: `Bearer ${creatorJwt}` },
      payload: {
        title: 'State Machine Wearable',
        concept: 'Testing sponsorship review coercion and terms-acceptance state transitions.',
        payoutWallet: CREATOR_WALLET,
      },
    })
    expect(created.statusCode).toBe(201)
    const spId = created.json().sponsorship.id

    // Admin API key cannot review
    const adminApiReview = await app.inject({
      method: 'POST',
      url: `/api/sponsorships/${spId}/review`,
      headers: { authorization: `Bearer ${adminApiKeyJwt}` },
      payload: { decision: 'in_review' },
    })
    expect(adminApiReview.statusCode).toBe(403)

    // Boolean & empty-string numeric fields are rejected instead of coerced to 1/0
    const boolPrompts = await app.inject({
      method: 'POST',
      url: `/api/sponsorships/${spId}/review`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { decision: 'approved', termsModel: 'grant', approvedPrompts: true },
    })
    expect(boolPrompts.statusCode).toBe(400)
    expect(boolPrompts.json().error).toBe('invalid_prompts')

    const emptyFee = await app.inject({
      method: 'POST',
      url: `/api/sponsorships/${spId}/review`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { decision: 'approved', termsModel: 'grant', estimatedSubmissionFeeUsd: '' },
    })
    expect(emptyFee.statusCode).toBe(400)
    expect(emptyFee.json().error).toBe('invalid_submission_fee')

    // Approve -> creator accepts terms -> admin changes terms -> termsAcceptedAt is cleared!
    const approve1 = await app.inject({
      method: 'POST',
      url: `/api/sponsorships/${spId}/review`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { decision: 'approved', termsModel: 'grant', approvedPrompts: 0, approvedFinalizations: 0 },
    })
    expect(approve1.statusCode).toBe(200)

    const accepted = await app.inject({
      method: 'PATCH',
      url: `/api/sponsorships/${spId}`,
      headers: { authorization: `Bearer ${creatorJwt}` },
      payload: { acceptTerms: true },
    })
    expect(accepted.statusCode).toBe(200)
    expect(accepted.json().sponsorship.termsAcceptedAt).toBeTruthy()

    // Cannot downgrade approved -> in_review
    const downgrade = await app.inject({
      method: 'POST',
      url: `/api/sponsorships/${spId}/review`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { decision: 'in_review' },
    })
    expect(downgrade.statusCode).toBe(400)
    expect(downgrade.json().error).toBe('invalid_transition')

    // Changing financial terms on approved sponsorship clears termsAcceptedAt so creator must re-accept
    const changedTerms = await app.inject({
      method: 'POST',
      url: `/api/sponsorships/${spId}/review`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: {
        decision: 'approved',
        termsModel: 'recoup_then_split',
        creatorSharePercent: 60,
        approvedPrompts: 0,
        approvedFinalizations: 0,
      },
    })
    expect(changedTerms.statusCode).toBe(200)
    expect(changedTerms.json().sponsorship.termsAcceptedAt).toBeNull()

    // Re-accept & mark ready_to_publish -> subsequent review is blocked
    const ready = await app.inject({
      method: 'PATCH',
      url: `/api/sponsorships/${spId}`,
      headers: { authorization: `Bearer ${creatorJwt}` },
      payload: { acceptTerms: true, markReadyToPublish: true },
    })
    expect(ready.statusCode).toBe(200)

    const overwriteReady = await app.inject({
      method: 'POST',
      url: `/api/sponsorships/${spId}/review`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { decision: 'approved', termsModel: 'grant', approvedPrompts: 0, approvedFinalizations: 0 },
    })
    expect(overwriteReady.statusCode).toBe(400)
    expect(overwriteReady.json().error).toBe('invalid_transition')

    // ZeroAddress rejected on publish
    const zeroCollection = await app.inject({
      method: 'POST',
      url: `/api/sponsorships/${spId}/publish`,
      headers: { authorization: `Bearer ${adminJwt}` },
      payload: { publishedCollectionAddress: '0x0000000000000000000000000000000000000000' },
    })
    expect(zeroCollection.statusCode).toBe(400)
    expect(zeroCollection.json().error).toBe('invalid_collection_address')
  })
})
