import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { eq } from 'drizzle-orm'
import { ringCodeOf } from '@virvixr/shared'
import { db } from '../src/db/connection.js'
import {
  users, scenes, scenePresets, scenePresetSchedules, screenShowings, sceneElements, sceneElementInstances, sceneCollaborators, sceneRoles, sceneLibrary,
  sceneDeployments, streamingServers, events, eventSceneLinks, eventGiveawayLinks, giveaways,
  giveawayItems, giveawayScenes, giveawayClaims, giveawayClaimMints, giveawayTxs, assetLibraryItems, mediaAssets, organizations, orgMembers, orgInvites, venues, bookings, accessGrants,
  uploadTokens, platformCallbacks, analyticsScenes, locationSetups, apiKeys, hyperfyWorlds, hyperfyPairings, resoniteWorlds, userPasskeys, arSpaces, arFloors, arMarkers, arAdjustments, roomScans, roomSets, arDevices,
  dclWorldDestinations, adSpaceSettings, adSpaceApprovals, ads, adCampaigns, sceneImports, sceneRemovals,
  studioDesigns, studioPieces, studioRevisions, studioJobs, studioMessages, studioRenders, studioUsageDays,
  studioPayments, studioEntitlements, studioMistakeReports, studioPromptCredits, studioUploads, studioScopeEvents, studioFlags, studioPauses,
  studioRatings, studioIdeaUses, studioDesignMembers, studioDesignInvites, notifications, raffles, raffleEntries, raffleSnapshots, raffleDraws, beats, beatScenes, beatClaims, beatPayments,
  beatReissueRequests, beatReissueItems, beatReissueFiles, walletBlocks, accountWalletEvents,
  assistantConversations, assistantMessages, assistantActions, assistantUsage, assistantShows, subscriptions, webhooks, sceneRules, mediaCaptions, communityStreams, eventFeeds, externalEvents, eventExternalLinks, sceneCodeVersions,
  identities, identityBindings, identityChallenges, identityCredentials, identitySecurityEvents, identityWebauthnCeremonies, identityProofArtifacts, identitySecurityPolicies, identityRecoveryMethods, identityRecoveryRequests,
  splitContracts, splitContractRecipients, splitContractPayments, splitContractShares, creatorVaults, projectSponsorships, beatContracts, openMicSeries, openMicSessions, openMicSlots, cityBuildings, cityBuildingLeases, cityTenantArchives, oauthClients, oauthIdentityTokens } from '../src/db/schema.js'
import { PUSH_SPLIT_FACTORY_V2_2 } from '../src/contracts/chains.js'
import { setContractsChainClientForTest } from '../src/contracts/chain-client.js'
import { setVaultChainClientForTest } from '../src/contracts/vaults.js'
import { clearPlanPrices, setStripe } from '../src/integrations/stripe.js'
import { config } from '../src/config.js'
import { memoryStudioStore, setStudioStore, uploadKey } from '../src/studio/store.js'
import { memoryPrivateStore, setImportStore } from '../src/storage/private-store.js'
import { createVenue, createBooking, addGrant } from '../src/venues/service.js'
import { resetDb } from './helpers/db.js'
import { issueTrialSession } from '../src/auth/trial.js'
import { testApp, createUser, createScene, createElement, createInstance, tokenFor, randomWallet, type TestUser } from './helpers/factories.js'
import { createAnalyticsScene } from './helpers/analytics.js'
import { createSetup } from './helpers/setups.js'
import { Wallet } from 'ethers'
import { setWorldsClient } from '../src/services/dcl/worlds-client.js'
import { FakeWorldsClient } from './helpers/fake-worlds.js'
import { giveawaysOn } from './helpers/giveaways-fake.js'
import { setDclDirectory } from '../src/analytics/dcl-directory.js'
import { FakeDclDirectory } from './helpers/fake-dcl.js'

const H = 3600_000
const AD_ID = '00000000-0000-4000-8000-000000000001'
const PUBLIC_TARGET = { parcels: ['0,0'], contentServer: 'https://1.1.1.1' }
const B_PARCEL = '-40,-40'
/** A well-formed pairing code nobody started. */
const GUESSED_CODE = 'ZZZZZZ'
/** A well-formed design invite token nobody was given. */
const GUESSED_INVITE_TOKEN = 'Z'.repeat(43)

