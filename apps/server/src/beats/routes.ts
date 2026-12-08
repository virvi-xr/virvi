import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { claimCodeFor, claimWithTicket, openClaimCode } from './claim-code.js'
import { checkScan, scanClaim } from './scan.js'
import { passQr } from './pass.js'
import { config } from '../config.js'
import { authenticate } from '../middleware/auth.js'
import { actorFromClaims } from '../auth/actor.js'
import { isAdminRequest } from '../auth/admin.js'
import { boundScene, fromParam } from '../auth/scene-from.js'
import {
  BeatError, assertBeatHost, beatAvailability, cancelBeat, checkoutBeat, createBeat, endBeatEarly, getBeat, listBeats, listScannableBeats, listClaimants, listSceneBeats, mayRunBeatsIn,
  quoteBeat, raiseBeatCap, releaseBeatMints, removeBeatClaim, sceneExists, updateBeat, type BeatCaller,
} from './service.js'
import { geocodeAddress, parseGeocodeBody } from './geocode.js'
import { TokenBucketLimiter } from '../analytics/limiter.js'
import { beatArcPdf, ensureBeatArc } from './arc.js'
import { MARKER_STYLES, type MarkerStyle } from '../ar/printfiles.js'
import { checkInBeat, claimBeat, currentBeat, stopTrackingBeat, trackBeat } from './visitor.js'
import walletBeatsRoutes, { WALLET_BEATS_ROUTE, collectionFor, walletsOf } from './collection.js'
import { fulfilOnRead } from './waiting.js'
import beatMetadataRoutes, { BEAT_CONTRACT_METADATA_ROUTE, BEAT_METADATA_ROUTE } from './metadata.js'
import { cancelMyReissueRequest, createReissueRequest, listMyReissueRequests, type ReissueCaller } from './reissue.js'
import { reconcileIndependentBeatMints } from './reconcile.js'
import { signInOf } from '../auth/wallet-blocks.js'

/** The request as the BEAT service sees it: the read and write rules live there (the creator, or `events.run`). */
export const beatCaller = async (request: FastifyRequest): Promise<BeatCaller> => ({
  userId: request.user.id, actor: actorFromClaims(request.user), admin: await isAdminRequest(request),
  passSceneId: request.user.kind === 'scene' ? request.user.sceneId ?? null : null,
})

/** Address lookups per user: 10 a minute. */
const GEOCODE_LIMIT = { capacity: 10, refillPerSec: 10 / 60 }

/**
 * BEAT host routes (LIV-11). Dark unless BEAT_ENABLED: every route but availability answers 404.
 * Who may do what is decided in the service (the creator, or `events.run` on the BEAT's scenes). Only the read routes take
 * a Decentraland scene pass (and only for a BEAT that includes the pass's scene); writes, list, create and availability
 * refuse every scene pass, and Hyperfy, AR and studio passes are refused everywhere (their `scenePass` flags stay unset).
 * Visitor routes (`/api/scenes/:sceneId/beat/...`) take a Decentraland scene pass bound to `:sceneId`, for a BEAT on that
 * scene (404 otherwise). The token metadata (metadata.ts) is public and skips `authenticate`.
 */
/** The one claim-code route that takes no sign-in. */
export const CLAIM_CODE_OPEN_ROUTE = '/api/beats/claim-code/open'

