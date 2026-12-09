import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import crypto from 'node:crypto'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import {
  arSpaces,
  beatClaims,
  beats,
  events,
  eventSceneLinks,
  identities,
  identityBindings,
  identityCredentials,
  sceneDeployments,
  userAuthMethods,
} from '../src/db/schema.js'
import { computeTrustTier, pairwiseEffectiveness, projectTrustBalances, TRUST_RULES } from '../src/trust/math.js'
import {
  dclBadgeSignalWeight,
  evaluateDclTrustBadges,
  setDclBadgeFetcherForTests,
  type RawDclAchievedBadge,
} from '../src/trust/dcl-badges.js'
import { resetDb } from './helpers/db.js'
import { createScene, createUser, testApp, tokenFor } from './helpers/factories.js'

async function seedProofIdentity(userId: string, handle: string, displayName: string, deviceBound = false) {
  const id = crypto.randomUUID()
  const fp = crypto.createHash('sha384').update(`${id}:${handle}`).digest('hex')
  const [ident] = await db
    .insert(identities)
    .values({
      id,
      urn: `urn:virvi:identity:${id}`,
      ownerUserId: userId,
      handle,
      displayName,
      genesisFingerprint: fp,
    })
    .returning()

  await db.insert(identityCredentials).values({
    identityId: ident.id,
    credentialId: `cred-${id}`,
    label: deviceBound ? 'YubiKey 5C' : 'Passkey',
    algorithm: 'ES256',
    publicKeyCose: 'AQID',
    keyFingerprint: fp,
    storageClass: deviceBound ? 'device_bound' : 'synced',
    status: 'active',
    isGenesis: true,
  })
  return ident
}

