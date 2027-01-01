import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server'
import type {
  AgentDelegationScope,
  OrgRole,
  OrgSigningScope,
  PeerAttestationCategory,
  ProposedRecoveryCredential,
  VirviProofArtifact,
  VirviProofV2PqSignature,
} from '@virvixr/proof-verify'
import { eq } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { identities } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import proofChatRoutes from './proof-chat.js'
import { validateHandle } from '../proof/handles.js'
import { loadProofOgCardInput, renderProofOgCardPng } from '../proof/og-card.js'
import {
  renderAgentStatementOgCardPng,
  renderProofLandingOgCardPng,
  renderProofVerifyOgCardPng,
  renderWelcomeDropOgCardPng,
} from '../og/cards.js'
import {
  getTransparencyCheckpoint,
  getTransparencyConsistencyProof,
  getTransparencyInclusionProof,
} from '../proof/transparency.js'
import {
  getPublicDelegationStatus,
  listIdentityDelegations,
  publishAgentDelegatedStatement,
  registerIdentityDelegation,
  revokeIdentityDelegation,
  updateIdentityDelegationVisibility,
  verifyDelegatedAgentStatementServerAssisted,
} from '../proof/delegations.js'
import {
  getPublicAttestationStatus,
  listIssuedAttestations,
  listPublicReceivedAttestations,
  registerPeerAttestation,
  revokePeerAttestation,
  verifyPeerAttestationServerAssisted,
} from '../proof/attestations.js'
import {
  evaluateGuardianQuorum,
  getActiveGuardianSet,
  listGuardianDuties,
  registerGuardianSet,
  submitGuardianApproval,
  submitGuardianObjection,
} from '../proof/guardians.js'
import { issueAccountSession } from '../auth/sessions.js'
import {
  appendOrgAuditEvent,
  getPublicOrgAuditTrail,
  getPublicOrgAuthorizationStatus,
  listOrgMemberAuthorizations,
  registerOrgMemberAuthorization,
  revokeOrgMemberAuthorization,
  verifyOrgStatementServerAssisted,
} from '../proof/orgs.js'
import { getUserWelcomeDropStatus } from '../proof/welcome-drop/service.js'
import { runWelcomeDropPrecheck, type WelcomeDropPrecheckRequest } from '../proof/welcome-drop/precheck.js'
import {
  disarmDuressEvents,
  getDuressConfigForOwner,
  sendDuressTestDrill,
  upsertDuressConfig,
  type ClientGeoInput,
  type UpsertDuressConfigInput,
} from '../proof/duress.js'
import {
  ProofError,
  attachCompromisedBindingToBeatReissue,
  completeExternalBinding,
  completeLiveChallengeResponse,
  completeQuickProof,
  completeRecoveryMethodEnrollment,
  consumeDuressStepUp,
  createLiveChallenge,
  enableProofCredentialForLogin,
  exportIdentityArchive,
  finishCredentialEnrollment,
  finishIdentityCreation,
  finishPqCredentialEnrollment,
  finishRecoveryCompletion,
  finishPublicRecoveryCompletion,
  finishStepUp,
  getLiveChallenge,
  getPqCredentialVault,
  getProofArtifactByShortCode,
  getPublicKeyManifest,
  getPublicProfile,
  getPublicRecoveryStatus,
  initiatePublicTimeDelayedRecovery,
  initiateTimeDelayedRecovery,
  listLinkableAccountPasskeys,
  listUserIdentities,
  objectToRecoveryRequest,
  publishIncidentNotice,
  reportCompromisedBinding,
  revokeCredential,
  revokeExternalBinding,
  revokeRecoveryMethod,
  setBindingArchived,
  setCredentialArchived,
  startCredentialEnrollment,
  startExternalBinding,
  startIdentityCreation,
  startLiveChallengeResponse,
  startPqCredentialEnrollment,
  startPublicRecoveryChallenge,
  startPublicRecoveryCompletion,
  startQuickProof,
  startRecoveryChallenge,
  startRecoveryCompletion,
  startRecoveryMethodEnrollment,
  startStepUp,
  updateIdentityProfile,
  updatePqCredentialVault,
  updateSecurityPolicy,
  uploadIdentityMedia,
  verifyProofServerAssisted,
  type StepUpAction,
} from '../proof/service.js'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const CEREMONY_RATE_LIMIT = { max: 20, timeWindow: '1 minute' }
const PUBLIC_LOOKUP_RATE_LIMIT = { max: 60, timeWindow: '1 minute' }

/**
 * Safely resolves an optional signed-in user ID from the Authorization header on public proof
 * verify endpoints without ever rejecting or altering unauthenticated requests.
 */
async function resolveOptionalViewerUserId(request: FastifyRequest): Promise<string | null> {
  const auth = request.headers.authorization
  if (typeof auth !== 'string' || !auth.toLowerCase().startsWith('bearer ')) return null
  try {
    const payload = await request.jwtVerify<{ id?: string; guest?: boolean; trial?: boolean; kind?: string }>()
    if (!payload?.id || payload.guest || payload.trial || payload.kind === 'scene' || payload.kind === 'trial') {
      return null
    }
    return payload.id
  } catch {
    return null
  }
}

async function requireInteractiveAccount(request: FastifyRequest, reply: FastifyReply) {
  await authenticate(request, reply)
  if (reply.sent) return
  const u = request.user
  if (!u || u.kind !== 'account' || u.trial || u.guest || u.via || u.viaApiKey || u.readOnlyKey) {
    return reply.status(403).send({
      error: 'account_session_required',
      message: 'Virvi Proof identity management requires an interactive Virvi account session',
    })
  }
}

function handleProofError(err: unknown, reply: FastifyReply) {
  if (err instanceof ProofError) {
    return reply.status(err.statusCode).send({ error: err.code, message: err.message })
  }
  throw err
}

