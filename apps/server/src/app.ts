import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify'
import webhookRoutes from './routes/webhooks.js'
import oauthRoutes from './oauth/routes.js'
import mcpRoutes from './mcp/server.js'
import { schemaStatus } from './db/schema-check.js'
import fastifyCors from '@fastify/cors'
import fastifyStatic from '@fastify/static'
import fastifySwagger from '@fastify/swagger'
import fastifySwaggerUi from '@fastify/swagger-ui'
import { randomUUID } from 'node:crypto'
import { config } from './config.js'
import { withRawJson } from './http/raw-json.js'
import { buildTrustProxy } from './http/trust-proxy.js'
import { dashboardRedirect } from './http/dashboard-url.js'
import { isDocsPath, registerDocsSite, sendDocsNotFound } from './http/docs-site.js'
import { registerJwt } from './middleware/auth.js'
import { registerSecurityHeaders } from './middleware/security-headers.js'
import authRoutes from './routes/auth.js'
import emailVerificationRoutes from './routes/email-verification.js'
import termsRoutes from './routes/terms.js'
import privacyRoutes from './routes/privacy.js'
import walletAuthRoutes from './routes/wallet-auth.js'
import trialRoutes from './routes/trial.js'
import authHandoffRoutes from './routes/auth-handoff.js'
import setupRoutes from './routes/setup.js'
import adRoutes from './routes/ads.js'
import { analyticsClaimSignedRoutes } from './routes/analytics-claims.js'
import analyticsReadRoutes from './routes/analytics-read.js'
import sceneRoutes from './routes/scenes.js'
import sceneErrorRoutes from './routes/scene-errors.js'
import sceneStateRoutes from './routes/scene-state.js'
import sceneRuleRoutes from './routes/scene-rules.js'
import sceneRoleRoutes from './routes/scene-roles.js'
import remoteRoutes from './routes/remote.js'
import sceneLibraryRoutes from './routes/scene-library.js'
import { runStartupBackfill } from './library/scene-library.js'
import { moveMediaModels } from './library/move-media-models.js'
import eventRoutes from './routes/events.js'
import platformRoutes from './routes/platforms.js'
import sceneEventRoutes from './routes/scene-events.js'
import giveawayRoutes from './giveaways/routes.js'
import mediaRoutes from './routes/media.js'
import libraryFolderRoutes from './routes/library-folders.js'
import hookRoutes from './routes/hooks.js'
import assetRoutes from './routes/assets.js'
import catalogRoutes from './routes/catalog.js'
import deployRoutes from './routes/deploy.js'
import backupRoutes from './routes/backup.js'
import commandCenterRoutes from './routes/command-center.js'
import streamingRoutes from './routes/streaming.js'
import communityStreamRoutes from './routes/community-streams.js'
import externalEventRoutes from './routes/external-events.js'
import publicEventRoutes, { publicEvent, withEventMeta } from './routes/public-events.js'
import dmcaRoutes from './routes/dmca.js'
import { getHoldersNetworkInfo, HOLDERS_COLLECTION_ITEM_ID } from '@virvixr/shared'
import { buildProofProfileCacheVersion, loadProofOgCardInput, withProofProfileMeta } from './proof/og-card.js'
import { buildWelcomeDropMetaCopy, injectSocialMeta } from './og/cards.js'
import { getUserWelcomeDropStatus } from './proof/welcome-drop/service.js'
import { getLiveChallenge, getProofArtifactByShortCode } from './proof/service.js'
import { getPublicSnapshot } from './dcl-holders/snapshots.js'
import sceneCodeRoutes from './routes/scene-code.js'
import sceneCodeBuildRoutes from './routes/scene-code-build.js'
import billingRoutes from './routes/billing.js'
import payoutRoutes from './routes/payouts.js'
import companionUploadRoutes from './routes/companion-upload.js'
import organizationRoutes from './routes/organizations.js'
import apiKeyRoutes from './routes/api-keys.js'
import hyperfyWorldRoutes from './routes/hyperfy-worlds.js'
import hyperfyFeedRoutes from './routes/hyperfy-feed.js'
import hyperfyPairingRoutes from './routes/hyperfy-pairing.js'
import hyperfyAuthRoutes from './routes/hyperfy-auth.js'
import arDeviceRoutes from './routes/ar-devices.js'
import arDraftRoutes from './routes/ar-drafts.js'
import arSpaceRoutes from './routes/ar-spaces.js'
import arFeedRoutes from './routes/ar-feed.js'
import arBuilderRoutes from './routes/ar-builder.js'
import roomScanRoutes from './routes/room-scans.js'
import roomSetRoutes from './routes/room-sets.js'
import adminRoutes from './routes/admin.js'
import adminAdsRoutes from './routes/admin-ads.js'
import adminStudioRoutes from './routes/admin-studio.js'
import adminCostsRoutes from './routes/admin-costs.js'
import transparencyRoutes from './routes/transparency.js'
import adSpacesRoutes from './routes/ad-spaces.js'
import adCampaignRoutes from './routes/ad-campaigns.js'
import advertiserLeadRoutes from './routes/advertiser-leads.js'
import summitSignupRoutes from './routes/summit-signups.js'
import appLaunchSignupRoutes from './routes/app-launch-signups.js'
import downloadRoutes from './routes/downloads.js'
import welcomeBackRoutes from './routes/welcome-back.js'
import proofRoutes from './routes/proof.js'
import trustRoutes from './routes/trust.js'
import contractsRoutes from './routes/contracts.js'
import contractVaultRoutes from './routes/contract-vaults.js'
import sponsorshipsRoutes from './routes/sponsorships.js'
import beatContractsRoutes from './routes/beat-contracts.js'
import venueRoutes from './routes/venues.js'
import publicVenueRoutes from './routes/public-venues.js'
import cityBuildingRoutes from './routes/city-buildings.js'
import openMicRoutes from './routes/open-mic.js'
import ingestRoutes from './routes/ingest.js'
import analyticsConsentRoutes from './routes/analytics-consent.js'
import wizardRoutes from './routes/wizard.js'
import castPairing from './routes/cast-pairing.js'
import dclDestinationRoutes from './routes/dcl-destinations.js'
import studioWorkerRoutes from './routes/studio-worker.js'
import studioRoutes from './routes/studio.js'
import notificationRoutes from './routes/notifications.js'
import importBuildRoutes from './routes/import-build.js'
import importRoutes from './routes/imports.js'
import brandingRoutes from './routes/branding.js'
import presetScheduleRoutes from './routes/preset-schedules.js'
import raffleRoutes from './raffles/routes.js'
import beatRoutes from './beats/routes.js'
import appBeatRoutes from './beats/app-routes.js'
import { registerDeletedSceneGuard } from './auth/deleted-scene-guard.js'
import sceneDeleteRoutes from './routes/scene-delete.js'
import showingRoutes from './routes/showings.js'
import errorRoutes from './routes/errors.js'
import assistantRoutes from './routes/assistant.js'
import assistantShowRoutes from './routes/assistant-shows.js'
import adminErrorRoutes from './routes/admin-errors.js'
import statusRoutes from './routes/status.js'
import collectionRoutes from './routes/collection.js'
import dclHoldersRoutes from './routes/dcl-holders.js'
import onboardingRoutes from './routes/onboarding.js'
import accountExportRoutes from './routes/account-export.js'
import accountBackupRoutes from './routes/account-backups.js'
import listingReportRoutes from './routes/listing-reports.js'
import contentReportRoutes from './routes/content-reports.js'
import secondLifeRoutes from './routes/second-life.js'
import previewApprovalRoutes from './routes/preview-approvals.js'
import resoniteRoutes from './routes/resonite.js'
import interactivePackRoutes from './routes/interactive-packs.js'
import passkeyAuthRoutes from './routes/passkey-auth.js'
import adminBeatRoutes from './routes/admin-beats.js'
import continuityRoutes from './routes/continuity.js'
import { recordServerResponse } from './errors/record.js'
import { errorUserHash } from './errors/user-hash.js'
import { db } from './db/connection.js'
import { sql } from 'drizzle-orm'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { bearerMatches, register, httpRequestsTotal, httpRequestDurationSeconds } from './metrics.js'
import { globalRateKey, rateLimitExempt } from './http/rate-key.js'