export default async function beatRoutes(app: FastifyInstance) {
  const geocodeLimiter = new TokenBucketLimiter()
  // Dark launch: before authenticate, so a signed-out caller can't tell the routes exist either
  app.addHook('onRequest', async (request, reply) => {
    if (!config.beats.enabled && request.routeOptions.url !== '/api/beats/availability') {
      return reply.status(404).send({ error: 'not_found', message: 'Not found.' })
    }
  })
  // The token metadata is public: the one route here that reads no bearer (still dark unless BEAT_ENABLED)
  await app.register(beatMetadataRoutes)
  // The public page of one wallet's BEATs (LIV-185): no bearer, and outside /api/beats, so it checks BEAT_ENABLED itself
  await app.register(walletBeatsRoutes)
  app.addHook('preHandler', async (request, reply) => {
    if (
      request.routeOptions.url === BEAT_METADATA_ROUTE ||
      request.routeOptions.url === BEAT_CONTRACT_METADATA_ROUTE ||
      request.routeOptions.url === WALLET_BEATS_ROUTE ||
      request.routeOptions.url === CLAIM_CODE_OPEN_ROUTE
    ) return
    await authenticate(request, reply)
  })
  app.addHook('onSend', async (request, reply, payload) => {
    if ((request.user || request.headers.authorization) && !reply.getHeader('Cache-Control')) {
      reply.header('Cache-Control', 'private, no-store')
    }
    return payload
  })

  // The claim page swaps a fresh door code for a 15-minute ticket (LIV-181): public, since the fresh code is the
  // permission; limited per address so codes can't be guessed at speed (they're signed anyway)
  const openLimiter = new TokenBucketLimiter()
  app.post<{ Body: { code?: unknown } }>(CLAIM_CODE_OPEN_ROUTE, async (request, reply) => {
    const limit = openLimiter.take(`ip:${request.ip}`, 1, 30, 0.5)
    if (!limit.ok) return reply.status(429).send({ error: 'rate_limited', message: 'Too many tries. Wait a moment.' })
    try {
      return reply
        .header('Cache-Control', 'no-store')
        .header('Pragma', 'no-cache')
        .send(await openClaimCode(request.body?.code))
    } catch (e) {
      return fail(reply, e)
    }
  })

  // Only the read routes take a scene pass. `boundScene` lets a Decentraland pass through; the service then holds it to
  // BEATs that include its scene (404 otherwise). Writes and the scene-less routes take none (403 scene_pass_not_allowed).
  const beatRead = { config: { scenePass: { sceneFrom: boundScene } } }
  const sceneScoped = { config: { scenePass: { sceneFrom: fromParam('sceneId') } } }

  const caller = beatCaller
  const body = (request: FastifyRequest) => (request.body && typeof request.body === 'object' ? request.body : {}) as Record<string, unknown>
  const fail = (reply: FastifyReply, e: unknown) => {
    if (e instanceof BeatError) return reply.status(e.status).send({ ...e.details, error: e.code, message: e.message })
    throw e
  }

  app.get('/api/beats/availability', async (request, reply) => reply.send(beatAvailability(await isAdminRequest(request))))

  // Suggests a venue pin from the address; the host can drag it. Own budget per user: Nominatim allows little.
  app.post('/api/beats/geocode', async (request, reply) => {
    const limit = geocodeLimiter.take(`geocode:${request.user.id}`, 1, GEOCODE_LIMIT.capacity, GEOCODE_LIMIT.refillPerSec)
    if (!limit.ok) return reply.status(429).send({ error: 'rate_limited', message: 'Too many address lookups. Try again in a minute.', retryAfter: Math.ceil(limit.retryAfterMs / 1000) })
    const parts = parseGeocodeBody(body(request))
    if (!parts) return reply.status(400).send({ error: 'bad_request', message: 'Give a country and a venue or an address.' })
    return reply.send({ pin: await geocodeAddress(parts) })
  })

  app.get('/api/beats', async (request, reply) => reply.send(await listBeats(await caller(request))))
  // The iPhone app's Hosting list: the BEATs the caller can scan attendees for now or soon
  app.get('/api/beats/scannable', async (request, reply) => reply.send(await listScannableBeats(await caller(request))))

  app.post('/api/beats', async (request, reply) => {
    try {
      return reply.status(201).send(await createBeat(await caller(request), body(request)))
    } catch (e) {
      return fail(reply, e)
    }
  })

  app.get<{ Params: { beatId: string } }>('/api/beats/:beatId', beatRead, async (request, reply) => {
    try {
      return reply.send(await getBeat(await caller(request), request.params.beatId))
    } catch (e) {
      return fail(reply, e)
    }
  })

  app.patch<{ Params: { beatId: string } }>('/api/beats/:beatId', async (request, reply) => {
    try {
      return reply.send(await updateBeat(await caller(request), request.params.beatId, body(request)))
    } catch (e) {
      return fail(reply, e)
    }
  })

  app.get<{ Params: { beatId: string } }>('/api/beats/:beatId/claimants', beatRead, async (request, reply) => {
    try {
      return reply.send(await listClaimants(await caller(request), request.params.beatId))
    } catch (e) {
      return fail(reply, e)
    }
  })

  // The in-person BEAT's printed ARC: host-only (no scene pass), made on first request
  app.get<{ Params: { beatId: string } }>('/api/beats/:beatId/arc', async (request, reply) => {
    try {
      await assertBeatHost(await caller(request), request.params.beatId)
      return reply.send({ code: (await ensureBeatArc(request.params.beatId)).code })
    } catch (e) {
      return fail(reply, e)
    }
  })

  app.get<{ Params: { beatId: string }; Querystring: { style?: unknown } }>('/api/beats/:beatId/arc/files', async (request, reply) => {
    try {
      await assertBeatHost(await caller(request), request.params.beatId)
      const style = request.query.style ?? 'normal'
      if (!MARKER_STYLES.includes(style as MarkerStyle)) return reply.status(400).send({ error: 'bad_request', message: 'Style is normal or inverted.' })
      const { pdf, code } = await beatArcPdf(request.params.beatId, style as MarkerStyle)
      return reply
        .header('content-type', 'application/pdf')
        .header('cache-control', 'private, no-store')
        .header('content-disposition', `attachment; filename="virvi-arc-${code}-beat${style === 'inverted' ? '-inverted' : ''}.pdf"`)
        .send(pdf)
    } catch (e) {
      return fail(reply, e)
    }
  })

  app.post<{ Params: { beatId: string } }>('/api/beats/:beatId/cancel', async (request, reply) => {
    try {
      return reply.send(await cancelBeat(await caller(request), request.params.beatId))
    } catch (e) {
      return fail(reply, e)
    }
  })

  app.post<{ Params: { beatId: string } }>('/api/beats/:beatId/end-early', async (request, reply) => {
    try {
      return reply.send(await endBeatEarly(await caller(request), request.params.beatId))
    } catch (e) {
      return fail(reply, e)
    }
  })

  // Show a claim code (LIV-181, method 2): the host's door screen asks for the current code every 30 seconds
  app.get<{ Params: { beatId: string } }>('/api/beats/:beatId/claim-code', async (request, reply) => {
    try {
      return reply
        .header('Cache-Control', 'private, no-store')
        .header('Pragma', 'no-cache')
        .send(await claimCodeFor(await caller(request), request.params.beatId))
    } catch (e) {
      return fail(reply, e)
    }
  })

  const requirePersonalAccount = (request: FastifyRequest, reply: FastifyReply): boolean => {
    const u = request.user
    if (u.kind !== 'account' || u.trial || u.via || u.viaApiKey || u.readOnlyKey || u.guest) {
      reply.status(403).send({ error: 'account_required', message: 'Sign in to your Virvi account to do this.' })
      return false
    }
    return true
  }

  // The attendee's claim, with the ticket the claim page got for a fresh door code
  app.post<{ Body: { ticket?: unknown; wallet?: unknown; consentVersion?: unknown } }>(
    '/api/beats/claim-code/claim',
    { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
    async (request, reply) => {
      if (!requirePersonalAccount(request, reply)) return reply
      try {
        return reply.send(await claimWithTicket({ id: request.user.id, verified: actorFromClaims(request.user).verified }, request.body ?? {}))
      } catch (e) {
        return fail(reply, e)
      }
    },
  )

  // Your BEAT pass (LIV-181): the signed-in person's QR code for the door, for when they have no wallet to show
  app.get('/api/beats/pass', async (request, reply) => {
    if (!requirePersonalAccount(request, reply)) return reply
    try {
      return reply
        .header('Cache-Control', 'private, no-store')
        .header('Pragma', 'no-cache')
        .send(await passQr(request.user.id))
    } catch (e) {
      return fail(reply, e)
    }
  })

  // Scan attendees (LIV-181): the host's staff scan an attendee's wallet QR code (or type a .eth name) at the door.
  // `check` says who a code is without claiming. Both can look a name up on Ethereum, so each person has a budget.
  const scanLimiter = new TokenBucketLimiter()
  const scanLimited = (request: FastifyRequest, reply: FastifyReply) => {
    const limit = scanLimiter.take(`scan:${request.user.id}`, 1, 60, 1)
    if (limit.ok) return false
    reply.status(429).send({ error: 'rate_limited', message: 'Too many scans at once. Wait a moment.' })
    return true
  }
  app.post<{ Params: { beatId: string }; Body: { code?: unknown } }>('/api/beats/:beatId/scan', async (request, reply) => {
    if (scanLimited(request, reply)) return reply
    try {
      return reply.send(await scanClaim(await caller(request), request.params.beatId, request.body?.code))
    } catch (e) {
      return fail(reply, e)
    }
  })
  app.post<{ Params: { beatId: string }; Body: { code?: unknown } }>('/api/beats/:beatId/scan/check', async (request, reply) => {
    if (scanLimited(request, reply)) return reply
    try {
      return reply.send(await checkScan(await caller(request), request.params.beatId, request.body?.code))
    } catch (e) {
      return fail(reply, e)
    }
  })

  // Host review: send held claims, or remove one before they go
  app.post<{ Params: { beatId: string } }>('/api/beats/:beatId/release', async (request, reply) => {
    try {
      return reply.send(await releaseBeatMints(await caller(request), request.params.beatId))
    } catch (e) {
      return fail(reply, e)
    }
  })

  // LIV-251: Reconcile tokens issued independently during a Virvi outage (verifies tx receipts / on-chain state)
  app.post<{ Params: { beatId: string } }>(
    '/api/beats/:beatId/reconcile-independent',
    { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } },
    async (request, reply) => {
      try {
        return reply.send(await reconcileIndependentBeatMints(await caller(request), request.params.beatId, body(request)))
      } catch (e) {
        return fail(reply, e)
      }
    },
  )

  app.delete<{ Params: { beatId: string; claimId: string } }>('/api/beats/:beatId/claims/:claimId', async (request, reply) => {
    try {
      return reply.send(await removeBeatClaim(await caller(request), request.params.beatId, request.params.claimId))
    } catch (e) {
      return fail(reply, e)
    }
  })

  // Payments: host-only, so no scene pass (403 scene_pass_not_allowed)
  app.get<{ Params: { beatId: string }; Querystring: { cap?: string; method?: string } }>('/api/beats/:beatId/quote', async (request, reply) => {
    try {
      return reply.send(await quoteBeat(await caller(request), request.params.beatId, request.query.cap, request.query.method))
    } catch (e) {
      return fail(reply, e)
    }
  })

  app.post<{ Params: { beatId: string } }>(
    '/api/beats/:beatId/checkout',
    { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } },
    async (request, reply) => {
    if (!requirePersonalAccount(request, reply)) return reply
    try {
      return reply.send(await checkoutBeat(await caller(request), request.params.beatId, body(request)))
    } catch (e) {
      return fail(reply, e)
    }
  })

  app.post<{ Params: { beatId: string } }>(
    '/api/beats/:beatId/cap',
    { config: { rateLimit: { max: 15, timeWindow: '1 minute' } } },
    async (request, reply) => {
    if (!requirePersonalAccount(request, reply)) return reply
    try {
      return reply.send(await raiseBeatCap(await caller(request), request.params.beatId, body(request)))
    } catch (e) {
      return fail(reply, e)
    }
  })

  // Reissue requests (reissue.ts): the signed-in account's own, for BEATs on a compromised wallet. Only a normal web
  // sign-in session (M6): never a scene, Studio, AR or Hyperfy pass, a trial or an API key, as for errors.ts reports
  const reissueCaller = (request: FastifyRequest, reply: FastifyReply): ReissueCaller | null => {
    const u = request.user
    if (u.kind !== 'account' || u.via || u.trial || u.viaApiKey || u.readOnlyKey || u.guest) {
      reply.status(403).send({ error: 'account_required', message: 'Sign in to your Virvi account on the web to do this.' })
      return null
    }
    return { userId: u.id, signIn: signInOf(u) }
  }
  app.get('/api/beats/reissue-requests', async (request, reply) => {
    const c = reissueCaller(request, reply)
    if (!c) return reply
    return reply.send(await listMyReissueRequests(c.userId))
  })

  app.post(
    '/api/beats/reissue-requests',
    { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } },
    async (request, reply) => {
    const c = reissueCaller(request, reply)
    if (!c) return reply
    try {
      return reply.status(201).send(await createReissueRequest(c, body(request)))
    } catch (e) {
      return fail(reply, e)
    }
  })

  app.delete<{ Params: { id: string } }>('/api/beats/reissue-requests/:id', async (request, reply) => {
    const c = reissueCaller(request, reply)
    if (!c) return reply
    try {
      return reply.send(await cancelMyReissueRequest(c, request.params.id))
    } catch (e) {
      return fail(reply, e)
    }
  })

  // The account's collection (LIV-185): the BEATs its linked wallets hold. A normal sign-in only, as for reissue requests
  app.get('/api/beats/collection', async (request, reply) => {
    const c = reissueCaller(request, reply)
    if (!c) return reply
    // A claim still waiting for a wallet that is already linked goes out now (best effort)
    await fulfilOnRead(c.userId)
    const wallets = await walletsOf(c.userId)
    return reply.send({ wallets, beats: await collectionFor(wallets, { includeClaimTimes: true, waitingFor: c.userId }) })
  })

  app.get<{ Params: { sceneId: string } }>('/api/scenes/:sceneId/beats', sceneScoped, async (request, reply) => {
    const { sceneId } = request.params
    if (!(await sceneExists(sceneId))) return reply.status(404).send({ error: 'not_found', message: 'Scene not found.' })
    const c = await caller(request)
    if (!(await mayRunBeatsIn(c, sceneId))) return reply.status(403).send({ error: 'forbidden', message: "You can't run events in this scene." })
    return reply.send(await listSceneBeats(c, sceneId))
  })

  // ── Visitors ───────────────────────────────────────────────────────────────

  /** The caller's pass is a scene pass bound to this scene (the middleware already refused one for another scene). */
  const inScene = (request: FastifyRequest, sceneId: string) => request.user.kind === 'scene' && request.user.sceneId === sceneId
  const sceneOnly = (reply: FastifyReply) => reply.status(403).send({ error: 'scene_pass_required', message: 'Do this from inside the scene.' })
  type VisitorReq = FastifyRequest<{ Params: { sceneId: string; beatId: string } }>
  /** The pass's platform: a scene pass is Decentraland's unless it says it came another way (Hyperfy's `via`). */
  const platformOf = (request: FastifyRequest) => ((request.user as { via?: string }).via ?? 'decentraland')

  app.get<{ Params: { sceneId: string } }>('/api/scenes/:sceneId/beat/current', sceneScoped, async (request, reply) => {
    if (!(await sceneExists(request.params.sceneId))) return reply.status(404).send({ error: 'not_found', message: 'Scene not found.' })
    try {
      return reply.send(await currentBeat(request.params.sceneId, request.user.id))
    } catch (e) {
      return fail(reply, e)
    }
  })

  app.post<{ Params: { sceneId: string; beatId: string } }>('/api/scenes/:sceneId/beat/:beatId/track', sceneScoped, async (request: VisitorReq, reply) => {
    const { sceneId, beatId } = request.params
    if (!inScene(request, sceneId)) return sceneOnly(reply)
    const { wallet, verified, displayName } = request.user
    try {
      const caller = { userId: request.user.id, wallet: wallet && verified === true ? wallet : null, signInName: displayName ?? null, platform: platformOf(request), ip: request.ip }
      return reply.send(await trackBeat(sceneId, beatId, caller, body(request).consentVersion))
    } catch (e) {
      return fail(reply, e)
    }
  })

  app.post<{ Params: { sceneId: string; beatId: string } }>('/api/scenes/:sceneId/beat/:beatId/checkin', sceneScoped, async (request: VisitorReq, reply) => {
    const { sceneId, beatId } = request.params
    if (!inScene(request, sceneId)) return sceneOnly(reply)
    try {
      // Platform and address as for a claim: a check-in may claim on its own (auto-claim, LIV-180)
      return reply.send(await checkInBeat(sceneId, beatId, { userId: request.user.id, platform: platformOf(request), ip: request.ip }))
    } catch (e) {
      return fail(reply, e)
    }
  })

  app.post<{ Params: { sceneId: string; beatId: string } }>('/api/scenes/:sceneId/beat/:beatId/claim', sceneScoped, async (request: VisitorReq, reply) => {
    const { sceneId, beatId } = request.params
    if (!inScene(request, sceneId)) return sceneOnly(reply)
    try {
      const { wallet, verified } = request.user
      return reply.send(await claimBeat(sceneId, beatId, { userId: request.user.id, platform: platformOf(request), ip: request.ip, wallet: wallet && verified === true ? wallet : null }))
    } catch (e) {
      return fail(reply, e)
    }
  })

  // Stopping acts only on the caller's own claim, so a signed-in account may do it too (as withdrawing a raffle entry)
  app.delete<{ Params: { sceneId: string; beatId: string } }>('/api/scenes/:sceneId/beat/:beatId/track', sceneScoped, async (request: VisitorReq, reply) => {
    try {
      await stopTrackingBeat(request.params.sceneId, request.params.beatId, request.user.id)
      return reply.status(204).send()
    } catch (e) {
      return fail(reply, e)
    }
  })
}
