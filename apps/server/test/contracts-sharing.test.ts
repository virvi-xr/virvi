import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { identities, identityBindings, userAuthMethods } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor } from './helpers/factories.js'

const OWNER_WALLET = '0x1111111111111111111111111111111111111111'
const CO_CREATOR_WALLET = '0x2222222222222222222222222222222222222222'
const PROOF_CREATOR_WALLET = '0x3333333333333333333333333333333333333333'

describe('Contract Sharing & Beneficiary Wallet Recommendations', () => {
  let app: Awaited<ReturnType<typeof testApp>>

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
  })

  afterEach(async () => {
    await app.close()
  })

  it('recommends collaborators from beneficiary wallets, shares access by userId or @handle, and enforces owner-only management', async () => {
    const owner = await createUser({ displayName: 'Owner Alice' })
    const walletCollab = await createUser({ displayName: 'Bob Wallet', email: 'bob@example.com' })
    const proofCollab = await createUser({ displayName: 'Cara Proof' })
    const stranger = await createUser({ displayName: 'Stranger Dan' })

    // Link Bob via wallet auth method
    await db.insert(userAuthMethods).values({
      userId: walletCollab.id,
      type: 'wallet',
      identifier: CO_CREATOR_WALLET.toLowerCase(),
      metadata: { verified: true },
    })

    // Link Cara via Virvi Proof identity + active Ethereum binding
    const [caraIdentity] = await db
      .insert(identities)
      .values({
        urn: `urn:virvi:id:${proofCollab.id}`,
        ownerUserId: proofCollab.id,
        handle: 'caraproof',
        displayName: 'Cara Verified',
        genesisFingerprint: 'fp-cara-1',
        status: 'active',
      })
      .returning()

    await db.insert(identityBindings).values({
      identityId: caraIdentity.id,
      kind: 'ethereum',
      externalId: PROOF_CREATOR_WALLET,
      displayLabel: PROOF_CREATOR_WALLET,
      status: 'active',
      verificationMethod: 'eip191',
    })

    const ownerJwt = tokenFor(owner)
    const bobJwt = tokenFor(walletCollab)
    const caraJwt = tokenFor(proofCollab)
    const strangerJwt = tokenFor(stranger)

    // 1. Live recommendations endpoint recommends only public Virvi Proof Ethereum bindings (never leaks private wallet logins)
    const liveRecRes = await app.inject({
      method: 'POST',
      url: '/api/contracts/share-recommendations',
      headers: { authorization: `Bearer ${ownerJwt}` },
      payload: {
        wallets: [
          { address: OWNER_WALLET, percentBps: 4000 },
          { address: CO_CREATOR_WALLET, percentBps: 3000, inputLabel: 'bob.dcl.eth' },
          { address: PROOF_CREATOR_WALLET, percentBps: 3000, inputLabel: 'cara.eth' },
        ],
      },
    })
    expect(liveRecRes.statusCode).toBe(200)
    const liveRecs = liveRecRes.json().recommendations
    expect(liveRecs).toHaveLength(1)
    expect(liveRecs[0].userId).toBe(proofCollab.id)
    expect(liveRecs[0].proofHandle).toBe('caraproof')

    // 2. Create draft split contract with those 3 wallets
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/contracts/splits',
      headers: { authorization: `Bearer ${ownerJwt}` },
      payload: {
        kind: 'split',
        name: 'Collab Wearable Revenue',
        chain: 'polygon',
        recipients: [
          { address: OWNER_WALLET, inputLabel: 'owner', resolvedSource: 'address', percentBps: 4000 },
          { address: CO_CREATOR_WALLET, inputLabel: 'bob.dcl.eth', resolvedSource: 'dcl', percentBps: 3000 },
          { address: PROOF_CREATOR_WALLET, inputLabel: 'cara.eth', resolvedSource: 'ens', percentBps: 3000 },
        ],
      },
    })
    expect(createRes.statusCode).toBe(201)
    const contractId = createRes.json().contract.id

    // Stranger & not-yet-shared Bob cannot view the unpublished draft
    const bobDenied = await app.inject({
      method: 'GET',
      url: `/api/contracts/splits/${contractId}`,
      headers: { authorization: `Bearer ${bobJwt}` },
    })
    expect(bobDenied.statusCode).toBe(404)

    // 3. Owner fetches shares + recommendations
    const sharesRes = await app.inject({
      method: 'GET',
      url: `/api/contracts/splits/${contractId}/shares`,
      headers: { authorization: `Bearer ${ownerJwt}` },
    })
    expect(sharesRes.statusCode).toBe(200)
    expect(sharesRes.json().canManage).toBe(true)
    expect(sharesRes.json().shares).toHaveLength(0)
    expect(sharesRes.json().recommendations).toHaveLength(1)

    // 4. Share with Bob via 1-click recommendation userId (distributor)
    const shareBobRes = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${contractId}/shares`,
      headers: { authorization: `Bearer ${ownerJwt}` },
      payload: { userId: walletCollab.id, role: 'distributor', matchedWallet: CO_CREATOR_WALLET },
    })
    expect(shareBobRes.statusCode).toBe(201)
    expect(shareBobRes.json().share.role).toBe('distributor')

    // 5. Share with Cara via @proofHandle (viewer)
    const shareCaraRes = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${contractId}/shares`,
      headers: { authorization: `Bearer ${ownerJwt}` },
      payload: { identifier: '@caraproof', role: 'viewer' },
    })
    expect(shareCaraRes.statusCode).toBe(201)
    expect(shareCaraRes.json().share.role).toBe('viewer')
    expect(shareCaraRes.json().share.proofHandle).toBe('caraproof')

    // Bob now sees the contract in sharedWithMe & can open detail with distributor privileges
    const bobList = await app.inject({
      method: 'GET',
      url: '/api/contracts',
      headers: { authorization: `Bearer ${bobJwt}` },
    })
    expect(bobList.statusCode).toBe(200)
    expect(bobList.json().sharedWithMe).toHaveLength(1)
    expect(bobList.json().sharedWithMe[0].id).toBe(contractId)
    expect(bobList.json().sharedWithMe[0].shareRole).toBe('distributor')
    expect(bobList.json().sharedWithMe[0].canDistribute).toBe(true)
    expect(bobList.json().sharedWithMe[0].canManageShares).toBe(false)

    // Cara can open detail with viewer-only role (canDistribute = false on draft where not deployed recipient)
    const caraDetail = await app.inject({
      method: 'GET',
      url: `/api/contracts/splits/${contractId}`,
      headers: { authorization: `Bearer ${caraJwt}` },
    })
    expect(caraDetail.statusCode).toBe(200)
    expect(caraDetail.json().contract.shareRole).toBe('viewer')
    expect(caraDetail.json().contract.canDistribute).toBe(false)

    // Non-owner Bob cannot add shares
    const bobAddAttempt = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${contractId}/shares`,
      headers: { authorization: `Bearer ${bobJwt}` },
      payload: { userId: stranger.id, role: 'viewer' },
    })
    expect(bobAddAttempt.statusCode).toBe(404)

    // Stranger still cannot view
    const strangerDetail = await app.inject({
      method: 'GET',
      url: `/api/contracts/splits/${contractId}`,
      headers: { authorization: `Bearer ${strangerJwt}` },
    })
    expect(strangerDetail.statusCode).toBe(404)

    // 6. Owner revokes Bob's share -> Bob loses access immediately
    const revokeRes = await app.inject({
      method: 'DELETE',
      url: `/api/contracts/splits/${contractId}/shares/${walletCollab.id}`,
      headers: { authorization: `Bearer ${ownerJwt}` },
    })
    expect(revokeRes.statusCode).toBe(204)

    const bobAfterRevoke = await app.inject({
      method: 'GET',
      url: `/api/contracts/splits/${contractId}`,
      headers: { authorization: `Bearer ${bobJwt}` },
    })
    expect(bobAfterRevoke.statusCode).toBe(404)

    // 7. Unverified visitor wallet rows (verified: false) cannot receive contract shares by wallet
    const unverifiedAddr = '0x6666666666666666666666666666666666666666'
    await db.insert(userAuthMethods).values({
      userId: stranger.id,
      type: 'wallet',
      identifier: unverifiedAddr,
      metadata: { verified: false },
    })
    const shareUnverified = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${contractId}/shares`,
      headers: { authorization: `Bearer ${ownerJwt}` },
      payload: { identifier: unverifiedAddr, role: 'distributor' },
    })
    expect(shareUnverified.statusCode).toBe(404)
    expect(shareUnverified.json().error).toBe('user_not_found')

    // 8. Revoked Virvi Proof identity binding cannot receive contract shares by wallet
    await db.update(identities).set({ status: 'revoked' }).where(eq(identities.id, caraIdentity.id))
    const shareRevokedProof = await app.inject({
      method: 'POST',
      url: `/api/contracts/splits/${contractId}/shares`,
      headers: { authorization: `Bearer ${ownerJwt}` },
      payload: { identifier: PROOF_CREATOR_WALLET, role: 'viewer' },
    })
    expect(shareRevokedProof.statusCode).toBe(404)
    expect(shareRevokedProof.json().error).toBe('user_not_found')
  })
})