/** The server release, reported by the API docs, /api/health and /api/instance. */
const SERVER_VERSION = '2.0.0'

/** `/api/v1/x?q` → `/api/x?q`. v1 is the API as it is today; a later v2 would get routes of its own. */
export function apiV1Rewrite(url: string): string {
  return url === '/api/v1' || url.startsWith('/api/v1/') || url.startsWith('/api/v1?') ? `/api${url.slice(7)}` : url
}

/**
 * A pairing code in the URL path is a credential (the API's /claim is polled, and every approve link and QR scan
 * loads the web page /pair/<code>): log the route shape, never the code.
 */
export const redactPairingCode = (url: string) =>
  url.replace(/^(\/api\/(?:v1\/)?(?:hyperfy|ar|sl)\/pair\/)[^/?#]+/, '$1:code').replace(/^(\/api\/(?:v1\/)?preview\/requests\/)[^/?#]+/, '$1:code').replace(/^(\/(?:pair\/(?:(?:headset|sl|preview)\/)?|s\/))[^/?#]+/, '$1:code')
    // Hyperfy signed BEAT QR code query param
    .replace(/^(\/api\/(?:v1\/)?hyperfy\/beat-qr\.png\?(?:[^#]*&)?c=)[^&#]*/, '$1:code')
    // a Design Studio invite link's token is its credential (LIV-159), the page's and the API's
    .replace(/^(\/(?:api\/(?:v1\/)?studio\/invite-links|studio\/invite)\/)[^/?#]+/, '$1:token')
    // ...and the sign-in page's `next` back to it, raw or encoded (the rest of that value goes with it)
    .replace(/([?&]next=(?:\/|%2F)studio(?:\/|%2F)invite(?:\/|%2F))[^&#]*/i, '$1:token')
    // the app sign-in and dashboard hand-off one-time codes, on the address the website returns them to
    .replace(/^(\/(?:app-signed-in|auth\/handoff)\/?\?(?:[^#]*&)?code=)[^&#]*/, '$1:code')
    // a social sign-in's provider code and state, and the website's hand-off code (LIV-258)
    .replace(/^(\/(?:api\/(?:v1\/)?auth\/[a-z]+\/callback|auth\/callback)\/?\?)[^#]*/, '$1:redacted')
    // Email verification, password reset, and org invite tokens in query strings
    .replace(/^(\/(?:api\/(?:v1\/)?auth\/verify-email|(?:auth\/)?(?:verify-email|reset-password|invite))\/?\?(?:[^#]*&)?token=)[^&#]*/, '$1:token')
    // Virvi Proof challenge codes and short proof reference codes (LIV-270, LIV-273)
    .replace(/^(\/(?:api\/(?:v1\/)?proof\/(?:challenges|artifacts)|proof\/(?:challenge|v))\/)[^/?#]+/, '$1:code')
    // Revocable split-contract & creator-vault share tokens in API paths and web query strings
    .replace(/^(\/api\/(?:v1\/)?contracts\/(?:public\/share|vaults\/public)\/)[^/?#]+/, '$1:token')
    .replace(/^(\/contracts\/(?:share|vault)\/?\?(?:[^#]*&)?t=)[^&#]*/, '$1:token')
    // Companion phone-to-world bearer upload codes (/u/<code> and /api/upload/<code>/...)
    .replace(/^(\/(?:api\/(?:v1\/)?upload|u)\/)[^/?#]+/, '$1:code')
    // Welcome-back & Summit VIP redemption codes in API paths and web query strings
    .replace(/^(\/api\/(?:v1\/)?welcome-back\/)[^/?#]+/, '$1:code')
    .replace(/^(\/(?:welcome-back|vip)\/?\?(?:[^#]*&)?code=)[^&#]*/, '$1:code')
    // Signed Discord OAuth link tokens
    .replace(/^(\/api\/(?:v1\/)?auth\/discord\/?\?(?:[^#]*&)?linkToken=)[^&#]*/, '$1:token')
    // BEAT door claim codes in query strings (/claim?c=<code>)
    .replace(/^(\/claim\/?\?(?:[^#]*&)?c=)[^&#]*/, '$1:code')

/** The response header carrying the request ID (Fastify's genReqId) */
export const REQUEST_ID_HEADER = 'x-request-id'

/** The metric label for a request no route matched (404s, the SPA fallback): fixed, so a url never becomes a label. */
export const UNMATCHED_ROUTE = 'unmatched'

// Same fields as Fastify's default req serializer, with the url redacted.
function serializeReq(request: FastifyRequest) {
  return {
    method: request.method,
    url: redactPairingCode(request.url ?? ''),
    host: request.host,
    remoteAddress: request.ip,
    remotePort: request.socket?.remotePort,
  }
}

export interface BuildAppOptions {
  rateLimit?: boolean
  /** Set false to skip the startup data jobs (scene library backfill, moving models out of media) (tests). */
  backfill?: boolean
  logger?: boolean
  /** Test hook: capture log output. */
  logStream?: { write(msg: string): void }
}

/**
 * Next.js static export (`output: 'export'` + `trailingSlash: true`) fetches `<route>/index.txt`
 * with `RSC: 1` for client-side navigation. When an open tab from an earlier deploy clicks a
 * `<Link>`, Next.js detects the build-ID mismatch and falls back to `doMpaNavigation(res.url)`,
 * sending the browser directly to `/<route>/index.txt` (e.g. `https://virvi.io/proof/index.txt`).
 * Redirect browser document navigations cleanly back to `/<route>/` (stripping `_rsc`), while
 * leaving real Next.js `RSC: 1` flight fetches untouched.
 */
export function rscBrowserRedirectTarget(
  rawUrl: string,
  headers: Record<string, string | string[] | undefined>,
): string | null {
  // Only Next.js's client router sends `RSC: 1`; every other request for `*/index.txt`
  // or `*/__next.*.txt` (browser navigation, stale-tab MPA fallback, crawler, copy-pasted link)
  // should land on the clean HTML page route instead of raw RSC flight text.
  if (headers.rsc === '1') return null

  const qIdx = rawUrl.indexOf('?')
  const pathname = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx)
  if (pathname.startsWith('/api/') || pathname.startsWith('/docs/')) return null
  if (!/\/(?:index|__next\.[^/]+)\.txt\/?$/.test(pathname)) return null

  const cleanPath = pathname.replace(/\/(?:index|__next\.[^/]+)\.txt\/?$/, '/')
  if (!cleanPath.startsWith('/') || cleanPath.startsWith('//')) return null

  if (qIdx === -1) return cleanPath
  const params = new URLSearchParams(rawUrl.slice(qIdx + 1))
  params.delete('_rsc')
  const qs = params.toString()
  return qs ? `${cleanPath}?${qs}` : cleanPath
}

export async function buildApp(opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger === false ? false : { level: config.logLevel, serializers: { req: serializeReq }, ...(opts.logStream ? { stream: opts.logStream } : {}) },
    trustProxy: buildTrustProxy(config.trustProxyHops), // request.ip = real client behind trusted proxy (per-IP ingest limits)
    genReqId: () => randomUUID(),
    bodyLimit: config.maxUploadSize, // default 100MB, set MAX_UPLOAD_MB to override
    // LIV-39: /api/v1/... is the versioned name for today's API, served by the same routes (and their checks)
    rewriteUrl: (req) => apiV1Rewrite(req.url ?? '/'),
  })

  // CORS: any origin, never credentials. Every API caller (the dashboard, a Hyperfy HUD in someone's world) sends a bearer
  // token or a secret in the request itself; no route reads a cookie, so no origin can ride on a browser's ambient login.
  await app.register(fastifyCors, {
    origin: true,
    credentials: false,
    exposedHeaders: [REQUEST_ID_HEADER, 'Retry-After', 'X-RateLimit-Limit', 'X-RateLimit-Remaining', 'X-RateLimit-Reset'], // the web app joins its error reports & upload queue backoff to the server's headers
  })

  // Global HTTP security headers (CSP, HSTS, X-Frame-Options, nosniff, Referrer-Policy, Permissions-Policy)
  registerSecurityHeaders(app)

  // LIV-66: every response carries its request ID; every 5xx is recorded with it (and the exception behind it)
  app.addHook('onRequest', async (request, reply) => {
    reply.header(REQUEST_ID_HEADER, request.id)
  })
  app.addHook('onError', async (request, _reply, error) => {
    ;(request as { thrownError?: unknown }).thrownError = error
  })
  app.addHook('onResponse', async (request, reply) => {
    if (reply.statusCode < 500 || request.url.startsWith('/api/errors')) return
    const u = request.user as { id?: string; kind?: string; orgId?: string | null; via?: string } | undefined
    const counted = u?.id && !u.via && (u.kind === 'account' || u.kind === 'trial')
    recordServerResponse({
      status: reply.statusCode,
      method: request.method,
      routeTemplate: request.routeOptions?.url || UNMATCHED_ROUTE,
      requestId: request.id,
      userHash: counted ? errorUserHash(u.id!) : null,
      orgId: counted ? u.orgId ?? null : null,
    }, (request as { thrownError?: unknown }).thrownError)
  })

  // Rate limiting (global): everything except reads of the dashboard's own files, uploads and well-known files, or a
  // couple of page loads (every script chunk, icon and thumbnail) would use up a person's whole minute (rateLimitExempt).
  if (opts.rateLimit !== false) {
    await app.register(import('@fastify/rate-limit'), {
      max: config.rateLimitMax,
      timeWindow: '1 minute',
      allowList: (request) => rateLimitExempt(request),
      // Per signed-in account, else per address (venue Wi-Fi puts every visitor on one address); a route's own limit
      // that names no key stays per address (globalRateKey)
      keyGenerator: (request) => globalRateKey(app, request),
      errorResponseBuilder: (_request, context) => ({
        statusCode: context.statusCode,
        error: 'Too Many Requests',
        message: `Rate limit exceeded, retry in ${context.after}`,
        retryAfter: Math.max(1, Math.ceil(context.ttl / 1000)),
      }),
    })
  }

  // JWT
  await registerJwt(app, config.jwtSecret)

  // Every route, with whether it declares a scene-pass resolver and takes Hyperfy or AR passes (AR from a personal headset only) (the scene-pass guard test walks these).
  const registeredRoutes: Array<{ method: string; url: string; scenePass: boolean; hyperfy: boolean; ar: boolean; arPersonal: boolean; trial: boolean }> = []
  app.addHook('onRoute', (r) => {
    const methods = Array.isArray(r.method) ? r.method : [r.method]
    const sp = (r.config as { scenePass?: { hyperfy?: boolean; ar?: boolean | 'personal' } } | undefined)?.scenePass
    for (const m of methods) if (m !== 'HEAD' && m !== 'OPTIONS') registeredRoutes.push({ method: m, url: r.url, scenePass: !!sp, hyperfy: !!sp?.hyperfy, ar: !!sp?.ar, arPersonal: sp?.ar === 'personal', trial: !!(r.config as { trial?: boolean } | undefined)?.trial })
  })
  app.decorate('registeredRoutes', registeredRoutes)
  // LIV-83: routes naming a deleted scene answer 404 (after authenticate)
  registerDeletedSceneGuard(app)

  // Swagger / OpenAPI docs
  await app.register(fastifySwagger, {
    openapi: {
      info: {
        title: 'Virvi API',
        description: 'Virvi API',
        version: SERVER_VERSION,
      },
      servers: [{ url: config.publicUrl }],
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            bearerFormat: 'JWT',
            description: 'JWT access token or API key (virvi_...)',
          },
        },
      },
      security: [{ bearerAuth: [] }],
    },
  })

  await app.register(fastifySwaggerUi, {
    routePrefix: '/api/docs',
  })

  console.log('[virvi-server] API docs available at /api/docs')

  // ── API Routes ───────────────────────────────────────────────────────────
  // Auth routes. Credential-guessing routes (login, register, password reset/change, wallet verify) set their own
  // CREDENTIAL_RATE_LIMIT and trial start sets its own: a scope onRoute default would run after @fastify/rate-limit's
  // root hook and never apply (LIV-136).
  await app.register(async (scope) => {
    // /api/auth/platform checks the signed body hash against request.rawBody
    withRawJson(scope)
    await scope.register(authRoutes)
    await scope.register(emailVerificationRoutes)
    await scope.register(termsRoutes)
    await scope.register(privacyRoutes)
    await scope.register(walletAuthRoutes)
    await scope.register(trialRoutes)
    await scope.register(authHandoffRoutes)
  })
  // Ad serve/events are DCL signed fetches: the signed body hash is checked against request.rawBody
  await app.register(async (scope) => {
    withRawJson(scope)
    await scope.register(adRoutes)
  })
  await app.register(sceneRoutes)
  await app.register(sceneErrorRoutes)
  await app.register(sceneStateRoutes)
  await app.register(sceneRuleRoutes)
  await app.register(sceneDeleteRoutes)
  await app.register(sceneRoleRoutes)
  await app.register(remoteRoutes)
  await app.register(sceneLibraryRoutes)
  await app.register(presetScheduleRoutes)
  await app.register(raffleRoutes)
  await app.register(beatRoutes)
  // The Virvi app's BEAT writes carry an App Attest assertion over the exact body, so they keep request.rawBody
  await app.register(async (scope) => {
    withRawJson(scope)
    await scope.register(appBeatRoutes)
  })
  await app.register(showingRoutes)
  if (opts.backfill !== false) {
    // Then move 3D models still in Images & Video to 3D Models (LIV-132): every boot, a no-op once none are left
    runStartupBackfill()
      .catch((err) => app.log.warn({ err }, 'scene library backfill failed'))
      .then(() => moveMediaModels())
      .then((n) => { if (n.moved || n.dropped || n.failed) app.log.info(n, 'moved 3D models from media to the asset library') })
      .catch((err) => app.log.warn({ err }, 'moving 3D models out of media failed'))
  }
  await app.register(analyticsClaimSignedRoutes)
  await app.register(setupRoutes)
  await app.register(analyticsReadRoutes)
  await app.register(eventRoutes)
  await app.register(platformRoutes)
  await app.register(sceneEventRoutes)
  await app.register(giveawayRoutes)
  await app.register(mediaRoutes)
  await app.register(libraryFolderRoutes)
  await app.register(hookRoutes)
  await app.register(assetRoutes)
  await app.register(catalogRoutes)
  await app.register(deployRoutes)
  await app.register(backupRoutes)
  await app.register(commandCenterRoutes)
  await app.register(streamingRoutes)
  await app.register(communityStreamRoutes)
  await app.register(externalEventRoutes)
  await app.register(publicEventRoutes)
  await app.register(dmcaRoutes)
  await app.register(sceneCodeRoutes)
  await app.register(sceneCodeBuildRoutes)
  // Stripe signs the exact raw body, so billing keeps request.rawBody too
  await app.register(async (scope) => {
    withRawJson(scope)
    await scope.register(billingRoutes)
  })
  await app.register(payoutRoutes)
  await app.register(companionUploadRoutes)
  await app.register(organizationRoutes)
  await app.register(apiKeyRoutes)
  await app.register(hyperfyWorldRoutes)
  await app.register(hyperfyFeedRoutes)
  await app.register(hyperfyPairingRoutes)
  await app.register(hyperfyAuthRoutes)
  await app.register(arSpaceRoutes)
  await app.register(arFeedRoutes)
  await app.register(arBuilderRoutes)
  await app.register(arDeviceRoutes)
  await app.register(arDraftRoutes)
  await app.register(roomScanRoutes)
  await app.register(roomSetRoutes)
  await app.register(adminRoutes)
  await app.register(adminAdsRoutes)
  await app.register(adminStudioRoutes)
  await app.register(adminCostsRoutes)
  await app.register(transparencyRoutes)
  await app.register(adSpacesRoutes)
  await app.register(adCampaignRoutes)
  await app.register(advertiserLeadRoutes)
  await app.register(summitSignupRoutes)
  await app.register(appLaunchSignupRoutes)
  await app.register(downloadRoutes)
  await app.register(welcomeBackRoutes)
  await app.register(proofRoutes, { prefix: '/api/proof' })
  await app.register(trustRoutes, { prefix: '/api/trust' })
  await app.register(contractsRoutes)
  await app.register(contractVaultRoutes)
  await app.register(sponsorshipsRoutes)
  await app.register(beatContractsRoutes)
  await app.register(venueRoutes)
  await app.register(publicVenueRoutes)
  await app.register(cityBuildingRoutes)
  await app.register(openMicRoutes)
  await app.register(ingestRoutes)
  await app.register(analyticsConsentRoutes)
  await app.register(wizardRoutes)
  await app.register(dclDestinationRoutes)
  await app.register(castPairing)
  await app.register(studioWorkerRoutes)
  await app.register(studioRoutes)
  await app.register(notificationRoutes)
  await app.register(importBuildRoutes)
  await app.register(importRoutes)
  await app.register(errorRoutes)
  await app.register(assistantRoutes)
  await app.register(assistantShowRoutes)
  await app.register(adminErrorRoutes)
  await app.register(statusRoutes)
  await app.register(collectionRoutes)
  await app.register(dclHoldersRoutes)
  await app.register(onboardingRoutes)
  await app.register(accountExportRoutes)
  await app.register(accountBackupRoutes)
  await app.register(listingReportRoutes)
  await app.register(contentReportRoutes)
  await app.register(secondLifeRoutes)
  await app.register(previewApprovalRoutes)
  await app.register(resoniteRoutes)
  await app.register(interactivePackRoutes)
  await app.register(passkeyAuthRoutes)
  await app.register(adminBeatRoutes)
  await app.register(continuityRoutes)

  // GET /api/instance (mode, version, branding) and the admin branding routes
  await app.register(brandingRoutes, { version: SERVER_VERSION })
  await app.register(mcpRoutes, { version: SERVER_VERSION })
  await app.register(oauthRoutes)
  await app.register(webhookRoutes)

  // Health check
  app.get('/api/health', async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    let postgresStatus = 'ok'
    try {
      await db.execute(sql`SELECT 1`)
    } catch (err) {
      request.log.error(err, 'health check postgres error')
      postgresStatus = 'error'
    }

    let redisStatus: string
    if (config.useRedisPresence && config.redisUrl) {
      redisStatus = 'configured'
    } else {
      redisStatus = 'not_configured'
    }

    const isHealthy = postgresStatus === 'ok'

    const body = {
      status: isHealthy ? 'ok' : 'degraded',
      mode: config.mode,
      version: SERVER_VERSION,
      timestamp: new Date().toISOString(),
      checks: {
        postgres: postgresStatus,
        redis: redisStatus,
        storage: config.storageProvider,
        // Every table and column schema.ts declares exists; reported, not failed on, so a deploy still goes out
        schema: postgresStatus === 'ok' ? await schemaStatus() : 'unknown',
      },
      uptime: process.uptime(),
    }

    return reply.status(isHealthy ? 200 : 503).send(body)
  })

  // ── Prometheus Metrics ─────────────────────────────────────────────────────
  if (config.metricsEnabled) {
    // Request counting & duration hooks (skip /metrics to avoid recursion)
    app.addHook('onRequest', async (request) => {
      if (request.url === '/metrics') return
      ;(request as any).__metricsStart = process.hrtime.bigint()
    })

    app.addHook('onResponse', async (request, reply) => {
      if (request.url === '/metrics') return
      const start: bigint | undefined = (request as any).__metricsStart
      const route = request.routeOptions?.url || UNMATCHED_ROUTE
      const method = request.method
      const statusCode = String(reply.statusCode)

      httpRequestsTotal.inc({ method, route, status_code: statusCode })

      if (start !== undefined) {
        const durationNs = Number(process.hrtime.bigint() - start)
        httpRequestDurationSeconds.observe({ method, route }, durationNs / 1e9)
      }
    })

    // Only with METRICS_TOKEN, sent as `Authorization: Bearer <token>`: the metrics name routes, traffic and
    // internals, so they are never public. Without a token they are counted but not served.
    const metricsToken = config.metricsToken
    if (metricsToken) {
      app.get('/metrics', async (request, reply) => {
        reply.header('Cache-Control', 'private, no-store')
        if (!bearerMatches(request.headers.authorization, metricsToken)) return reply.status(401).send({ error: 'unauthorized' })
        const metrics = await register.metrics()
        return reply.type(register.contentType).send(metrics)
      })
      console.log(`[virvi-server] Prometheus metrics at /metrics (METRICS_TOKEN required)`)
    } else {
      console.warn(`[virvi-server] Metrics are on but not served: set METRICS_TOKEN to scrape /metrics`)
    }
  }

  // ── Serve uploaded media files (local storage) ────────────────────────
  // Independent of the dashboard build: local dev runs the dashboard separately but still needs its uploads served
  const uploadsPath = resolve(process.env.LOCAL_STORAGE_PATH || './uploads')
  if (existsSync(uploadsPath)) {
    await app.register(fastifyStatic, {
      root: uploadsPath,
      prefix: '/uploads/',
      decorateReply: false,
      // Files are served with the type they were stored as; browsers must not guess another (e.g. HTML from an image)
      setHeaders: (reply) => {
        reply.header('X-Content-Type-Options', 'nosniff')
        reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; sandbox")
      },
    })
  }

  // Android app links: claims virvi.io/s/<code> for the Quest app. Registered before the static handler and SPA
  // fallback so neither answers it. No fingerprints yet means [], so nothing claims links before the app is signed.
  app.get('/.well-known/assetlinks.json', (_request, reply) => {
    const fingerprints = config.androidCertSha256
    return reply.type('application/json').send(fingerprints.length === 0 ? [] : [{
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: config.androidAppPackage,
        sha256_cert_fingerprints: fingerprints,
      },
    }])
  })

  // Apple universal links: claims virvi.io/s/<code> and the sign-in hand-off address (/app-signed-in, where the website
  // returns the one-time code to the app) for the iPhone app. Same placement as assetlinks.json.
  app.get('/.well-known/apple-app-site-association', (_request, reply) => {
    const appIDs = config.appleAppIds
    return reply.type('application/json').send({
      applinks: { details: appIDs.length === 0 ? [] : [{ appIDs, components: [{ '/': '/s/*' }, { '/': '/app-signed-in' }, { '/': '/app-signed-in/' }] }] },
      // The app's sign-in sheet (ASWebAuthenticationSession's https callback) is only given its callback for a domain
      // the app holds as webcredentials
      webcredentials: { apps: appIDs },
    })
  })

  // Old links may point at the API host. Send page visits back to the same origin
  // that holds browser sign-in state, including stale Next.js index.txt navigations.
  const toDashboard = dashboardRedirect(config.publicUrl, config.webAppUrl)
  app.addHook('onRequest', async (request, reply) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return
    if (request.headers.upgrade || request.headers.rsc === '1') return
    const page = rscBrowserRedirectTarget(request.url, request.headers)
    const target = toDashboard(request.host, page ?? request.url) ?? page
    if (target) {
      reply.header('Cache-Control', 'no-store')
      reply.header('Referrer-Policy', 'no-referrer')
      reply.header('Vary', 'RSC, Next-Router-State-Tree, Next-Router-Prefetch, Accept, Sec-Fetch-Dest')
      return reply.redirect(target, 302)
    }
  })

  // ── Docs (/docs, plus /llms.txt for agents) ───────────────────────────
  const docsServed = await registerDocsSite(app, config.docsDir, config.webAppUrl)
  console.log(`[virvi-server] Docs ${docsServed ? `served at /docs from ${resolve(config.docsDir)}` : `not built (${resolve(config.docsDir)})`}`)

  // ── Static Dashboard ─────────────────────────────────────────────────────
  const dashboardPath = resolve(config.dashboardDir)
  console.log(`[virvi-server] Dashboard path: ${dashboardPath} (exists: ${existsSync(dashboardPath)})`)
  if (existsSync(dashboardPath)) {
    console.log(`[virvi-server] Serving dashboard from ${dashboardPath}`)
    await app.register(fastifyStatic, {
      root: dashboardPath,
      prefix: '/',
      // The hand-off page URL carries a single-use sign-in code: never leak it via Referer.
      // Next.js static-export RSC `.txt` payloads must never be cached across `RSC: 1` vs document navigations.
      setHeaders: (reply, path) => {
        if (path.includes('/auth/handoff')) reply.header('Referrer-Policy', 'no-referrer')
        if (/(?:\/|^)(?:index|__next\.[^/]+)\.txt$/.test(path)) {
          reply.header('Cache-Control', 'no-store')
          reply.header('Vary', 'RSC, Next-Router-State-Tree, Next-Router-Prefetch, Accept, Sec-Fetch-Dest')
        }
      },
    })

    // Companion upload links (/u/<code>): the static export has one page for every code, at u/_/
    app.get('/u/:code', (_request, reply) => reply.sendFile('u/_/index.html'))
    app.get('/u/:code/', (_request, reply) => reply.sendFile('u/_/index.html'))
    // A wallet's public BEATs page (/w/<address>, LIV-185): one exported page for every address, at w/_/. '/w/' itself
    // (an empty address) is the BEAT lookup page, and so are its RSC payload and index.html.
    const walletPage = (request: { params: unknown }, reply: { sendFile: (f: string) => unknown }) => {
      const a = (request.params as { address?: string }).address
      return reply.sendFile(!a || a === 'index.html' ? 'w/index.html' : a === 'index.txt' ? 'w/index.txt' : 'w/_/index.html')
    }
    // What's on (LIV-244): /whats-on/ is its own page; /whats-on/<id> is one exported page for every event, at
    // whats-on/_/, sent with that event's own title and preview tags (a missing or private one gets the generic page)
    const eventPage = async (request: { params: unknown }, reply: { sendFile: (f: string) => unknown; type: (t: string) => { send: (b: string) => unknown } }) => {
      const id = (request.params as { id?: string }).id
      if (!id || id === 'index.html') return reply.sendFile('whats-on/index.html')
      if (id === 'index.txt') return reply.sendFile('whats-on/index.txt')
      if (id === 'submit') return reply.sendFile('whats-on/submit/index.html')
      if (id.length > 128) return reply.sendFile('whats-on/_/index.html')
      const file = resolve(dashboardPath, 'whats-on/_/index.html')
      const event = existsSync(file) ? await publicEvent(id).catch(() => null) : null
      if (!event) return reply.sendFile('whats-on/_/index.html')
      return reply.type('text/html; charset=utf-8').send(withEventMeta(readFileSync(file, 'utf8'), event, `${config.webAppUrl.replace(/\/$/, '')}/whats-on/${encodeURIComponent(id)}/`))
    }
    app.get('/whats-on/:id', eventPage)
    app.get('/whats-on/:id/', eventPage)
    app.get('/w/:address', walletPage)
    app.get('/w/:address/', walletPage)
    // Design Studio pages (/studio/<designId>): one exported page for every design, at studio/_/
    // '/studio/' itself also matches here with an empty id (the designs list), and so does the list's RSC payload,
    // /studio/index.txt, which the client router fetches, and /studio/index.html. /studio/checkout/ is its own page.
    const studioPage = (request: { params: unknown }, reply: { sendFile: (f: string) => unknown }) => {
      const id = (request.params as { designId?: string }).designId
      return reply.sendFile(!id || id === 'index.html' ? 'studio/index.html' : id === 'index.txt' ? 'studio/index.txt'
        : id === 'checkout' ? 'studio/checkout/index.html'
        : id === 'creator' ? 'studio/creator/index.html' : 'studio/_/index.html')
    }
    app.get('/studio/:designId', studioPage)
    app.get('/studio/:designId/', studioPage)
    // A design's invite link (/studio/invite/<token>, LIV-159): one exported page for every token, at studio/invite/_/
    app.get('/studio/invite/:token', (_request, reply) => reply.sendFile('studio/invite/_/index.html'))
    app.get('/studio/invite/:token/', (_request, reply) => reply.sendFile('studio/invite/_/index.html'))

    // AR space pages (/s/<code>): the static export has one page for every code, at s/_/
    app.get('/s/:code', (_request, reply) => reply.sendFile('s/_/index.html'))
    app.get('/s/:code/', (_request, reply) => reply.sendFile('s/_/index.html'))

    // A venue's public booking page (/venues/<slug>): one exported page for every venue, at venues/_/
    app.get('/venues/:slug', (_request, reply) => reply.sendFile('venues/_/index.html'))
    app.get('/venues/:slug/', (_request, reply) => reply.sendFile('venues/_/index.html'))

    // Item / NFT Holders shareable eligibility page (/holders/<slug>, LIV-332): one exported page at holders/_/,
    // enriched with per-snapshot Open Graph / Twitter / iMessage social card metadata.
    const holdersPage = async (
      request: { params: unknown },
      reply: { sendFile: (f: string) => unknown; type: (t: string) => { send: (b: string) => unknown } },
    ) => {
      const slug = (request.params as { slug?: string }).slug
      const file = resolve(dashboardPath, 'holders/_/index.html')
      if (!slug || slug === '_' || !existsSync(file)) return reply.sendFile('holders/_/index.html')
      const snap = await getPublicSnapshot(slug).catch(() => null)
      if (!snap) return reply.sendFile('holders/_/index.html')
      const baseOrigin = config.proof.issuer.replace(/\/$/, '')
      const encodedSlug = encodeURIComponent(snap.slug)
      const netInfo = getHoldersNetworkInfo(snap.network)
      const itemLabel =
        snap.itemName ??
        snap.collectionName ??
        (snap.itemId === HOLDERS_COLLECTION_ITEM_ID
          ? `${snap.contractAddress.slice(0, 6)}…${snap.contractAddress.slice(-4)}`
          : `Item #${snap.itemId}`)
      return reply.type('text/html; charset=utf-8').send(
        injectSocialMeta(readFileSync(file, 'utf8'), {
          pageTitle: `${snap.title} · Virvi Eligibility Check`,
          ogTitle: `${snap.title} — ${snap.walletCount.toLocaleString('en-US')} Qualifying Wallets`,
          description: `Check whether your wallet qualifies for ${itemLabel} (${netInfo.shortLabel}) on this frozen Virvi allowlist snapshot. Privacy-preserving lookup.`,
          pageUrl: `${baseOrigin}/holders/${encodedSlug}/`,
          ogImageUrl: `${baseOrigin}/api/public/dcl-holders/${encodedSlug}/og.png`,
          imageAlt: `${snap.title} eligibility check card (${snap.walletCount} qualifying wallets)`,
          siteName: 'Virvi',
          themeColor: '#6366f1',
        }),
      )
    }
    app.get('/holders/:slug', holdersPage)
    app.get('/holders/:slug/', holdersPage)

    // Open Mic performer sign-up & backstage pages (/open-mic/<sessionId>, LIV-288)
    app.get('/open-mic/:sessionId', (_request, reply) => reply.sendFile('open-mic/_/index.html'))
    app.get('/open-mic/:sessionId/', (_request, reply) => reply.sendFile('open-mic/_/index.html'))

    // Headset pairing approval links (/pair/headset/<code>): own page at pair/headset/_/
    app.get('/pair/headset/:code', (_request, reply) => reply.sendFile('pair/headset/_/index.html'))
    app.get('/pair/headset/:code/', (_request, reply) => reply.sendFile('pair/headset/_/index.html'))

    // Virvi Proof landing (/proof/), Welcome Drop (/proof/welcome-drop/), Verify (/proof/verify/),
    // public profiles (/proof/<handle>), live challenges (/proof/challenge/<code>), and short links (/proof/v/<code>),
    // all enriched with tailored Open Graph / Twitter Card / iMessage metadata & 1200x630 PNG cards.
    const sendWelcomeDropPage = async (
      reply: { sendFile: (f: string) => unknown; type: (t: string) => { send: (b: string) => unknown } },
    ) => {
      const file = resolve(dashboardPath, 'proof/welcome-drop/index.html')
      if (!existsSync(file)) return reply.sendFile('proof/welcome-drop/index.html')
      const status = await getUserWelcomeDropStatus(null).catch(() => ({ enabled: false as const }))
      const copy = buildWelcomeDropMetaCopy({
        enabled: status.enabled,
        amountMana: (status.enabled ? status.amountMana : undefined) ?? 100,
        maxClaims: (status.enabled ? status.maxClaims : undefined) ?? 50,
        slotsClaimed: (status.enabled ? status.slotsClaimed : undefined) ?? 0,
        slotsRemaining: (status.enabled ? status.slotsRemaining : undefined) ?? 50,
        paused: (status.enabled ? status.paused : undefined) ?? false,
      })
      const baseOrigin = config.proof.issuer.replace(/\/$/, '')
      return reply.type('text/html; charset=utf-8').send(
        injectSocialMeta(readFileSync(file, 'utf8'), {
          pageTitle: copy.pageTitle,
          ogTitle: copy.ogTitle,
          description: copy.description,
          pageUrl: `${baseOrigin}/proof/welcome-drop/`,
          ogImageUrl: `${baseOrigin}/api/proof/welcome-drop/og.png?v=${encodeURIComponent(copy.cacheVersion)}`,
          imageAlt: copy.imageAlt,
          siteName: 'Virvi Proof',
          themeColor: '#10b981',
        }),
      )
    }

    const sendProofLandingPage = (
      reply: { sendFile: (f: string) => unknown; type: (t: string) => { send: (b: string) => unknown } },
    ) => {
      const file = resolve(dashboardPath, 'proof/index.html')
      if (!existsSync(file)) return reply.sendFile('proof/index.html')
      const baseOrigin = config.proof.issuer.replace(/\/$/, '')
      return reply.type('text/html; charset=utf-8').send(
        injectSocialMeta(readFileSync(file, 'utf8'), {
          pageTitle: 'Virvi Proof · Cryptographic Identity Verification',
          ogTitle: 'Virvi Proof — Cryptographic Identity Anyone Can Verify',
          description:
            'Free, open-source cryptographic identity verification. Anchor your wallet, Discord, GitHub, X, and domain to passkeys & hardware keys — with post-quantum ML-DSA signing and Silent Duress Protection.',
          pageUrl: `${baseOrigin}/proof/`,
          ogImageUrl: `${baseOrigin}/api/proof/og/landing.png?v=1`,
          imageAlt: 'Virvi Proof cryptographic identity verification overview card',
          siteName: 'Virvi Proof',
          themeColor: '#2563eb',
        }),
      )
    }

    const buildArtifactMeta = async (
      code: string,
      pageUrl: string,
    ): Promise<Parameters<typeof injectSocialMeta>[1] | null> => {
      const art = await getProofArtifactByShortCode(code).catch(() => null)
      if (!art) return null
      const baseOrigin = config.proof.issuer.replace(/\/$/, '')
      const raw = art.proof as unknown as Record<string, unknown>
      if (raw?.kind === 'agent_delegated_statement') {
        const grant = (raw.grant ?? {}) as Record<string, unknown>
        const agentName = typeof grant.delegateLabel === 'string' && grant.delegateLabel.trim()
          ? grant.delegateLabel.trim()
          : 'AI Agent'
        const issuerUrn = typeof grant.issuerIdentity === 'string' ? grant.issuerIdentity : ''
        const card = issuerUrn ? await loadProofOgCardInput(issuerUrn).catch(() => null) : null
        const handle =
          (typeof grant.issuerHandle === 'string' && grant.issuerHandle.trim()) ||
          card?.handle ||
          'verified-human'
        const stmt = typeof raw.statement === 'string' ? raw.statement.trim().slice(0, 180) : ''
        return {
          pageTitle: `AI Agent "${agentName}" (authorized by @${handle}) · Virvi Proof`,
          ogTitle: `AI Agent "${agentName}" · Authorized by @${handle}`,
          description: stmt
            ? `"${stmt}" — Verify this cryptographically signed AI agent statement on Virvi Proof.`
            : `Verify this cryptographically signed statement from AI Agent "${agentName}", authorized by @${handle}.`,
          pageUrl,
          ogImageUrl: `${baseOrigin}/api/proof/artifacts/${encodeURIComponent(code)}/og.png?v=1`,
          imageAlt: `Signed Virvi Proof AI Agent statement from ${agentName}, authorized by @${handle}`,
          siteName: 'Virvi Proof',
          themeColor: '#f59e0b',
        }
      }
      const identityUrn = typeof raw?.identity === 'string' ? raw.identity : ''
      const card = identityUrn ? await loadProofOgCardInput(identityUrn).catch(() => null) : null
      const ogImageUrl = card
        ? `${baseOrigin}/api/proof/profiles/${encodeURIComponent(card.handle)}/og.png?v=${buildProofProfileCacheVersion(card)}`
        : `${baseOrigin}/api/proof/og/verify.png?v=1`
      const who = card ? `${card.displayName} (@${card.handle})` : 'a Virvi Proof identity'
      return {
        pageTitle: `Signed Proof from ${who} · Virvi Proof`,
        ogTitle: `Signed Virvi Proof from ${who}`,
        description: `Open to independently verify this signed cryptographic proof from ${who} in your browser.`,
        pageUrl,
        ogImageUrl,
        imageAlt: `Signed Virvi Proof card for ${who}`,
        siteName: 'Virvi Proof',
        themeColor: '#2563eb',
      }
    }

    const sendProofVerifyPage = async (
      request: { query?: unknown },
      reply: { sendFile: (f: string) => unknown; type: (t: string) => { send: (b: string) => unknown } },
    ) => {
      const file = resolve(dashboardPath, 'proof/verify/index.html')
      if (!existsSync(file)) return reply.sendFile('proof/verify/index.html')
      const baseOrigin = config.proof.issuer.replace(/\/$/, '')
      const code = typeof (request.query as { code?: unknown } | undefined)?.code === 'string'
        ? (request.query as { code: string }).code.trim()
        : ''
      if (code) {
        const dynamicMeta = await buildArtifactMeta(
          code,
          `${baseOrigin}/proof/verify/?code=${encodeURIComponent(code)}`,
        )
        if (dynamicMeta) {
          return reply.type('text/html; charset=utf-8').send(injectSocialMeta(readFileSync(file, 'utf8'), dynamicMeta))
        }
      }
      return reply.type('text/html; charset=utf-8').send(
        injectSocialMeta(readFileSync(file, 'utf8'), {
          pageTitle: 'Verify a Proof · Virvi Proof',
          ogTitle: 'Verify a Virvi Proof Cryptographic Signature',
          description:
            'Independently verify signed Virvi Proof statements, live challenges, and post-quantum ML-DSA signatures directly in your browser.',
          pageUrl: `${baseOrigin}/proof/verify/`,
          ogImageUrl: `${baseOrigin}/api/proof/og/verify.png?v=1`,
          imageAlt: 'Virvi Proof cryptographic verifier card',
          siteName: 'Virvi Proof',
          themeColor: '#2563eb',
        }),
      )
    }

    app.get('/proof', (_request, reply) => sendProofLandingPage(reply))
    app.get('/proof/', (_request, reply) => sendProofLandingPage(reply))
    app.get('/proof/welcome-drop', (_request, reply) => sendWelcomeDropPage(reply))
    app.get('/proof/welcome-drop/', (_request, reply) => sendWelcomeDropPage(reply))
    app.get('/proof/verify', (request, reply) => sendProofVerifyPage(request, reply))
    app.get('/proof/verify/', (request, reply) => sendProofVerifyPage(request, reply))
    app.get('/proof/recover', (_request, reply) => reply.sendFile('proof/recover/index.html'))
    app.get('/proof/recover/', (_request, reply) => reply.sendFile('proof/recover/index.html'))

    const proofPage = async (
      request: { params: unknown },
      reply: { sendFile: (f: string) => unknown; type: (t: string) => { send: (b: string) => unknown } },
    ) => {
      const h = (request.params as { handle?: string }).handle
      if (!h || h === 'index.html') return sendProofLandingPage(reply)
      if (h === 'index.txt') return reply.sendFile('proof/index.txt')
      if (h === 'manage') return reply.sendFile('proof/manage/index.html')
      if (h === 'verify') return sendProofVerifyPage(request as { query?: unknown }, reply)
      if (h === 'recover') return reply.sendFile('proof/recover/index.html')
      if (h === 'welcome-drop') return sendWelcomeDropPage(reply)
      if (h.length > 64) return reply.sendFile('proof/_/index.html')
      const file = resolve(dashboardPath, 'proof/_/index.html')
      const card = existsSync(file) ? await loadProofOgCardInput(h).catch(() => null) : null
      if (!card) return reply.sendFile('proof/_/index.html')
      const baseOrigin = config.proof.issuer.replace(/\/$/, '')
      const encodedHandle = encodeURIComponent(card.handle)
      const pageUrl = `${baseOrigin}/proof/${encodedHandle}/`
      const cacheVer = buildProofProfileCacheVersion(card)
      const ogImageUrl = `${baseOrigin}/api/proof/profiles/${encodedHandle}/og.png?v=${cacheVer}`
      return reply
        .type('text/html; charset=utf-8')
        .send(withProofProfileMeta(readFileSync(file, 'utf8'), card, pageUrl, ogImageUrl))
    }
    app.get('/proof/:handle', proofPage)
    app.get('/proof/:handle/', proofPage)

    // Virvi Proof live challenges (/proof/challenge/<code>) & short verification links (/proof/v/<code>, LIV-270)
    const challengePage = async (
      request: { params: unknown },
      reply: { sendFile: (f: string) => unknown; type: (t: string) => { send: (b: string) => unknown } },
    ) => {
      const code = (request.params as { code?: string }).code
      const file = resolve(dashboardPath, 'proof/challenge/_/index.html')
      if (!code || code === '_' || !existsSync(file)) return reply.sendFile('proof/challenge/_/index.html')
      const ch = await getLiveChallenge(code).catch(() => null)
      const baseOrigin = config.proof.issuer.replace(/\/$/, '')
      if (!ch) return reply.sendFile('proof/challenge/_/index.html')
      const encodedHandle = encodeURIComponent(ch.target.handle)
      const ogImageUrl = `${baseOrigin}/api/proof/profiles/${encodedHandle}/og.png`
      return reply.type('text/html; charset=utf-8').send(
        injectSocialMeta(readFileSync(file, 'utf8'), {
          pageTitle: `Live Identity Challenge for @${ch.target.handle} · Virvi Proof`,
          ogTitle: `Live Identity Challenge for ${ch.target.displayName} (@${ch.target.handle})`,
          description:
            ch.status === 'fulfilled'
              ? `Signed live cryptographic proof from ${ch.target.displayName} (@${ch.target.handle}). Open to independently verify.`
              : `Open to sign or verify this live Virvi Proof challenge for ${ch.target.displayName} (@${ch.target.handle}).`,
          pageUrl: `${baseOrigin}/proof/challenge/${encodeURIComponent(code)}/`,
          ogImageUrl,
          imageAlt: `Virvi Proof live challenge card for @${ch.target.handle}`,
          siteName: 'Virvi Proof',
          themeColor: '#2563eb',
        }),
      )
    }
    app.get('/proof/challenge/:code', challengePage)
    app.get('/proof/challenge/:code/', challengePage)

    const shortProofPage = async (
      request: { params: unknown },
      reply: { sendFile: (f: string) => unknown; type: (t: string) => { send: (b: string) => unknown } },
    ) => {
      const code = (request.params as { code?: string }).code
      const file = resolve(dashboardPath, 'proof/v/_/index.html')
      if (!code || code === '_' || !existsSync(file)) return reply.sendFile('proof/v/_/index.html')
      const baseOrigin = config.proof.issuer.replace(/\/$/, '')
      const meta = await buildArtifactMeta(code, `${baseOrigin}/proof/v/${encodeURIComponent(code)}/`)
      if (!meta) return reply.sendFile('proof/v/_/index.html')
      return reply.type('text/html; charset=utf-8').send(injectSocialMeta(readFileSync(file, 'utf8'), meta))
    }
    app.get('/proof/v/:code', shortProofPage)
    app.get('/proof/v/:code/', shortProofPage)

    // Second Life HUD pairing approval links (/pair/sl/<code>): own page at pair/sl/_/
    app.get('/pair/sl/:code', (_request, reply) => reply.sendFile('pair/sl/_/index.html'))
    app.get('/pair/sl/:code/', (_request, reply) => reply.sendFile('pair/sl/_/index.html'))
    // Local preview editing approval links (/pair/preview/<code>): own page at pair/preview/_/
    app.get('/pair/preview/:code', (_request, reply) => reply.sendFile('pair/preview/_/index.html'))
    app.get('/pair/preview/:code/', (_request, reply) => reply.sendFile('pair/preview/_/index.html'))
    // Hyperfy pairing approval links (/pair/<code>): same single page, at pair/_/ (the API lives under /api/hyperfy/pair)
    app.get('/pair/:code', (_request, reply) => reply.sendFile('pair/_/index.html'))
    app.get('/pair/:code/', (_request, reply) => reply.sendFile('pair/_/index.html'))

    // SPA fallback: serve index.html for unmatched non-API routes.
    // The client-side Next.js router handles routing from there.
    app.setNotFoundHandler(async (request, reply) => {
      if (request.url.startsWith('/api/')) {
        return reply.status(404).send({ error: 'Not found' })
      }
      if (docsServed && isDocsPath(request.url)) return sendDocsNotFound(reply, config.docsDir)
      return reply.sendFile('index.html')
    })
  } else {
    console.log(`[virvi-server] No dashboard directory at ${dashboardPath} — API-only mode`)
    app.setNotFoundHandler(async (request, reply) => {
      if (docsServed && isDocsPath(request.url)) return sendDocsNotFound(reply, config.docsDir)
      return reply.status(404).send({ error: 'Not found' })
    })
  }

  return app
}
