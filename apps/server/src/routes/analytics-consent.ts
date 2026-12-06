import type { FastifyInstance, FastifyRequest } from 'fastify'
import { eq } from 'drizzle-orm'
import {
  DEFAULT_PRIVACY_BUTTON,
  isPrivacyDecision,
  locationKeyFor,
  resolvePrivacyButtonConfig,
  validateSceneRef,
  type PrivacyButtonConfig,
} from '@virvixr/shared'
import { db } from '../db/connection.js'
import { analyticsScenes, scenes, users } from '../db/schema.js'
import { hasDclAuthHeaders, verifyDclSignedFetch } from '../middleware/dcl-auth.js'
import { StaleConsentError, consentStatus, consentSubject, isWalletShaped, recordConsent } from '../analytics/consent.js'

const PLATFORMS = new Set(['decentraland', 'hyperfy', 'ar', 'web'])
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Resolve the effective in-scene Privacy button config (scene override → owner default → built-in default). */
async function resolveScenePrivacyButton(
  query: { sceneId?: string; realm?: string; baseParcel?: string; worldName?: string } | undefined,
  signer: string | null,
): Promise<PrivacyButtonConfig> {
  try {
    let virviSceneId: string | null =
      typeof query?.sceneId === 'string' && UUID_RE.test(query.sceneId) ? query.sceneId : null
    let fallbackOwnerId: string | null = null

    if (!virviSceneId && typeof query?.realm === 'string' && query.realm.trim()) {
      const ref = validateSceneRef({
        realm: query.realm,
        ...(typeof query.baseParcel === 'string' && query.baseParcel ? { baseParcel: query.baseParcel } : {}),
        ...(typeof query.worldName === 'string' && query.worldName ? { worldName: query.worldName } : {}),
      })
      if (ref) {
        const aScene = await db.query.analyticsScenes.findFirst({
          where: eq(analyticsScenes.locationKey, locationKeyFor(ref, signer)),
          columns: { virviSceneId: true, claimedByUserId: true },
        })
        if (aScene?.virviSceneId) virviSceneId = aScene.virviSceneId
        if (aScene?.claimedByUserId) fallbackOwnerId = aScene.claimedByUserId
      }
    }

    if (virviSceneId) {
      const sceneRow = await db.query.scenes.findFirst({
        where: eq(scenes.id, virviSceneId),
        columns: { privacyButton: true, ownerId: true },
      })
      if (sceneRow) {
        const ownerRow = await db.query.users.findFirst({
          where: eq(users.id, sceneRow.ownerId),
          columns: { privacyButtonDefault: true },
        })
        return resolvePrivacyButtonConfig(sceneRow.privacyButton, ownerRow?.privacyButtonDefault)
      }
    }

    if (fallbackOwnerId) {
      const ownerRow = await db.query.users.findFirst({
        where: eq(users.id, fallbackOwnerId),
        columns: { privacyButtonDefault: true },
      })
      return resolvePrivacyButtonConfig(null, ownerRow?.privacyButtonDefault)
    }
  } catch {
    // Non-fatal: fall back to built-in default so consent lookup never fails
  }
  return { ...DEFAULT_PRIVACY_BUTTON }
}

/** The request's verified wallet when it is a valid Decentraland signed fetch, else null (as /api/ingest decides). */
async function signerOf(request: FastifyRequest): Promise<string | null> {
  const headers = request.headers as Record<string, string | string[] | undefined>
  if (!hasDclAuthHeaders(headers)) return null
  try {
    return (await verifyDclSignedFetch(request.method, request.url.split('?')[0], headers)).walletAddress.toLowerCase()
  } catch {
    return null
  }
}

const visitorIdOf = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 && v.length <= 100 ? v : null)

/** An unsigned request may decide only for a guest id, never for a wallet (the collector then treats it as no decision). */
const signatureRequired = { error: 'signature_required', message: 'Sign the request to read or record a decision for a wallet.' }

/**
 * The scene visitor notice (GDPR notice): a visitor's decision on Virvi's analytics, one for every Virvi scene. Under the
 * scene's analytics auth, as /api/ingest: a signed fetch decides as its wallet, anything else as the visitor id it
 * sends (a guest). The analytics collector calls these; nothing here returns or logs a wallet or a visitor id.
 */
export default async function analyticsConsentRoutes(app: FastifyInstance) {
  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('Cache-Control', 'private, no-store')
    return payload
  })
  // warn: keep per-request logs (which include the client IP and the visitor id in the query) out of the logs
  const readOpts = { logLevel: 'warn' as const, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }
  const writeOpts = { logLevel: 'warn' as const, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }

  app.get<{ Querystring: { visitorId?: string; sceneId?: string; realm?: string; baseParcel?: string; worldName?: string } }>(
    '/api/analytics/consent',
    readOpts,
    async (request, reply) => {
      const signer = await signerOf(request)
      const visitorId = visitorIdOf(request.query?.visitorId)
      if (!signer && !visitorId) return reply.status(400).send({ error: 'visitorId is required' })
      if (!signer && isWalletShaped(visitorId!)) return reply.status(401).send(signatureRequired)
      const hasSceneQuery = Boolean(request.query?.sceneId || request.query?.realm)
      const status = await consentStatus(consentSubject(signer, signer ?? visitorId!))
      if (!hasSceneQuery) return reply.send(status)
      const privacyButton = await resolveScenePrivacyButton(request.query, signer)
      return reply.send({ ...status, privacyButton })
    },
  )

  app.post<{ Body: { decision?: unknown; version?: unknown; visitorId?: unknown; scene?: unknown; platform?: unknown } }>(
    '/api/analytics/consent', writeOpts, async (request, reply) => {
      const body = request.body && typeof request.body === 'object' ? request.body : {}
      if (!isPrivacyDecision(body.decision)) return reply.status(400).send({ error: 'decision must be accept or decline' })
      const signer = await signerOf(request)
      const visitorId = visitorIdOf(body.visitorId)
      if (!signer && !visitorId) return reply.status(400).send({ error: 'visitorId is required' })
      if (!signer && isWalletShaped(visitorId!)) return reply.status(401).send(signatureRequired)
      const subject = consentSubject(signer, signer ?? visitorId!)
      // Where it was given: the analytics location, when Virvi already knows it (never created from here)
      const ref = validateSceneRef(body.scene)
      const scene = ref
        ? await db.query.analyticsScenes.findFirst({ where: eq(analyticsScenes.locationKey, locationKeyFor(ref, signer)), columns: { id: true } })
        : undefined
      const platform = typeof body.platform === 'string' && PLATFORMS.has(body.platform) ? body.platform : 'decentraland'
      try {
        await recordConsent({ subject, decision: body.decision, version: body.version, sceneId: scene?.id ?? null, platform })
      } catch (err) {
        if (!(err instanceof StaleConsentError)) throw err
        return reply.status(400).send({ error: 'stale_version', message: err.message, ...(await consentStatus(subject)) })
      }
      return reply.send(await consentStatus(subject))
    },
  )
}