export default async function proofRoutes(app: FastifyInstance) {
  // Never allow proxies or browsers to cache dynamic identity, key, or ceremony responses
  // unless an endpoint explicitly sets its own Cache-Control (e.g. public OG social preview PNG).
  app.addHook('onSend', async (_request, reply, payload) => {
    if (!reply.getHeader('Cache-Control')) {
      reply.header('Cache-Control', 'no-store')
    }
    return payload
  })

  // ── Public Endpoints (No Auth Required) ─────────────────────────────────

  app.get<{ Querystring: { handle?: string } }>(
    '/handle-available',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      const check = validateHandle(request.query.handle)
      if (!check.ok) {
        return reply.send({ available: false, valid: false, reason: check.error })
      }
      const [existing] = await db
        .select({ id: identities.id })
        .from(identities)
        .where(eq(identities.handle, check.handle))
        .limit(1)
      return reply.send({
        available: !existing,
        valid: true,
        handle: check.handle,
        reason: existing ? 'That handle is already claimed' : null,
      })
    },
  )

  app.get<{ Params: { handleOrUrn: string } }>(
    '/profiles/:handleOrUrn',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      const profile = await getPublicProfile(request.params.handleOrUrn)
      if (!profile) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Virvi Proof identity not found' })
      }
      return reply.send(profile)
    },
  )

  app.get<{ Params: { handleOrUrn: string }; Querystring: { download?: string } }>(
    '/profiles/:handleOrUrn/manifest.json',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      const manifest = await getPublicKeyManifest(request.params.handleOrUrn)
      if (!manifest) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Virvi Proof identity not found' })
      }
      if (request.query.download === '1' || request.query.download === 'true') {
        const safeHandle = manifest.identity.handle.replace(/[^a-z0-9-]/g, '')
        reply.header('Content-Disposition', `attachment; filename="virvi-proof-${safeHandle}.manifest.json"`)
      }
      return reply.type('application/json; charset=utf-8').send(manifest)
    },
  )

  app.get<{ Params: { handleOrUrn: string } }>(
    '/profiles/:handleOrUrn/og.png',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      const cardInput = await loadProofOgCardInput(request.params.handleOrUrn)
      if (!cardInput) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Virvi Proof identity not found' })
      }
      const png = await renderProofOgCardPng(cardInput)
      return reply
        .header('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600')
        .type('image/png')
        .send(png)
    },
  )

  app.get<{ Params: { shortCode: string } }>(
    '/artifacts/:shortCode',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      const viewerUserId = await resolveOptionalViewerUserId(request)
      if (request.headers.authorization) {
        reply.header('Cache-Control', 'private, no-store')
      }
      const artifact = await getProofArtifactByShortCode(request.params.shortCode, viewerUserId)
      if (!artifact) {
        return reply.status(404).send({
          error: 'artifact_not_found',
          message: 'Proof reference link not found or expired',
        })
      }
      return reply.send(artifact)
    },
  )

  app.get<{ Params: { shortCode: string } }>(
    '/artifacts/:shortCode/og.png',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      const artifact = await getProofArtifactByShortCode(request.params.shortCode)
      if (!artifact) {
        const png = await renderProofVerifyOgCardPng()
        return reply.header('Cache-Control', 'public, max-age=300').type('image/png').send(png)
      }
      const raw = artifact.proof as unknown as Record<string, unknown>
      if (raw?.kind === 'agent_delegated_statement') {
        const grant = (raw.grant ?? {}) as Record<string, unknown>
        const issuerHandle =
          typeof grant.issuerHandle === 'string' && grant.issuerHandle.trim()
            ? grant.issuerHandle
            : typeof grant.issuerIdentity === 'string'
              ? (await loadProofOgCardInput(grant.issuerIdentity).catch(() => null))?.handle ?? 'verified-human'
              : 'verified-human'
        const png = await renderAgentStatementOgCardPng({
          delegateLabel: typeof grant.delegateLabel === 'string' ? grant.delegateLabel : 'AI Agent',
          issuerHandle,
          scope: typeof raw.scope === 'string' ? raw.scope : 'agent:statement',
          statementPreview: typeof raw.statement === 'string' ? raw.statement : '',
        })
        return reply
          .header('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600')
          .type('image/png')
          .send(png)
      }
      const identityUrn = typeof raw?.identity === 'string' ? raw.identity : ''
      const card = identityUrn ? await loadProofOgCardInput(identityUrn).catch(() => null) : null
      const png = card ? await renderProofOgCardPng(card) : await renderProofVerifyOgCardPng()
      return reply
        .header('Cache-Control', 'public, max-age=300, stale-while-revalidate=3600')
        .type('image/png')
        .send(png)
    },
  )

  const handlePublishAgentStatement = async (request: FastifyRequest, reply: FastifyReply) => {
    try {
      const body = request.body as Record<string, unknown> | undefined
      const payload =
        body && typeof body === 'object' && !Array.isArray(body) && body.statement && typeof body.statement === 'object'
          ? body.statement
          : body
      const result = await publishAgentDelegatedStatement(payload)
      return reply.status(result.deduplicated ? 200 : 201).send(result)
    } catch (err) {
      return handleProofError(err, reply)
    }
  }

  app.post(
    '/statements',
    {
      bodyLimit: 20_480,
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    handlePublishAgentStatement,
  )

  app.post(
    '/artifacts/agent-statement',
    {
      bodyLimit: 20_480,
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
    },
    handlePublishAgentStatement,
  )

  // ── RFC 6962 / SHA-384 Cryptographic Transparency Log (LIV-274) ─────────

  app.get(
    '/transparency/checkpoint',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (_request, reply) => {
      return reply.send(await getTransparencyCheckpoint())
    },
  )

  app.get<{ Params: { eventId: string } }>(
    '/transparency/inclusion/:eventId',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.eventId)) {
        return reply.status(404).send({ error: 'event_not_found', message: 'Transparency log event not found' })
      }
      const result = await getTransparencyInclusionProof(request.params.eventId)
      if (!result) {
        return reply.status(404).send({ error: 'event_not_found', message: 'Transparency log event not found' })
      }
      return reply.send(result)
    },
  )

  app.get<{ Querystring: { first?: string; second?: string } }>(
    '/transparency/consistency',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      const firstSize = Number(request.query.first)
      const secondSize = request.query.second !== undefined ? Number(request.query.second) : undefined
      const result = await getTransparencyConsistencyProof({ firstSize, secondSize })
      if ('error' in result) {
        return reply.status(result.status).send({ error: 'invalid_input', message: result.error })
      }
      return reply.send(result)
    },
  )

  // ── Live Challenge-Response & Public Verification (LIV-270) ─────────────

  app.post<{
    Body: {
      target?: unknown
      purpose?: unknown
      platform?: unknown
      recipient?: unknown
      description?: unknown
      ttlSeconds?: unknown
      requirePostQuantum?: unknown
    }
  }>(
    '/challenges',
    { config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const body = request.body ?? {}
        const result = await createLiveChallenge({
          target: body.target,
          purpose: body.purpose,
          platform: body.platform,
          recipient: body.recipient,
          description: body.description,
          ttlSeconds: body.ttlSeconds,
          requirePostQuantum: body.requirePostQuantum,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.get<{ Params: { challengeCode: string } }>(
    '/challenges/:challengeCode',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      reply.header('Referrer-Policy', 'no-referrer')
      const viewerUserId = await resolveOptionalViewerUserId(request)
      if (request.headers.authorization) {
        reply.header('Cache-Control', 'private, no-store')
      }
      const challenge = await getLiveChallenge(request.params.challengeCode, viewerUserId)
      if (!challenge) {
        return reply.status(404).send({
          error: 'challenge_not_found',
          message: 'Live challenge not found or expired',
        })
      }
      return reply.send(challenge)
    },
  )

  app.post<{
    Params: { challengeCode: string }
    Body: {
      version?: unknown
      signatureType?: unknown
      webauthnCredentialId?: unknown
      pqCredentialId?: unknown
    }
  }>(
    '/challenges/:challengeCode/options',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const body = request.body ?? {}
        const result = await startLiveChallengeResponse({
          userId: request.user.id,
          challengeCode: request.params.challengeCode,
          version: body.version,
          signatureType: body.signatureType,
          webauthnCredentialId: body.webauthnCredentialId,
          pqCredentialId: body.pqCredentialId,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { challengeCode: string }
    Body: {
      ceremonyId?: string
      response?: AuthenticationResponseJSON
      pqSignatures?: VirviProofV2PqSignature[]
      clientGeo?: ClientGeoInput | null
    }
  }>(
    '/challenges/:challengeCode/respond',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const body = request.body ?? {}
        const result = await completeLiveChallengeResponse({
          userId: request.user.id,
          challengeCode: request.params.challengeCode,
          ceremonyId: body.ceremonyId ?? '',
          response: body.response,
          pqSignatures: Array.isArray(body.pqSignatures) ? body.pqSignatures : undefined,
          headers: request.headers as Record<string, string | string[] | undefined>,
          clientGeo: body.clientGeo ?? null,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Body: {
      proof?: unknown
      expectedChallenge?: string
      expectedIdentity?: string
      expectedRecipient?: string
      expectedContentSha256?: string
      requirePostQuantum?: unknown
    }
  }>(
    '/proofs/verify',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      const body = request.body ?? {}
      if (body.proof === undefined || body.proof === null) {
        return reply.status(400).send({ error: 'invalid_input', message: 'proof is required' })
      }
      // Also support Phase 2 delegated AI agent statements transparently
      let parsedObj: Record<string, unknown> | null = null
      if (typeof body.proof === 'string') {
        try {
          const parsed = JSON.parse(body.proof)
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            parsedObj = parsed as Record<string, unknown>
          }
        } catch {
          // Let verifyProofServerAssisted report INVALID_JSON cleanly
        }
      } else if (typeof body.proof === 'object' && !Array.isArray(body.proof)) {
        parsedObj = body.proof as Record<string, unknown>
      }
      if (parsedObj?.kind === 'agent_delegated_statement') {
        const result = await verifyDelegatedAgentStatementServerAssisted({
          statement: parsedObj,
          expectedIssuerIdentity: typeof body.expectedIdentity === 'string' ? body.expectedIdentity : undefined,
        })
        return reply.send(result)
      }
      const result = await verifyProofServerAssisted({
        proof: body.proof as string | VirviProofArtifact,
        expectedChallenge: typeof body.expectedChallenge === 'string' ? body.expectedChallenge : undefined,
        expectedIdentity: typeof body.expectedIdentity === 'string' ? body.expectedIdentity : undefined,
        expectedRecipient: typeof body.expectedRecipient === 'string' ? body.expectedRecipient : undefined,
        expectedContentSha256: typeof body.expectedContentSha256 === 'string' ? body.expectedContentSha256 : undefined,
        requirePostQuantum: body.requirePostQuantum === true,
      })
      return reply.send(result)
    },
  )

  // ── Authenticated Management Endpoints ──────────────────────────────────
  // A Virvi account session lets you view your identities and initiate WebAuthn ceremonies,
  // but EVERY creation, credential enrollment, revocation, and profile change requires fresh
  // WebAuthn User Verification (UV) — a stolen session JWT alone can never mutate an identity.

  app.get('/me/identities', { preHandler: [requireInteractiveAccount] }, async (request, reply) => {
    const [items, accountPasskeys] = await Promise.all([
      listUserIdentities(request.user.id),
      listLinkableAccountPasskeys(request.user.id),
    ])
    return reply.send({ identities: items, accountPasskeys })
  })

  app.post<{
    Body: {
      handle?: unknown
      displayName?: unknown
      bio?: unknown
      avatarUrl?: unknown
      bannerUrl?: unknown
      credentialLabel?: unknown
      authenticatorPreference?: unknown
      existingPasskeyId?: unknown
      enableForLogin?: unknown
    }
  }>(
    '/identities/create/options',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const body = request.body ?? {}
        const result = await startIdentityCreation({
          userId: request.user.id,
          handle: body.handle,
          displayName: body.displayName,
          bio: body.bio,
          avatarUrl: body.avatarUrl,
          bannerUrl: body.bannerUrl,
          credentialLabel: body.credentialLabel,
          authenticatorPreference: body.authenticatorPreference,
          existingPasskeyId: body.existingPasskeyId,
          enableForLogin: body.enableForLogin,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Body: { ceremonyId?: string; response?: RegistrationResponseJSON | AuthenticationResponseJSON }
  }>(
    '/identities/create/verify',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const body = request.body ?? {}
        const result = await finishIdentityCreation({
          userId: request.user.id,
          ceremonyId: body.ceremonyId ?? '',
          response: body.response as RegistrationResponseJSON | AuthenticationResponseJSON,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string }
    Body: {
      action?: StepUpAction
      targetCredentialId?: string
      targetBindingId?: string
      targetRecoveryMethodId?: string
      targetRecoveryRequestId?: string
      excludeCredentialId?: string
    }
  }>(
    '/identities/:id/step-up/options',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await startStepUp({
          userId: request.user.id,
          identityId: request.params.id,
          action: body.action as StepUpAction,
          targetCredentialId: body.targetCredentialId,
          targetBindingId: body.targetBindingId,
          targetRecoveryMethodId: body.targetRecoveryMethodId,
          targetRecoveryRequestId: body.targetRecoveryRequestId,
          excludeCredentialId: body.excludeCredentialId,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string }
    Body: { ceremonyId?: string; response?: AuthenticationResponseJSON }
  }>(
    '/identities/:id/step-up/verify',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await finishStepUp({
          userId: request.user.id,
          identityId: request.params.id,
          ceremonyId: body.ceremonyId ?? '',
          response: body.response as AuthenticationResponseJSON,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string }
    Body: {
      stepUpToken?: string
      label?: unknown
      authenticatorPreference?: unknown
      existingPasskeyId?: unknown
      enableForLogin?: unknown
    }
  }>(
    '/identities/:id/credentials/enroll/options',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await startCredentialEnrollment({
          userId: request.user.id,
          identityId: request.params.id,
          stepUpToken: body.stepUpToken ?? '',
          label: body.label,
          authenticatorPreference: body.authenticatorPreference,
          existingPasskeyId: body.existingPasskeyId,
          enableForLogin: body.enableForLogin,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string }
    Body: { ceremonyId?: string; stepUpToken?: string; response?: RegistrationResponseJSON | AuthenticationResponseJSON }
  }>(
    '/identities/:id/credentials/enroll/verify',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await finishCredentialEnrollment({
          userId: request.user.id,
          identityId: request.params.id,
          ceremonyId: body.ceremonyId ?? '',
          stepUpToken: body.stepUpToken ?? '',
          response: body.response as RegistrationResponseJSON | AuthenticationResponseJSON,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string; credentialId: string }
  }>(
    '/identities/:id/credentials/:credentialId/enable-login',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id) || !UUID_RE.test(request.params.credentialId)) {
        return reply.status(404).send({ error: 'not_found', message: 'Identity or credential not found' })
      }
      try {
        const result = await enableProofCredentialForLogin({
          userId: request.user.id,
          identityId: request.params.id,
          credentialId: request.params.credentialId,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  // ── Post-Quantum Credential Enrollment & Opaque Seed Vault (Virvi Proof v2) ──

  app.post<{
    Params: { id: string }
    Body: { stepUpToken?: string; label?: unknown; algorithm?: unknown }
  }>(
    '/identities/:id/credentials/pq/options',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await startPqCredentialEnrollment({
          userId: request.user.id,
          identityId: request.params.id,
          stepUpToken: body.stepUpToken ?? '',
          label: body.label,
          algorithm: body.algorithm,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string }
    Body: {
      ceremonyId?: string
      stepUpToken?: string
      algorithm?: unknown
      publicKeyRaw?: unknown
      proofOfPossessionSignature?: unknown
      encryptedSeedVault?: unknown
      label?: unknown
    }
  }>(
    '/identities/:id/credentials/pq/verify',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await finishPqCredentialEnrollment({
          userId: request.user.id,
          identityId: request.params.id,
          ceremonyId: body.ceremonyId ?? '',
          stepUpToken: body.stepUpToken ?? '',
          algorithm: body.algorithm,
          publicKeyRaw: body.publicKeyRaw,
          proofOfPossessionSignature: body.proofOfPossessionSignature,
          encryptedSeedVault: body.encryptedSeedVault,
          label: body.label,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.get<{ Params: { id: string; credentialId: string } }>(
    '/identities/:id/credentials/:credentialId/vault',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id) || !UUID_RE.test(request.params.credentialId)) {
        return reply.status(404).send({ error: 'not_found', message: 'Identity or credential not found' })
      }
      try {
        const result = await getPqCredentialVault({
          userId: request.user.id,
          identityId: request.params.id,
          credentialId: request.params.credentialId,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.put<{
    Params: { id: string; credentialId: string }
    Body: { stepUpToken?: string; encryptedSeedVault?: unknown }
  }>(
    '/identities/:id/credentials/:credentialId/vault',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id) || !UUID_RE.test(request.params.credentialId)) {
        return reply.status(404).send({ error: 'not_found', message: 'Identity or credential not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await updatePqCredentialVault({
          userId: request.user.id,
          identityId: request.params.id,
          credentialId: request.params.credentialId,
          stepUpToken: body.stepUpToken ?? '',
          encryptedSeedVault: body.encryptedSeedVault ?? null,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string; credentialId: string }
    Body: { stepUpToken?: string; reason?: unknown; category?: unknown; archive?: unknown; alsoRevokeLoginPasskey?: unknown }
  }>(
    '/identities/:id/credentials/:credentialId/revoke',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id) || !UUID_RE.test(request.params.credentialId)) {
        return reply.status(404).send({ error: 'not_found', message: 'Identity or credential not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await revokeCredential({
          userId: request.user.id,
          identityId: request.params.id,
          credentialId: request.params.credentialId,
          stepUpToken: body.stepUpToken ?? '',
          reason: body.reason,
          category: body.category,
          archive: body.archive,
          alsoRevokeLoginPasskey: body.alsoRevokeLoginPasskey,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.patch<{
    Params: { id: string; credentialId: string }
    Body: { archived?: unknown }
  }>(
    '/identities/:id/credentials/:credentialId/archive',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id) || !UUID_RE.test(request.params.credentialId)) {
        return reply.status(404).send({ error: 'not_found', message: 'Identity or credential not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await setCredentialArchived({
          userId: request.user.id,
          identityId: request.params.id,
          credentialId: request.params.credentialId,
          archived: body.archived,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.patch<{
    Params: { id: string }
    Body: { stepUpToken?: string; displayName?: unknown; bio?: unknown; avatarUrl?: unknown; bannerUrl?: unknown }
  }>(
    '/identities/:id',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await updateIdentityProfile({
          userId: request.user.id,
          identityId: request.params.id,
          stepUpToken: body.stepUpToken ?? '',
          displayName: body.displayName,
          bio: body.bio,
          avatarUrl: body.avatarUrl,
          bannerUrl: body.bannerUrl,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string }
    Body: { kind?: unknown; fileData?: unknown }
  }>(
    '/identities/:id/media',
    {
      preHandler: [requireInteractiveAccount],
      config: { rateLimit: CEREMONY_RATE_LIMIT },
      bodyLimit: 7 * 1024 * 1024,
    },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await uploadIdentityMedia({
          userId: request.user.id,
          identityId: request.params.id,
          kind: body.kind,
          fileData: body.fileData,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  // ── Quick Proof Issuance (LIV-269, Fresh WebAuthn UV Required) ──────────

  app.post<{
    Body: {
      identityId?: string
      purpose?: unknown
      platform?: unknown
      recipient?: unknown
      description?: unknown
      contentSha256?: unknown
      contentName?: unknown
      contentType?: unknown
      contentBytes?: unknown
      ttlSeconds?: unknown
      createShortLink?: unknown
      version?: unknown
      signatureType?: unknown
      webauthnCredentialId?: unknown
      pqCredentialId?: unknown
    }
  }>(
    '/quick/options',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      const body = request.body ?? {}
      if (!body.identityId || !UUID_RE.test(body.identityId)) {
        return reply.status(400).send({ error: 'invalid_input', message: 'Valid identityId is required' })
      }
      try {
        const result = await startQuickProof({
          userId: request.user.id,
          identityId: body.identityId,
          purpose: body.purpose,
          platform: body.platform,
          recipient: body.recipient,
          description: body.description,
          contentSha256: body.contentSha256,
          contentName: body.contentName,
          contentType: body.contentType,
          contentBytes: body.contentBytes,
          ttlSeconds: body.ttlSeconds,
          createShortLink: body.createShortLink,
          version: body.version,
          signatureType: body.signatureType,
          webauthnCredentialId: body.webauthnCredentialId,
          pqCredentialId: body.pqCredentialId,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Body: {
      ceremonyId?: string
      response?: AuthenticationResponseJSON
      pqSignatures?: VirviProofV2PqSignature[]
      clientGeo?: ClientGeoInput | null
    }
  }>(
    '/quick/complete',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const body = request.body ?? {}
        const result = await completeQuickProof({
          userId: request.user.id,
          ceremonyId: body.ceremonyId ?? '',
          response: body.response,
          pqSignatures: Array.isArray(body.pqSignatures) ? body.pqSignatures : undefined,
          headers: request.headers as Record<string, string | string[] | undefined>,
          clientGeo: body.clientGeo ?? null,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  // ── External Account Bindings & Compromised Wallet Reports (LIV-271) ────

  app.post<{
    Params: { id: string }
    Body: { stepUpToken?: string; kind?: unknown; target?: unknown }
  }>(
    '/identities/:id/bindings/start',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await startExternalBinding({
          userId: request.user.id,
          identityId: request.params.id,
          stepUpToken: body.stepUpToken ?? '',
          kind: body.kind,
          target: body.target,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string }
    Body: { ceremonyId?: string; stepUpToken?: string; signature?: string; message?: string; proofUrl?: string }
  }>(
    '/identities/:id/bindings/complete',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await completeExternalBinding({
          userId: request.user.id,
          identityId: request.params.id,
          ceremonyId: typeof body.ceremonyId === 'string' && body.ceremonyId.trim() ? body.ceremonyId.trim() : undefined,
          stepUpToken: body.stepUpToken ?? '',
          signature: typeof body.signature === 'string' ? body.signature : undefined,
          message: typeof body.message === 'string' ? body.message : undefined,
          proofUrl: typeof body.proofUrl === 'string' ? body.proofUrl : undefined,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string; bindingId: string }
    Body: { stepUpToken?: string; reason?: unknown; archive?: unknown }
  }>(
    '/identities/:id/bindings/:bindingId/revoke',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id) || !UUID_RE.test(request.params.bindingId)) {
        return reply.status(404).send({ error: 'not_found', message: 'Identity or binding not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await revokeExternalBinding({
          userId: request.user.id,
          identityId: request.params.id,
          bindingId: request.params.bindingId,
          stepUpToken: body.stepUpToken ?? '',
          reason: body.reason,
          archive: body.archive,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.patch<{
    Params: { id: string; bindingId: string }
    Body: { archived?: unknown }
  }>(
    '/identities/:id/bindings/:bindingId/archive',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id) || !UUID_RE.test(request.params.bindingId)) {
        return reply.status(404).send({ error: 'not_found', message: 'Identity or binding not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await setBindingArchived({
          userId: request.user.id,
          identityId: request.params.id,
          bindingId: request.params.bindingId,
          archived: body.archived,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string; bindingId: string }
    Body: { stepUpToken?: string; note?: unknown; beatReissueRequestId?: string }
  }>(
    '/identities/:id/bindings/:bindingId/compromise',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id) || !UUID_RE.test(request.params.bindingId)) {
        return reply.status(404).send({ error: 'not_found', message: 'Identity or binding not found' })
      }
      try {
        const body = request.body ?? {}
        const beatReissueRequestId =
          typeof body.beatReissueRequestId === 'string' && UUID_RE.test(body.beatReissueRequestId)
            ? body.beatReissueRequestId
            : undefined
        const result = await reportCompromisedBinding({
          userId: request.user.id,
          identityId: request.params.id,
          bindingId: request.params.bindingId,
          stepUpToken: body.stepUpToken ?? '',
          note: body.note,
          beatReissueRequestId,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string; bindingId: string }
    Body: { beatReissueRequestId?: string }
  }>(
    '/identities/:id/bindings/:bindingId/attach-beat-reissue',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id) || !UUID_RE.test(request.params.bindingId)) {
        return reply.status(404).send({ error: 'not_found', message: 'Identity or binding not found' })
      }
      const reqId = request.body?.beatReissueRequestId
      if (!reqId || !UUID_RE.test(reqId)) {
        return reply.status(400).send({ error: 'invalid_input', message: 'Valid beatReissueRequestId is required' })
      }
      try {
        const result = await attachCompromisedBindingToBeatReissue({
          userId: request.user.id,
          identityId: request.params.id,
          bindingId: request.params.bindingId,
          beatReissueRequestId: reqId,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  // ── Security Policies, Offline Recovery Kit, Time-Delayed Recovery & Portability Export (LIV-272) ──

  app.patch<{
    Params: { id: string }
    Body: {
      stepUpToken?: string
      secondStepUpToken?: string
      requireMultiFactorForPolicyChanges?: unknown
      requireMultiFactorForHighAssurance?: unknown
      recoveryHoldHours?: unknown
      notifyOnSecurityEvents?: unknown
      requirePostQuantumProofs?: unknown
    }
  }>(
    '/identities/:id/policy',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await updateSecurityPolicy({
          userId: request.user.id,
          identityId: request.params.id,
          stepUpToken: body.stepUpToken ?? '',
          secondStepUpToken: typeof body.secondStepUpToken === 'string' ? body.secondStepUpToken : undefined,
          requireMultiFactorForPolicyChanges: body.requireMultiFactorForPolicyChanges,
          requireMultiFactorForHighAssurance: body.requireMultiFactorForHighAssurance,
          recoveryHoldHours: body.recoveryHoldHours,
          notifyOnSecurityEvents: body.notifyOnSecurityEvents,
          requirePostQuantumProofs: body.requirePostQuantumProofs,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string }
    Body: { stepUpToken?: string; title?: unknown; description?: unknown }
  }>(
    '/identities/:id/incidents',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await publishIncidentNotice({
          userId: request.user.id,
          identityId: request.params.id,
          stepUpToken: body.stepUpToken ?? '',
          title: body.title,
          description: body.description,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string }
    Body: { stepUpToken?: string }
  }>(
    '/identities/:id/recovery-methods/start',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const result = await startRecoveryMethodEnrollment({
          userId: request.user.id,
          identityId: request.params.id,
          stepUpToken: request.body?.stepUpToken ?? '',
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string }
    Body: {
      ceremonyId?: string
      stepUpToken?: string
      secondStepUpToken?: string
      label?: unknown
      algorithm?: unknown
      publicKeyJwk?: unknown
      signature?: unknown
      pqAlgorithm?: unknown
      pqPublicKey?: unknown
      pqSignature?: unknown
    }
  }>(
    '/identities/:id/recovery-methods/complete',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await completeRecoveryMethodEnrollment({
          userId: request.user.id,
          identityId: request.params.id,
          ceremonyId: body.ceremonyId ?? '',
          stepUpToken: body.stepUpToken ?? '',
          secondStepUpToken: typeof body.secondStepUpToken === 'string' ? body.secondStepUpToken : undefined,
          label: body.label,
          algorithm: body.algorithm,
          publicKeyJwk: body.publicKeyJwk,
          signature: body.signature,
          pqAlgorithm: body.pqAlgorithm,
          pqPublicKey: body.pqPublicKey,
          pqSignature: body.pqSignature,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string; methodId: string }
    Body: { stepUpToken?: string; secondStepUpToken?: string; reason?: unknown }
  }>(
    '/identities/:id/recovery-methods/:methodId/revoke',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id) || !UUID_RE.test(request.params.methodId)) {
        return reply.status(404).send({ error: 'not_found', message: 'Identity or recovery method not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await revokeRecoveryMethod({
          userId: request.user.id,
          identityId: request.params.id,
          methodId: request.params.methodId,
          stepUpToken: body.stepUpToken ?? '',
          secondStepUpToken: typeof body.secondStepUpToken === 'string' ? body.secondStepUpToken : undefined,
          reason: body.reason,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string }
    Body: { recoveryMethodId?: string }
  }>(
    '/identities/:id/recovery/challenge',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      const methodId = request.body?.recoveryMethodId ?? ''
      if (!UUID_RE.test(methodId)) {
        return reply.status(404).send({ error: 'recovery_method_not_found', message: 'Valid recoveryMethodId is required' })
      }
      try {
        const result = await startRecoveryChallenge({
          userId: request.user.id,
          identityId: request.params.id,
          recoveryMethodId: methodId,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string }
    Body: { ceremonyId?: string; signature?: unknown; pqSignature?: unknown; reason?: unknown }
  }>(
    '/identities/:id/recovery/initiate',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await initiateTimeDelayedRecovery({
          userId: request.user.id,
          identityId: request.params.id,
          ceremonyId: body.ceremonyId ?? '',
          signature: body.signature,
          pqSignature: body.pqSignature,
          reason: body.reason,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string; requestId: string }
    Body: { stepUpToken?: string; reason?: unknown }
  }>(
    '/identities/:id/recovery/:requestId/object',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id) || !UUID_RE.test(request.params.requestId)) {
        return reply.status(404).send({ error: 'not_found', message: 'Identity or recovery request not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await objectToRecoveryRequest({
          userId: request.user.id,
          identityId: request.params.id,
          requestId: request.params.requestId,
          stepUpToken: body.stepUpToken ?? '',
          reason: body.reason,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string; requestId: string }
    Body: { signature?: unknown; pqSignature?: unknown; label?: unknown }
  }>(
    '/identities/:id/recovery/:requestId/complete/options',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id) || !UUID_RE.test(request.params.requestId)) {
        return reply.status(404).send({ error: 'not_found', message: 'Identity or recovery request not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await startRecoveryCompletion({
          userId: request.user.id,
          identityId: request.params.id,
          requestId: request.params.requestId,
          signature: body.signature,
          pqSignature: body.pqSignature,
          label: body.label,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string; requestId: string }
    Body: { ceremonyId?: string; response?: RegistrationResponseJSON }
  }>(
    '/identities/:id/recovery/:requestId/complete/verify',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id) || !UUID_RE.test(request.params.requestId)) {
        return reply.status(404).send({ error: 'not_found', message: 'Identity or recovery request not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await finishRecoveryCompletion({
          userId: request.user.id,
          identityId: request.params.id,
          requestId: request.params.requestId,
          ceremonyId: body.ceremonyId ?? '',
          response: body.response as RegistrationResponseJSON,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.get<{ Params: { id: string } }>(
    '/identities/:id/export.zip',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const { filename, zipBuffer } = await exportIdentityArchive({
          userId: request.user.id,
          identityId: request.params.id,
        })
        return reply
          .type('application/zip')
          .header('Content-Disposition', `attachment; filename="${filename}"`)
          .header('Cache-Control', 'private, no-store')
          .send(zipBuffer)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  // ── Phase 2: Cryptographically Scoped AI Agent Delegations (LIV-274) ───────

  app.get<{ Params: { id: string } }>(
    '/identities/:id/delegations',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const result = await listIdentityDelegations({
          userId: request.user.id,
          identityId: request.params.id,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{ Params: { id: string }; Body: { grant?: unknown; showPublicly?: boolean } }>(
    '/identities/:id/delegations',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await registerIdentityDelegation({
          userId: request.user.id,
          identityId: request.params.id,
          grant: body.grant ?? body,
          showPublicly: body.showPublicly === true,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.patch<{ Params: { id: string; delegationId: string }; Body: { showPublicly?: boolean } }>(
    '/identities/:id/delegations/:delegationId',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const result = await updateIdentityDelegationVisibility({
          userId: request.user.id,
          identityId: request.params.id,
          delegationIdOrRowId: request.params.delegationId,
          showPublicly: request.body?.showPublicly === true,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.delete<{ Params: { id: string; delegationId: string }; Body?: { reason?: string } }>(
    '/identities/:id/delegations/:delegationId',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await revokeIdentityDelegation({
          userId: request.user.id,
          identityId: request.params.id,
          delegationIdOrRowId: request.params.delegationId,
          reason: body.reason,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.get<{ Params: { delegationId: string } }>(
    '/delegations/:delegationId/status',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const status = await getPublicDelegationStatus(request.params.delegationId)
        return reply.send(status)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Body: {
      statement?: unknown
      expectedIssuerIdentity?: string
      expectedAudience?: string
      expectedScope?: AgentDelegationScope
    }
  }>(
    '/delegations/verify',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      const body = request.body ?? {}
      const result = await verifyDelegatedAgentStatementServerAssisted({
        statement: body.statement ?? body,
        expectedIssuerIdentity: body.expectedIssuerIdentity,
        expectedAudience: body.expectedAudience,
        expectedScope: body.expectedScope,
      })
      return reply.send(result)
    },
  )

  // ── Phase 2: Community Peer Attestations (LIV-274) ─────────────────────────

  app.get<{ Params: { id: string } }>(
    '/identities/:id/attestations',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const result = await listIssuedAttestations({
          userId: request.user.id,
          identityId: request.params.id,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{ Params: { id: string }; Body: { attestation?: unknown } }>(
    '/identities/:id/attestations',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await registerPeerAttestation({
          userId: request.user.id,
          identityId: request.params.id,
          attestation: body.attestation ?? body,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.delete<{ Params: { id: string; attestationId: string }; Body?: { reason?: string } }>(
    '/identities/:id/attestations/:attestationId',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await revokePeerAttestation({
          userId: request.user.id,
          identityId: request.params.id,
          attestationIdOrRowId: request.params.attestationId,
          reason: body.reason,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.get<{ Params: { handleOrUrn: string } }>(
    '/profiles/:handleOrUrn/attestations',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const result = await listPublicReceivedAttestations(request.params.handleOrUrn)
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.get<{ Params: { attestationId: string } }>(
    '/attestations/:attestationId/status',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const status = await getPublicAttestationStatus(request.params.attestationId)
        return reply.send(status)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Body: {
      attestation?: unknown
      expectedAttesterIdentity?: string
      expectedSubjectIdentity?: string
      expectedCategory?: PeerAttestationCategory
      expectedContentSha256?: string
    }
  }>(
    '/attestations/verify',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      const body = request.body ?? {}
      const result = await verifyPeerAttestationServerAssisted({
        attestation: body.attestation ?? body,
        expectedAttesterIdentity: body.expectedAttesterIdentity,
        expectedSubjectIdentity: body.expectedSubjectIdentity,
        expectedCategory: body.expectedCategory,
        expectedContentSha256: body.expectedContentSha256,
      })
      return reply.send(result)
    },
  )

  // ── Phase 2: M-of-N Guardian Recovery (LIV-274) ────────────────────────────

  app.get<{ Params: { id: string } }>(
    '/identities/:id/guardian-set',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const result = await getActiveGuardianSet({
          userId: request.user.id,
          identityId: request.params.id,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{ Params: { id: string }; Body: { commitment?: unknown } }>(
    '/identities/:id/guardian-set',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await registerGuardianSet({
          userId: request.user.id,
          identityId: request.params.id,
          commitment: body.commitment ?? body,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{ Params: { id: string }; Body: { approval?: unknown } }>(
    '/identities/:id/guardian-recovery/approve',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await submitGuardianApproval({
          userId: request.user.id,
          subjectIdentityId: request.params.id,
          approval: body.approval ?? body,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{ Params: { id: string }; Body: { objection?: unknown } }>(
    '/identities/:id/guardian-recovery/object',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await submitGuardianObjection({
          userId: request.user.id,
          identityId: request.params.id,
          objection: body.objection ?? body,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string; requestId: string }
    Body: { proposedCredential?: ProposedRecoveryCredential; challengeNonce?: string }
  }>(
    '/identities/:id/guardian-recovery/:requestId/evaluate',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        if (!body.proposedCredential || typeof body.challengeNonce !== 'string') {
          return reply.status(400).send({
            error: 'invalid_request',
            message: 'proposedCredential and challengeNonce are required',
          })
        }
        const result = await evaluateGuardianQuorum({
          userId: request.user.id,
          identityId: request.params.id,
          recoveryRequestId: request.params.requestId,
          proposedCredential: body.proposedCredential,
          challengeNonce: body.challengeNonce,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  // ── Phase 2: Organizational Identities (LIV-274) ───────────────────────────

  app.get<{ Params: { id: string } }>(
    '/identities/:id/org/authorizations',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const result = await listOrgMemberAuthorizations({
          userId: request.user.id,
          orgIdentityId: request.params.id,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{ Params: { id: string }; Body: { authorization?: unknown } }>(
    '/identities/:id/org/authorizations',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await registerOrgMemberAuthorization({
          userId: request.user.id,
          orgIdentityId: request.params.id,
          authorization: body.authorization ?? body,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.delete<{ Params: { id: string; authorizationId: string }; Body?: { reason?: string } }>(
    '/identities/:id/org/authorizations/:authorizationId',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await revokeOrgMemberAuthorization({
          userId: request.user.id,
          orgIdentityId: request.params.id,
          authorizationIdOrRowId: request.params.authorizationId,
          reason: body.reason,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{ Params: { id: string }; Body: { event?: unknown } }>(
    '/identities/:id/org/audit-events',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      if (!UUID_RE.test(request.params.id)) {
        return reply.status(404).send({ error: 'identity_not_found', message: 'Identity not found' })
      }
      try {
        const body = request.body ?? {}
        const result = await appendOrgAuditEvent({
          userId: request.user.id,
          orgIdentityId: request.params.id,
          event: body.event ?? body,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.get<{ Params: { handleOrUrn: string } }>(
    '/profiles/:handleOrUrn/org-audit',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const result = await getPublicOrgAuditTrail(request.params.handleOrUrn)
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.get<{ Params: { authorizationId: string } }>(
    '/org/authorizations/:authorizationId/status',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const status = await getPublicOrgAuthorizationStatus(request.params.authorizationId)
        return reply.send(status)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Body: {
      statement?: unknown
      expectedOrgIdentity?: string
      expectedRole?: OrgRole
      expectedScope?: OrgSigningScope
      expectedAudience?: string
      expectedContentSha256?: string
    }
  }>(
    '/org/verify',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      const body = request.body ?? {}
      const result = await verifyOrgStatementServerAssisted({
        statement: body.statement ?? body,
        expectedOrgIdentity: body.expectedOrgIdentity,
        expectedRole: body.expectedRole,
        expectedScope: body.expectedScope,
        expectedAudience: body.expectedAudience,
        expectedContentSha256: body.expectedContentSha256,
      })
      return reply.send(result)
    },
  )

  // ── Virvi Proof Duress Protection / Silent Alarm ────────────────────────

  app.get<{ Params: { id: string } }>(
    '/identities/:id/duress',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      try {
        const duress = await getDuressConfigForOwner(request.user.id, request.params.id)
        return reply.send({ duress })
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.put<{
    Params: { id: string }
    Body: UpsertDuressConfigInput & { stepUpToken?: string }
  }>(
    '/identities/:id/duress',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      try {
        const body = (request.body ?? {}) as UpsertDuressConfigInput & { stepUpToken?: string }
        await consumeDuressStepUp({
          userId: request.user.id,
          identityId: request.params.id,
          stepUpToken: body.stepUpToken ?? '',
          expectedAction: 'duress_update',
        })
        const duress = await upsertDuressConfig({
          userId: request.user.id,
          identityId: request.params.id,
          input: body,
        })
        return reply.send({ duress })
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string }
    Body: { clientGeo?: ClientGeoInput | null }
  }>(
    '/identities/:id/duress/test',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: { max: 5, timeWindow: '5 minutes' } } },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      try {
        const body = request.body ?? {}
        const delivery = await sendDuressTestDrill(
          request.user.id,
          request.params.id,
          request.headers as Record<string, string | string[] | undefined>,
          body.clientGeo ?? null,
        )
        return reply.send({ ok: true, ...delivery })
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { id: string }
    Body: { stepUpToken?: string; sendAllClear?: boolean }
  }>(
    '/identities/:id/duress/disarm',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: CEREMONY_RATE_LIMIT } },
    async (request, reply) => {
      reply.header('Cache-Control', 'private, no-store')
      try {
        const body = request.body ?? {}
        const { credentialId } = await consumeDuressStepUp({
          userId: request.user.id,
          identityId: request.params.id,
          stepUpToken: body.stepUpToken ?? '',
          expectedAction: 'duress_disarm',
        })
        const result = await disarmDuressEvents({
          userId: request.user.id,
          identityId: request.params.id,
          resolvedByCredentialId: credentialId,
          sendAllClear: body.sendAllClear !== false,
        })
        return reply.send({ ok: true, ...result })
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  // ── Virvi Proof Welcome Drop (LIV-294) ──────────────────────────────────

  app.get(
    '/welcome-drop',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      const status = await getUserWelcomeDropStatus(request.user.id)
      return reply.send(status)
    },
  )

  app.get(
    '/welcome-drop/public',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (_request, reply) => {
      const status = await getUserWelcomeDropStatus(null)
      return reply.send(status)
    },
  )

  app.post(
    '/welcome-drop/precheck',
    { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (request, reply) => {
      const body = (request.body ?? {}) as { kind?: unknown; value?: unknown }
      const kind = body.kind
      const value = typeof body.value === 'string' ? body.value.trim().slice(0, 200) : ''
      if (kind !== 'wallet' && kind !== 'github' && kind !== 'domain' && kind !== 'discord_id') {
        return reply.status(400).send({ error: 'Invalid precheck kind' })
      }
      if (!value) {
        return reply.status(400).send({ error: 'Value is required' })
      }
      const result = await runWelcomeDropPrecheck({ kind, value } as WelcomeDropPrecheckRequest)
      return reply.send(result)
    },
  )

  app.get(
    '/welcome-drop/og.png',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (_request, reply) => {
      const status = await getUserWelcomeDropStatus(null).catch(() => ({ enabled: false as const }))
      const png = await renderWelcomeDropOgCardPng({
        enabled: status.enabled,
        amountMana: (status.enabled ? status.amountMana : undefined) ?? 100,
        maxClaims: (status.enabled ? status.maxClaims : undefined) ?? 50,
        slotsClaimed: (status.enabled ? status.slotsClaimed : undefined) ?? 0,
        slotsRemaining: (status.enabled ? status.slotsRemaining : undefined) ?? 50,
        paused: (status.enabled ? status.paused : undefined) ?? false,
      })
      return reply
        .header('Cache-Control', 'public, max-age=60, stale-while-revalidate=300')
        .type('image/png')
        .send(png)
    },
  )

  app.get(
    '/og/landing.png',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (_request, reply) => {
      const png = await renderProofLandingOgCardPng()
      return reply
        .header('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400')
        .type('image/png')
        .send(png)
    },
  )

  // ── Unauthenticated Total-Lockout Recovery (/proof/recover/) ──────────────

  const PUBLIC_RECOVERY_RATE_LIMIT = { max: 12, timeWindow: '15 minutes' }

  app.post<{ Body: { handle?: unknown; keyFingerprint?: unknown } }>(
    '/recovery/public/challenge',
    { config: { rateLimit: PUBLIC_RECOVERY_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const result = await startPublicRecoveryChallenge({
          handle: request.body?.handle,
          keyFingerprint: request.body?.keyFingerprint,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{ Body: { ceremonyId?: unknown; signature?: unknown; pqSignature?: unknown; reason?: unknown } }>(
    '/recovery/public/initiate',
    { config: { rateLimit: PUBLIC_RECOVERY_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const result = await initiatePublicTimeDelayedRecovery({
          ceremonyId: request.body?.ceremonyId,
          signature: request.body?.signature,
          pqSignature: request.body?.pqSignature,
          reason: request.body?.reason,
        })
        return reply.status(201).send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{ Body: { handle?: unknown; keyFingerprint?: unknown } }>(
    '/recovery/public/status',
    { config: { rateLimit: PUBLIC_RECOVERY_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const result = await getPublicRecoveryStatus({
          handle: request.body?.handle,
          keyFingerprint: request.body?.keyFingerprint,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { requestId: string }
    Body: { signature?: unknown; pqSignature?: unknown; label?: unknown }
  }>(
    '/recovery/public/:requestId/complete/options',
    { config: { rateLimit: PUBLIC_RECOVERY_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const result = await startPublicRecoveryCompletion({
          requestId: request.params.requestId,
          signature: request.body?.signature,
          pqSignature: request.body?.pqSignature,
          label: request.body?.label,
        })
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  app.post<{
    Params: { requestId: string }
    Body: { ceremonyId?: unknown; response?: RegistrationResponseJSON }
  }>(
    '/recovery/public/:requestId/complete/verify',
    { config: { rateLimit: PUBLIC_RECOVERY_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const result = await finishPublicRecoveryCompletion({
          requestId: request.params.requestId,
          ceremonyId: request.body?.ceremonyId,
          response: request.body?.response as RegistrationResponseJSON,
        })
        const session = result.owner ? issueAccountSession(app, result.owner, 'passkey') : null
        return reply.status(201).send({
          credential: result.credential,
          recoveryRequest: result.recoveryRequest,
          events: result.events,
          ...(session ? { session } : {}),
        })
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  // ── Guardian Duties Inbox (LIV-274) ───────────────────────────────────────

  app.get(
    '/guardian-duties',
    { preHandler: [requireInteractiveAccount], config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (request, reply) => {
      try {
        const result = await listGuardianDuties(request.user.id)
        return reply.send(result)
      } catch (err) {
        return handleProofError(err, reply)
      }
    },
  )

  await app.register(proofChatRoutes, { prefix: '/chat' })

  app.get(
    '/og/verify.png',
    { config: { rateLimit: PUBLIC_LOOKUP_RATE_LIMIT } },
    async (_request, reply) => {
      const png = await renderProofVerifyOgCardPng()
      return reply
        .header('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400')
        .type('image/png')
        .send(png)
    },
  )
}
