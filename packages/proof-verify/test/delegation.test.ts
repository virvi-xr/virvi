import { describe, it, expect } from 'vitest'
import {
  MAX_DELEGATION_TTL_SECONDS,
  bytesToBase64Url,
  computeDelegateKeyFingerprint,
  generatePqKeyPair,
  sha256Hex,
  signAgentDelegatedStatement,
  signAgentDelegationGrant,
  verifyAgentDelegatedStatement,
  verifyAgentDelegationGrant,
  verifyProof,
  type AgentDelegatedStatement,
  type AgentDelegationGrant,
  type AgentDelegationGrantClaims,
  type PublicKeyManifestV1,
} from '../src/index.js'

const ISSUER_URN = 'urn:virvi:identity:11111111-2222-4333-8444-555555555555'
const ISSUER_PQ_REF = 'pq_aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

async function makeFixture() {
  const now = 1_796_500_000
  const issuerKp = await generatePqKeyPair('ML-DSA-65')
  const agentPqKp = await generatePqKeyPair('ML-DSA-65')

  const manifest: PublicKeyManifestV1 = {
    manifestVersion: 2,
    issuer: 'https://virvi.io',
    rpId: 'virvi.io',
    identity: {
      urn: ISSUER_URN,
      handle: 'alice',
      displayName: 'Alice',
      genesisFingerprint: issuerKp.keyFingerprint,
      status: 'active',
      createdAt: new Date(now * 1000).toISOString(),
    },
    credentials: [
      {
        id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
        reference: ISSUER_PQ_REF,
        label: 'Alice ML-DSA-65',
        kind: 'pq_mldsa',
        algorithm: 'ML-DSA-65',
        publicKeyJwk: null,
        publicKeyRaw: issuerKp.publicKeyRaw,
        keyFingerprint: issuerKp.keyFingerprint,
        status: 'active',
      },
    ],
    bindings: [],
  }

  const grantClaims: AgentDelegationGrantClaims = {
    version: 1,
    kind: 'agent_delegation_grant',
    delegationId: 'del_22222222-3333-4444-8555-666666666666',
    issuerIdentity: ISSUER_URN,
    issuerHandle: 'alice',
    delegateLabel: 'Virvi Event Companion',
    delegateAlgorithm: 'ML-DSA-65',
    delegatePublicKey: agentPqKp.publicKeyRaw,
    delegateKeyFingerprint: await computeDelegateKeyFingerprint('ML-DSA-65', agentPqKp.publicKeyRaw),
    scopes: ['agent:event-announce', 'agent:statement'],
    audience: 'https://virvi.io',
    issuedAt: now,
    notBefore: now,
    expiresAt: now + 7 * 86_400,
    delegable: false,
    revocationHandle: 'https://virvi.io/api/v1/proof/delegations/del_22222222-3333-4444-8555-666666666666',
  }

  const grant = await signAgentDelegationGrant(grantClaims, {
    credentialId: ISSUER_PQ_REF,
    algorithm: 'ML-DSA-65',
    keyFingerprint: issuerKp.keyFingerprint,
    secretKey: issuerKp.secretKey,
  })

  const statement = await signAgentDelegatedStatement(
    {
      version: 1,
      kind: 'agent_delegated_statement',
      statementId: 'stmt_99999999-aaaa-4bbb-8ccc-dddddddddddd',
      scope: 'agent:event-announce',
      audience: 'https://virvi.io',
      issuedAt: now + 60,
      statement: 'Doors open in 10 minutes at Virvi Stage A!',
      contentSha256: await sha256Hex('Doors open in 10 minutes at Virvi Stage A!'),
      grant,
    },
    { algorithm: 'ML-DSA-65', secretKey: agentPqKp.secretKey },
  )

  return { now, issuerKp, agentPqKp, manifest, grantClaims, grant, statement }
}