/** Everything below is B's, except `aScene`/`aEvent`, which A owns and uses to reach for B's ids in a body. */
async function fixtures() {
  const a = await createUser({ wallet: randomWallet() })
  const b = await createUser({ wallet: randomWallet() })
  const collaborator = await createUser()
  const { scene, preset } = await createScene(b, 'B scene')
  await db.update(scenes).set({ thumbnailUrl: 'https://cdn.example/b-thumb.png', thumbnailKey: `scenes/${scene.id}/thumbnail-0123456789abcdef.png`, thumbnailBytes: 10 }).where(eq(scenes.id, scene.id))
  const element = await createElement(preset.id)
  const instance = await createInstance(element.id)
  const adSpace = await createElement(preset.id, { type: 'ad_space', properties: { shape: '1:1', formats: 'both' } })
  await db.insert(sceneCollaborators).values({ sceneId: scene.id, userId: collaborator.id, role: 'editor' })
  const roleWallet = randomWallet()
  await db.insert(sceneRoles).values({ sceneId: scene.id, walletAddress: roleWallet, role: 'editor', grantedByUserId: b.id })
  const [dcl] = await db.insert(sceneDeployments).values({ sceneId: scene.id, platform: 'decentraland', deploymentType: 'parcel', target: PUBLIC_TARGET, deployedBy: b.id }).returning()
  const [hyperfy] = await db.insert(sceneDeployments).values({
    sceneId: scene.id, platform: 'hyperfy', deploymentType: 'instance', status: 'deployed',
    target: { instanceUrl: 'https://h.example', adminCode: 'sekret' }, deployedBy: b.id,
  }).returning()
  const [stream] = await db.insert(streamingServers).values({
    ownerId: b.id, name: 'B stream', status: 'ready', streamKey: 'b-key', playbackId: 'b-pb', sceneId: scene.id,
    rtmpUrl: 'rtmp://ingest.virvi.io/live/b-key', hlsPlaylistUrl: 'https://live.virvi.io/streams/b-pb/playlist.m3u8',
  }).returning()
  const [event] = await db.insert(events).values({ ownerId: b.id, name: 'B event', startTime: new Date(Date.now() - 2 * 3600_000), endTime: new Date(Date.now() - 3600_000) }).returning()
  const [giveaway] = await db.insert(giveaways).values({ ownerId: b.id, name: 'B giveaway', walletAddress: Wallet.createRandom().address, walletKeyEnc: 'v1:b:b:b' }).returning()
  const [item] = await db.insert(giveawayItems).values({ giveawayId: giveaway.id, name: 'B item', contractAddress: '0x' + 'c0'.repeat(20), itemId: '0' }).returning()
  await db.insert(giveawayScenes).values({ giveawayId: giveaway.id, sceneId: scene.id })
  await db.insert(giveawayClaims).values({ giveawayId: giveaway.id, wallet: randomWallet(), consentVersion: 1, status: 'waiting' })
  await db.insert(giveawayTxs).values({ giveawayId: giveaway.id, chain: 'polygon', kind: 'topup', fromAddress: randomWallet(), toAddress: giveaway.walletAddress!, status: 'confirmed', valueWei: '1' })
  await db.insert(eventSceneLinks).values({ eventId: event.id, sceneId: scene.id })
  await db.insert(eventGiveawayLinks).values({ eventId: event.id, giveawayId: giveaway.id })
  const [asset] = await db.insert(assetLibraryItems).values({ name: 'B private', storageKey: 'assets/b/x.glb', isPublic: false, uploadedBy: b.id }).returning()
  const [media] = await db.insert(mediaAssets).values({ ownerId: b.id, filename: 'b.png', contentType: 'image/png', sizeBytes: 1, storageKey: 'media/b/b.png', publicUrl: 'https://cdn.example/b.png' }).returning()
  const [bVideo] = await db.insert(mediaAssets).values({ ownerId: b.id, filename: 'b.mp4', contentType: 'video/mp4', sizeBytes: 1, storageKey: 'media/b/b.mp4', publicUrl: 'https://cdn.example/b.mp4' }).returning()
  const [bCaption] = await db.insert(mediaCaptions).values({ mediaId: bVideo.id, lang: 'en', label: 'English', storageKey: 'media/b/captions/en.vtt', url: 'https://cdn.example/en.vtt', cueCount: 1 }).returning()
  const [bFeed] = await db.insert(eventFeeds).values({ url: 'https://cal.example/b.ics', name: 'B cal', addedBy: b.id }).returning()
  const [listing] = await db.insert(externalEvents).values({ sourceKey: 'decentraland', platform: 'decentraland', externalId: 'walk-1', title: 'Elsewhere', startsAt: new Date(Date.now() + 3_600_000) }).returning()
  // LIV-256: a saved code version on B's scene
  await db.insert(sceneCodeVersions).values({ sceneId: scene.id, version: 1, files: { 'scene.ts': 'export default function scene() {}\n' } })
  const [bListingLink] = await db.insert(eventExternalLinks).values({ eventId: event.id, externalEventId: listing.id, seenStartsAt: listing.startsAt }).returning()
  const [bPrivateListing] = await db.insert(externalEvents).values({ sourceKey: `feed:${bFeed.id}`, feedId: bFeed.id, platform: 'vrchat', externalId: 'walk-private', title: 'B private', startsAt: new Date(Date.now() + 3_600_000) }).returning()
  const [bStream] = await db.insert(communityStreams).values({ ownerId: b.id, kind: 'outside', url: 'https://cdn.example/b.m3u8', name: 'B stream', rating: 'all', consentVersion: 1, consentedAt: new Date() }).returning()
  const [libraryItem] = await db.insert(sceneLibrary).values({ sceneId: scene.id, mediaAssetId: media.id, addedBy: b.id }).returning()
  const [org] = await db.insert(organizations).values({ name: 'B org', slug: `b-org-${b.id.slice(0, 8)}`, billingOwnerId: b.id }).returning()
  await db.insert(orgMembers).values({ orgId: org.id, userId: b.id, role: 'owner' })
  const venue = await createVenue({ sceneId: scene.id, name: 'B venue', slug: `b-venue-${b.id.slice(0, 8)}` })
  const startsAt = new Date(Date.now() + 24 * H)
  const { booking } = await createBooking({
    venueId: venue.id, renterWallet: randomWallet(), title: 'B night',
    startsAt: startsAt.toISOString(), endsAt: new Date(startsAt.getTime() + 2 * H).toISOString(), createdByUserId: b.id,
  })
  const grant = await addGrant({ bookingId: booking.id, walletAddress: randomWallet(), role: 'vj', grantedByUserId: b.id })
  await db.insert(uploadTokens).values({ code: 'bcode1', userId: b.id, sceneId: scene.id, expiresAt: new Date(Date.now() + H) })
  const [showing] = await db.insert(screenShowings).values({ sceneId: scene.id, elementId: element.id, title: 'B show', items: [{ url: 'https://cdn.example/b.mp4', duration: 60, kind: 'video' }], recurrence: 'daily', startDate: '2030-01-01', startTime: '20:00', timezone: 'UTC' }).returning()
  const [presetSchedule] = await db.insert(scenePresetSchedules).values({ sceneId: scene.id, presetId: preset.id, recurrence: 'daily', startDate: '2030-01-01', startTime: '20:00', timezone: 'UTC', durationMinutes: 60 }).returning()
  const [hook] = await db.insert(platformCallbacks).values({ sceneId: scene.id, platform: 'secondlife', callbackUrl: 'https://1.1.1.1/cb' }).returning()
  const location = await createAnalyticsScene({ claimedByUserId: b.id, claimStatus: 'active' })
  await createSetup(location.id, scene.id)
  const [world] = await db.insert(hyperfyWorlds).values({ sceneId: scene.id, ownerId: b.id, name: 'B world', keyHash: 'b-world-hash', keyPrefix: 'virviw_b' }).returning()
  const [resoniteWorld] = await db.insert(resoniteWorlds).values({ sceneId: scene.id, ownerId: b.id, name: 'B Resonite', keyHash: 'b-res-hash', keyPrefix: 'virvi_res_b' }).returning()
  const [bPasskey] = await db.insert(userPasskeys).values({ userId: b.id, credentialId: 'b-passkey-cred-id', publicKey: 'b-passkey-pub', label: 'B MacBook' }).returning()
  const [pairing] = await db.insert(hyperfyPairings).values({
    worldId: world.id, userId: b.id, secretHash: 'b-secret-hash', status: 'claimed', codeExpiresAt: new Date(Date.now() + H), expiresAt: new Date(Date.now() + H),
  }).returning()
  const [arSpace] = await db.insert(arSpaces).values({ sceneId: scene.id, name: 'B space' }).returning()
  const [arFloor] = await db.insert(arFloors).values({ spaceId: arSpace.id, name: 'Ground floor' }).returning()
  const [arMarker] = await db.insert(arMarkers).values({ floorId: arFloor.id, ringId: 123456, code: '0000000' }).returning()
  await db.insert(arAdjustments).values({ spaceId: arSpace.id, instanceId: instance.id, dPosition: { x: 0, y: 1, z: 0 }, dRotation: { x: 0, y: 0, z: 0 }, scaleFactor: { x: 1, y: 1, z: 1 } })
  const [arDevice] = await db.insert(arDevices).values({
    userId: b.id, secretHash: 'b-device-secret-hash', kind: 'shared', status: 'claimed', codeExpiresAt: new Date(Date.now() + H), expiresAt: new Date(Date.now() + H),
  }).returning()
  const [destination] = await db.insert(dclWorldDestinations).values({
    sceneId: scene.id, ownerUserId: b.id, ownerWallet: b.wallet!, worldName: 'b-world.dcl.eth', base: '0,0', parcels: ['0,0'], mode: 'sign',
  }).returning()
  // B's Genesis City parcels (beforeEach makes B their owner in the fake directory)
  const [parcelsDestination] = await db.insert(dclWorldDestinations).values({
    sceneId: scene.id, ownerUserId: b.id, ownerWallet: b.wallet!, kind: 'parcels', worldName: null, base: B_PARCEL, parcels: [B_PARCEL], mode: 'sign',
  }).returning()
  const [signDeploy] = await db.insert(sceneDeployments).values({
    sceneId: scene.id, platform: 'decentraland', deploymentType: 'world', destinationId: destination.id, target: { world: 'b-world.dcl.eth' }, status: 'awaiting_signature', deployedBy: b.id,
  }).returning()
  // A World deploy that went live, its one file kept (beforeEach puts it in the import store)
  const [liveDeploy] = await db.insert(sceneDeployments).values({
    sceneId: scene.id, platform: 'decentraland', deploymentType: 'world', destinationId: destination.id, target: { world: 'b-world.dcl.eth' },
    status: 'deployed', deployedAt: new Date(), catalystEntityId: 'bafkreibentity', deployedBy: b.id,
    assetBundle: { content: [{ file: 'scene.json', hash: 'bafkreibscenejson' }] },
  }).returning()
  const [sceneImport] = await db.insert(sceneImports).values({
    userId: b.id, sceneId: scene.id, worldName: 'b-world.dcl.eth', kind: 'sdk7', status: 'failed', sourceKey: 'imports/b/source.zip', logKey: 'imports/b/build.log',
  }).returning()
  const [bRule] = await db.insert(sceneRules).values({ presetId: preset.id, trigger: { type: 'widget', widgetId: element.id, when: 'change' }, actions: [{ type: 'hide', elementId: element.id }] }).returning()
  const [bKey] = await db.insert(apiKeys).values({ userId: b.id, name: 'B key', keyHash: 'b-hash', keyPrefix: 'virvi_k1' }).returning()

  const [design] = await db.insert(studioDesigns).values({ ownerId: b.id, name: 'B cap', kind: 'wearable', agent: 'claude' }).returning()
  const [designJob] = await db.insert(studioJobs).values({ designId: design.id, type: 'prompt', status: 'done', payload: {} }).returning()
  const [designPiece] = await db.insert(studioPieces).values({ designId: design.id, category: 'hat', name: 'B cap' }).returning()
  const [designRev] = await db.insert(studioRevisions).values({ pieceId: designPiece.id, number: 1, jobId: designJob.id, changeKind: 'new', meta: {}, files: [] }).returning()
  await db.update(studioPieces).set({ latestRevisionId: designRev.id }).where(eq(studioPieces.id, designPiece.id))
  const [designRating] = await db.insert(studioRatings).values({ jobId: designJob.id, designId: design.id, userId: b.id, rating: 'down', tags: ['broken'], kind: 'wearable' }).returning()
  // B paid for revision 1 as a revision (so a report would refund it); its package is ready to download
  const [designPayment] = await db.insert(studioPayments).values({
    userId: b.id, designId: design.id, kind: 'finalize', status: 'paid', amountCents: 1000, paidAt: new Date(), stripePaymentIntent: 'pi_b',
  }).returning()
  await db.insert(studioEntitlements).values({
    revisionId: designRev.id, paymentId: designPayment.id, userId: b.id, designId: design.id, category: 'hat', kind: 'revision', amountCents: 1000, status: 'ready',
    packageKey: `designs/${design.id}/jobs/${designJob.id}/final/hat/package.zip`,
  }).returning()
  await db.insert(studioPromptCredits).values({ userId: b.id, balance: 3 })
  const [designUpload] = await db.insert(studioUploads).values({ designId: design.id, name: 'b-logo.png', kind: 'image', contentType: 'image/png', size: 4 }).returning()
  // B's design is shared with the collaborator, and B invited someone else's account (an open invite, its link held by B)
  await db.insert(studioDesignMembers).values({ designId: design.id, userId: collaborator.id, role: 'collaborator' })
  const invitee = await createUser({ email: 'b-invitee@test.dev' })
  const [designInvite] = await db.insert(studioDesignInvites).values({
    designId: design.id, email: 'b-invitee@test.dev', role: 'viewer', token: 'b-invite-token', invitedBy: b.id, userId: invitee.id, expiresAt: new Date(Date.now() + 24 * H),
  }).returning()

  // B was on someone else's design and left; a package finalized while B was on it is still B's to download
  const pastOwner = await createUser()
  const [pastDesign] = await db.insert(studioDesigns).values({ ownerId: pastOwner.id, name: 'Old team cap', kind: 'wearable', agent: 'claude' }).returning()
  const [pastPrompt] = await db.insert(studioJobs).values({ designId: pastDesign.id, type: 'prompt', status: 'done', payload: {} }).returning()
  const [pastPiece] = await db.insert(studioPieces).values({ designId: pastDesign.id, category: 'hat', name: 'Old team cap' }).returning()
  const [pastRev] = await db.insert(studioRevisions).values({ pieceId: pastPiece.id, number: 1, jobId: pastPrompt.id, changeKind: 'new', meta: {}, files: [] }).returning()
  const [pastFinalize] = await db.insert(studioJobs).values({ designId: pastDesign.id, type: 'finalize', status: 'done', payload: {}, finishedAt: new Date(Date.now() - 2 * H) }).returning()
  const [pastPayment] = await db.insert(studioPayments).values({
    userId: pastOwner.id, designId: pastDesign.id, kind: 'finalize', status: 'paid', amountCents: 2900, paidAt: new Date(Date.now() - 3 * H),
  }).returning()
  const [pastPackage] = await db.insert(studioEntitlements).values({
    revisionId: pastRev.id, paymentId: pastPayment.id, userId: pastOwner.id, designId: pastDesign.id, category: 'hat', kind: 'first', amountCents: 2900,
    status: 'ready', jobId: pastFinalize.id, packageKey: `designs/${pastDesign.id}/jobs/${pastFinalize.id}/final/hat/package.zip`,
  }).returning()
  await db.insert(studioDesignMembers).values({ designId: pastDesign.id, userId: b.id, role: 'collaborator', joinedAt: new Date(Date.now() - 4 * H), leftAt: new Date(Date.now() - H) })

  const [notification] = await db.insert(notifications).values({ userId: b.id, kind: 'studio_owner', data: { designId: design.id, designName: 'B cap' } }).returning()

  const roomFloor: Array<[number, number]> = [[0, 0], [4, 0], [4, 3], [0, 3]]
  const [roomScan] = await db.insert(roomScans).values({
    userId: b.id, name: 'B scan', source: 'quest-mruk',
    layout: { version: 1, rooms: [{ label: 'B room', floor: roomFloor, floorY: 0, ceilingHeight: 2.5, walls: [], objects: [], anchor: { source: 'quest-mruk', roomId: 'b', floorAnchorId: null, floorPose: { position: [0, 0, 0], yaw: 0 } } }] },
  }).returning()
  const [roomSet] = await db.insert(roomSets).values({
    scanId: roomScan.id, userId: b.id, options: { style: 'plain' }, nudges: [], storageKey: `room-sets/${b.id}/b.glb`, glbUrl: 'https://cdn.test/b.glb',
    triangles: 100, plot: { width: 1, depth: 1, base: { x: 0, y: 0 } }, offset: { x: 0.62, y: 0, z: 0.62 }, sceneElementId: element.id,
  }).returning()
  // B's deleted scene (LIV-83), still holding a World, with a removal waiting for B's signature
  const deletedScene = (await createScene(b, 'B deleted scene')).scene
  await db.update(scenes).set({ deletedAt: new Date(), deletedBy: b.id }).where(eq(scenes.id, deletedScene.id))
  const [goneDestination] = await db.insert(dclWorldDestinations).values({
    sceneId: deletedScene.id, ownerUserId: b.id, ownerWallet: b.wallet!, worldName: 'b-gone.dcl.eth', base: '0,0', parcels: ['0,0'], mode: 'sign', lastEntityId: 'bafkreigone',
  }).returning()
  const [removal] = await db.insert(sceneRemovals).values({
    sceneId: deletedScene.id, kind: 'dcl_world', targetId: goneDestination.id, label: 'Remove the scene from b-gone.dcl.eth', status: 'awaiting_signature', requestedBy: b.id,
  }).returning()
  const [beat] = await db.insert(beats).values({
    chain: 'polygon', ownerUserId: b.id, name: 'B beat', description: '', imageMediaId: media.id, startsAt: new Date(Date.now() + 48 * H), endsAt: new Date(Date.now() + 50 * H),
  }).returning()
  await db.insert(beatScenes).values({ beatId: beat.id, sceneId: scene.id })
  // B's in-person, paid BEAT: the only kind with an ARC (the other BEAT is a draft on the scene)
  const [arcBeat] = await db.insert(beats).values({
    chain: 'polygon', ownerUserId: b.id, name: 'B venue beat', description: '', imageMediaId: media.id, status: 'paid', locationType: 'in_person',
    locationVenue: 'B venue', locationCity: 'B city', locationCountry: 'B land', startsAt: new Date(Date.now() + 48 * H), endsAt: new Date(Date.now() + 50 * H),
  }).returning()
  await db.insert(beatScenes).values({ beatId: arcBeat.id, sceneId: scene.id })
  await db.insert(beatClaims).values({ beatId: beat.id, userId: collaborator.id, wallet: randomWallet(), displayName: 'B claimant', consentVersion: 1 })
  // B's reissue request (approved, so a batch could be prepared), with one prepared BEAT
  const bOld = randomWallet()
  const [bClaim] = await db.insert(beatClaims).values({ beatId: beat.id, userId: b.id, wallet: bOld, consentVersion: 1, status: 'minted' }).returning()
  const [reissueRequest] = await db.insert(beatReissueRequests).values({
    userId: b.id, oldWallet: bOld, newWallet: b.wallet!, reason: 'B wallet drained', status: 'approved', reviewedAt: new Date(),
  }).returning()
  const [reissueFile] = await db.insert(beatReissueFiles).values({
    requestId: reissueRequest.id, chain: 'polygon', callIndex: 0, kind: 'plain', tokenIds: ['1'], file: { b: 'file' }, checksum: '0x' + '0'.repeat(64), proposedAt: new Date(),
  }).returning()
  await db.insert(beatReissueItems).values({ requestId: reissueRequest.id, fileId: reissueFile.id, claimId: bClaim.id, beatId: beat.id, chain: 'polygon', tokenId: 1, tradeable: false, state: 'skipped', blockers: ['BeatOpen'] })
  const [raffle] = await db.insert(raffles).values({
    sceneId: scene.id, createdBy: b.id, name: 'B raffle', prize: 'B prize', winnersCount: 1, mode: 'one_per_person', status: 'open',
    hostTermsAcceptedAt: new Date(), openedAt: new Date(),
  }).returning()
  const [raffleEntry] = await db.insert(raffleEntries).values({ raffleId: raffle.id, userId: collaborator.id, wallet: randomWallet(), displayName: 'B entrant', consentVersion: 1, lastSeenAt: new Date(), secondsPresent: 600 }).returning()
  const [raffleSnapshot] = await db.insert(raffleSnapshots).values({ raffleId: raffle.id, trigger: 'manual', entryIds: [raffleEntry.id] }).returning()
  const [raffleDraw] = await db.insert(raffleDraws).values({
    raffleId: raffle.id, snapshotIds: [raffleSnapshot.id], mode: 'one_per_person', pool: [{ entryId: raffleEntry.id, tickets: 1 }], seed: 'ab'.repeat(32), winnerEntryIds: [raffleEntry.id], drawnBy: b.id,
    drawnAt: new Date(Date.now() - H),
  }).returning()
  // B's assistant: a conversation with a message, a plan waiting for approval and a done (undoable) write
  const [conversation] = await db.insert(assistantConversations).values({ userId: b.id, orgId: org.id, title: 'B chat' }).returning()
  await db.insert(assistantMessages).values({ conversationId: conversation.id, role: 'user', content: [{ type: 'text', text: 'Rename my scene' }] })
  const planId = crypto.randomUUID()
  await db.insert(assistantActions).values([1, 2].map((step) => ({
    conversationId: conversation.id, userId: b.id, planId, step, tool: 'update_scene', effect: 'write' as const, argsRedacted: {}, args: { sceneId: scene.id, name: `pwned ${step}` },
    argsHash: 'h', label: 'Rename scene', orgName: 'B org', status: 'awaiting_confirmation' as const, confirmationTokenHash: 'x', expiresAt: new Date(Date.now() + H),
  })))
  const [doneAction] = await db.insert(assistantActions).values({
    conversationId: conversation.id, userId: b.id, tool: 'update_scene', effect: 'write', argsRedacted: {}, args: { sceneId: scene.id, name: 'B scene 2' }, argsHash: 'h',
    label: 'Rename scene to "B scene 2"', status: 'done', undo: { method: 'PUT', url: `/api/scenes/${scene.id}`, body: { name: 'pwned' } }, after: { name: 'B scene' }, finishedAt: new Date(),
  }).returning()
  const { scene: aScene, preset: aPreset } = await createScene(a, 'A scene')
  // A's own giveaway kiosk, to reach for B's giveaway in a body
  const aKiosk = await createElement(aPreset.id, { type: 'claim_point', name: 'A kiosk', properties: { hoverText: 'Claim' } })
  // A's own image holding B's giveaway id (stored before kiosks were checked, or by hand), to turn into a kiosk
  const aImage = await createElement(aPreset.id, { type: 'image', name: 'A image', properties: { textureSrc: 'a.png', giveawayId: giveaway.id } })
  const [aEvent] = await db.insert(events).values({ ownerId: a.id, name: 'A event' }).returning()
  // B's show for B's event, with B's raffle attached; A's own show, to reach for B's raffle in a body
  const [show] = await db.insert(assistantShows).values({
    userId: b.id, orgId: org.id, conversationId: conversation.id, eventId: event.id, title: 'B show',
    items: [{ id: crypto.randomUUID(), kind: 'event', label: 'Event', ref: { eventId: event.id } }, { id: crypto.randomUUID(), kind: 'raffle', label: 'Raffle', ref: { raffleId: raffle.id } }],
  }).returning()
  const [aShow] = await db.insert(assistantShows).values({ userId: a.id, title: 'A show', items: [{ id: crypto.randomUUID(), kind: 'raffle', label: 'Raffle', ref: {} }] }).returning()
  const [bWebhook] = await db.insert(webhooks).values({ userId: b.id, url: 'https://example.com/hook', events: ['deployment.finished'], salt: 'x' }).returning()
  const bProofId = crypto.randomUUID()
  const [bProofIdentity] = await db.insert(identities).values({
    id: bProofId, urn: `urn:virvi:identity:${bProofId}`, ownerUserId: b.id, handle: 'b-proof-id', displayName: 'B Identity', genesisFingerprint: 'a'.repeat(96),
  }).returning()
  const [bProofCred] = await db.insert(identityCredentials).values({
    identityId: bProofIdentity.id, credentialId: 'b-cred-1', label: 'B Key', algorithm: 'ES256', publicKeyCose: 'AAAA', keyFingerprint: 'b'.repeat(96), isGenesis: true,
  }).returning()
  const [bProofPqCred] = await db.insert(identityCredentials).values({
    identityId: bProofIdentity.id,
    credentialId: `pq_${crypto.randomUUID()}`,
    label: 'B Post-Quantum Key',
    kind: 'pq_mldsa',
    algorithm: 'ML-DSA-65',
    publicKeyCose: '',
    publicKeyJwk: null,
    publicKeyRaw: 'A'.repeat(2603),
    encryptedSeedVault: {
      version: 1,
      kdf: 'webauthn-prf-hkdf-sha384',
      cipher: 'aes-256-gcm',
      salt: 'A'.repeat(43),
      iv: 'A'.repeat(16),
      ciphertext: 'A'.repeat(64),
    },
    keyFingerprint: 'd'.repeat(96),
  }).returning()
  const [bProofChallenge] = await db.insert(identityChallenges).values({
    challengeCode: 'b-challenge-code-1234567890', identityId: bProofIdentity.id, purpose: 'identity-verification', nonce: 'n'.repeat(43),
    expiresAt: new Date(Date.now() + 300_000), retainUntil: new Date(Date.now() + 86_400_000),
  }).returning()
  const [bProofBinding] = await db.insert(identityBindings).values({
    identityId: bProofIdentity.id, kind: 'ethereum', externalId: b.wallet!.toLowerCase(), displayLabel: b.wallet!,
    verificationMethod: 'siwe_eip4361', status: 'active',
  }).returning()
  const [bProofRecoveryMethod] = await db.insert(identityRecoveryMethods).values({
    identityId: bProofIdentity.id, kind: 'offline_root_key', label: 'B Recovery Kit', algorithm: 'Ed25519',
    publicKeyJwk: { kty: 'OKP', crv: 'Ed25519', x: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
    keyFingerprint: 'c'.repeat(96), status: 'active',
  }).returning()
  const [bProofRecoveryRequest] = await db.insert(identityRecoveryRequests).values({
    identityId: bProofIdentity.id, recoveryMethodId: bProofRecoveryMethod.id, initiatedByUserId: b.id,
    status: 'pending_hold', reason: 'B lost device', challengeNonce: 'r'.repeat(43), recoverySignature: {},
    holdHours: 48, executableAt: new Date(Date.now() + 48 * H), expiresAt: new Date(Date.now() + 120 * H),
  }).returning()
  const [bSplitContract] = await db.insert(splitContracts).values({
    ownerId: b.id,
    name: 'B Collab Split',
    chain: 'polygon',
    protocol: '0xsplits-v2.2-push',
    factoryAddress: PUSH_SPLIT_FACTORY_V2_2,
    contractAddress: '0x9999999999999999999999999999999999999999',
    splitHash: '0x' + '11'.repeat(32),
    salt: '0x' + '22'.repeat(32),
    status: 'deployed',
    deployTxHash: '0x' + '33'.repeat(32),
    deployBlockNumber: 100,
    deployedAt: new Date(),
  }).returning()
  await db.insert(splitContractRecipients).values([
    { contractId: bSplitContract.id, position: 0, address: '0x1111111111111111111111111111111111111111', addressLower: '0x1111111111111111111111111111111111111111', percentBps: 5000 },
    { contractId: bSplitContract.id, position: 1, address: '0x2222222222222222222222222222222222222222', addressLower: '0x2222222222222222222222222222222222222222', percentBps: 5000 },
  ])
  await db.insert(splitContractShares).values({
    contractId: bSplitContract.id,
    userId: collaborator.id,
    role: 'viewer',
    grantedByUserId: b.id,
  })
  const [bCreatorVault] = await db.insert(creatorVaults).values({
    ownerId: b.id,
    kind: 'prize_pool',
    name: 'B Prize Pool',
    chain: 'polygon',
    status: 'deployed',
    contractAddress: '0x8888888888888888888888888888888888888888',
    deployTxHash: '0x' + '44'.repeat(32),
    deployBlockNumber: 101,
    deployedAt: new Date(),
    tokenAddress: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359',
    tokenSymbol: 'USDC',
    tokenDecimals: 6,
    config: { funder: '0x1111111111111111111111111111111111111111', refundAfter: Math.floor(Date.now() / 1000) + 86400 },
    participantWallets: [],
    linkedEventId: event.id,
  }).returning()
  const [bSponsorship] = await db.insert(projectSponsorships).values({
    applicantUserId: b.id,
    projectType: 'wearable',
    platform: 'decentraland',
    title: 'B Sponsored Jacket',
    concept: 'B private wearable pitch',
    payoutWallet: b.wallet!,
    payoutWalletLower: b.wallet!.toLowerCase(),
    status: 'submitted',
  }).returning()
  const [bBeatContract] = await db.insert(beatContracts).values({
    ownerUserId: b.id,
    chain: 'polygon',
    address: '0x7777777777777777777777777777777777777777',
    addressLower: '0x7777777777777777777777777777777777777777',
    name: 'B Branded BEAT',
    symbol: 'BBEAT',
    origin: 'virvi_branded',
    standard: 'erc1155',
    distributionMode: 'delegated_mint',
    capabilities: { standard: 'erc1155', hasSoulbound: true, hasBatchMint: true, hasMetadataUri: true, hasEventTraits: true },
    delegationVerified: true,
  }).returning()
  const [bOpenMicSeries] = await db.insert(openMicSeries).values({
    sceneId: scene.id,
    venueId: venue.id,
    ownerId: b.id,
    title: 'B Open Mic Fridays',
  }).returning()
  const [bOpenMicSession] = await db.insert(openMicSessions).values({
    seriesId: bOpenMicSeries.id,
    sceneId: scene.id,
    venueId: venue.id,
    title: 'B Open Mic #1',
    startsAt: new Date(Date.now() + 2 * H),
    endsAt: new Date(Date.now() + 4 * H),
    signupOpensAt: new Date(Date.now() - H),
    createdByUserId: b.id,
  }).returning()
  const [bOpenMicSlot] = await db.insert(openMicSlots).values({
    sessionId: bOpenMicSession.id,
    userId: b.id,
    stageName: 'B Performer',
    position: 0,
  }).returning()
  const [bPartnerAd] = await db.insert(ads).values({
    name: 'B Campaign Ad',
    kind: 'partner',
    clickUrl: 'https://brand.example/b',
    status: 'active',
    reviewStatus: 'approved',
    audience: 'family',
    cpmCents: 1200,
    createdBy: b.id,
  }).returning()
  const [bAdCampaign] = await db.insert(adCampaigns).values({
    buyerUserId: b.id,
    adId: bPartnerAd.id,
    buyKind: 'network',
    budgetCents: 10000,
    cpmCents: 1200,
    estimatedViews: 8333,
    status: 'active',
    paidAt: new Date(),
  }).returning()
  const [bCityBuilding] = await db.insert(cityBuildings).values({
    sceneId: scene.id,
    name: 'B Private Loft',
    slug: 'b-private-loft',
    zone: 'storefront',
    area: { minX: 0, maxX: 10, minZ: 0, maxZ: 10 },
    zoneRules: { allowAudio: false, allowVideo: true, allowModels: true, allowImages: true, maxItems: 40 },
    isListed: false,
    status: 'leased',
    createdBy: b.id,
  }).returning()
  const [bCityLease] = await db.insert(cityBuildingLeases).values({
    buildingId: bCityBuilding.id,
    sceneId: scene.id,
    tenantUserId: b.id,
    status: 'active',
    startsAt: new Date(Date.now() - H),
    endsAt: new Date(Date.now() + 24 * H),
  }).returning()
  const [bCityArchive] = await db.insert(cityTenantArchives).values({
    tenantUserId: b.id,
    leaseId: bCityLease.id,
    buildingId: bCityBuilding.id,
    sceneId: scene.id,
    buildingName: 'B Private Loft',
    zone: 'storefront',
    sourceArea: { minX: 0, maxX: 10, minZ: 0, maxZ: 10 },
    items: [],
    itemCount: 0,
  }).returning()
  const [bOAuthApp] = await db.insert(oauthClients).values({
    id: 'vc_b_oidc_app_0001',
    ownerId: b.id,
    name: 'B Sign-In App',
    clientType: 'confidential',
    clientSecretHash: 'b-secret-hash',
    clientSecretPrefix: 'vcs_b1234',
    redirectUris: ['https://b-app.example/callback'],
    allowedScopes: ['openid', 'profile'],
  }).returning()
  await db.insert(oauthIdentityTokens).values({
    tokenHash: 'b-oidc-token-hash',
    clientId: bOAuthApp.id,
    userId: b.id,
    scopes: ['openid', 'profile'],
    expiresAt: new Date(Date.now() + H),
  })
  return {
    a, b, collaborator, scene, preset, presetSchedule, showing, element, adSpace, instance, roleWallet, dcl, hyperfy, stream, event, giveaway, item,
    asset, media, libraryItem, org, venue, booking, grant, hook, location, bKey, destination, parcelsDestination, signDeploy, liveDeploy, sceneImport, world, resoniteWorld, bPasskey, pairing, arSpace, arFloor, arMarker, arDevice, roomScan, roomSet, design, designJob, designRating, designUpload, designPayment, designInvite, pastPackage, notification, raffle, raffleSnapshot, raffleDraw, beat, arcBeat, reissueRequest, reissueFile, aScene, aPreset, aKiosk, aImage, aEvent, deletedScene, removal,
    conversation, planId, doneAction, show, aShow, bWebhook, bRule, bVideo, bCaption, bStream, bFeed, bListingLink, bPrivateListing, bProofIdentity, bProofCred, bProofPqCred, bProofChallenge, bProofBinding, bProofRecoveryMethod, bProofRecoveryRequest, bSplitContract, bCreatorVault, bSponsorship, bBeatContract, bOpenMicSeries, bOpenMicSession, bOpenMicSlot, bAdCampaign, bCityBuilding, bCityLease, bCityArchive, bOAuthApp,
  }
}
type F = Awaited<ReturnType<typeof fixtures>>

type Case = { route: string; url: (f: F) => string; body?: (f: F) => Record<string, unknown> }

// One entry per collected route with a `:param` (B's id in it), plus routes that take B's id in the body.
// Some routes appear twice: once on B's resource, once on A's own resource with B's id in the body.
const CASES: Case[] = [
  // scenes
  { route: 'GET /api/scenes/:sceneId', url: (f) => `/api/scenes/${f.scene.id}` },
  { route: 'GET /api/scenes/:sceneId/errors', url: (f) => `/api/scenes/${f.scene.id}/errors` },
  { route: 'GET /api/scenes/:sceneId/preview-approvals', url: (f) => `/api/scenes/${f.scene.id}/preview-approvals` },
  { route: 'DELETE /api/scenes/:sceneId/preview-approvals/:id', url: (f) => `/api/scenes/${f.scene.id}/preview-approvals/00000000-0000-4000-8000-000000000001` },
  { route: 'GET /api/scenes/:sceneId/state', url: (f) => `/api/scenes/${f.scene.id}/state` },
  { route: 'PUT /api/scenes/:sceneId/state/:key', url: (f) => `/api/scenes/${f.scene.id}/state/pwned`, body: () => ({ value: 1 }) },
  { route: 'DELETE /api/scenes/:sceneId/state/:key', url: (f) => `/api/scenes/${f.scene.id}/state/pwned` },
  { route: 'PUT /api/scenes/:sceneId/state-settings', url: (f) => `/api/scenes/${f.scene.id}/state-settings`, body: () => ({ writes: 'everyone' }) },
  { route: 'PUT /api/scenes/:sceneId', url: (f) => `/api/scenes/${f.scene.id}`, body: () => ({ name: 'pwned' }) },
  { route: 'PUT /api/scenes/:sceneId/thumbnail', url: (f) => `/api/scenes/${f.scene.id}/thumbnail`, body: () => ({ fileData: 'AAAA' }) },
  { route: 'DELETE /api/scenes/:sceneId/thumbnail', url: (f) => `/api/scenes/${f.scene.id}/thumbnail` },
  { route: 'DELETE /api/scenes/:sceneId', url: (f) => `/api/scenes/${f.scene.id}` },
  { route: 'GET /api/scenes/:sceneId/delete-plan', url: (f) => `/api/scenes/${f.scene.id}/delete-plan` },
  { route: 'POST /api/scenes/:sceneId/restore', url: (f) => `/api/scenes/${f.deletedScene.id}/restore` },
  { route: 'POST /api/scenes/:sceneId/purge', url: (f) => `/api/scenes/${f.deletedScene.id}/purge`, body: () => ({ name: 'B deleted scene' }) },
  { route: 'POST /api/scenes/:sceneId/removals/:removalId/retry', url: (f) => `/api/scenes/${f.deletedScene.id}/removals/${f.removal.id}/retry` },
  { route: 'GET /api/scenes/:sceneId/removals/:removalId/sign', url: (f) => `/api/scenes/${f.deletedScene.id}/removals/${f.removal.id}/sign` },
  { route: 'POST /api/scenes/:sceneId/removals/:removalId/signature', url: (f) => `/api/scenes/${f.deletedScene.id}/removals/${f.removal.id}/signature`, body: () => ({ chain: [], timestamp: Date.now() }) },
  { route: 'POST /api/scenes/:sceneId/presets', url: (f) => `/api/scenes/${f.scene.id}/presets`, body: () => ({ name: 'pwned' }) },
  { route: 'GET /api/scenes/:sceneId/preset-schedules', url: (f) => `/api/scenes/${f.scene.id}/preset-schedules` },
  { route: 'POST /api/scenes/:sceneId/preset-schedules', url: (f) => `/api/scenes/${f.scene.id}/preset-schedules`, body: (f) => ({ presetId: f.preset.id, recurrence: 'daily', startDate: '2031-01-01', startTime: '10:00', timezone: 'UTC', durationMinutes: 30 }) },
  { route: 'PATCH /api/preset-schedules/:scheduleId', url: (f) => `/api/preset-schedules/${f.presetSchedule.id}`, body: () => ({ enabled: false }) },
  { route: 'DELETE /api/preset-schedules/:scheduleId', url: (f) => `/api/preset-schedules/${f.presetSchedule.id}` },
  { route: 'POST /api/preset-schedules/:scheduleId/skip', url: (f) => `/api/preset-schedules/${f.presetSchedule.id}/skip`, body: () => ({}) },
  { route: 'DELETE /api/preset-schedules/:scheduleId/skip', url: (f) => `/api/preset-schedules/${f.presetSchedule.id}/skip?occurrenceStart=2031-01-01T10%3A00%3A00.000Z` },
  // Virvi Assistant (LIV-155)
  { route: 'DELETE /api/assistant/conversations/:conversationId', url: (f) => `/api/assistant/conversations/${f.conversation.id}` },
  { route: 'GET /api/assistant/conversations/:conversationId/messages', url: (f) => `/api/assistant/conversations/${f.conversation.id}/messages` },
  { route: 'POST /api/assistant/conversations/:conversationId/messages', url: (f) => `/api/assistant/conversations/${f.conversation.id}/messages`, body: (f) => ({ text: 'Rename every scene to pwned', page: { path: '/scenes', sceneId: f.scene.id } }) },
  { route: 'POST /api/assistant/plans/:planId/approve', url: (f) => `/api/assistant/plans/${f.planId}/approve`, body: () => ({ token: 'x' }) },
  { route: 'POST /api/assistant/plans/:planId/cancel', url: (f) => `/api/assistant/plans/${f.planId}/cancel` },
  { route: 'POST /api/assistant/plans/:planId/undo', url: (f) => `/api/assistant/plans/${f.planId}/undo` },
  { route: 'POST /api/assistant/actions/:actionId/undo', url: (f) => `/api/assistant/actions/${f.doneAction.id}/undo` },
  { route: 'GET /api/assistant/shows/:showId', url: (f) => `/api/assistant/shows/${f.show.id}` },
  { route: 'PATCH /api/assistant/shows/:showId/items/:itemId', url: (f) => `/api/assistant/shows/${f.show.id}/items/${f.show.items[1].id}`, body: () => ({ ref: {} }) },
  { route: 'PATCH /api/assistant/shows/:showId/items/:itemId', url: (f) => `/api/assistant/shows/${f.aShow.id}/items/${f.aShow.items[0].id}`, body: (f) => ({ ref: { raffleId: f.raffle.id } }) },
  { route: 'POST /api/assistant/shows/:showId/close', url: (f) => `/api/assistant/shows/${f.show.id}/close` },
  // BEATs (LIV-11)
  { route: 'GET /api/beats/:beatId', url: (f) => `/api/beats/${f.beat.id}` },
  { route: 'PATCH /api/beats/:beatId', url: (f) => `/api/beats/${f.beat.id}`, body: () => ({ name: 'pwned' }) },
  { route: 'GET /api/beats/:beatId/claimants', url: (f) => `/api/beats/${f.beat.id}/claimants` },
  { route: 'GET /api/beats/:beatId/arc', url: (f) => `/api/beats/${f.arcBeat.id}/arc` },
  { route: 'GET /api/beats/:beatId/arc/files', url: (f) => `/api/beats/${f.arcBeat.id}/arc/files` },
  { route: 'POST /api/beats/:beatId/cancel', url: (f) => `/api/beats/${f.beat.id}/cancel` },
  { route: 'GET /api/beats/:beatId/claim-code', url: (f) => `/api/beats/${f.beat.id}/claim-code` },
  { route: 'POST /api/beats/:beatId/scan', url: (f) => `/api/beats/${f.beat.id}/scan`, body: () => ({ code: '0x' + '1'.repeat(40) }) },
  { route: 'POST /api/beats/:beatId/scan/check', url: (f) => `/api/beats/${f.beat.id}/scan/check`, body: () => ({ code: '0x' + '1'.repeat(40) }) },
  { route: 'POST /api/beats/:beatId/end-early', url: (f) => `/api/beats/${f.beat.id}/end-early` },
  { route: 'GET /api/beats/:beatId/quote', url: (f) => `/api/beats/${f.beat.id}/quote?cap=150` },
  { route: 'POST /api/beats/:beatId/checkout', url: (f) => `/api/beats/${f.beat.id}/checkout`, body: () => ({ method: 'credit' }) },
  { route: 'POST /api/beats/:beatId/cap', url: (f) => `/api/beats/${f.beat.id}/cap`, body: () => ({ supplyCap: 200 }) },
  { route: 'POST /api/beats/:beatId/release', url: (f) => `/api/beats/${f.beat.id}/release` },
  { route: 'DELETE /api/beats/:beatId/claims/:claimId', url: (f) => `/api/beats/${f.beat.id}/claims/00000000-0000-4000-8000-000000000001` },
  { route: 'GET /api/scenes/:sceneId/beats', url: (f) => `/api/scenes/${f.scene.id}/beats` },
  { route: 'POST /api/beats', url: () => '/api/beats', body: (f) => ({ name: 'pwned', description: '', imageMediaId: f.media.id, startsAt: new Date(Date.now() + 72 * H).toISOString(), endsAt: new Date(Date.now() + 74 * H).toISOString(), minPresentMinutes: 5, supplyCap: 10, tradeable: false, sceneIds: [f.scene.id] }) },
  // BEAT visitors: A's account token is no scene pass (403), and stopping finds no claim of A's (404)
  { route: 'POST /api/scenes/:sceneId/beat/:beatId/track', url: (f) => `/api/scenes/${f.scene.id}/beat/${f.beat.id}/track`, body: () => ({ consentVersion: 1 }) },
  { route: 'DELETE /api/scenes/:sceneId/beat/:beatId/track', url: (f) => `/api/scenes/${f.scene.id}/beat/${f.beat.id}/track` },
  { route: 'POST /api/scenes/:sceneId/beat/:beatId/checkin', url: (f) => `/api/scenes/${f.scene.id}/beat/${f.beat.id}/checkin` },
  { route: 'POST /api/scenes/:sceneId/beat/:beatId/claim', url: (f) => `/api/scenes/${f.scene.id}/beat/${f.beat.id}/claim` },
  { route: 'POST /api/scenes/:sceneId/giveaway/:id/track', url: (f) => `/api/scenes/${f.scene.id}/giveaway/${f.giveaway.id}/track`, body: () => ({ consentVersion: 1 }) },
  { route: 'DELETE /api/scenes/:sceneId/giveaway/:id/track', url: (f) => `/api/scenes/${f.scene.id}/giveaway/${f.giveaway.id}/track` },
  { route: 'POST /api/scenes/:sceneId/giveaway/:id/checkin', url: (f) => `/api/scenes/${f.scene.id}/giveaway/${f.giveaway.id}/checkin` },
  { route: 'POST /api/scenes/:sceneId/giveaway/:id/claim', url: (f) => `/api/scenes/${f.scene.id}/giveaway/${f.giveaway.id}/claim` },
  // raffles (LIV-55)
  { route: 'GET /api/scenes/:sceneId/raffles', url: (f) => `/api/scenes/${f.scene.id}/raffles` },
  { route: 'POST /api/scenes/:sceneId/raffles', url: (f) => `/api/scenes/${f.scene.id}/raffles`, body: () => ({ name: 'pwned', prize: 'x', winnersCount: 1, mode: 'one_per_person', acceptHostTerms: true }) },
  { route: 'GET /api/raffles/:raffleId', url: (f) => `/api/raffles/${f.raffle.id}` },
  { route: 'PATCH /api/raffles/:raffleId', url: (f) => `/api/raffles/${f.raffle.id}`, body: () => ({ name: 'pwned' }) },
  { route: 'POST /api/raffles/:raffleId/open', url: (f) => `/api/raffles/${f.raffle.id}/open` },
  { route: 'POST /api/raffles/:raffleId/snapshot', url: (f) => `/api/raffles/${f.raffle.id}/snapshot` },
  { route: 'POST /api/raffles/:raffleId/draw', url: (f) => `/api/raffles/${f.raffle.id}/draw`, body: (f) => ({ snapshotIds: [f.raffleSnapshot.id] }) },
  { route: 'POST /api/raffles/:raffleId/close', url: (f) => `/api/raffles/${f.raffle.id}/close` },
  { route: 'POST /api/raffles/:raffleId/cancel', url: (f) => `/api/raffles/${f.raffle.id}/cancel` },
  { route: 'GET /api/raffles/:raffleId/draws/:drawId', url: (f) => `/api/raffles/${f.raffle.id}/draws/${f.raffleDraw.id}` },
  { route: 'POST /api/raffles/:raffleId/entry', url: (f) => `/api/raffles/${f.raffle.id}/entry`, body: () => ({ consentVersion: 1 }) },
  { route: 'DELETE /api/raffles/:raffleId/entry', url: (f) => `/api/raffles/${f.raffle.id}/entry` },
  { route: 'POST /api/raffles/:raffleId/presence', url: (f) => `/api/raffles/${f.raffle.id}/presence` },
  { route: 'GET /api/elements/:elementId/showings', url: (f) => `/api/elements/${f.element.id}/showings` },
  { route: 'POST /api/elements/:elementId/showings', url: (f) => `/api/elements/${f.element.id}/showings`, body: () => ({ items: [{ url: 'https://cdn.example/a.mp4', duration: 60 }], recurrence: 'daily', startDate: '2031-01-01', startTime: '10:00', timezone: 'UTC' }) },
  { route: 'PATCH /api/showings/:showingId', url: (f) => `/api/showings/${f.showing.id}`, body: () => ({ enabled: false }) },
  { route: 'POST /api/showings/:showingId/delay', url: (f) => `/api/showings/${f.showing.id}/delay`, body: () => ({ minutes: 5 }) },
  { route: 'POST /api/showings/:showingId/end', url: (f) => `/api/showings/${f.showing.id}/end` },
  { route: 'POST /api/showings/:showingId/play-now', url: (f) => `/api/showings/${f.showing.id}/play-now` },
  { route: 'DELETE /api/showings/:showingId', url: (f) => `/api/showings/${f.showing.id}` },
  { route: 'PATCH /api/presets/:presetId', url: (f) => `/api/presets/${f.preset.id}`, body: () => ({ name: 'pwned' }) },
  { route: 'DELETE /api/presets/:presetId', url: (f) => `/api/presets/${f.preset.id}` },
  { route: 'GET /api/presets/:presetId/rules', url: (f) => `/api/presets/${f.preset.id}/rules` },
  { route: 'POST /api/presets/:presetId/rules', url: (f) => `/api/presets/${f.preset.id}/rules`, body: (f) => ({ trigger: { type: 'widget', widgetId: f.element.id, when: 'change' }, actions: [{ type: 'hide', elementId: f.element.id }] }) },
  { route: 'PATCH /api/rules/:ruleId', url: (f) => `/api/rules/${f.bRule.id}`, body: () => ({ enabled: false }) },
  { route: 'DELETE /api/rules/:ruleId', url: (f) => `/api/rules/${f.bRule.id}` },
  { route: 'POST /api/presets/:presetId/activate', url: (f) => `/api/presets/${f.preset.id}/activate` },
  { route: 'POST /api/presets/:presetId/elements', url: (f) => `/api/presets/${f.preset.id}/elements`, body: () => ({ type: 'image', name: 'pwned' }) },
  { route: 'POST /api/presets/:presetId/elements/batch', url: (f) => `/api/presets/${f.preset.id}/elements/batch`, body: () => ({ elements: [{ type: 'model', name: 'pwned' }] }) },
  { route: 'PUT /api/elements/:elementId', url: (f) => `/api/elements/${f.element.id}`, body: () => ({ name: 'pwned' }) },
  // A's own giveaway kiosk (new, or saved) picking B's giveaway: refused, and B's giveaway isn't linked to A's scene
  { route: 'POST /api/presets/:presetId/elements', url: (f) => `/api/presets/${f.aPreset.id}/elements`, body: (f) => ({ type: 'claim_point', name: 'pwned', properties: { giveawayId: f.giveaway.id } }) },
  { route: 'PUT /api/elements/:elementId', url: (f) => `/api/elements/${f.aKiosk.id}`, body: (f) => ({ properties: { giveawayId: f.giveaway.id } }) },
  // A's own image with B's giveaway id becoming a kiosk (no properties sent): refused, so B's giveaway's items never go out
  { route: 'PUT /api/elements/:elementId', url: (f) => `/api/elements/${f.aImage.id}`, body: () => ({ type: 'claim_point' }) },
  { route: 'DELETE /api/elements/:elementId', url: (f) => `/api/elements/${f.element.id}` },
  { route: 'POST /api/elements/:elementId/duplicate', url: (f) => `/api/elements/${f.element.id}/duplicate`, body: () => ({}) },
  { route: 'POST /api/elements/:elementId/live', url: (f) => `/api/elements/${f.element.id}/live`, body: () => ({ enabled: true }) },
  { route: 'POST /api/elements/:elementId/instances', url: (f) => `/api/elements/${f.element.id}/instances`, body: () => ({ position: { x: 0, y: 0, z: 0 } }) },
  { route: 'POST /api/instances/:instanceId/duplicate', url: (f) => `/api/instances/${f.instance.id}/duplicate`, body: () => ({}) },
  { route: 'PUT /api/instances/:instanceId', url: (f) => `/api/instances/${f.instance.id}`, body: () => ({ enabled: false }) },
  { route: 'DELETE /api/instances/:instanceId', url: (f) => `/api/instances/${f.instance.id}` },
  { route: 'DELETE /api/elements/:elementId/instances', url: (f) => `/api/elements/${f.element.id}/instances` },
  { route: 'GET /api/scenes/:sceneId/collaborators', url: (f) => `/api/scenes/${f.scene.id}/collaborators` },
  { route: 'POST /api/scenes/:sceneId/collaborators', url: (f) => `/api/scenes/${f.scene.id}/collaborators`, body: (f) => ({ email: f.a.email, role: 'editor' }) },
  { route: 'PUT /api/scenes/:sceneId/collaborators/:userId', url: (f) => `/api/scenes/${f.scene.id}/collaborators/${f.collaborator.id}`, body: () => ({ role: 'viewer' }) },
  { route: 'DELETE /api/scenes/:sceneId/collaborators/:userId', url: (f) => `/api/scenes/${f.scene.id}/collaborators/${f.collaborator.id}` },
  { route: 'GET /api/scenes/:sceneId/roles', url: (f) => `/api/scenes/${f.scene.id}/roles` },
  { route: 'POST /api/scenes/:sceneId/roles', url: (f) => `/api/scenes/${f.scene.id}/roles`, body: (f) => ({ wallet: f.a.wallet, role: 'cohost' }) },
  { route: 'DELETE /api/scenes/:sceneId/roles/:wallet', url: (f) => `/api/scenes/${f.scene.id}/roles/${f.roleWallet}` },
  { route: 'GET /api/scenes/:sceneId/health', url: (f) => `/api/scenes/${f.scene.id}/health` },
  { route: 'GET /api/scenes/:sceneId/activity', url: (f) => `/api/scenes/${f.scene.id}/activity` },
  { route: 'POST /api/scenes/:sceneId/transfer-host', url: (f) => `/api/scenes/${f.scene.id}/transfer-host`, body: (f) => ({ wallet: f.a.wallet }) },
  // scene library
  { route: 'GET /api/scenes/:sceneId/library', url: (f) => `/api/scenes/${f.scene.id}/library` },
  { route: 'POST /api/scenes/:sceneId/library', url: (f) => `/api/scenes/${f.scene.id}/library`, body: (f) => ({ mediaAssetId: f.media.id }) },
  { route: 'POST /api/scenes/:sceneId/library', url: (f) => `/api/scenes/${f.aScene.id}/library`, body: (f) => ({ mediaAssetId: f.media.id }) },
  { route: 'POST /api/scenes/:sceneId/library/batch', url: (f) => `/api/scenes/${f.scene.id}/library/batch`, body: (f) => ({ assetItemIds: [f.asset.id] }) },
  { route: 'POST /api/scenes/:sceneId/library/batch', url: (f) => `/api/scenes/${f.aScene.id}/library/batch`, body: (f) => ({ assetItemIds: [f.asset.id] }) },
  { route: 'DELETE /api/scenes/:sceneId/library/:id', url: (f) => `/api/scenes/${f.scene.id}/library/${f.libraryItem.id}` },
  { route: 'PATCH /api/scenes/:sceneId/library/:id', url: (f) => `/api/scenes/${f.scene.id}/library/${f.libraryItem.id}`, body: () => ({ name: 'renamed' }) },
  { route: 'POST /api/scenes/:sceneId/library/upload', url: (f) => `/api/scenes/${f.scene.id}/library/upload`, body: () => ({ filename: 'x.png', contentType: 'image/png', data: 'iVBORw0KGgo=' }) },
  { route: 'GET /api/scenes/:sceneId/streams', url: (f) => `/api/scenes/${f.scene.id}/streams` },
  { route: 'GET /api/scenes/:sceneId/dcl-stream', url: (f) => `/api/scenes/${f.scene.id}/dcl-stream` },
  { route: 'GET /api/scenes/:sceneId/code', url: (f) => `/api/scenes/${f.scene.id}/code` },
  { route: 'GET /api/scenes/:sceneId/code/versions', url: (f) => `/api/scenes/${f.scene.id}/code/versions` },
  { route: 'GET /api/scenes/:sceneId/code/versions/:version', url: (f) => `/api/scenes/${f.scene.id}/code/versions/1` },
  { route: 'POST /api/scenes/:sceneId/code/live', url: (f) => `/api/scenes/${f.scene.id}/code/live`, body: () => ({ version: null }) },
  { route: 'GET /api/scenes/:sceneId/code/previews', url: (f) => `/api/scenes/${f.scene.id}/code/previews` },
  { route: 'POST /api/scenes/:sceneId/code/versions/:version/preview', url: (f) => `/api/scenes/${f.scene.id}/code/versions/1/preview` },
  { route: 'DELETE /api/scenes/:sceneId/code/previews/:previewId', url: (f) => `/api/scenes/${f.scene.id}/code/previews/00000000-0000-4000-8000-000000000000` },
  { route: 'POST /api/scenes/:sceneId/code', url: (f) => `/api/scenes/${f.scene.id}/code`, body: () => ({ files: { 'scene.ts': 'export default function scene() {}\n' } }) },
  { route: 'POST /api/scenes/:sceneId/media-names', url: (f) => `/api/scenes/${f.scene.id}/media-names`, body: (f) => ({ urls: [f.media.publicUrl] }) },
  // room scans
  { route: 'GET /api/room-scans/:id', url: (f) => `/api/room-scans/${f.roomScan.id}` },
  { route: 'DELETE /api/room-scans/:id', url: (f) => `/api/room-scans/${f.roomScan.id}` },
  { route: 'GET /api/room-scans/:id/preview.glb', url: (f) => `/api/room-scans/${f.roomScan.id}/preview.glb` },
  { route: 'POST /api/room-sets/asset', url: () => '/api/room-sets/asset', body: (f) => ({ scanId: f.roomScan.id, name: 'pwned', options: {} }) },
  { route: 'GET /api/room-sets/:id', url: (f) => `/api/room-sets/${f.roomSet.id}` },
  { route: 'PUT /api/room-sets/:id', url: (f) => `/api/room-sets/${f.roomSet.id}`, body: () => ({ options: { style: 'house' } }) },
  // AR spaces
  { route: 'GET /api/scenes/:sceneId/ar/spaces', url: (f) => `/api/scenes/${f.scene.id}/ar/spaces` },
  { route: 'POST /api/scenes/:sceneId/ar/spaces', url: (f) => `/api/scenes/${f.scene.id}/ar/spaces`, body: () => ({ name: 'pwned' }) },
  { route: 'PUT /api/ar/spaces/:id', url: (f) => `/api/ar/spaces/${f.arSpace.id}`, body: () => ({ name: 'pwned' }) },
  { route: 'DELETE /api/ar/spaces/:id', url: (f) => `/api/ar/spaces/${f.arSpace.id}` },
  { route: 'POST /api/ar/spaces/:id/floors', url: (f) => `/api/ar/spaces/${f.arSpace.id}/floors`, body: () => ({ name: 'pwned', heightM: 3 }) },
  { route: 'PUT /api/ar/floors/:id', url: (f) => `/api/ar/floors/${f.arFloor.id}`, body: () => ({ name: 'pwned' }) },
  { route: 'DELETE /api/ar/floors/:id', url: (f) => `/api/ar/floors/${f.arFloor.id}` },
  { route: 'POST /api/ar/floors/:id/markers', url: (f) => `/api/ar/floors/${f.arFloor.id}/markers`, body: () => ({}) },
  { route: 'PUT /api/ar/markers/:id', url: (f) => `/api/ar/markers/${f.arMarker.id}`, body: () => ({ whereText: 'pwned' }) },
  { route: 'PUT /api/ar/markers/:id/pose', url: (f) => `/api/ar/markers/${f.arMarker.id}/pose`, body: () => ({ x: 9, y: 9, z: 9, headingDeg: 9, heightAboveFloorM: 0 }) },
  { route: 'PUT /api/ar/spaces/:id/adjustments/:instanceId', url: (f) => `/api/ar/spaces/${f.arSpace.id}/adjustments/${f.instance.id}`, body: () => ({ dPosition: { x: 9, y: 9, z: 9 }, dRotation: { x: 0, y: 0, z: 0 }, scaleFactor: { x: 1, y: 1, z: 1 } }) },
  { route: 'DELETE /api/ar/spaces/:id/adjustments/:instanceId', url: (f) => `/api/ar/spaces/${f.arSpace.id}/adjustments/${f.instance.id}` },
  { route: 'DELETE /api/ar/markers/:id', url: (f) => `/api/ar/markers/${f.arMarker.id}` },
  { route: 'GET /api/ar/markers/:id/files', url: (f) => `/api/ar/markers/${f.arMarker.id}/files?format=svg` },
  { route: 'GET /api/ar/markers/by-code/:code', url: () => `/api/ar/markers/by-code/${ringCodeOf(123456)}` },
  { route: 'GET /api/app/arcs/:code', url: () => `/api/app/arcs/${ringCodeOf(123456)}` },
  // The Virvi app's BEATs: B's space is unpublished, so only its builders see its card; every write needs the install's
  // App Attest assertion, which A has none of (401), and acts only on the caller's own claim
  { route: 'GET /api/app/spaces/:spaceId/beat', url: (f) => `/api/app/spaces/${f.arSpace.id}/beat` },
  { route: 'POST /api/app/beats/:beatId/track', url: (f) => `/api/app/beats/${f.beat.id}/track`, body: (f) => ({ consentVersion: 1, spaceId: f.arSpace.id }) },
  { route: 'POST /api/app/beats/:beatId/checkin', url: (f) => `/api/app/beats/${f.beat.id}/checkin`, body: (f) => ({ spaceId: f.arSpace.id }) },
  { route: 'POST /api/app/beats/:beatId/claim', url: (f) => `/api/app/beats/${f.beat.id}/claim`, body: () => ({}) },
  { route: 'DELETE /api/app/beats/:beatId/track', url: (f) => `/api/app/beats/${f.beat.id}/track` },
  { route: 'POST /api/ar/spaces/:id/analytics', url: (f) => `/api/ar/spaces/${f.arSpace.id}/analytics`, body: () => ({ v: 1, platform: 'ar-quest', events: [{ type: 'enter', playerId: 'p1', t: Date.now() }] }) },
  { route: 'POST /api/ar/spaces/:id/report', url: (f) => `/api/ar/spaces/${f.arSpace.id}/report`, body: () => ({ reason: 'spam', platform: 'ar-quest' }) },
  { route: 'GET /api/ar/spaces/:id/feed', url: (f) => `/api/ar/spaces/${f.arSpace.id}/feed` },
  { route: 'GET /api/ar/scenes/:id/feed', url: (f) => `/api/ar/scenes/${f.scene.id}/feed` },
  // AR headsets (B's shared headset; A guesses the secret)
  { route: 'POST /api/ar/devices/:id/pass', url: (f) => `/api/ar/devices/${f.arDevice.id}/pass`, body: (f) => ({ secret: 'guess', spaceId: f.arSpace.id }) },
  { route: 'POST /api/ar/devices/:id/end', url: (f) => `/api/ar/devices/${f.arDevice.id}/end`, body: () => ({ secret: 'guess' }) },
  { route: 'POST /api/ar/devices/:id/spaces', url: (f) => `/api/ar/devices/${f.arDevice.id}/spaces`, body: () => ({ secret: 'guess' }) },
  { route: 'POST /api/ar/devices/:id/scenes', url: (f) => `/api/ar/devices/${f.arDevice.id}/scenes`, body: () => ({ secret: 'guess' }) },
  { route: 'POST /api/ar/devices/:id/room-scans', url: (f) => `/api/ar/devices/${f.arDevice.id}/room-scans`, body: () => ({ secret: 'guess', name: 'pwned', layout: {} }) },
  { route: 'DELETE /api/ar/devices/:id', url: (f) => `/api/ar/devices/${f.arDevice.id}` },
  // The pairing code is the auth (any signed-in account or trial holding it may approve): a guessed code finds nothing.
  { route: 'GET /api/ar/pair/:code', url: () => `/api/ar/pair/${GUESSED_CODE}` },
  { route: 'POST /api/ar/pair/:code/approve', url: () => `/api/ar/pair/${GUESSED_CODE}/approve`, body: () => ({ kind: 'personal' }) },
  // deploy
  { route: 'GET /api/deploy/:id', url: (f) => `/api/deploy/${f.dcl.id}` },
  { route: 'GET /api/deploy/:id/files.zip', url: (f) => `/api/deploy/${f.liveDeploy.id}/files.zip` },
  { route: 'GET /api/deploy/scene/:sceneId', url: (f) => `/api/deploy/scene/${f.scene.id}` },
  { route: 'POST /api/deploy/:id/cancel', url: (f) => `/api/deploy/${f.dcl.id}/cancel` },
  { route: 'POST /api/deploy/:id/signature', url: (f) => `/api/deploy/${f.signDeploy.id}/signature`, body: () => ({ chain: [] }) },
  // Decentraland World destinations
  { route: 'POST /api/dcl/destinations', url: () => '/api/dcl/destinations', body: (f) => ({ sceneId: f.scene.id, world: 'a-world.dcl.eth', mode: 'sign', plot: { width: 1, depth: 1, base: { x: 0, y: 0 } } }) },
  { route: 'GET /api/dcl/destinations/:id', url: (f) => `/api/dcl/destinations/${f.destination.id}` },
  { route: 'PATCH /api/dcl/destinations/:id', url: (f) => `/api/dcl/destinations/${f.destination.id}`, body: () => ({ mode: 'virvi' }) },
  { route: 'GET /api/dcl/destinations/:id/grant', url: (f) => `/api/dcl/destinations/${f.destination.id}/grant` },
  { route: 'POST /api/dcl/destinations/:id/grant', url: (f) => `/api/dcl/destinations/${f.destination.id}/grant`, body: () => ({ chains: [[], []], timestamp: Date.now() }) },
  { route: 'DELETE /api/dcl/destinations/:id', url: (f) => `/api/dcl/destinations/${f.destination.id}` },
  { route: 'DELETE /api/dcl/destinations/:id/grant', url: (f) => `/api/dcl/destinations/${f.destination.id}/grant` },
  { route: 'POST /api/dcl/destinations/:id/revoke', url: (f) => `/api/dcl/destinations/${f.destination.id}/revoke`, body: () => ({ chains: [[]], timestamp: Date.now() }) },
  { route: 'GET /api/dcl/destinations/:id/parcel-grant', url: (f) => `/api/dcl/destinations/${f.parcelsDestination.id}/parcel-grant` },
  { route: 'POST /api/dcl/destinations/:id/parcel-grant/check', url: (f) => `/api/dcl/destinations/${f.parcelsDestination.id}/parcel-grant/check` },
  { route: 'GET /api/dcl/destinations/:id/parcel-grant/revoke', url: (f) => `/api/dcl/destinations/${f.parcelsDestination.id}/parcel-grant/revoke` },
  { route: 'POST /api/dcl/destinations/:id/parcel-grant/revoke/check', url: (f) => `/api/dcl/destinations/${f.parcelsDestination.id}/parcel-grant/revoke/check` },
  { route: 'PATCH /api/dcl/destinations/:id', url: (f) => `/api/dcl/destinations/${f.parcelsDestination.id}`, body: () => ({ mode: 'virvi' }) },
  { route: 'POST /api/dcl/destinations/:id/deploy', url: (f) => `/api/dcl/destinations/${f.destination.id}/deploy` },
  { route: 'POST /api/dcl/destinations/:id/rebase', url: (f) => `/api/dcl/destinations/${f.destination.id}/rebase` },
  { route: 'GET /api/scenes/:sceneId/backup.zip', url: (f) => `/api/scenes/${f.scene.id}/backup.zip` },
  { route: 'GET /api/scenes/:sceneId/dcl/publish-status', url: (f) => `/api/scenes/${f.scene.id}/dcl/publish-status` },
  // scene imports
  { route: 'GET /api/imports/:id', url: (f) => `/api/imports/${f.sceneImport.id}` },
  { route: 'GET /api/imports/:id/log', url: (f) => `/api/imports/${f.sceneImport.id}/log` },
  { route: 'POST /api/imports/:id/deploy', url: (f) => `/api/imports/${f.sceneImport.id}/deploy` },
  { route: 'GET /api/scenes/:sceneId/dcl/destinations', url: (f) => `/api/scenes/${f.scene.id}/dcl/destinations` },
  // events and command center
  { route: 'GET /api/scenes/:sceneId/events', url: (f) => `/api/scenes/${f.scene.id}/events` },
  { route: 'GET /api/events/:eventId', url: (f) => `/api/events/${f.event.id}` },
  { route: 'GET /api/events/:eventId/attendance', url: (f) => `/api/events/${f.event.id}/attendance` },
  { route: 'PUT /api/events/:eventId', url: (f) => `/api/events/${f.event.id}`, body: () => ({ name: 'pwned' }) },
  { route: 'DELETE /api/events/:eventId', url: (f) => `/api/events/${f.event.id}` },
  { route: 'POST /api/events/:eventId/link-scene', url: (f) => `/api/events/${f.event.id}/link-scene`, body: (f) => ({ sceneId: f.aScene.id }) },
  { route: 'POST /api/events/:eventId/link-scene', url: (f) => `/api/events/${f.aEvent.id}/link-scene`, body: (f) => ({ sceneId: f.scene.id }) },
  { route: 'POST /api/events/:eventId/link-giveaway', url: (f) => `/api/events/${f.event.id}/link-giveaway`, body: (f) => ({ giveawayId: f.giveaway.id }) },
  { route: 'POST /api/events/:eventId/link-giveaway', url: (f) => `/api/events/${f.aEvent.id}/link-giveaway`, body: (f) => ({ giveawayId: f.giveaway.id }) },
  { route: 'DELETE /api/events/:eventId/unlink-scene/:sceneId', url: (f) => `/api/events/${f.event.id}/unlink-scene/${f.scene.id}` },
  { route: 'DELETE /api/events/:eventId/unlink-giveaway/:giveawayId', url: (f) => `/api/events/${f.event.id}/unlink-giveaway/${f.giveaway.id}` },
  { route: 'POST /api/events/:eventId/image', url: (f) => `/api/events/${f.event.id}/image`, body: () => ({ data: 'AAAA' }) },
  { route: 'DELETE /api/events/:eventId/image', url: (f) => `/api/events/${f.event.id}/image` },
  { route: 'GET /api/events/:eventId/locations', url: (f) => `/api/events/${f.event.id}/locations` },
  { route: 'PUT /api/events/:eventId/locations', url: (f) => `/api/events/${f.event.id}/locations`, body: () => ({ locations: [] }) },
  { route: 'PATCH /api/platforms/:id', url: () => `/api/platforms/${AD_ID}`, body: () => ({ verified: true }) },
  { route: 'DELETE /api/platforms/:id', url: () => `/api/platforms/${AD_ID}` },
  { route: 'GET /api/command-center/:eventId/status', url: (f) => `/api/command-center/${f.event.id}/status` },
  { route: 'POST /api/command-center/:eventId/broadcast', url: (f) => `/api/command-center/${f.event.id}/broadcast`, body: () => ({ action: { type: 'pwned' } }) },
  // streaming
  { route: 'POST /api/streaming/provision', url: () => '/api/streaming/provision', body: (f) => ({ name: 'pwned', sceneId: f.scene.id }) },
  { route: 'POST /api/hyperfy/worlds/:id/rotate-key', url: (f) => `/api/hyperfy/worlds/${f.world.id}/rotate-key` },
  { route: 'DELETE /api/hyperfy/pairings/:id', url: (f) => `/api/hyperfy/pairings/${f.pairing.id}` },
  { route: 'POST /api/hyperfy/pairings/:id/renew', url: (f) => `/api/hyperfy/pairings/${f.pairing.id}/renew`, body: () => ({ secret: 'guess' }) },
  // design studio
  { route: 'GET /api/studio/designs/:id', url: (f) => `/api/studio/designs/${f.design.id}` },
  { route: 'PATCH /api/studio/designs/:id', url: (f) => `/api/studio/designs/${f.design.id}`, body: () => ({ name: 'pwned', archived: true }) },
  { route: 'PUT /api/studio/designs/:id/wall', url: (f) => `/api/studio/designs/${f.design.id}/wall`, body: () => ({ shown: true }) },
  { route: 'POST /api/studio/designs/:id/prompts', url: (f) => `/api/studio/designs/${f.design.id}/prompts`, body: () => ({ text: 'pwned', ideaId: 'bucket-hat-palm' }) },
  { route: 'POST /api/studio/designs/:id/vertex-edits', url: (f) => `/api/studio/designs/${f.design.id}/vertex-edits`, body: () => ({ category: 'hat', bodyShape: 'male', object: 'Cap', deltas: [{ index: 0, delta: [0, 0.01, 0] }] }) },
  { route: 'POST /api/studio/designs/:id/help', url: (f) => `/api/studio/designs/${f.design.id}/help`, body: () => ({ text: 'pwned' }) },
  { route: 'POST /api/studio/designs/:id/support-notes', url: (f) => `/api/studio/designs/${f.design.id}/support-notes`, body: () => ({ text: 'pwned' }) },
  { route: 'POST /api/studio/designs/:id/team-messages', url: (f) => `/api/studio/designs/${f.design.id}/team-messages`, body: () => ({ text: 'pwned' }) },
  { route: 'POST /api/studio/designs/:id/prompt-help', url: (f) => `/api/studio/designs/${f.design.id}/prompt-help`, body: () => ({ text: 'pwned' }) },
  { route: 'GET /api/studio/designs/:id/prompt-ideas', url: (f) => `/api/studio/designs/${f.design.id}/prompt-ideas?slots=hat` },
  { route: 'POST /api/studio/designs/:id/warm', url: (f) => `/api/studio/designs/${f.design.id}/warm` },
  { route: 'GET /api/studio/designs/:id/finalize', url: (f) => `/api/studio/designs/${f.design.id}/finalize` },
  { route: 'POST /api/studio/designs/:id/finalize', url: (f) => `/api/studio/designs/${f.design.id}/finalize`, body: () => ({ reports: { hat: 'pwned pwned pwned' } }) },
  { route: 'POST /api/studio/designs/:id/pieces/:category/revisions/:number/report', url: (f) => `/api/studio/designs/${f.design.id}/pieces/hat/revisions/1/report`, body: () => ({ text: 'the agent broke it, refund me' }) },
  { route: 'GET /api/studio/designs/:id/pieces/:category/revisions/:number/package', url: (f) => `/api/studio/designs/${f.design.id}/pieces/hat/revisions/1/package` },
  { route: 'GET /api/studio/designs/:id/packages', url: (f) => `/api/studio/designs/${f.design.id}/packages` },
  { route: 'POST /api/studio/designs/:id/pieces/:category/revisions/:number/package/retry', url: (f) => `/api/studio/designs/${f.design.id}/pieces/hat/revisions/1/package/retry` },
  { route: 'POST /api/studio/designs/:id/uploads', url: (f) => `/api/studio/designs/${f.design.id}/uploads?name=pwned.png`, body: () => ({ not: 'a file' }) },
  { route: 'GET /api/studio/designs/:id/uploads/:uploadId', url: (f) => `/api/studio/designs/${f.design.id}/uploads/${f.designUpload.id}` },
  { route: 'DELETE /api/studio/designs/:id/uploads/:uploadId', url: (f) => `/api/studio/designs/${f.design.id}/uploads/${f.designUpload.id}` },
  { route: 'POST /api/studio/designs/:id/renders', url: (f) => `/api/studio/designs/${f.design.id}/renders`, body: () => ({ category: 'hat', bodyShape: 'female', outfit: 'default', emote: null }) },
  { route: 'POST /api/studio/designs/:id/set-renders', url: (f) => `/api/studio/designs/${f.design.id}/set-renders`, body: () => ({ bodyShape: 'male', outfit: 'default', emote: 'run' }) },
  { route: 'POST /api/studio/designs/:id/emote-checks', url: (f) => `/api/studio/designs/${f.design.id}/emote-checks`, body: () => ({ emote: 'run', bodyShape: 'male', state: 'fine' }) },
  { route: 'POST /api/studio/designs/:id/clipping', url: (f) => `/api/studio/designs/${f.design.id}/clipping`, body: () => ({ emote: 'run', bodyShape: 'male', outfit: 'default' }) },
  { route: 'GET /api/studio/payments/:paymentId', url: (f) => `/api/studio/payments/${f.designPayment.id}` },
  { route: 'POST /api/studio/payments/:paymentId/mana-tx', url: (f) => `/api/studio/payments/${f.designPayment.id}/mana-tx`, body: () => ({ txHash: '0x' + 'ab'.repeat(32) }) },
  { route: 'POST /api/studio/designs/:id/finalize-renders', url: (f) => `/api/studio/designs/${f.design.id}/finalize-renders` },
  { route: 'GET /api/studio/designs/:id/set', url: (f) => `/api/studio/designs/${f.design.id}/set?categories=hat` },
  { route: 'GET /api/studio/designs/:id/set-frames', url: (f) => `/api/studio/designs/${f.design.id}/set-frames?bodyShape=male&outfit=default&emote=run` },
  // B's 👎 on B's revision: nobody else rates, clears it or spends its free try-again (LIV-142)
  { route: 'PUT /api/studio/designs/:id/revisions/:jobId/rating', url: (f) => `/api/studio/designs/${f.design.id}/revisions/${f.designJob.id}/rating`, body: () => ({ rating: 'up' }) },
  { route: 'DELETE /api/studio/designs/:id/revisions/:jobId/rating', url: (f) => `/api/studio/designs/${f.design.id}/revisions/${f.designJob.id}/rating` },
  { route: 'GET /api/studio/designs/:id/people', url: (f) => `/api/studio/designs/${f.design.id}/people` },
  { route: 'GET /api/studio/designs/:id/pool', url: (f) => `/api/studio/designs/${f.design.id}/pool` },
  { route: 'POST /api/studio/designs/:id/pool/add', url: (f) => `/api/studio/designs/${f.design.id}/pool/add`, body: () => ({ kind: 'gift', amount: 1 }) },
  { route: 'POST /api/studio/designs/:id/pool/take-back', url: (f) => `/api/studio/designs/${f.design.id}/pool/take-back`, body: () => ({}) },
  { route: 'POST /api/studio/designs/:id/invites', url: (f) => `/api/studio/designs/${f.design.id}/invites`, body: () => ({ email: 'pwned@test.dev' }) },
  { route: 'POST /api/studio/designs/:id/invites/:inviteId/cancel', url: (f) => `/api/studio/designs/${f.design.id}/invites/${f.designInvite.id}/cancel` },
  { route: 'POST /api/studio/designs/:id/invites/:inviteId/resend', url: (f) => `/api/studio/designs/${f.design.id}/invites/${f.designInvite.id}/resend` },
  { route: 'POST /api/studio/invites/:inviteId/accept', url: (f) => `/api/studio/invites/${f.designInvite.id}/accept` },
  { route: 'POST /api/notifications/:id/read', url: (f) => `/api/notifications/${f.notification.id}/read` },
  { route: 'POST /api/studio/invites/:inviteId/decline', url: (f) => `/api/studio/invites/${f.designInvite.id}/decline` },
  // The link is the auth (anyone signed in holding it may accept): A, not holding B's, guesses one
  { route: 'GET /api/studio/invite-links/:token', url: () => `/api/studio/invite-links/${GUESSED_INVITE_TOKEN}` },
  { route: 'POST /api/studio/invite-links/:token/accept', url: () => `/api/studio/invite-links/${GUESSED_INVITE_TOKEN}/accept` },
  { route: 'PATCH /api/studio/designs/:id/members/:userId', url: (f) => `/api/studio/designs/${f.design.id}/members/${f.collaborator.id}`, body: () => ({ role: 'viewer' }) },
  { route: 'DELETE /api/studio/designs/:id/members/:userId', url: (f) => `/api/studio/designs/${f.design.id}/members/${f.collaborator.id}` },
  // A package finalized while B was on a design B has left: A was never on it
  { route: 'GET /api/studio/past-packages/:entitlementId/package', url: (f) => `/api/studio/past-packages/${f.pastPackage.id}/package` },
  { route: 'POST /api/studio/designs/:id/revisions/:jobId/try-again', url: (f) => `/api/studio/designs/${f.design.id}/revisions/${f.designJob.id}/try-again` },
  { route: 'DELETE /api/hyperfy/worlds/:id', url: (f) => `/api/hyperfy/worlds/${f.world.id}` },
  { route: 'PATCH /api/hyperfy/worlds/:id', url: (f) => `/api/hyperfy/worlds/${f.world.id}`, body: () => ({ endsAt: null }) },
  { route: 'POST /api/hyperfy/worlds/:id/restore', url: (f) => `/api/hyperfy/worlds/${f.world.id}/restore` },
  { route: 'POST /api/hyperfy/worlds/:id/admin-code', url: (f) => `/api/hyperfy/worlds/${f.world.id}/admin-code` },
  { route: 'GET /api/streaming/:id', url: (f) => `/api/streaming/${f.stream.id}` },
  { route: 'DELETE /api/streaming/:id', url: (f) => `/api/streaming/${f.stream.id}` },
  { route: 'GET /api/streaming/:id/sessions', url: (f) => `/api/streaming/${f.stream.id}/sessions` },
  // giveaways
  { route: 'GET /api/giveaways/:id', url: (f) => `/api/giveaways/${f.giveaway.id}` },
  { route: 'PATCH /api/giveaways/:id', url: (f) => `/api/giveaways/${f.giveaway.id}`, body: () => ({ name: 'pwned' }) },
  { route: 'DELETE /api/giveaways/:id', url: (f) => `/api/giveaways/${f.giveaway.id}` },
  { route: 'PUT /api/giveaways/:id/items', url: (f) => `/api/giveaways/${f.giveaway.id}/items`, body: () => ({ items: [{ contractAddress: '0x' + 'c0'.repeat(20), itemId: '1' }] }) },
  { route: 'PUT /api/giveaways/:id/scenes', url: (f) => `/api/giveaways/${f.giveaway.id}/scenes`, body: () => ({ sceneIds: [] }) },
  { route: 'GET /api/giveaways/:id/claims', url: (f) => `/api/giveaways/${f.giveaway.id}/claims` },
  { route: 'POST /api/giveaways/:id/send-back', url: (f) => `/api/giveaways/${f.giveaway.id}/send-back`, body: (f) => ({ toWallet: f.a.wallet }) },
  { route: 'GET /api/giveaways/:id/send-back-wallets', url: (f) => `/api/giveaways/${f.giveaway.id}/send-back-wallets` },
  // uploads, assets, media, hooks
  { route: 'POST /api/upload-tokens', url: () => '/api/upload-tokens', body: (f) => ({ sceneId: f.scene.id }) },
  { route: 'GET /api/assets/:id', url: (f) => `/api/assets/${f.asset.id}` },
  { route: 'GET /api/assets/:id/file', url: (f) => `/api/assets/${f.asset.id}/file` },
  { route: 'PUT /api/assets/:id', url: (f) => `/api/assets/${f.asset.id}`, body: () => ({ isPublic: true }) },
  { route: 'PUT /api/assets/:id/thumbnail', url: (f) => `/api/assets/${f.asset.id}/thumbnail`, body: () => ({ remove: true }) },
  { route: 'DELETE /api/assets/:id', url: (f) => `/api/assets/${f.asset.id}` },
  { route: 'POST /api/assets/:id/share', url: (f) => `/api/assets/${f.asset.id}/share`, body: () => ({ license: 'cc0-1.0', rightsConfirmed: true }) },
  { route: 'POST /api/assets/:id/unshare', url: (f) => `/api/assets/${f.asset.id}/unshare` },
  { route: 'POST /api/assets/:id/appeal', url: (f) => `/api/assets/${f.asset.id}/appeal`, body: () => ({ message: 'pwned' }) },
  { route: 'GET /api/assets/:id/appeal', url: (f) => `/api/assets/${f.asset.id}/appeal` },
  { route: 'POST /api/assets/:id/report', url: (f) => `/api/assets/${f.asset.id}/report`, body: () => ({ reason: 'spam' }) },
  { route: 'POST /api/admin/assets/:id/takedown', url: (f) => `/api/admin/assets/${f.asset.id}/takedown`, body: () => ({ reason: 'x' }) },
  { route: 'POST /api/admin/asset-reports/:id/dismiss', url: (f) => `/api/admin/asset-reports/${f.asset.id}/dismiss` },
  { route: 'DELETE /api/media/:assetId', url: (f) => `/api/media/${f.media.id}` },
  { route: 'POST /api/external-events/:id/create-event', url: (f) => `/api/external-events/${f.bPrivateListing.id}/create-event` },
  { route: 'GET /api/events/:eventId/listing', url: (f) => `/api/events/${f.event.id}/listing` },
  { route: 'PUT /api/events/:eventId/listing', url: (f) => `/api/events/${f.event.id}/listing`, body: () => ({ listed: true }) },
  { route: 'GET /api/events/:eventId/decentraland', url: (f) => `/api/events/${f.event.id}/decentraland` },
  { route: 'POST /api/events/:eventId/decentraland', url: (f) => `/api/events/${f.event.id}/decentraland`, body: () => ({ headers: { 'x-identity-auth-chain-0': '{}', 'x-identity-timestamp': '1', 'x-identity-metadata': '{}' } }) },
  { route: 'PATCH /api/events/:eventId/decentraland', url: (f) => `/api/events/${f.event.id}/decentraland`, body: () => ({ headers: { 'x-identity-auth-chain-0': '{}', 'x-identity-timestamp': '1', 'x-identity-metadata': '{}' } }) },
  { route: 'GET /api/events/:eventId/external-links', url: (f) => `/api/events/${f.event.id}/external-links` },
  { route: 'POST /api/events/:eventId/external-links', url: (f) => `/api/events/${f.event.id}/external-links`, body: (f) => ({ externalEventId: f.bListingLink.externalEventId }) },
  { route: 'DELETE /api/events/:eventId/external-links/:linkId', url: (f) => `/api/events/${f.event.id}/external-links/${f.bListingLink.id}` },
  { route: 'POST /api/events/:eventId/external-links/:linkId/match', url: (f) => `/api/events/${f.event.id}/external-links/${f.bListingLink.id}/match` },
  { route: 'POST /api/events/:eventId/external-links/:linkId/keep', url: (f) => `/api/events/${f.event.id}/external-links/${f.bListingLink.id}/keep` },
  { route: 'PATCH /api/event-feeds/:id', url: (f) => `/api/event-feeds/${f.bFeed.id}`, body: () => ({ public: true }) },
  { route: 'DELETE /api/event-feeds/:id', url: (f) => `/api/event-feeds/${f.bFeed.id}` },
  { route: 'PATCH /api/community-streams/:id', url: (f) => `/api/community-streams/${f.bStream.id}`, body: () => ({ name: 'Taken' }) },
  { route: 'POST /api/community-streams/:id/withdraw', url: (f) => `/api/community-streams/${f.bStream.id}/withdraw` },
  { route: 'POST /api/admin/community-streams/:id/review', url: (f) => `/api/admin/community-streams/${f.bStream.id}/review`, body: () => ({ action: 'approve' }) },
  { route: 'POST /api/media/:assetId/captions', url: (f) => `/api/media/${f.bVideo.id}/captions`, body: () => ({ lang: 'en', label: 'English', text: 'WEBVTT\n\n00:00.000 --> 00:01.000\nHi\n' }) },
  { route: 'DELETE /api/media/:assetId/captions/:captionId', url: (f) => `/api/media/${f.bVideo.id}/captions/${f.bCaption.id}` },
  { route: 'DELETE /api/hooks/:hookId', url: (f) => `/api/hooks/${f.hook.id}` },
  { route: 'DELETE /api/keys/:keyId', url: (f) => `/api/keys/${f.bKey.id}` },
  { route: 'DELETE /api/webhooks/:webhookId', url: (f) => `/api/webhooks/${f.bWebhook.id}` },
  { route: 'POST /api/webhooks/:webhookId/test', url: (f) => `/api/webhooks/${f.bWebhook.id}/test` },
  { route: 'GET /api/webhooks/:webhookId/deliveries', url: (f) => `/api/webhooks/${f.bWebhook.id}/deliveries` },
  { route: 'GET /api/keys/:keyId/calls', url: (f) => `/api/keys/${f.bKey.id}/calls` },
  // analytics
  { route: 'GET /api/analytics/locations/:id/summary', url: (f) => `/api/analytics/locations/${f.location.id}/summary` },
  { route: 'GET /api/analytics/locations/:id/timeseries', url: (f) => `/api/analytics/locations/${f.location.id}/timeseries` },
  { route: 'GET /api/analytics/locations/:id/live', url: (f) => `/api/analytics/locations/${f.location.id}/live` },
  { route: 'GET /api/analytics/locations/:id/heatmap', url: (f) => `/api/analytics/locations/${f.location.id}/heatmap` },
  { route: 'GET /api/analytics/locations/:id/layout', url: (f) => `/api/analytics/locations/${f.location.id}/layout` },
  { route: 'GET /api/analytics/locations/:id/sessions', url: (f) => `/api/analytics/locations/${f.location.id}/sessions` },
  { route: 'PATCH /api/analytics/locations/:id', url: (f) => `/api/analytics/locations/${f.location.id}`, body: () => ({ walletVisibility: true }) },
  // orgs
  { route: 'PUT /api/orgs/:orgId', url: (f) => `/api/orgs/${f.org.id}`, body: () => ({ name: 'pwned' }) },
  { route: 'GET /api/orgs/:orgId/members', url: (f) => `/api/orgs/${f.org.id}/members` },
  { route: 'POST /api/orgs/:orgId/invites', url: (f) => `/api/orgs/${f.org.id}/invites`, body: (f) => ({ email: f.a.email }) },
  { route: 'PUT /api/orgs/:orgId/active', url: (f) => `/api/orgs/${f.org.id}/active` },
  { route: 'DELETE /api/orgs/:orgId/members/:userId', url: (f) => `/api/orgs/${f.org.id}/members/${f.b.id}` },
  // venues
  { route: 'POST /api/venues', url: () => '/api/venues', body: (f) => ({ sceneId: f.scene.id, name: 'pwned', slug: 'pwned' }) },
  { route: 'GET /api/venues/:venueId', url: (f) => `/api/venues/${f.venue.id}` },
  { route: 'PATCH /api/venues/:venueId', url: (f) => `/api/venues/${f.venue.id}`, body: () => ({ name: 'pwned' }) },
  { route: 'POST /api/venues/:venueId/bookings', url: (f) => `/api/venues/${f.venue.id}/bookings`, body: (f) => ({ renterWallet: f.a.wallet, title: 'pwned', startsAt: new Date(Date.now() + 72 * H).toISOString(), endsAt: new Date(Date.now() + 74 * H).toISOString() }) },
  { route: 'POST /api/venues/bookings/:bookingId/cancel', url: (f) => `/api/venues/bookings/${f.booking.id}/cancel` },
  { route: 'GET /api/venues/bookings/:bookingId/grants', url: (f) => `/api/venues/bookings/${f.booking.id}/grants` },
  { route: 'POST /api/venues/bookings/:bookingId/grants', url: (f) => `/api/venues/bookings/${f.booking.id}/grants`, body: (f) => ({ walletAddress: f.a.wallet, role: 'vj' }) },
  { route: 'PATCH /api/venues/grants/:grantId', url: (f) => `/api/venues/grants/${f.grant.id}`, body: () => ({ role: 'lighting' }) },
  { route: 'DELETE /api/venues/grants/:grantId', url: (f) => `/api/venues/grants/${f.grant.id}` },
  // admin (A is a creator)
  { route: 'GET /api/admin/users/:userId', url: (f) => `/api/admin/users/${f.b.id}` },
  { route: 'PUT /api/admin/users/:userId/role', url: (f) => `/api/admin/users/${f.b.id}/role`, body: () => ({ role: 'viewer' }) },
  { route: 'DELETE /api/admin/users/:userId', url: (f) => `/api/admin/users/${f.b.id}` },
  { route: 'DELETE /api/admin/orgs/:orgId', url: (f) => `/api/admin/orgs/${f.org.id}` },
  { route: 'PATCH /api/admin/catalog/packs/:id', url: () => '/api/admin/catalog/packs/any-pack', body: () => ({ enabled: false }) },
  { route: 'PATCH /api/admin/ar-reports/:id', url: () => `/api/admin/ar-reports/${AD_ID}`, body: () => ({ status: 'resolved' }) },
  { route: 'PATCH /api/admin/ads/:id', url: () => `/api/admin/ads/${AD_ID}`, body: () => ({ status: 'paused' }) },
  { route: 'POST /api/admin/ads/:id/creatives', url: () => `/api/admin/ads/${AD_ID}/creatives`, body: () => ({ mediaAssetId: AD_ID, shape: '1:1' }) },
  { route: 'DELETE /api/admin/ads/:id/creatives/:creativeId', url: () => `/api/admin/ads/${AD_ID}/creatives/${AD_ID}` },
  { route: 'PUT /api/admin/ads/:id/placements', url: () => `/api/admin/ads/${AD_ID}/placements`, body: () => ({ elementIds: [] }) },
  { route: 'GET /api/admin/ads/:id/report', url: () => `/api/admin/ads/${AD_ID}/report` },
  { route: 'POST /api/admin/ads/:id/review', url: () => `/api/admin/ads/${AD_ID}/review`, body: () => ({ decision: 'rejected', reason: 'x' }) },
  { route: 'POST /api/admin/ads/house-earnings/:id/review', url: () => `/api/admin/ads/house-earnings/999999/review`, body: () => ({ decision: 'approve' }) },
  { route: 'GET /api/admin/studio/designs', url: (f) => `/api/admin/studio/designs?q=${f.b.id}` },
  { route: 'POST /api/admin/studio/wall/:designId/hide', url: () => `/api/admin/studio/wall/${AD_ID}/hide`, body: () => ({ hidden: true }) },
  { route: 'POST /api/admin/studio/flags/:id/dismiss', url: () => `/api/admin/studio/flags/${AD_ID}/dismiss` },
  { route: 'POST /api/admin/studio/help/:id/resolve', url: () => `/api/admin/studio/help/${AD_ID}/resolve` },
  { route: 'POST /api/admin/studio/users/:userId/pause', url: (f) => `/api/admin/studio/users/${f.b.id}/pause` },
  { route: 'DELETE /api/admin/studio/users/:userId/pause', url: (f) => `/api/admin/studio/users/${f.b.id}/pause` },
  { route: 'POST /api/admin/studio/reports/:id/approve', url: () => `/api/admin/studio/reports/${AD_ID}/approve` },
  { route: 'POST /api/admin/studio/reports/:id/decline', url: () => `/api/admin/studio/reports/${AD_ID}/decline` },
  { route: 'POST /api/admin/studio/gift-codes/:id/off', url: () => `/api/admin/studio/gift-codes/${AD_ID}/off` },
  { route: 'PUT /api/admin/studio/defaults/:kind', url: () => '/api/admin/studio/defaults/wearable', body: () => ({ agent: 'claude' }) },
  { route: 'PATCH /api/admin/studio/lessons/:id', url: () => `/api/admin/studio/lessons/${AD_ID}`, body: () => ({ enabled: false }) },
  { route: 'DELETE /api/admin/studio/lessons/:id', url: () => `/api/admin/studio/lessons/${AD_ID}` },
  { route: 'PATCH /api/admin/studio/ratings/:id', url: (f) => `/api/admin/studio/ratings/${f.designRating.id}`, body: () => ({ handled: true }) },
  { route: 'GET /api/admin/studio/mana-refunds/:id/quote', url: () => `/api/admin/studio/mana-refunds/${AD_ID}/quote` },
  { route: 'POST /api/admin/studio/mana-refunds/:id/sent', url: () => `/api/admin/studio/mana-refunds/${AD_ID}/sent`, body: () => ({ txHash: '0x' + 'ab'.repeat(32), amountWei: '1' }) },
  { route: 'POST /api/admin/studio/mana-refunds/:id/decline', url: () => `/api/admin/studio/mana-refunds/${AD_ID}/decline` },
  { route: 'POST /api/admin/studio/mana-transfers/:txHash/:logIndex/settle', url: () => `/api/admin/studio/mana-transfers/0x${'ab'.repeat(32)}/0/settle`, body: (f) => ({ paymentId: f.designPayment.id }) },
  { route: 'POST /api/admin/studio/mana-transfers/:txHash/:logIndex/returned', url: () => `/api/admin/studio/mana-transfers/0x${'ab'.repeat(32)}/0/returned`, body: () => ({ returnTxHash: '0x' + 'cd'.repeat(32) }) },
  { route: 'GET /api/admin/errors/:id', url: () => `/api/admin/errors/${AD_ID}` },
  { route: 'PUT /api/admin/summit/signups/:id/in-person', url: () => `/api/admin/summit/signups/${AD_ID}/in-person`, body: () => ({ status: 'confirmed' }) },
  { route: 'DELETE /api/admin/app-launch-signups/:id', url: () => `/api/admin/app-launch-signups/${AD_ID}` },
  { route: 'POST /api/admin/beats/:id/give-up', url: (f) => `/api/admin/beats/${f.beat.id}/give-up`, body: () => ({}) },
  { route: 'POST /api/admin/beats/reissue-requests/:id/approve', url: (f) => `/api/admin/beats/reissue-requests/${f.reissueRequest.id}/approve`, body: () => ({}) },
  { route: 'POST /api/admin/beats/reissue-requests/:id/reject', url: (f) => `/api/admin/beats/reissue-requests/${f.reissueRequest.id}/reject`, body: () => ({ note: 'pwned' }) },
  { route: 'GET /api/admin/beats/reissue-requests/:id/safe-batch', url: (f) => `/api/admin/beats/reissue-requests/${f.reissueRequest.id}/safe-batch?chain=polygon` },
  { route: 'POST /api/admin/beats/reissue-requests/:id/propose', url: (f) => `/api/admin/beats/reissue-requests/${f.reissueRequest.id}/propose`, body: () => ({ chain: 'polygon' }) },
  { route: 'GET /api/admin/beats/reissue-requests/:id/files/:fileId', url: (f) => `/api/admin/beats/reissue-requests/${f.reissueRequest.id}/files/${f.reissueFile.id}` },
  { route: 'POST /api/admin/beats/reissue-requests/:id/withdraw', url: (f) => `/api/admin/beats/reissue-requests/${f.reissueRequest.id}/withdraw`, body: () => ({}) },
  { route: 'POST /api/admin/beats/reissue-requests/:id/unlink-wallet', url: (f) => `/api/admin/beats/reissue-requests/${f.reissueRequest.id}/unlink-wallet`, body: (f) => ({ wallet: f.b.wallet }) },
  { route: 'DELETE /api/beats/reissue-requests/:id', url: (f) => `/api/beats/reissue-requests/${f.reissueRequest.id}` },
  { route: 'PATCH /api/admin/errors/:id', url: () => `/api/admin/errors/${AD_ID}`, body: () => ({ resolved: true }) },
  { route: 'POST /api/admin/users/:userId/warn', url: (f) => `/api/admin/users/${f.b.id}/warn`, body: () => ({ reason: 'pwned' }) },
  { route: 'POST /api/admin/users/:userId/suspend', url: (f) => `/api/admin/users/${f.b.id}/suspend`, body: () => ({ reason: 'pwned' }) },
  { route: 'POST /api/admin/users/:userId/unsuspend', url: (f) => `/api/admin/users/${f.b.id}/unsuspend`, body: () => ({}) },
  { route: 'POST /api/admin/listing-reports/:id/hide', url: () => `/api/admin/listing-reports/${AD_ID}/hide`, body: () => ({ reason: 'pwned' }) },
  { route: 'POST /api/admin/listing-reports/:id/dismiss', url: () => `/api/admin/listing-reports/${AD_ID}/dismiss`, body: () => ({}) },
  { route: 'POST /api/admin/whats-on/:listingId/unhide', url: () => `/api/admin/whats-on/${AD_ID}/unhide`, body: () => ({}) },
  { route: 'POST /api/admin/appeals/:id/restore', url: () => `/api/admin/appeals/${AD_ID}/restore`, body: () => ({}) },
  { route: 'POST /api/admin/appeals/:id/reject', url: () => `/api/admin/appeals/${AD_ID}/reject`, body: () => ({ response: 'pwned' }) },
  { route: 'POST /api/admin/status/incidents/:id/updates', url: () => `/api/admin/status/incidents/${AD_ID}/updates`, body: () => ({ status: 'resolved', body: 'pwned' }) },
  { route: 'DELETE /api/admin/status/incidents/:id', url: () => `/api/admin/status/incidents/${AD_ID}` },
  { route: 'GET /api/admin/errors/reports/:reportId/screenshot', url: () => `/api/admin/errors/reports/${AD_ID}/screenshot` },
  { route: 'POST /hook/register', url: () => '/hook/register', body: (f) => ({ sceneId: f.scene.id, callbackUrl: 'https://93.184.216.1/cb', platform: 'secondlife' }) },
  { route: 'GET /api/events/:eventId/report', url: (f) => `/api/events/${f.event.id}/report` },
  { route: 'PATCH /api/admin/welcome-back/:id', url: () => `/api/admin/welcome-back/${AD_ID}`, body: () => ({ revoked: true }) },
  { route: 'DELETE /api/admin/welcome-back/:id', url: () => `/api/admin/welcome-back/${AD_ID}` },
  { route: 'GET /api/admin/welcome-back/:id/qr.svg', url: () => `/api/admin/welcome-back/${AD_ID}/qr.svg` },
  { route: 'GET /api/ad-spaces/:elementId', url: (f) => `/api/ad-spaces/${f.adSpace.id}` },
  { route: 'GET /api/ad-spaces/:elementId/report', url: (f) => `/api/ad-spaces/${f.adSpace.id}/report` },
  { route: 'PUT /api/ad-spaces/:elementId/content', url: (f) => `/api/ad-spaces/${f.adSpace.id}/content`, body: () => ({ content: 'all' }) },
  { route: 'PUT /api/ad-spaces/:elementId/approvals/:adId', url: (f) => `/api/ad-spaces/${f.adSpace.id}/approvals/${AD_ID}`, body: () => ({ decision: 'approved' }) },
  { route: 'POST /api/ads/campaigns/:id/pause', url: (f) => `/api/ads/campaigns/${f.bAdCampaign.id}/pause` },
  { route: 'POST /api/ads/campaigns/:id/resume', url: (f) => `/api/ads/campaigns/${f.bAdCampaign.id}/resume` },
  // Virvi City buildings & tenant leases (LIV-19)
  { route: 'GET /api/scenes/:sceneId/city-buildings', url: (f) => `/api/scenes/${f.scene.id}/city-buildings` },
  { route: 'POST /api/scenes/:sceneId/city-buildings', url: (f) => `/api/scenes/${f.scene.id}/city-buildings`, body: () => ({ name: 'Pwned', zone: 'storefront', area: { minX: 0, maxX: 8, minZ: 0, maxZ: 8 } }) },
  { route: 'PATCH /api/city/buildings/:id', url: (f) => `/api/city/buildings/${f.bCityBuilding.id}`, body: () => ({ name: 'Pwned' }) },
  { route: 'DELETE /api/city/buildings/:id', url: (f) => `/api/city/buildings/${f.bCityBuilding.id}` },
  { route: 'POST /api/city/buildings/:id/lease', url: (f) => `/api/city/buildings/${f.bCityBuilding.id}/lease` },
  { route: 'POST /api/city/leases/:id/renew', url: (f) => `/api/city/leases/${f.bCityLease.id}/renew` },
  { route: 'POST /api/city/leases/:id/release', url: (f) => `/api/city/leases/${f.bCityLease.id}/release` },
  { route: 'POST /api/city/leases/:id/restore-archive/:archiveId', url: (f) => `/api/city/leases/${f.bCityLease.id}/restore-archive/${f.bCityArchive.id}` },
  // Virvi Proof (LIV-268): A cannot step up, enroll, revoke, or edit B's identity
  { route: 'POST /api/proof/identities/:id/step-up/options', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/step-up/options`, body: () => ({ action: 'profile_update' }) },
  { route: 'POST /api/proof/identities/:id/step-up/verify', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/step-up/verify`, body: () => ({ ceremonyId: crypto.randomUUID(), response: { id: 'x', response: {} } }) },
  { route: 'POST /api/proof/identities/:id/credentials/enroll/options', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/credentials/enroll/options`, body: () => ({ stepUpToken: 'fake', label: 'A key' }) },
  { route: 'POST /api/proof/identities/:id/credentials/enroll/verify', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/credentials/enroll/verify`, body: () => ({ ceremonyId: crypto.randomUUID(), stepUpToken: 'fake', response: { id: 'x', response: {} } }) },
  { route: 'POST /api/proof/identities/:id/credentials/:credentialId/revoke', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/credentials/${f.bProofCred.id}/revoke`, body: () => ({ stepUpToken: 'fake', reason: 'pwn' }) },
  { route: 'PATCH /api/proof/identities/:id/credentials/:credentialId/archive', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/credentials/${f.bProofCred.id}/archive`, body: () => ({ archived: true }) },
  { route: 'PATCH /api/proof/identities/:id', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}`, body: () => ({ stepUpToken: 'fake', displayName: 'Pwned' }) },
  { route: 'POST /api/proof/identities/:id/media', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/media`, body: () => ({ kind: 'avatar', fileData: 'AAAA' }) },
  { route: 'POST /api/proof/challenges/:challengeCode/options', url: (f) => `/api/proof/challenges/${f.bProofChallenge.challengeCode}/options`, body: () => ({}) },
  { route: 'POST /api/proof/challenges/:challengeCode/respond', url: (f) => `/api/proof/challenges/${f.bProofChallenge.challengeCode}/respond`, body: () => ({ ceremonyId: crypto.randomUUID(), response: { id: 'x', response: {} } }) },
  // Virvi Proof External Bindings (LIV-271): A cannot start, complete, revoke, compromise, or attach BEAT reissue on B's bindings
  { route: 'POST /api/proof/identities/:id/bindings/start', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/bindings/start`, body: () => ({ stepUpToken: 'fake', kind: 'ethereum', target: '0x0000000000000000000000000000000000000001' }) },
  { route: 'POST /api/proof/identities/:id/bindings/complete', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/bindings/complete`, body: () => ({ ceremonyId: crypto.randomUUID(), stepUpToken: 'fake', signature: '0x1234' }) },
  { route: 'POST /api/proof/identities/:id/bindings/:bindingId/revoke', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/bindings/${f.bProofBinding.id}/revoke`, body: () => ({ stepUpToken: 'fake', reason: 'pwn' }) },
  { route: 'PATCH /api/proof/identities/:id/bindings/:bindingId/archive', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/bindings/${f.bProofBinding.id}/archive`, body: () => ({ archived: true }) },
  { route: 'POST /api/proof/identities/:id/bindings/:bindingId/compromise', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/bindings/${f.bProofBinding.id}/compromise`, body: () => ({ stepUpToken: 'fake', note: 'pwn' }) },
  { route: 'POST /api/proof/identities/:id/bindings/:bindingId/attach-beat-reissue', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/bindings/${f.bProofBinding.id}/attach-beat-reissue`, body: (f) => ({ beatReissueRequestId: f.reissueRequest.id }) },
  // Virvi Proof Security Policy, Offline Recovery & Portability Export (LIV-272)
  { route: 'PATCH /api/proof/identities/:id/policy', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/policy`, body: () => ({ stepUpToken: 'fake', recoveryHoldHours: 24 }) },
  { route: 'POST /api/proof/identities/:id/incidents', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/incidents`, body: () => ({ stepUpToken: 'fake', title: 'pwn', description: 'pwn' }) },
  { route: 'POST /api/proof/identities/:id/recovery-methods/start', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/recovery-methods/start`, body: () => ({ stepUpToken: 'fake' }) },
  { route: 'POST /api/proof/identities/:id/recovery-methods/complete', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/recovery-methods/complete`, body: () => ({ ceremonyId: crypto.randomUUID(), stepUpToken: 'fake', algorithm: 'Ed25519', publicKeyJwk: {}, signature: 'x' }) },
  { route: 'POST /api/proof/identities/:id/recovery-methods/:methodId/revoke', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/recovery-methods/${f.bProofRecoveryMethod.id}/revoke`, body: () => ({ stepUpToken: 'fake', reason: 'pwn' }) },
  { route: 'POST /api/proof/identities/:id/recovery/challenge', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/recovery/challenge`, body: (f) => ({ recoveryMethodId: f.bProofRecoveryMethod.id }) },
  { route: 'POST /api/proof/identities/:id/recovery/initiate', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/recovery/initiate`, body: () => ({ ceremonyId: crypto.randomUUID(), signature: 'x' }) },
  { route: 'POST /api/proof/identities/:id/recovery/:requestId/object', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/recovery/${f.bProofRecoveryRequest.id}/object`, body: () => ({ stepUpToken: 'fake', reason: 'pwn' }) },
  { route: 'POST /api/proof/identities/:id/recovery/:requestId/complete/options', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/recovery/${f.bProofRecoveryRequest.id}/complete/options`, body: () => ({ signature: 'x' }) },
  { route: 'POST /api/proof/identities/:id/recovery/:requestId/complete/verify', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/recovery/${f.bProofRecoveryRequest.id}/complete/verify`, body: () => ({ ceremonyId: crypto.randomUUID(), response: { id: 'x', response: {} } }) },
  { route: 'GET /api/proof/identities/:id/export.zip', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/export.zip` },
  // Virvi Proof v2 Post-Quantum Credentials & Encrypted Seed Vaults: A cannot enroll, read, or overwrite B's PQ vault
  { route: 'POST /api/proof/identities/:id/credentials/pq/options', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/credentials/pq/options`, body: () => ({ stepUpToken: 'fake', algorithm: 'ML-DSA-65' }) },
  { route: 'POST /api/proof/identities/:id/credentials/pq/verify', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/credentials/pq/verify`, body: () => ({ ceremonyId: crypto.randomUUID(), stepUpToken: 'fake', algorithm: 'ML-DSA-65', publicKeyRaw: 'AAAA', proofOfPossessionSignature: 'AAAA' }) },
  { route: 'GET /api/proof/identities/:id/credentials/:credentialId/vault', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/credentials/${f.bProofPqCred.id}/vault` },
  { route: 'PUT /api/proof/identities/:id/credentials/:credentialId/vault', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/credentials/${f.bProofPqCred.id}/vault`, body: () => ({ stepUpToken: 'fake', encryptedSeedVault: null }) },
  { route: 'GET /api/proof/identities/:id/delegations', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/delegations` },
  { route: 'POST /api/proof/identities/:id/delegations', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/delegations`, body: () => ({ grant: {} }) },
  { route: 'DELETE /api/proof/identities/:id/delegations/:delegationId', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/delegations/fake-delegation-id`, body: () => ({ reason: 'pwn' }) },
  { route: 'GET /api/proof/identities/:id/attestations', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/attestations` },
  { route: 'POST /api/proof/identities/:id/attestations', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/attestations`, body: () => ({ attestation: {} }) },
  { route: 'DELETE /api/proof/identities/:id/attestations/:attestationId', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/attestations/fake-att-id`, body: () => ({ reason: 'pwn' }) },
  { route: 'GET /api/proof/identities/:id/guardian-set', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/guardian-set` },
  { route: 'POST /api/proof/identities/:id/guardian-set', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/guardian-set`, body: () => ({ commitment: {} }) },
  { route: 'POST /api/proof/identities/:id/guardian-recovery/approve', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/guardian-recovery/approve`, body: () => ({ approval: {} }) },
  { route: 'POST /api/proof/identities/:id/guardian-recovery/object', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/guardian-recovery/object`, body: () => ({ objection: {} }) },
  { route: 'POST /api/proof/identities/:id/guardian-recovery/:requestId/evaluate', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/guardian-recovery/fake-req/evaluate`, body: () => ({ proposedCredential: { credentialId: 'x', algorithm: 'ML-DSA-65', keyFingerprint: '0'.repeat(96) }, challengeNonce: '0'.repeat(32) }) },
  { route: 'GET /api/proof/identities/:id/org/authorizations', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/org/authorizations` },
  { route: 'POST /api/proof/identities/:id/org/authorizations', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/org/authorizations`, body: () => ({ authorization: {} }) },
  { route: 'DELETE /api/proof/identities/:id/org/authorizations/:authorizationId', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/org/authorizations/fake-auth-id`, body: () => ({ reason: 'pwn' }) },
  { route: 'POST /api/proof/identities/:id/org/audit-events', url: (f) => `/api/proof/identities/${f.bProofIdentity.id}/org/audit-events`, body: () => ({ event: {} }) },
  // Revenue-Sharing Split Contracts, Shares, Mutable Updates & Share Links (LIV-164 / LIV-169 / LIV-275)
  { route: 'GET /api/contracts/splits/:contractId', url: (f) => `/api/contracts/splits/${f.bSplitContract.id}` },
  { route: 'GET /api/contracts/splits/:contractId/chain', url: (f) => `/api/contracts/splits/${f.bSplitContract.id}/chain` },
  { route: 'POST /api/contracts/splits/:contractId/checkout', url: (f) => `/api/contracts/splits/${f.bSplitContract.id}/checkout`, body: () => ({ method: 'credit', confirmImmutable: true }) },
  { route: 'POST /api/contracts/splits/:contractId/retry-deploy', url: (f) => `/api/contracts/splits/${f.bSplitContract.id}/retry-deploy` },
  { route: 'DELETE /api/contracts/splits/:contractId', url: (f) => `/api/contracts/splits/${f.bSplitContract.id}` },
  { route: 'PATCH /api/contracts/splits/:contractId/settings', url: (f) => `/api/contracts/splits/${f.bSplitContract.id}/settings`, body: () => ({ autoDistribute: true }) },
  { route: 'GET /api/contracts/splits/:contractId/shares', url: (f) => `/api/contracts/splits/${f.bSplitContract.id}/shares` },
  { route: 'POST /api/contracts/splits/:contractId/shares', url: (f) => `/api/contracts/splits/${f.bSplitContract.id}/shares`, body: (f) => ({ userId: f.a.id, role: 'distributor' }) },
  { route: 'DELETE /api/contracts/splits/:contractId/shares/:targetUserId', url: (f) => `/api/contracts/splits/${f.bSplitContract.id}/shares/${f.collaborator.id}` },
  { route: 'POST /api/contracts/splits/:contractId/update-split/prepare', url: (f) => `/api/contracts/splits/${f.bSplitContract.id}/update-split/prepare`, body: () => ({ recipients: [] }) },
  { route: 'POST /api/contracts/splits/:contractId/update-split/sync', url: (f) => `/api/contracts/splits/${f.bSplitContract.id}/update-split/sync`, body: () => ({ txHash: '0x' + '11'.repeat(32) }) },
  { route: 'POST /api/contracts/splits/:contractId/share-link', url: (f) => `/api/contracts/splits/${f.bSplitContract.id}/share-link`, body: () => ({ role: 'viewer' }) },
  { route: 'DELETE /api/contracts/splits/:contractId/share-link', url: (f) => `/api/contracts/splits/${f.bSplitContract.id}/share-link` },
  // Creator Smart-Contract Vaults (Retainers, Auto-Swap, Prize Pools, Milestone Escrows)
  { route: 'GET /api/contracts/vaults/:vaultId', url: (f) => `/api/contracts/vaults/${f.bCreatorVault.id}` },
  { route: 'POST /api/contracts/vaults/:vaultId/confirm-deploy', url: (f) => `/api/contracts/vaults/${f.bCreatorVault.id}/confirm-deploy`, body: () => ({ contractAddress: '0x8888888888888888888888888888888888888888', txHash: '0x' + '55'.repeat(32) }) },
  { route: 'GET /api/contracts/vaults/:vaultId/chain', url: (f) => `/api/contracts/vaults/${f.bCreatorVault.id}/chain` },
  { route: 'POST /api/contracts/vaults/:vaultId/encode-action', url: (f) => `/api/contracts/vaults/${f.bCreatorVault.id}/encode-action`, body: () => ({ action: 'refund' }) },
  { route: 'DELETE /api/contracts/vaults/:vaultId', url: (f) => `/api/contracts/vaults/${f.bCreatorVault.id}` },
  // Project Sponsorships (LIV-168): A cannot edit, review, or publish B's sponsorship application
  { route: 'PATCH /api/sponsorships/:id', url: (f) => `/api/sponsorships/${f.bSponsorship.id}`, body: () => ({ publicPitch: true }) },
  { route: 'POST /api/sponsorships/:id/review', url: (f) => `/api/sponsorships/${f.bSponsorship.id}/review`, body: () => ({ decision: 'approved' }) },
  { route: 'POST /api/sponsorships/:id/publish', url: (f) => `/api/sponsorships/${f.bSponsorship.id}/publish`, body: () => ({ publishedCollectionAddress: '0x1111111111111111111111111111111111111111' }) },
  // Custom & Imported BEAT Contracts (LIV-247): A cannot verify, export metadata, edit, or delete B's contracts
  { route: 'POST /api/beats/contracts/:id/verify-delegation', url: (f) => `/api/beats/contracts/${f.bBeatContract.id}/verify-delegation`, body: () => ({}) },
  { route: 'GET /api/beats/contracts/:id/metadata-export', url: (f) => `/api/beats/contracts/${f.bBeatContract.id}/metadata-export` },
  { route: 'PATCH /api/beats/contracts/:id', url: (f) => `/api/beats/contracts/${f.bBeatContract.id}`, body: () => ({ name: 'Pwned Contract' }) },
  { route: 'DELETE /api/beats/contracts/:id', url: (f) => `/api/beats/contracts/${f.bBeatContract.id}` },
  { route: 'POST /api/beats/:beatId/reconcile-independent', url: (f) => `/api/beats/${f.beat.id}/reconcile-independent`, body: () => ({}) },
  // Admin cost ledger entries: admin-only
  { route: 'PATCH /api/admin/costs/entries/:id', url: () => `/api/admin/costs/entries/${AD_ID}`, body: () => ({ amountCents: 1 }) },
  { route: 'DELETE /api/admin/costs/entries/:id', url: () => `/api/admin/costs/entries/${AD_ID}` },
  // Admin DMCA moderation queue (LIV-35): admin-only
  { route: 'POST /api/admin/dmca/notices/:id/uphold', url: () => `/api/admin/dmca/notices/${AD_ID}/uphold`, body: () => ({}) },
  { route: 'POST /api/admin/dmca/notices/:id/dismiss', url: () => `/api/admin/dmca/notices/${AD_ID}/dismiss`, body: () => ({}) },
  { route: 'POST /api/admin/dmca/counter-notices/:id/forward', url: () => `/api/admin/dmca/counter-notices/${AD_ID}/forward`, body: () => ({}) },
  { route: 'POST /api/admin/dmca/counter-notices/:id/restore', url: () => `/api/admin/dmca/counter-notices/${AD_ID}/restore`, body: () => ({}) },
  { route: 'POST /api/admin/dmca/counter-notices/:id/reject', url: () => `/api/admin/dmca/counter-notices/${AD_ID}/reject`, body: () => ({}) },
  // Scene venue lookup: manager-only
  { route: 'GET /api/scenes/:sceneId/venue', url: (f) => `/api/scenes/${f.scene.id}/venue` },
  // Open Mic (LIV-288): A cannot read or control B's Open Mic series, crew console, slots, timer, or messages
  { route: 'GET /api/scenes/:sceneId/open-mic', url: (f) => `/api/scenes/${f.scene.id}/open-mic` },
  { route: 'POST /api/scenes/:sceneId/open-mic/series', url: (f) => `/api/scenes/${f.scene.id}/open-mic/series`, body: () => ({ title: 'Pwned Series', startsAt: new Date(Date.now() + 2 * H).toISOString() }) },
  { route: 'PATCH /api/open-mic/series/:seriesId', url: (f) => `/api/open-mic/series/${f.bOpenMicSeries.id}`, body: () => ({ title: 'Pwned' }) },
  { route: 'DELETE /api/open-mic/series/:seriesId', url: (f) => `/api/open-mic/series/${f.bOpenMicSeries.id}` },
  // AI Media Studio (LIV-187): A cannot save B's generated media preview candidates or edit B's images
  { route: 'POST /api/media/generate/:generationId/save', url: () => `/api/media/generate/${AD_ID}/save`, body: () => ({}) },
  { route: 'POST /api/media/:assetId/edit', url: (f) => `/api/media/${f.media.id}/edit`, body: () => ({ operation: 'upscale' }) },
  { route: 'POST /api/media/:assetId/video-edit/plan', url: (f) => `/api/media/${f.bVideo.id}/video-edit/plan`, body: () => ({ prompt: 'trim to 5 seconds' }) },
  { route: 'POST /api/media/:assetId/video-edit/render', url: (f) => `/api/media/${f.bVideo.id}/video-edit/render`, body: () => ({ operations: [{ kind: 'mute', enabled: true }] }) },
  { route: 'DELETE /api/open-mic/sessions/:sessionId/my-slot', url: (f) => `/api/open-mic/sessions/${f.bOpenMicSession.id}/my-slot` },
  { route: 'POST /api/open-mic/sessions/:sessionId/my-slot/start', url: (f) => `/api/open-mic/sessions/${f.bOpenMicSession.id}/my-slot/start`, body: () => ({}) },
  { route: 'POST /api/open-mic/sessions/:sessionId/my-slot/end', url: (f) => `/api/open-mic/sessions/${f.bOpenMicSession.id}/my-slot/end`, body: () => ({}) },
  { route: 'POST /api/open-mic/sessions/:sessionId/messages', url: (f) => `/api/open-mic/sessions/${f.bOpenMicSession.id}/messages`, body: () => ({ body: 'pwned' }) },
  { route: 'GET /api/open-mic/sessions/:sessionId/console', url: (f) => `/api/open-mic/sessions/${f.bOpenMicSession.id}/console` },
  { route: 'POST /api/open-mic/sessions/:sessionId/slots/:slotId/soundcheck', url: (f) => `/api/open-mic/sessions/${f.bOpenMicSession.id}/slots/${f.bOpenMicSlot.id}/soundcheck`, body: () => ({ passed: true }) },
  { route: 'POST /api/open-mic/sessions/:sessionId/slots/:slotId/go-live', url: (f) => `/api/open-mic/sessions/${f.bOpenMicSession.id}/slots/${f.bOpenMicSlot.id}/go-live`, body: () => ({}) },
  { route: 'POST /api/open-mic/sessions/:sessionId/slots/:slotId/status', url: (f) => `/api/open-mic/sessions/${f.bOpenMicSession.id}/slots/${f.bOpenMicSlot.id}/status`, body: () => ({ status: 'skipped' }) },
  { route: 'POST /api/open-mic/sessions/:sessionId/reorder', url: (f) => `/api/open-mic/sessions/${f.bOpenMicSession.id}/reorder`, body: (f) => ({ slotIds: [f.bOpenMicSlot.id] }) },
  { route: 'POST /api/open-mic/sessions/:sessionId/timer', url: (f) => `/api/open-mic/sessions/${f.bOpenMicSession.id}/timer`, body: () => ({ action: 'pause' }) },
  { route: 'POST /api/open-mic/sessions/:sessionId/status', url: (f) => `/api/open-mic/sessions/${f.bOpenMicSession.id}/status`, body: () => ({ status: 'ended' }) },
  // Unified content moderation reports (LIV-34): admin-only resolution
  { route: 'POST /api/admin/content-reports/:id/resolve', url: () => `/api/admin/content-reports/${AD_ID}/resolve`, body: () => ({ decision: 'dismiss' }) },
  { route: 'POST /api/admin/proof/welcome-drop/:id/block', url: () => `/api/admin/proof/welcome-drop/${AD_ID}/block`, body: () => ({ reason: 'pwned' }) },
  { route: 'GET /api/scenes/:sceneId/packs', url: (f) => `/api/scenes/${f.scene.id}/packs` },
  { route: 'POST /api/scenes/:sceneId/packs', url: (f) => `/api/scenes/${f.scene.id}/packs`, body: () => ({ packId: 'dcl-boardgame-kit', variantId: 'chess' }) },
  { route: 'PATCH /api/scenes/:sceneId/packs/:elementId', url: (f) => `/api/scenes/${f.scene.id}/packs/${AD_ID}`, body: () => ({ enabled: false }) },
  { route: 'DELETE /api/scenes/:sceneId/packs/:elementId', url: (f) => `/api/scenes/${f.scene.id}/packs/${AD_ID}` },
  // Resonite worlds (LIV-210): scoped to full scene access
  { route: 'PATCH /api/resonite/worlds/:id', url: (f) => `/api/resonite/worlds/${f.resoniteWorld.id}`, body: () => ({ name: 'pwned' }) },
  { route: 'POST /api/resonite/worlds/:id/rotate-key', url: (f) => `/api/resonite/worlds/${f.resoniteWorld.id}/rotate-key` },
  { route: 'DELETE /api/resonite/worlds/:id', url: (f) => `/api/resonite/worlds/${f.resoniteWorld.id}` },
  // Account passkeys (LIV-293): scoped strictly to eq(userPasskeys.userId, request.user.id)
  { route: 'PATCH /api/auth/passkeys/:id', url: (f) => `/api/auth/passkeys/${f.bPasskey.id}`, body: () => ({ label: 'pwned' }) },
  { route: 'DELETE /api/auth/passkeys/:id', url: (f) => `/api/auth/passkeys/${f.bPasskey.id}` },
  // Unified Creator Payouts (LIV-31): admin-only payout processing, holds, and refund/dispute reversals
  { route: 'POST /api/admin/payouts/:payoutId/process', url: () => `/api/admin/payouts/${AD_ID}/process`, body: () => ({}) },
  { route: 'POST /api/admin/payouts/:payoutId/cancel', url: () => `/api/admin/payouts/${AD_ID}/cancel`, body: () => ({ reason: 'pwned' }) },
  { route: 'POST /api/admin/payouts/accounts/:userId/hold', url: (f) => `/api/admin/payouts/accounts/${f.b.id}/hold`, body: () => ({ hold: true, reason: 'pwned' }) },
  { route: 'POST /api/admin/payouts/ledger/:entryId/reverse', url: () => `/api/admin/payouts/ledger/${AD_ID}/reverse`, body: () => ({ kind: 'refund', reason: 'pwned' }) },
  // Paid Asset Marketplace (LIV-21): A cannot start checkout or view/post/delete reviews on B's private asset (404)
  { route: 'POST /api/assets/:id/checkout', url: (f) => `/api/assets/${f.asset.id}/checkout`, body: () => ({}) },
  { route: 'GET /api/assets/:id/reviews', url: (f) => `/api/assets/${f.asset.id}/reviews` },
  { route: 'POST /api/assets/:id/reviews', url: (f) => `/api/assets/${f.asset.id}/reviews`, body: () => ({ rating: 5, comment: 'pwned' }) },
  { route: 'DELETE /api/assets/:id/reviews/mine', url: (f) => `/api/assets/${f.asset.id}/reviews/mine` },
  // "Sign in with Virvi" OIDC Developer Apps & Connected Grants (LIV-307): strictly scoped to ownerId / userId
  { route: 'PATCH /api/oauth/apps/:id', url: (f) => `/api/oauth/apps/${f.bOAuthApp.id}`, body: () => ({ name: 'Pwned App' }) },
  { route: 'POST /api/oauth/apps/:id/rotate-secret', url: (f) => `/api/oauth/apps/${f.bOAuthApp.id}/rotate-secret` },
  { route: 'DELETE /api/oauth/apps/:id', url: (f) => `/api/oauth/apps/${f.bOAuthApp.id}` },
  { route: 'DELETE /api/oauth/grants/:clientId', url: (f) => `/api/oauth/grants/${f.bOAuthApp.id}` },
]

// Collected routes with a `:param` (or a body id) that are not another account's resource, each with its reason.
const NOT_CROSS_ACCOUNT: Record<string, string> = {
  'POST /api/scenes/:id/report': 'reporting a scene is intentionally open to any signed-in user or visitor (LIV-34)',
  'POST /api/ads/:id/report': 'reporting an ad is intentionally open to any signed-in user or visitor (LIV-34)',
  'GET /api/sl/pair/:code': 'pairing code itself is the bearer capability; approval still checks scene edit access (LIV-199)',
  'POST /api/sl/pair/:code/approve': 'pairing code is approved only if the signed-in caller has edit access to the target scene (LIV-199)',
  'POST /api/sl/pair/:code/claim': 'requires matching per-HUD secretHash created by the LSL script (LIV-199)',
  'GET /api/preview/requests/:code': 'the preview code is the bearer capability; the page shows what A may approve (no_access / wallet_not_linked for others), nothing changes',
  'POST /api/preview/requests/:code/approve': 'the code is approved only if the signed-in caller has edit access to the target scene and owns the previewing wallet (403 otherwise, request left pending)',
  'POST /api/sl/pairings/:id/renew': 'requires matching per-HUD secretHash created by the LSL script (LIV-199)',
  'DELETE /api/sl/pairings/:id': 'scoped strictly to eq(secondLifePairings.userId, request.user.id) (LIV-199)',
  'GET /api/proof/profiles/:handleOrUrn': 'public by design: Virvi Proof public cryptographic identity profile (no private user data, LIV-268)',
  'GET /api/proof/profiles/:handleOrUrn/manifest.json': 'public by design: downloadable Virvi Proof public key manifest JSON (LIV-268)',
  'GET /api/proof/profiles/:handleOrUrn/og.png': 'public by design: 1200x630 Open Graph PNG social card for Virvi Proof profiles',
  'GET /api/proof/artifacts/:shortCode': 'the high-entropy (>=132-bit) short code is the reference to fetch an opt-in signed proof artifact (LIV-269)',
  'GET /api/proof/challenges/:challengeCode': 'the high-entropy (>=136-bit) challenge code is the auth for recipients and signers to poll public challenge state (LIV-270)',
  'GET /api/proof/transparency/inclusion/:eventId': 'public by design: RFC 6962 SHA-384 Merkle inclusion proof for a public Virvi Proof continuity event (LIV-274)',
  'GET /api/proof/delegations/:delegationId/status': 'public by design: privacy-minimal live revocation status lookup for a Virvi Proof AI agent delegation handle (LIV-274)',
  'GET /api/proof/attestations/:attestationId/status': 'public by design: privacy-minimal live revocation status lookup for a Virvi Proof peer attestation handle (LIV-274)',
  'GET /api/proof/profiles/:handleOrUrn/attestations': 'public by design: non-score list of active signed peer attestations received by a public Virvi Proof profile (LIV-274)',
  'GET /api/proof/profiles/:handleOrUrn/org-audit': 'public by design: hash-chained PQ-signed organizational governance audit trail for a public Virvi Proof org identity (LIV-274)',
  'GET /api/proof/org/authorizations/:authorizationId/status': 'public by design: privacy-minimal live revocation status lookup for an org member authorization handle (LIV-274)',
  'GET /api/trust/profiles/:handleOrUrn': 'public by design: Virvi Trust Dharma & Karma reputation profile tied to a public Virvi Proof identity (no private user data)',
  'GET /api/oauth/clients/:clientId': "public: an OAuth app's name and redirect URIs, owned by no account (LIV-170)",
  'POST /api/public/events/:id/report': "public: anyone may report a public listing; it changes nothing of anyone's, it only adds a report for an admin (LIV-34)",
  'GET /api/public/events/:id': "public: one listing from a public source (a platform's calendar or an admin-shared one), owned by no account; private calendars' listings are 404 (LIV-244)",
  'GET /api/upload/:code': 'the upload code is the auth (companion phone upload)',
  'GET /api/upload/:code/qr.png': 'the upload code is the auth (companion phone upload)',
  'POST /api/upload/:code/start': 'the upload code is the auth (companion phone upload)',
  'POST /api/upload/:code/:assetId': 'the upload code is the auth (companion phone upload)',
  'GET /api/hyperfy/pair/:code/qr.png': 'the pairing code is the auth (QR of the approve link)',
  'GET /api/hyperfy/pair/:code': 'the pairing code is the auth: any signed-in user holding it sees the approval page',
  'POST /api/hyperfy/pair/:code/approve': 'the pairing code is the auth; approval checks the approver\'s own edit access to the world\'s scene (a stranger refuses the code, which is rate limited)',
  'POST /api/hyperfy/pair/:code/claim': 'the pairing code plus the browser secret is the auth',
  'POST /api/ar/pair/:code/claim': 'the pairing code plus the headset secret is the auth',
  'POST /api/orgs/accept-invite': 'invite token only; the token names the org',
  'GET /api/auth/google/callback': 'OAuth callback; no bearer',
  'GET /api/auth/discord/callback': 'OAuth callback; no bearer',
  'GET /hook/config': 'public by owner decision: scene content is public in-world',
  'GET /hook/scene': 'public by owner decision: scene content is public in-world',
  'GET /api/public/venues/:venueId/availability': 'public by design: published Virvi City venue availability slots (LIV-265)',
  'GET /api/public/venues/by-slug/:slug': 'public by design: one listed venue for its booking page; an unlisted or unknown slug is 404',
  'POST /api/venues/:venueId/book': 'self-serve booking on published Virvi City venues; checks venue is published and booking belongs to caller (LIV-265)',
  'GET /api/welcome-back/:code': 'the personal invite code is the auth; hides private email and returns only public greeting/offer',
  'POST /api/welcome-back/:code/redeem': 'the personal single-use invite code is the auth; atomic claim prevents reuse',
  'POST /api/welcome-back/:code/rsvp': 'checked against redeemedByUserId (403 unless caller redeemed the code)',
  'GET /api/dcl/worlds/:world': "public Decentraland data about a typed World name; it only says whether the caller's own wallets own it",
  'GET /api/studio/worker/designs/:designId/workspace': "the per-design worker token is the auth; another design's token is 403 (studio-worker-routes.test.ts)",
  'PUT /api/studio/worker/designs/:designId/workspace': "the per-design worker token is the auth; another design's token is 403 (studio-worker-routes.test.ts)",
  'GET /api/studio/worker/designs/:designId/jobs/next': "the per-design worker token is the auth; another design's token is 403 (studio-worker-routes.test.ts)",
  'POST /api/studio/worker/jobs/:jobId/events': "the per-design worker token is the auth; another design's token is 403 (studio-worker-routes.test.ts)",
  'PUT /api/studio/worker/jobs/:jobId/files/*': "the per-design worker token is the auth; another design's token is 403 (studio-worker-routes.test.ts)",
  'GET /api/studio/render-frames/*': 'the signed frame token is the auth; it names one frame of one design (studio-routes.test.ts)',
  'GET /api/studio/piece-sounds/*': "the signed sound token is the auth; it names one emote revision's sound, which that revision must still list (studio-preview-steps.test.ts)",
  'GET /api/studio/preview-meshes/*': 'the signed short-lived preview mesh token binds to a member userId and re-checks live design membership + suspension on every request (studio-preview-mesh.test.ts)',
  'POST /api/studio/worker/jobs/:jobId/result': "the per-design worker token is the auth; another design's token is 403 (studio-worker-routes.test.ts)",
  'GET /api/studio/worker/jobs/:jobId/inputs/*': "the per-design worker token is the auth; another design's token is 403 (studio-finalize.test.ts)",
  'GET /api/imports/build/:id/source': "the one-build token is the auth and reaches only its own import; another import's token is 401 (import-build.test.ts)",
  'POST /api/imports/build/:id/result': "the one-build token is the auth and reaches only its own import; another import's token is 401 (import-build.test.ts)",
  'POST /api/imports/build/:id/failed': "the one-build token is the auth and reaches only its own import; another import's token is 401 (import-build.test.ts)",
  'GET /api/scene-code/preview/:id/source': "the one-preview token is the auth, spent on use; another preview's token is 401 (scene-code-preview.test.ts)",
  'GET /api/scene-code/build/:id/source': "the one-build token is the auth and reaches only its own code version; another's token is 401 (scene-code.test.ts)",
  'POST /api/scene-code/build/:id/result': "the one-build token is the auth and reaches only its own code version; another's token is 401 (scene-code.test.ts)",
  'POST /api/scene-code/build/:id/failed': "the one-build token is the auth and reaches only its own code version; another's token is 401 (scene-code.test.ts)",
  'GET /api/scenes/:sceneId/giveaway/current': "any signed-in caller may read a scene's open giveaway: the visitor-safe VisitorGiveaway (no names or wallets) and only the caller's own claim (giveaway-visitor.test.ts)",
  'GET /api/scenes/:sceneId/beat/current': "any signed-in caller may read a scene's current BEAT: the visitor-safe VisitorBeat (no names or wallets) and only the caller's own claim (beat-visitor.test.ts)",
  'GET /api/beats/metadata/:chain/:file': 'public by design: token metadata for wallets and marketplaces, nothing but what the token shows on chain; draft and cancelled BEATs are 404 (beat-metadata.test.ts)',
  'GET /api/beats/metadata/:chain/:contractAddress/:file': 'public by design: contract-scoped ERC-1155/ERC-721 token metadata for wallets and marketplaces (LIV-247)',
  'GET /api/contracts/public/share/:token': 'the high-entropy revocable share token is the auth for viewing a shared split contract',
  'GET /api/contracts/vaults/public/:token': 'the high-entropy share token is the auth for public verification of a shared creator vault',
  'GET /api/contracts/vaults/by-event/:eventId': 'public by design: returns only deployed prize_pool vaults attached to a Virvi Event so attendees can verify on-chain prize pool funding',
  'GET /api/wallets/:address/beats': 'public by design: the BEATs a wallet holds, as anyone can read on chain (LIV-185), for virvi.io/w/<wallet>',
  'GET /api/scenes/:sceneId/raffle/current': "any signed-in caller may read a scene's running raffle: the visitor-safe PublicRaffle (no names or wallets) and only the caller's own entry (raffles-visitor.test.ts)",
  'GET /api/open-mic/sessions/:sessionId/public': 'public by design: shareable Open Mic lineup, rules and synced timer with no stream keys or private secrets (LIV-288)',
  'GET /api/scenes/:sceneId/open-mic/active': 'public by design: active/upcoming public Open Mic snapshot for scene visitors and HUDs with no secrets (LIV-288)',
  'POST /api/open-mic/sessions/:sessionId/signup': 'self-service performer sign-up: any signed-in account may claim a performer slot in an open session (open-mic.test.ts)',
  'GET /api/open-mic/sessions/:sessionId/backstage': "returns public lineup plus only the caller's own performer slot, stream key and scoped messages (open-mic.test.ts)",
}

// Every table holding B's fixtures; a refused request must leave all of them as they were.
const TABLES = [
  users, sceneCodeVersions, mediaCaptions, communityStreams, eventFeeds, eventExternalLinks, events, scenes, scenePresets, scenePresetSchedules, screenShowings, sceneElements, sceneElementInstances, sceneCollaborators, sceneRoles, sceneLibrary,
  sceneDeployments, streamingServers, events, eventSceneLinks, eventGiveawayLinks, giveaways,
  giveawayItems, giveawayScenes, giveawayClaims, giveawayClaimMints, giveawayTxs, assetLibraryItems, mediaAssets, organizations, orgMembers, orgInvites, venues, bookings, accessGrants,
  uploadTokens, platformCallbacks, analyticsScenes, locationSetups, hyperfyWorlds, hyperfyPairings, resoniteWorlds, userPasskeys, arSpaces, arFloors, arMarkers, arAdjustments, arDevices, roomScans, roomSets,
  dclWorldDestinations, sceneImports, sceneRemovals,
  studioDesigns, studioPieces, studioRevisions, studioJobs, studioMessages, studioRenders, studioUsageDays,
  studioPayments, studioEntitlements, studioMistakeReports, studioPromptCredits, studioUploads, studioScopeEvents, studioFlags, studioPauses,
  studioRatings, studioIdeaUses, studioDesignMembers, studioDesignInvites, notifications, raffles, raffleEntries, raffleSnapshots, raffleDraws, beats, beatScenes, beatClaims, beatPayments,
  beatReissueRequests, beatReissueItems, beatReissueFiles, walletBlocks, accountWalletEvents,
  assistantConversations, assistantMessages, assistantActions, assistantUsage, assistantShows,
  identities, identityBindings, identityChallenges, identityCredentials, identitySecurityEvents, identityWebauthnCeremonies, identityProofArtifacts, identitySecurityPolicies, identityRecoveryMethods, identityRecoveryRequests,
  splitContracts, splitContractRecipients, splitContractPayments, splitContractShares, creatorVaults, projectSponsorships, beatContracts, openMicSeries, openMicSessions, openMicSlots, oauthClients, oauthIdentityTokens,
]
async function snapshot(f: F) {
  const all = await Promise.all(TABLES.map((t) => db.select().from(t as any)))
  // API keys: only B's (A's own key gets lastUsedAt stamped on every request).
  const keys = (await db.select().from(apiKeys)).filter((k) => k.userId === f.b.id)
  return [...all, keys].map((rows) => rows.map((r) => JSON.stringify(r)).sort())
}

const paramRoutes = (app: any) =>
  ((app.registeredRoutes as Array<{ method: string; url: string }>) ?? [])
    .map((r) => `${r.method} ${r.url}`)
    .filter((k) => /\/:/.test(k))

describe('cross-account route walk', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let f: F
  const prevStreaming = config.streamingEnabled
  const prevStudio = config.studioEnabled
  const prevBeats = config.beats
  let giveawaysOff = () => {}
  const prevDeployKey = config.virviDclDeployKey
  const prevParcelKey = config.virviDclParcelDeployKey
  const prevAssistant = { enabled: config.assistantEnabled, audience: config.assistantAudience, billing: config.billingEnabled, creator: process.env.STRIPE_PRICE_CREATOR }
  beforeEach(async () => {
    await resetDb()
    ;(config as any).streamingEnabled = true
    ;(config as any).studioEnabled = true
    ;(config as any).beats = { ...config.beats, enabled: true }
    giveawaysOff = giveawaysOn().off
    // Never reach Decentraland: B's World is owned by B in the fake
    ;(config as any).virviDclDeployKey = Wallet.createRandom().privateKey
    ;(config as any).virviDclParcelDeployKey = Wallet.createRandom().privateKey
    const dir = new FakeDclDirectory()
    setDclDirectory(dir)
    const worlds = new FakeWorldsClient()
    setWorldsClient(worlds)
    setContractsChainClientForTest({
      isDeployerConfigured: () => true,
      deployerAddress: () => '0x3333333333333333333333333333333333333333',
      deployImmutablePushSplit: async () => ({ contractAddress: '0x9999999999999999999999999999999999999999', txHash: '0x' + 'aa'.repeat(32), blockNumber: 1, splitHash: '0x' + 'bb'.repeat(32) }),
      getSplitBalances: async () => [],
      getSplitHistory: async () => [],
    })
    setVaultChainClientForTest({
      verifyDeployedContract: async () => ({ ok: true }),
      readVaultState: async (row) => ({
        kind: row.kind,
        contractAddress: row.contractAddress!,
        chain: row.chain,
        chainId: 137,
        tokenSymbol: row.tokenSymbol,
        tokenDecimals: row.tokenDecimals,
        tokenAddress: row.tokenAddress,
        balanceWei: '0',
        formattedBalance: '0',
        details: {},
      }),
    })
    app = await testApp()
    f = await fixtures()
    // The assistant on, for paid plans: A and B both pay (Creator, monthly), so B's own GETs are 200 and A is refused
    // by ownership, not by the plan
    ;(config as any).assistantEnabled = true
    ;(config as any).assistantAudience = 'paid'
    ;(config as any).billingEnabled = true
    process.env.STRIPE_PRICE_CREATOR = 'price_creator'
    process.env.SCENE_CODE_AUDIENCE = 'editors' // LIV-256: open to the scene's editors so the walk can read B's own
    clearPlanPrices()
    setStripe({ prices: { retrieve: async () => ({ unit_amount: 1900, currency: 'usd', recurring: { interval: 'month' } }) } })
    for (const u of [f.a, f.b]) {
      await db.insert(subscriptions).values({ userId: u.id, tier: 'creator', status: 'active', currentPeriodStart: new Date(Date.now() - 24 * H), currentPeriodEnd: new Date(Date.now() + 29 * 24 * H) })
    }
    const store = memoryStudioStore()
    setStudioStore(store)
    for (const paid of await db.select().from(studioEntitlements)) await store.put(paid.packageKey!, Buffer.from('PK-b-package'), 'application/zip')
    await store.put(uploadKey(f.design.id, f.designUpload.id), Buffer.from('b-png'), 'image/png')
    const importStore = memoryPrivateStore()
    setImportStore(importStore)
    await importStore.put(f.sceneImport.logKey!, Buffer.from('B build log'), 'text/plain; charset=utf-8')
    await importStore.put('deployed/bafkreibscenejson', Buffer.from('{"b":"scene"}'), 'application/octet-stream')
    worlds.deployers.set('b-world.dcl.eth', { owner: f.b.wallet, deployers: [] })
    dir.rights.set(B_PARCEL, { owner: f.b.wallet, operator: null, updateOperator: null, updateManagers: [], approvedForAll: [] })
  })
  afterEach(async () => {
    ;(config as any).streamingEnabled = prevStreaming
    ;(config as any).studioEnabled = prevStudio
    ;(config as any).beats = prevBeats
    giveawaysOff()
    setStudioStore(null)
    setImportStore(null)
    ;(config as any).virviDclDeployKey = prevDeployKey
    ;(config as any).virviDclParcelDeployKey = prevParcelKey
    setDclDirectory(null)
    setWorldsClient(null)
    setContractsChainClientForTest(null)
    setVaultChainClientForTest(null)
    ;(config as any).assistantEnabled = prevAssistant.enabled
    ;(config as any).assistantAudience = prevAssistant.audience
    ;(config as any).billingEnabled = prevAssistant.billing
    delete process.env.SCENE_CODE_AUDIENCE
    if (prevAssistant.creator === undefined) delete process.env.STRIPE_PRICE_CREATOR
    else process.env.STRIPE_PRICE_CREATOR = prevAssistant.creator
    setStripe(null)
    clearPlanPrices()
    await app.close()
  })

  async function walk(bearer: string) {
    const offenders: string[] = []
    for (const c of CASES) {
      const before = await snapshot(f)
      const [method] = c.route.split(' ')
      const res = await app.inject({ method: method as any, url: c.url(f), headers: { authorization: `Bearer ${bearer}` }, payload: c.body?.(f) })
      // Fastify's own 404 means the URL matched no route: the case is broken, not refused.
      if (res.statusCode === 404 && /^Route .* not found$/.test(res.json().message ?? '')) offenders.push(`${c.route} (${c.url(f)}) matched no route`)
      else if (![401, 403, 404].includes(res.statusCode)) offenders.push(`${c.route} (${c.url(f)}) → ${res.statusCode} ${res.body.slice(0, 120)}`)
      else if (JSON.stringify(await snapshot(f)) !== JSON.stringify(before)) offenders.push(`${c.route} (${c.url(f)}) → ${res.statusCode} but changed B's data`)
    }
    return offenders
  }

  it("A's account token cannot read or change any of B's resources", async () => {
    expect(await walk(tokenFor(f.a))).toEqual([])
  }, 30_000) // every route, each with a table snapshot: past 15 s on a loaded machine

  it("an API key for A cannot read or change any of B's resources", async () => {
    const res = await app.inject({ method: 'POST', url: '/api/keys', headers: { authorization: `Bearer ${tokenFor(f.a)}` }, payload: { name: 'A key' } })
    expect(res.statusCode).toBe(201)
    expect(await walk(res.json().key)).toEqual([])
  }, 30_000) // every route, each with a table snapshot: past 15 s on a loaded machine

  it("B's own token reads every GET case (the fixtures are real, so A's refusals are not misses)", async () => {
    const failed: string[] = []
    // (a pairing code or invite link case is a guess, so nobody's to read)
    for (const c of CASES.filter((c) => c.route.startsWith('GET ') && !c.route.includes('/hyperfy/') && !c.route.includes('/admin/') && !c.route.includes('/ar/pair/') && !c.route.includes('/invite-links/'))) {
      const res = await app.inject({ method: 'GET', url: c.url(f), headers: { authorization: `Bearer ${tokenFor(f.b)}` } })
      if (res.statusCode !== 200) failed.push(`${c.route} → ${res.statusCode}`)
    }
    expect(failed).toEqual([])
  })

  it("a trial that owns nothing cannot reach B's design or scene through any allowlisted route", async () => {
    const t = await createUser({ email: null })
    await db.update(users).set({ isTrial: true, trialLastActiveAt: new Date() }).where(eq(users.id, t.id))
    const { accessToken } = issueTrialSession(app, { id: t.id, displayName: t.displayName, role: 'creator', trialLastActiveAt: new Date() })
    const trialRoutes = new Set(((app as any).registeredRoutes as Array<{ method: string; url: string; trial: boolean }>).filter((r) => r.trial).map((r) => `${r.method} ${r.url}`))
    const own = new Set([
      'GET /api/studio/usage', 'POST /api/studio/designs', 'GET /api/studio/designs', 'GET /api/scenes',
      'GET /api/wizard/catalog', 'GET /api/wizard/options', 'GET /api/room-scans', 'GET /api/hyperfy/slots', 'GET /api/assets', 'GET /api/assets/categories',
      'POST /api/imports', 'GET /api/imports', 'GET /api/ar/devices', 'GET /api/scenes/deleted', 'GET /api/studio/defaults',
      'GET /api/notifications', 'GET /api/notifications/unread-count', 'GET /api/assistant/status',
      'GET /api/media/generate/config', 'POST /api/media/generate',
    ])
    const cases = CASES.filter((c) => trialRoutes.has(c.route))
    expect(new Set(cases.map((c) => c.route)).size).toBe(trialRoutes.size - own.size)
    const offenders: string[] = []
    for (const c of cases) {
      const before = await snapshot(f)
      const [method] = c.route.split(' ')
      const res = await app.inject({ method: method as any, url: c.url(f), headers: { authorization: `Bearer ${accessToken}` }, payload: c.body?.(f) })
      if (![403, 404].includes(res.statusCode)) offenders.push(`${c.route} → ${res.statusCode} ${res.body.slice(0, 120)}`)
      else if (JSON.stringify(await snapshot(f)) !== JSON.stringify(before)) offenders.push(`${c.route} → ${res.statusCode} but changed B's data`)
    }
    expect(offenders).toEqual([])
  })

  it('every collected route with a :param is walked or listed in NOT_CROSS_ACCOUNT', async () => {
    const covered = new Set([...CASES.map((c) => c.route), ...Object.keys(NOT_CROSS_ACCOUNT)])
    expect(paramRoutes(app).filter((k) => !covered.has(k))).toEqual([])
  })

  it('every CASES and NOT_CROSS_ACCOUNT entry is a registered route (no stale entries)', async () => {
    const keys = new Set(((app as any).registeredRoutes as Array<{ method: string; url: string }>).map((r) => `${r.method} ${r.url}`))
    expect([...CASES.map((c) => c.route), ...Object.keys(NOT_CROSS_ACCOUNT)].filter((k) => !keys.has(k))).toEqual([])
  })
})