describe('Virvi Trust Reputation (Dharma & Karma)', () => {
  describe('pure circular accrual & decay math', () => {
    it('accrues Dharma passively for eligible identities, decays Karma, and recycles 50% of decayed Karma back to Dharma', () => {
      const start = new Date('2026-12-01T00:00:00Z')
      const tenDaysLater = new Date('2026-12-11T00:00:00Z')
      const res = projectTrustBalances({
        dharmaBalance: 2,
        karmaBalance: 4,
        maxDharma: 10,
        eligibleForPassiveAccrual: true,
        lastCalculatedAt: start,
        now: tenDaysLater,
      })
      // 10 days * 0.5/day = +5 passive Dharma
      // 10 days * 0.1/day = 1.0 Karma decay -> 0.5 recycled Dharma
      expect(res.passiveDharmaAccrued).toBe(5)
      expect(res.karmaDecayed).toBe(1)
      expect(res.recycledDharma).toBe(0.5)
      expect(res.karma).toBe(3)
      expect(res.dharma).toBe(7.5)
    })

    it('caps Dharma at tier maxDharma and grants 0 passive accrual to newcomers (0 verified signals)', () => {
      const start = new Date('2026-12-01T00:00:00Z')
      const later = new Date('2026-12-31T00:00:00Z')
      const newcomer = projectTrustBalances({
        dharmaBalance: 0,
        karmaBalance: 0,
        maxDharma: 10,
        eligibleForPassiveAccrual: false,
        lastCalculatedAt: start,
        now: later,
      })
      expect(newcomer.dharma).toBe(0)

      const capped = projectTrustBalances({
        dharmaBalance: 9,
        karmaBalance: 10,
        maxDharma: 10,
        eligibleForPassiveAccrual: true,
        lastCalculatedAt: start,
        now: later,
      })
      expect(capped.dharma).toBe(10)
    })

    it('applies rolling 30-day pairwise diminishing returns and progressive trust tiers', () => {
      expect(pairwiseEffectiveness(0)).toBe(1)
      expect(pairwiseEffectiveness(1)).toBe(0.75)
      expect(pairwiseEffectiveness(2)).toBe(0.5)
      expect(pairwiseEffectiveness(3)).toBe(0.25)
      expect(pairwiseEffectiveness(9)).toBe(0.25)

      expect(computeTrustTier({ karma: 0, uniqueEndorsers: 0, verifiedSignalsCount: 0 }).eligibleToGift).toBe(false)
      expect(computeTrustTier({ karma: 0, uniqueEndorsers: 0, verifiedSignalsCount: 1 }).tier).toBe('verified')
      expect(computeTrustTier({ karma: 12, uniqueEndorsers: 3, verifiedSignalsCount: 2 }).tier).toBe('contributor')
      expect(computeTrustTier({ karma: 30, uniqueEndorsers: 6, verifiedSignalsCount: 5 }).tier).toBe('guardian')
    })
  })

  describe('end-to-end Proof-of-Contribution awards & Karma gifting', () => {
    let app: Awaited<ReturnType<typeof testApp>>
    beforeEach(async () => {
      await resetDb()
      app = await testApp()
    })
    afterEach(async () => {
      await app.close()
    })

    it('issues Dharma for confirmed deployed Spaces, hosted Events in deployed Spaces, BEAT attendance, and Proof signals (idempotently), and enforces anti-collusion gifting', async () => {
      const alice = await createUser({ displayName: 'Alice Builder' })
      const bob = await createUser({ displayName: 'Bob Creator' })
      const newcomer = await createUser({ displayName: 'Newcomer' })
      const aliceJwt = tokenFor(alice)
      const bobJwt = tokenFor(bob)
      const newcomerJwt = tokenFor(newcomer)

      const aliceId = await seedProofIdentity(alice.id, 'alice-builder', 'Alice Builder', true)
      const bobId = await seedProofIdentity(bob.id, 'bob-creator', 'Bob Creator', false)
      await seedProofIdentity(newcomer.id, 'fresh-newcomer', 'Fresh Newcomer', false)

      // 1. Newcomer with 0 verified signals is blocked from gifting Karma
      const blockedGift = await app.inject({
        method: 'POST',
        url: '/api/trust/gift',
        headers: { authorization: `Bearer ${newcomerJwt}` },
        payload: { toIdentity: 'bob-creator', amount: 1, category: 'general', reason: 'hi' },
      })
      expect(blockedGift.statusCode).toBe(403)
      expect(blockedGift.json().error).toBe('trust_eligibility_required')

      // 2. Seed Alice's confirmed deployed Space (DCL + AR), a hosted Event in that Space, a BEAT attendance, and a Genesis-anchored binding
      const { scene } = await createScene(alice, 'Alice Amphitheater')
      await db.insert(sceneDeployments).values({
        sceneId: scene.id,
        platform: 'decentraland',
        status: 'deployed',
        deploymentType: 'world',
        target: { world: 'alice.dcl.eth' },
        deployedBy: alice.id,
        deployedAt: new Date(Date.now() - 3 * 3600_000),
      })
      await db.insert(arSpaces).values({
        sceneId: scene.id,
        name: 'Alice AR Gallery',
        published: true,
      })

      const [hostedEv] = await db
        .insert(events)
        .values({
          ownerId: alice.id,
          name: 'Metaverse Opening Night',
          startTime: new Date(Date.now() - 2 * 3600_000),
          endTime: new Date(Date.now() - 30 * 60_000),
        })
        .returning()
      await db.insert(eventSceneLinks).values({ eventId: hostedEv.id, sceneId: scene.id })

      const [beat] = await db
        .insert(beats)
        .values({
          ownerUserId: bob.id,
          name: 'Opening Night BEAT',
          description: 'Attendance badge for Opening Night',
          chain: 'polygon',
          startsAt: new Date(Date.now() - 3 * 3600_000),
          endsAt: new Date(Date.now() - 3600_000),
        })
        .returning()
      await db.insert(beatClaims).values({
        beatId: beat.id,
        userId: alice.id,
        wallet: '0x00000000000000000000000000000000000000a1',
        consentVersion: 1,
        status: 'minted',
        source: 'decentraland',
      })

      await db.insert(identityBindings).values({
        identityId: aliceId.id,
        kind: 'dns',
        externalId: 'alice.example',
        displayLabel: 'alice.example',
        status: 'active',
        verificationMethod: 'dns_txt',
        anchorsGenesisFingerprint: true,
      })

      // 3. First /api/trust/me call auto-syncs all Proof-of-Contribution Dharma awards
      const aliceMe = await app.inject({
        method: 'GET',
        url: '/api/trust/me',
        headers: { authorization: `Bearer ${aliceJwt}` },
      })
      expect(aliceMe.statusCode).toBe(200)
      const meBody = aliceMe.json()
      expect(meBody.hasIdentity).toBe(true)
      // Awards: hosted event (+2.0) + DCL deployed space (+1.5) + AR published space (+1.5) + BEAT (+1.0) + hardware key (+1.5) + DNS genesis anchor (+1.0) = 8.5 Dharma
      const expectedTotal =
        TRUST_RULES.awards.hostedEventInDeployedSpace +
        TRUST_RULES.awards.deployedSpace * 2 +
        TRUST_RULES.awards.beatAttendance +
        TRUST_RULES.awards.independentFactors +
        TRUST_RULES.awards.genesisAnchoredBinding
      expect(meBody.newlyAwardedCount).toBe(6)
      expect(meBody.newlyAwardedDharma).toBe(expectedTotal)
      expect(meBody.profile.dharma).toBeCloseTo(expectedTotal, 2)
      expect(meBody.profile.signals.hostedEventsCount).toBe(1)
      expect(meBody.profile.signals.deployedSpacesCount).toBe(1)
      expect(meBody.profile.signals.beatAttendanceCount).toBe(1)

      // 4. Syncing a second time is 100% idempotent (0 newly awarded)
      const secondSync = await app.inject({
        method: 'POST',
        url: '/api/trust/sync-contributions',
        headers: { authorization: `Bearer ${aliceJwt}` },
      })
      expect(secondSync.statusCode).toBe(200)
      expect(secondSync.json().newlyAwardedCount).toBe(0)

      // 5. Self-gifting is rejected
      const selfGift = await app.inject({
        method: 'POST',
        url: '/api/trust/gift',
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: { toIdentity: 'alice-builder', amount: 1 },
      })
      expect(selfGift.statusCode).toBe(400)
      expect(selfGift.json().error).toBe('cannot_gift_self')

      // 6. Alice gifts 2.0 Dharma to Bob (1st gift in 30d -> 100% effectiveness -> +2.0 Karma)
      const gift1 = await app.inject({
        method: 'POST',
        url: '/api/trust/gift',
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: {
          toIdentity: 'bob-creator',
          amount: 2,
          category: 'wearable_creator',
          reason: 'Built awesome wearables for our opening night!',
        },
      })
      expect(gift1.statusCode).toBe(201)
      expect(gift1.json().effectiveness).toBe(1)
      expect(gift1.json().karmaAwarded).toBe(2)
      expect(gift1.json().recipientKarma).toBeCloseTo(2, 2)

      // 7. Alice gifts another 2.0 Dharma to Bob within 30d -> 75% effectiveness (+1.5 Karma)
      const gift2 = await app.inject({
        method: 'POST',
        url: '/api/trust/gift',
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: {
          toIdentity: bobId.urn,
          amount: 2,
          category: 'collaboration',
          reason: 'Follow-up collab help',
        },
      })
      expect(gift2.statusCode).toBe(201)
      expect(gift2.json().effectiveness).toBe(0.75)
      expect(gift2.json().karmaAwarded).toBe(1.5)
      expect(gift2.json().recipientKarma).toBeCloseTo(3.5, 2)

      // 8. Public profile, leaderboard & stats reflect Bob's live Karma and 1 unique endorser
      const bobProfile = (await app.inject({ method: 'GET', url: '/api/trust/profiles/bob-creator' })).json()
      expect(bobProfile.karma).toBeCloseTo(3.5, 2)
      expect(bobProfile.uniqueEndorsersCount).toBe(1)
      expect(bobProfile.giftsReceivedCount).toBe(2)

      const lb = (await app.inject({ method: 'GET', url: '/api/trust/leaderboard' })).json()
      expect(lb.entries[0].handle).toBe('bob-creator')
      expect(lb.entries[0].karma).toBeCloseTo(3.5, 2)

      const stats = (await app.inject({ method: 'GET', url: '/api/trust/stats' })).json()
      expect(stats.totals.karmaGifts).toBe(2)
      expect(stats.totals.lifetimeKarmaCirculated).toBeCloseTo(3.5, 2)
      expect(stats.totals.contributionAwards).toBe(6)

      // Bob's /api/trust/me confirms his Karma, standing, category breakdown, and received history
      const bobMe = (
        await app.inject({ method: 'GET', url: '/api/trust/me', headers: { authorization: `Bearer ${bobJwt}` } })
      ).json()
      expect(bobMe.profile.karma).toBeCloseTo(3.5, 2)
      expect(bobMe.standing.rank).toBe(1)
      expect(bobMe.standing.totalIdentities).toBe(3)
      expect(bobMe.historyReceived).toHaveLength(2)
      expect(bobMe.historySent).toHaveLength(0)
      expect(bobMe.karmaByCategory).toEqual([
        { category: 'wearable_creator', label: 'Wearable / Emote Creator', totalKarma: 2, count: 1 },
        { category: 'collaboration', label: 'Collaboration', totalKarma: 1.5, count: 1 },
      ])
      expect(bobMe.rules.dharmaAccrualPerDay).toBe(TRUST_RULES.dharmaAccrualPerDay)

      // Alice's /api/trust/me reflects sent gifts, contribution awards, quotas, and multi-identity selection
      const aliceSecondId = await seedProofIdentity(alice.id, 'alice-studio', 'Alice Studio', false)
      const aliceMeAfter = (
        await app.inject({ method: 'GET', url: '/api/trust/me', headers: { authorization: `Bearer ${aliceJwt}` } })
      ).json()
      expect(aliceMeAfter.identities).toHaveLength(2)
      expect(aliceMeAfter.historySent).toHaveLength(2)
      expect(aliceMeAfter.historyAwards).toHaveLength(6)
      expect(aliceMeAfter.quotas.hostedEventsMonthly.used).toBe(1)
      expect(aliceMeAfter.quotas.beatsMonthly.used).toBe(1)
      expect(aliceMeAfter.quotas.deployedSpaces.used).toBe(1)
      expect(aliceMeAfter.quotas.externalBindings.used).toBe(1)

      const aliceStudioMe = (
        await app.inject({
          method: 'GET',
          url: `/api/trust/me?identityId=${aliceSecondId.id}`,
          headers: { authorization: `Bearer ${aliceJwt}` },
        })
      ).json()
      expect(aliceStudioMe.profile.identity.handle).toBe('alice-studio')
      // Pairwise 30d gift counter is shared across all of Alice's owned identities
      expect(aliceStudioMe.recentRecipientCounts30d[bobId.id]).toBe(2)

      // 9. Cross-identity self-gifting on the same account is rejected
      const crossSelfGift = await app.inject({
        method: 'POST',
        url: '/api/trust/gift',
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: { fromIdentityId: aliceId.id, toIdentity: aliceSecondId.handle, amount: 1 },
      })
      expect(crossSelfGift.statusCode).toBe(400)
      expect(crossSelfGift.json().error).toBe('cannot_gift_self')

      // 10. Gifting Bob from Alice's secondary identity shares pairwise diminishing returns & does not inflate unique endorsers
      await db.insert(identityBindings).values({
        identityId: aliceSecondId.id,
        kind: 'dns',
        externalId: 'studio.alice.example',
        displayLabel: 'studio.alice.example',
        status: 'active',
        verificationMethod: 'dns_txt',
        anchorsGenesisFingerprint: true,
      })
      const studioGiftToBob = await app.inject({
        method: 'POST',
        url: '/api/trust/gift',
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: { fromIdentityId: aliceSecondId.id, toIdentity: bobId.handle, amount: 1 },
      })
      expect(studioGiftToBob.statusCode).toBe(201)
      expect(studioGiftToBob.json().effectiveness).toBe(0.5)
      expect(studioGiftToBob.json().karmaAwarded).toBe(0.5)

      const bobProfileAfterAlt = (await app.inject({ method: 'GET', url: '/api/trust/profiles/bob-creator' })).json()
      expect(bobProfileAfterAlt.uniqueEndorsersCount).toBe(1)
    })

    it('evaluates Decentraland Trust badge criteria accurately and prevents badge stacking across wallets, identities, and accounts', async () => {
      const now = new Date('2026-12-04T00:00:00Z')
      const sixtyDaysAgoMs = String(now.getTime() - 60 * 86_400_000)
      const tenDaysAgoMs = String(now.getTime() - 10 * 86_400_000)

      // Pure evaluator checks
      const evaluated = evaluateDclTrustBadges(
        [
          { id: 'dclcitizen', completedAt: tenDaysAgoMs }, // too young (<28d) -> rejected
          { id: 'land_architect', completedAt: sixtyDaysAgoMs }, // accepted
          {
            id: 'fashionista',
            progress: { achievedTiers: [{ tierId: 'fashionista-starter' }], stepsDone: 3 }, // starter only -> rejected
          },
          {
            id: 'event_enthusiast',
            progress: { achievedTiers: [{ tierId: 'event-enthusiast-starter' }], stepsDone: 3 }, // <5 events -> rejected
          },
          {
            id: 'wearable_designer',
            progress: {
              achievedTiers: [{ tierId: 'wearable-designer-starter' }],
              stepsDone: 1,
              lastCompletedTierName: 'Starter',
              lastCompletedTierImage: 'https://user:pass@evil.example/badge.png',
            },
          },
        ],
        '0x1111111111111111111111111111111111111111',
        now,
      )
      expect(evaluated.map((b) => b.id)).toEqual(['land_architect', 'wearable_designer'])
      expect(evaluated.find((b) => b.id === 'wearable_designer')?.imageUrl).toBe(
        'https://assets-cdn.decentraland.org/wearable_designer/starter/2d/normal.png',
      )
      expect(dclBadgeSignalWeight(0)).toBe(0)
      expect(dclBadgeSignalWeight(1)).toBe(1)
      expect(dclBadgeSignalWeight(3)).toBe(2)
      expect(dclBadgeSignalWeight(5)).toBe(3)

      // End-to-end anti-stacking checks across wallets, identities, and separate accounts
      const walletA = '0x1111111111111111111111111111111111111111'
      const walletB = '0x2222222222222222222222222222222222222222'
      const walletC = '0x3333333333333333333333333333333333333333'
      const oldCitizenMs = String(Date.now() - 60 * 86_400_000)

      const mockByWallet: Record<string, RawDclAchievedBadge[] | null> = {
        [walletA]: [
          { id: 'dclcitizen', completedAt: oldCitizenMs },
          { id: 'land_architect', completedAt: oldCitizenMs },
        ],
        [walletB]: [
          // Duplicate dclcitizen on a 2nd wallet must NOT stack!
          { id: 'dclcitizen', completedAt: oldCitizenMs },
          {
            id: 'fashionista',
            progress: {
              achievedTiers: [{ tierId: 'fashionista-starter' }, { tierId: 'fashionista-bronze' }],
              stepsDone: 30,
              lastCompletedTierName: 'Bronze',
            },
          },
        ],
        [walletC]: [
          {
            id: 'emote_creator',
            progress: {
              achievedTiers: [{ tierId: 'emote-creator-starter' }],
              stepsDone: 2,
              lastCompletedTierName: 'Starter',
            },
          },
        ],
      }

      setDclBadgeFetcherForTests(async (w) => mockByWallet[w] ?? [])
      try {
        const alice = await createUser({ displayName: 'Alice DCL' })
        const bob = await createUser({ displayName: 'Bob DCL' })
        const aliceJwt = tokenFor(alice)
        const bobJwt = tokenFor(bob)

        const aliceId1 = await seedProofIdentity(alice.id, 'alice-dcl', 'Alice DCL', false)
        const bobId = await seedProofIdentity(bob.id, 'bob-dcl', 'Bob DCL', false)

        // Alice links Wallet A via verified wallet auth AND binds Wallet B via Virvi Proof ethereum binding
        await db.insert(userAuthMethods).values({
          userId: alice.id,
          type: 'wallet',
          identifier: walletA,
          metadata: { verified: true },
        })
        await db.insert(identityBindings).values({
          identityId: aliceId1.id,
          kind: 'ethereum',
          externalId: walletB,
          displayLabel: walletB,
          status: 'active',
          verificationMethod: 'siwe_eip4361',
        })

        // 1. Alice earns 3 unique badges (dclcitizen ONCE despite both wallets having it, land_architect, fashionista) + 1 binding award
        const aliceMe = (
          await app.inject({ method: 'GET', url: '/api/trust/me', headers: { authorization: `Bearer ${aliceJwt}` } })
        ).json()
        expect(aliceMe.profile.signals.dclTrustBadgesCount).toBe(3)
        expect(aliceMe.newlyAwardedCount).toBe(4) // 3 unique badges + 1 ethereum binding
        expect(aliceMe.newlyAwardedDharma).toBeCloseTo(
          TRUST_RULES.awards.dclTrustBadge * 3 + TRUST_RULES.awards.externalBinding,
          4,
        )
        expect(aliceMe.quotas.dclTrustBadges.used).toBe(3)
        expect(aliceMe.quotas.dclTrustBadges.cap).toBe(7)

        // 2. Alice creates a 2nd Virvi Proof identity under her SAME account -> badges do NOT stack or re-award!
        const aliceId2 = await seedProofIdentity(alice.id, 'alice-dcl-alt', 'Alice Alt', false)
        const aliceAltMe = (
          await app.inject({
            method: 'GET',
            url: `/api/trust/me?identityId=${aliceId2.id}`,
            headers: { authorization: `Bearer ${aliceJwt}` },
          })
        ).json()
        expect(aliceAltMe.newlyAwardedCount).toBe(0)
        expect(aliceAltMe.profile.signals.dclTrustBadgesCount).toBe(0)

        // 3. Bob links Wallet A (already claimed by Alice) AND Wallet C (unclaimed emote_creator)
        //    Bob gets ONLY emote_creator; Wallet A's dclcitizen & land_architect do NOT re-credit!
        await db.insert(userAuthMethods).values([
          { userId: bob.id, type: 'wallet', identifier: walletA, metadata: { verified: true } },
          { userId: bob.id, type: 'wallet', identifier: walletC, metadata: { verified: true } },
        ])
        const bobMe = (
          await app.inject({ method: 'GET', url: '/api/trust/me', headers: { authorization: `Bearer ${bobJwt}` } })
        ).json()
        expect(bobMe.profile.signals.dclTrustBadgesCount).toBe(1)
        expect(bobMe.newlyAwardedCount).toBe(1)
        expect(bobMe.newlyAwardedDharma).toBeCloseTo(TRUST_RULES.awards.dclTrustBadge, 4)
        expect(
          bobMe.profile.signals.dclTrustBadges.filter((b: { earned: boolean }) => b.earned).map((b: { id: string }) => b.id),
        ).toEqual(['emote_creator'])
        expect(bobId.id).toBeTruthy()

        // 4. Simulated upstream badges.decentraland.org outage preserves Alice's already-verified persisted badges
        setDclBadgeFetcherForTests(async () => null)
        const aliceDuringOutage = (
          await app.inject({ method: 'GET', url: '/api/trust/me', headers: { authorization: `Bearer ${aliceJwt}` } })
        ).json()
        expect(aliceDuringOutage.profile.signals.dclTrustBadgesCount).toBe(3)

        // 5. Unverified visitor wallet auth rows (verified: false) must NEVER claim Decentraland Trust badges
        const walletUnverified = '0x4444444444444444444444444444444444444444'
        mockByWallet[walletUnverified] = [{ id: 'land_architect', completedAt: oldCitizenMs }]
        setDclBadgeFetcherForTests(async (w) => mockByWallet[w] ?? [])
        const attacker = await createUser({ displayName: 'Unverified Visitor' })
        await seedProofIdentity(attacker.id, 'unverified-visitor', 'Unverified Visitor', false)
        await db.insert(userAuthMethods).values({
          userId: attacker.id,
          type: 'wallet',
          identifier: walletUnverified,
          metadata: { verified: false },
        })
        const attackerMe = (
          await app.inject({
            method: 'GET',
            url: '/api/trust/me',
            headers: { authorization: `Bearer ${tokenFor(attacker)}` },
          })
        ).json()
        expect(attackerMe.profile.signals.dclTrustBadgesCount).toBe(0)
        expect(attackerMe.newlyAwardedCount).toBe(0)
      } finally {
        setDclBadgeFetcherForTests(null)
      }
    })

    it('blocks inactive identities from profiles/gifting/syncing, rejects malformed identityId, and strips control chars in gift reason', async () => {
      const alice = await createUser({ displayName: 'Alice Active' })
      const bob = await createUser({ displayName: 'Bob Revoked' })
      const carol = await createUser({ displayName: 'Carol Active' })
      const aliceJwt = tokenFor(alice)
      const bobJwt = tokenFor(bob)

      const aliceId = await seedProofIdentity(alice.id, 'alice-active', 'Alice Active', true)
      const bobId = await seedProofIdentity(bob.id, 'bob-revoked', 'Bob Revoked', true)
      await seedProofIdentity(carol.id, 'carol-active', 'Carol Active', false)

      // Seed Alice's Dharma via sync, then mark Bob's identity as revoked
      await app.inject({ method: 'GET', url: '/api/trust/me', headers: { authorization: `Bearer ${aliceJwt}` } })
      await db.update(identities).set({ status: 'revoked' }).where(eq(identities.id, bobId.id))

      // Revoked identity is hidden from public Trust profile
      expect((await app.inject({ method: 'GET', url: '/api/trust/profiles/bob-revoked' })).statusCode).toBe(404)

      // Active sender cannot gift to revoked recipient
      const toRevoked = await app.inject({
        method: 'POST',
        url: '/api/trust/gift',
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: { toIdentity: 'bob-revoked', amount: 1 },
      })
      expect(toRevoked.statusCode).toBe(404)
      expect(toRevoked.json().error).toBe('recipient_not_found')

      // Revoked sender cannot gift to active recipient
      const fromRevoked = await app.inject({
        method: 'POST',
        url: '/api/trust/gift',
        headers: { authorization: `Bearer ${bobJwt}` },
        payload: { fromIdentityId: bobId.id, toIdentity: 'carol-active', amount: 1 },
      })
      expect(fromRevoked.statusCode).toBe(403)
      expect(fromRevoked.json().error).toBe('proof_identity_required')

      // Malformed fromIdentityId / identityId rejected with 400 instead of silently falling back
      const badFrom = await app.inject({
        method: 'POST',
        url: '/api/trust/gift',
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: { fromIdentityId: 'not-a-uuid', toIdentity: 'carol-active', amount: 1 },
      })
      expect(badFrom.statusCode).toBe(400)
      expect(badFrom.json().error).toBe('invalid_identity_id')

      const badSync = await app.inject({
        method: 'POST',
        url: '/api/trust/sync-contributions',
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: { identityId: 'not-a-uuid' },
      })
      expect(badSync.statusCode).toBe(400)
      expect(badSync.json().error).toBe('invalid_identity_id')

      // Control characters stripped from gift reason
      const cleanGift = await app.inject({
        method: 'POST',
        url: '/api/trust/gift',
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: {
          fromIdentityId: aliceId.id,
          toIdentity: 'carol-active',
          amount: 1,
          reason: 'Great\x00\x07 build!',
        },
      })
      expect(cleanGift.statusCode).toBe(201)
      expect(cleanGift.json().gift.reason).toBe('Great build!')

      // Trial sessions cannot access interactive trust routes
      const trialJwt = tokenFor(alice, { trial: true })
      const trialMe = await app.inject({
        method: 'GET',
        url: '/api/trust/me',
        headers: { authorization: `Bearer ${trialJwt}` },
      })
      expect(trialMe.statusCode).toBe(403)
      expect(trialMe.json().error).toBe('account_session_required')

      // Passing a foreign/nonexistent identityId to sync-contributions returns 404 instead of falling back
      const foreignSync = await app.inject({
        method: 'POST',
        url: '/api/trust/sync-contributions',
        headers: { authorization: `Bearer ${tokenFor(alice)}` },
        payload: { identityId: '00000000-0000-4000-8000-000000000099' },
      })
      expect(foreignSync.statusCode).toBe(404)
      expect(foreignSync.json().error).toBe('identity_not_found')

      // Boolean & empty-string gift amounts are rejected with 400 invalid_amount
      const boolAmount = await app.inject({
        method: 'POST',
        url: '/api/trust/gift',
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: { fromIdentityId: aliceId.id, toIdentity: 'carol-active', amount: true },
      })
      expect(boolAmount.statusCode).toBe(400)
      expect(boolAmount.json().error).toBe('invalid_amount')

      const emptyAmount = await app.inject({
        method: 'POST',
        url: '/api/trust/gift',
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: { fromIdentityId: aliceId.id, toIdentity: 'carol-active', amount: '' },
      })
      expect(emptyAmount.statusCode).toBe(400)
      expect(emptyAmount.json().error).toBe('invalid_amount')

      // Suspending Carol hides her from profiles, leaderboard, and Karma gifting
      const { users } = await import('../src/db/schema.js')
      await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, carol.id))
      expect((await app.inject({ method: 'GET', url: '/api/trust/profiles/carol-active' })).statusCode).toBe(404)
      const lbRes = (await app.inject({ method: 'GET', url: '/api/trust/leaderboard?q=carol' })).json()
      expect(lbRes.entries).toHaveLength(0)
      const giftSuspended = await app.inject({
        method: 'POST',
        url: '/api/trust/gift',
        headers: { authorization: `Bearer ${aliceJwt}` },
        payload: { fromIdentityId: aliceId.id, toIdentity: 'carol-active', amount: 1 },
      })
      expect(giftSuspended.statusCode).toBe(404)
      expect(giftSuspended.json().error).toBe('recipient_not_found')
    })
  })
})
