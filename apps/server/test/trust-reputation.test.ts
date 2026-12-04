import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import crypto from 'node:crypto'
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
} from '../src/db/schema.js'
import { computeTrustTier, pairwiseEffectiveness, projectTrustBalances, TRUST_RULES } from '../src/trust/math.js'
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
    })
  })
})