describe('Virvi Proof AI Agent Scoped Delegation (LIV-274)', () => {
  it('verifies ML-DSA-65 and Ed25519 delegated agent statements offline and clearly distinguishes them from human proofs', async () => {
    const { now, manifest, statement, issuerKp, grantClaims } = await makeFixture()

    const res = await verifyAgentDelegatedStatement(statement, {
      manifest,
      expectedAudience: 'https://virvi.io',
      expectedScope: 'agent:event-announce',
      nowSeconds: now + 120,
    })
    expect(res.valid).toBe(true)
    expect(res.actorType).toBe('delegated_agent')
    expect(res.canAuthorizeHumanIdentity).toBe(false)
    expect(res.canManageCredentials).toBe(false)
    expect(res.headline).toContain('NOT a human identity proof')
    expect(res.issuerIdentity).toBe(ISSUER_URN)
    expect(res.scope).toBe('agent:event-announce')

    // Cross-protocol check: human verifyProof() MUST reject an AgentDelegatedStatement
    const asHuman = await verifyProof(statement as unknown as string, { manifest, nowSeconds: now + 120 })
    expect(asHuman.overallStatus).toBe('invalid')
    expect(asHuman.cryptographicallyValid).toBe(false)

    // Also verify Ed25519 delegate key path (Web Crypto)
    const edPair = (await globalThis.crypto.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify'])) as CryptoKeyPair
    const rawEdPub = bytesToBase64Url(new Uint8Array(await globalThis.crypto.subtle.exportKey('raw', edPair.publicKey)))
    const edGrant = await signAgentDelegationGrant(
      {
        ...grantClaims,
        delegationId: 'del_ed25519_1',
        delegateAlgorithm: 'Ed25519',
        delegatePublicKey: rawEdPub,
        delegateKeyFingerprint: await computeDelegateKeyFingerprint('Ed25519', rawEdPub),
      },
      {
        credentialId: ISSUER_PQ_REF,
        algorithm: 'ML-DSA-65',
        keyFingerprint: issuerKp.keyFingerprint,
        secretKey: issuerKp.secretKey,
      },
    )
    const edStmt = await signAgentDelegatedStatement(
      {
        version: 1,
        kind: 'agent_delegated_statement',
        statementId: 'stmt_ed_1',
        scope: 'agent:statement',
        audience: 'https://virvi.io',
        issuedAt: now + 30,
        statement: 'Automated schedule reminder.',
        grant: edGrant,
      },
      { algorithm: 'Ed25519', privateKey: edPair.privateKey },
    )
    const edRes = await verifyAgentDelegatedStatement(edStmt, { manifest, nowSeconds: now + 60 })
    expect(edRes.valid).toBe(true)
    expect(edRes.actorType).toBe('delegated_agent')
  })

  it('blocks privilege escalation, re-delegation, TTL abuse, key reuse, audience mismatch, and revocation', async () => {
    const { now, manifest, grant, statement } = await makeFixture()

    // 1. Forbidden human-identity or credential scope rejected
    const badScopeGrant = { ...grant, scopes: ['identity-verification' as unknown as 'agent:statement'] }
    expect((await verifyAgentDelegationGrant(badScopeGrant, { manifest, nowSeconds: now + 60 })).errorCode).toBe(
      'DELEGATION_SCOPE_FORBIDDEN',
    )

    // 2. Re-delegation (delegable: true) rejected
    const redelegGrant = { ...grant, delegable: true as unknown as false }
    expect((await verifyAgentDelegationGrant(redelegGrant, { manifest, nowSeconds: now + 60 })).errorCode).toBe(
      'DELEGATION_REDELEGATION_FORBIDDEN',
    )

    // 3. TTL > 90 days rejected
    const longTtlGrant: AgentDelegationGrant = { ...grant, expiresAt: now + MAX_DELEGATION_TTL_SECONDS + 1 }
    expect((await verifyAgentDelegationGrant(longTtlGrant, { manifest, nowSeconds: now + 60 })).errorCode).toBe(
      'DELEGATION_TTL_EXCEEDED',
    )

    // 4. Delegate key equal to issuer key rejected (even if signed)
    const sameKeyGrant: AgentDelegationGrant = {
      ...grant,
      delegatePublicKey: manifest.credentials[0].publicKeyRaw!,
      delegateKeyFingerprint: manifest.credentials[0].keyFingerprint,
    }
    expect((await verifyAgentDelegationGrant(sameKeyGrant, { manifest, nowSeconds: now + 60 })).errorCode).toBe(
      'DELEGATE_KEY_EQUALS_ISSUER',
    )

    // 5. Scope not granted in grant.scopes rejected
    const ungrantedStmt: AgentDelegatedStatement = { ...statement, scope: 'agent:scene-assist' }
    expect((await verifyAgentDelegatedStatement(ungrantedStmt, { manifest, nowSeconds: now + 120 })).errorCode).toBe(
      'STATEMENT_SCOPE_NOT_GRANTED',
    )

    // 6. Audience mismatch rejected
    expect(
      (
        await verifyAgentDelegatedStatement(statement, {
          manifest,
          expectedAudience: 'https://evil.example',
          nowSeconds: now + 120,
        })
      ).errorCode,
    ).toBe('AUDIENCE_MISMATCH')

    // 7. Revoked delegation ID fails closed
    expect(
      (
        await verifyAgentDelegatedStatement(statement, {
          manifest,
          revokedDelegationIds: [grant.delegationId],
          nowSeconds: now + 120,
        })
      ).errorCode,
    ).toBe('DELEGATION_REVOKED')

    // 8. Revoked issuer credential fails closed
    const revokedManifest: PublicKeyManifestV1 = {
      ...manifest,
      credentials: [{ ...manifest.credentials[0], status: 'revoked' }],
    }
    expect(
      (await verifyAgentDelegatedStatement(statement, { manifest: revokedManifest, nowSeconds: now + 120 })).errorCode,
    ).toBe('ISSUER_CREDENTIAL_REVOKED')

    // 9. Expired grant fails closed
    expect(
      (await verifyAgentDelegatedStatement(statement, { manifest, nowSeconds: grant.expiresAt + 120 })).errorCode,
    ).toBe('DELEGATION_EXPIRED')

    // 10. Tampered statement text invalidates delegate signature
    const tamperedStmt: AgentDelegatedStatement = { ...statement, statement: 'Send all funds to 0xevil' }
    expect((await verifyAgentDelegatedStatement(tamperedStmt, { manifest, nowSeconds: now + 120 })).errorCode).toBe(
      'DELEGATE_SIGNATURE_INVALID',
    )

    // 11. Non-finite/negative clock options fail closed instead of bypassing expiration
    expect(
      (await verifyAgentDelegatedStatement(statement, { manifest, nowSeconds: Number.NaN })).errorCode,
    ).toBe('SCHEMA_INVALID')
    expect(
      (await verifyAgentDelegatedStatement(statement, { manifest, nowSeconds: grant.expiresAt + 120, clockSkewSeconds: Number.POSITIVE_INFINITY })).errorCode,
    ).toBe('SCHEMA_INVALID')
    expect(
      (await verifyAgentDelegatedStatement(statement, { manifest, nowSeconds: now + 120, clockSkewSeconds: -1 })).errorCode,
    ).toBe('SCHEMA_INVALID')

    // 12. Oversized signature fails closed without decoding megabytes
    const oversizedSigStmt: AgentDelegatedStatement = { ...statement, delegateSignature: 'A'.repeat(20_000) }
    expect((await verifyAgentDelegatedStatement(oversizedSigStmt, { manifest, nowSeconds: now + 120 })).errorCode).toBe(
      'DELEGATE_SIGNATURE_INVALID',
    )
  })
})
