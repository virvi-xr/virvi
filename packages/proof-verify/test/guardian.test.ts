import { describe, expect, it } from 'vitest'
import {
  bytesToBase64Url,
  computeGuardianSetHash,
  computePqKeyFingerprint,
  generatePqKeyPair,
  signGuardianRecoveryApproval,
  signGuardianRecoveryObjection,
  signGuardianSetCommitment,
  verifyGuardianRecoveryQuorum,
  verifyProof,
  type GuardianRecoveryApproval,
  type GuardianSetCommitmentClaims,
  type ProposedRecoveryCredential,
  type PublicKeyManifestV1,
} from '../src/index.js'

const NOW = 1_796_600_000
const RECOVERY_REQ_ID = 'rec-req-0001'
const CHALLENGE_NONCE = 'nonce-32-bytes-high-entropy-0001'

const PROPOSED_CRED: ProposedRecoveryCredential = {
  credentialId: 'new-yubikey-cred-01',
  algorithm: 'ML-DSA-65',
  keyFingerprint: 'f'.repeat(96),
}

const COMPETING_CRED: ProposedRecoveryCredential = {
  credentialId: 'attacker-cred-99',
  algorithm: 'ML-DSA-65',
  keyFingerprint: 'e'.repeat(96),
}

async function makeIdentityFixture(
  idx: number,
  handle: string,
  algorithm: 'ML-DSA-65' | 'ML-DSA-87' = 'ML-DSA-65',
) {
  const hex = idx.toString(16).padStart(1, '0')
  const urn = `urn:virvi:identity:${hex.repeat(8)}-${hex.repeat(4)}-4${hex.repeat(3)}-8${hex.repeat(3)}-${hex.repeat(12)}`
  const genesisFingerprint = hex.repeat(96)
  const kp = await generatePqKeyPair(algorithm)
  const pubB64 = bytesToBase64Url(kp.publicKey)
  const fp = await computePqKeyFingerprint(algorithm, pubB64)
  const credentialId = `pq_${handle}_${idx}`

  const manifest: PublicKeyManifestV1 = {
    manifestVersion: 2,
    hashAlgorithm: 'SHA-384',
    issuer: 'https://virvi.io',
    identity: {
      urn,
      handle,
      displayName: handle,
      genesisFingerprint,
      status: 'active',
      createdAt: new Date((NOW - 86_400) * 1000).toISOString(),
    },
    credentials: [
      {
        id: credentialId,
        reference: credentialId,
        label: `${handle} PQ`,
        kind: 'pq_mldsa',
        algorithm,
        keyFingerprint: fp,
        publicKeyJwk: null,
        publicKeyRaw: pubB64,
        storageClass: 'device_bound',
        status: 'active',
        isGenesis: true,
        createdAt: new Date((NOW - 86_400) * 1000).toISOString(),
        revokedAt: null,
        revokeReason: null,
      },
    ],
    bindings: [],
    continuityLog: [],
  }

  return { urn, genesisFingerprint, kp, pubB64, fp, credentialId, manifest, algorithm }
}

async function setup3Of5Scenario() {
  const subject = await makeIdentityFixture(1, 'alice', 'ML-DSA-87')
  const guardians = await Promise.all([
    makeIdentityFixture(2, 'g1', 'ML-DSA-65'),
    makeIdentityFixture(3, 'g2', 'ML-DSA-65'),
    makeIdentityFixture(4, 'g3', 'ML-DSA-87'),
    makeIdentityFixture(5, 'g4', 'ML-DSA-65'),
    makeIdentityFixture(6, 'g5', 'ML-DSA-65'),
  ])

  const setClaims: GuardianSetCommitmentClaims = {
    version: 1,
    kind: 'guardian_set_commitment',
    setId: 'gset-001',
    policyVersion: 2,
    subjectIdentity: subject.urn,
    subjectGenesisFingerprint: subject.genesisFingerprint,
    threshold: 3,
    guardians: guardians.map((g, i) => ({
      guardianIdentity: g.urn,
      guardianGenesisFingerprint: g.genesisFingerprint,
      label: `Guardian ${i + 1}`,
    })),
    minHoldHours: 48,
    issuedAt: NOW - 3_600,
  }

  const guardianSet = await signGuardianSetCommitment(setClaims, {
    credentialId: subject.credentialId,
    algorithm: subject.algorithm,
    publicKeyBase64Url: subject.pubB64,
    secretKey: subject.kp.secretKey,
  })
  const guardianSetHash = await computeGuardianSetHash(setClaims)

  const guardianManifests: Record<string, PublicKeyManifestV1> = {}
  for (const g of guardians) {
    guardianManifests[g.urn] = g.manifest
  }

  async function approveBy(
    g: (typeof guardians)[number],
    opts?: {
      approvalId?: string
      issuedAt?: number
      expiresAt?: number
      proposedCredential?: ProposedRecoveryCredential
      recoveryRequestId?: string
      challengeNonce?: string
    },
  ): Promise<GuardianRecoveryApproval> {
    const issuedAt = opts?.issuedAt ?? NOW
    return signGuardianRecoveryApproval(
      {
        version: 1,
        kind: 'guardian_recovery_approval',
        approvalId: opts?.approvalId ?? `apr-${g.credentialId}-${issuedAt}`,
        recoveryRequestId: opts?.recoveryRequestId ?? RECOVERY_REQ_ID,
        guardianSetId: setClaims.setId,
        guardianSetHash,
        subjectIdentity: subject.urn,
        subjectGenesisFingerprint: subject.genesisFingerprint,
        guardianIdentity: g.urn,
        guardianGenesisFingerprint: g.genesisFingerprint,
        proposedCredential: opts?.proposedCredential ?? PROPOSED_CRED,
        challengeNonce: opts?.challengeNonce ?? CHALLENGE_NONCE,
        issuedAt,
        expiresAt: opts?.expiresAt ?? issuedAt + 5 * 86_400,
      },
      {
        credentialId: g.credentialId,
        algorithm: g.algorithm,
        publicKeyBase64Url: g.pubB64,
        secretKey: g.kp.secretKey,
      },
    )
  }

  return { subject, guardians, setClaims, guardianSet, guardianSetHash, guardianManifests, approveBy }
}

describe('Virvi Proof Phase 2 — M-of-N Guardian Recovery (LIV-274)', () => {
  it('enforces 3-of-5 quorum threshold and mandatory 48-hour hold window end-to-end', async () => {
    const { subject, guardians, guardianSet, guardianManifests, approveBy } = await setup3Of5Scenario()

    const a1 = await approveBy(guardians[0]!, { issuedAt: NOW })
    const a2 = await approveBy(guardians[1]!, { issuedAt: NOW + 120 })
    const a3 = await approveBy(guardians[2]!, { issuedAt: NOW + 300 })

    // 2 of 5 -> quorum not met
    const res2 = await verifyGuardianRecoveryQuorum(guardianSet, [a1, a2], {
      subjectManifest: subject.manifest,
      guardianManifests,
      recoveryRequestId: RECOVERY_REQ_ID,
      proposedCredential: PROPOSED_CRED,
      challengeNonce: CHALLENGE_NONCE,
      nowSeconds: NOW + 600,
    })
    expect(res2.valid).toBe(false)
    expect(res2.executable).toBe(false)
    expect(res2.status).toBe('quorum_not_met')
    expect(res2.validApprovalCount).toBe(2)

    // 3 of 5 inside 48h hold window -> pending_hold (cannot bypass hold)
    const resHold = await verifyGuardianRecoveryQuorum(guardianSet, [a1, a2, a3], {
      subjectManifest: subject.manifest,
      guardianManifests,
      recoveryRequestId: RECOVERY_REQ_ID,
      proposedCredential: PROPOSED_CRED,
      challengeNonce: CHALLENGE_NONCE,
      nowSeconds: NOW + 300 + 24 * 3_600, // 24h after 3rd approval
    })
    expect(resHold.valid).toBe(false)
    expect(resHold.executable).toBe(false)
    expect(resHold.status).toBe('pending_hold')
    expect(resHold.errorCode).toBe('HOLD_WINDOW_ACTIVE')
    expect(resHold.quorumReachedAt).toBe(NOW + 300)
    expect(resHold.executableAt).toBe(NOW + 300 + 48 * 3_600)
    expect(resHold.canIssueNormalIdentityProof).toBe(false)
    expect(resHold.canBypassHoldWindow).toBe(false)

    // 3 of 5 after 48h hold window -> executable
    const resExec = await verifyGuardianRecoveryQuorum(guardianSet, [a1, a2, a3], {
      subjectManifest: subject.manifest,
      guardianManifests,
      recoveryRequestId: RECOVERY_REQ_ID,
      proposedCredential: PROPOSED_CRED,
      challengeNonce: CHALLENGE_NONCE,
      nowSeconds: NOW + 300 + 48 * 3_600 + 1,
    })
    expect(resExec.valid).toBe(true)
    expect(resExec.executable).toBe(true)
    expect(resExec.status).toBe('executable')
    expect(resExec.validApprovalCount).toBe(3)
    expect(resExec.canIssueNormalIdentityProof).toBe(false)
    expect(resExec.canBypassHoldWindow).toBe(false)
  })

  it('cannot be accepted as normal human identity proofs by verifyProof() (domain isolation)', async () => {
    const { subject, guardians, guardianSet, approveBy } = await setup3Of5Scenario()
    const approval = await approveBy(guardians[0]!)
    const objection = await signGuardianRecoveryObjection(
      {
        version: 1,
        kind: 'guardian_recovery_objection',
        objectionId: 'obj-1',
        recoveryRequestId: RECOVERY_REQ_ID,
        subjectIdentity: subject.urn,
        reason: 'I still control my key',
        issuedAt: NOW + 60,
      },
      {
        credentialId: subject.credentialId,
        algorithm: subject.algorithm,
        publicKeyBase64Url: subject.pubB64,
        secretKey: subject.kp.secretKey,
      },
    )

    for (const artifact of [guardianSet, approval, objection]) {
      const res = await verifyProof(artifact as unknown, { manifest: subject.manifest })
      expect(res.overallStatus).toBe('invalid')
    }
  })

  it('lets a single active-credential owner objection veto even 5-of-5 colluding guardians', async () => {
    const { subject, guardians, guardianSet, guardianManifests, approveBy } = await setup3Of5Scenario()
    const allFive = await Promise.all(guardians.map((g) => approveBy(g, { issuedAt: NOW })))

    const objection = await signGuardianRecoveryObjection(
      {
        version: 1,
        kind: 'guardian_recovery_objection',
        objectionId: 'obj-veto-1',
        recoveryRequestId: RECOVERY_REQ_ID,
        subjectIdentity: subject.urn,
        reason: 'Guardians colluded — I have not lost my device!',
        issuedAt: NOW + 10 * 3_600,
      },
      {
        credentialId: subject.credentialId,
        algorithm: subject.algorithm,
        publicKeyBase64Url: subject.pubB64,
        secretKey: subject.kp.secretKey,
      },
    )

    const res = await verifyGuardianRecoveryQuorum(guardianSet, allFive, {
      subjectManifest: subject.manifest,
      guardianManifests,
      recoveryRequestId: RECOVERY_REQ_ID,
      proposedCredential: PROPOSED_CRED,
      challengeNonce: CHALLENGE_NONCE,
      objections: [objection],
      nowSeconds: NOW + 60 * 3_600,
    })
    expect(res.valid).toBe(false)
    expect(res.executable).toBe(false)
    expect(res.status).toBe('objected_by_owner')
    expect(res.errorCode).toBe('RECOVERY_OBJECTED_BY_OWNER')
    expect(res.objectedByOwner).toBe(true)
  })

  it('rejects threshold < 2, hold < 48h, self-guardian, duplicate guardians, stale policy, and credential substitution', async () => {
    const { subject, guardians, setClaims, guardianSet, guardianManifests, approveBy } = await setup3Of5Scenario()

    // Threshold < 2
    await expect(
      signGuardianSetCommitment({ ...setClaims, threshold: 1 }, {
        credentialId: subject.credentialId,
        algorithm: subject.algorithm,
        publicKeyBase64Url: subject.pubB64,
        secretKey: subject.kp.secretKey,
      }),
    ).rejects.toThrow(/GUARDIAN_THRESHOLD_TOO_LOW/)

    // Hold < 48h
    await expect(
      signGuardianSetCommitment({ ...setClaims, minHoldHours: 12 }, {
        credentialId: subject.credentialId,
        algorithm: subject.algorithm,
        publicKeyBase64Url: subject.pubB64,
        secretKey: subject.kp.secretKey,
      }),
    ).rejects.toThrow(/GUARDIAN_HOLD_TOO_SHORT/)

    // Subject designated as own guardian
    await expect(
      signGuardianSetCommitment(
        {
          ...setClaims,
          guardians: [
            { guardianIdentity: subject.urn, guardianGenesisFingerprint: subject.genesisFingerprint },
            ...setClaims.guardians.slice(1),
          ],
        },
        {
          credentialId: subject.credentialId,
          algorithm: subject.algorithm,
          publicKeyBase64Url: subject.pubB64,
          secretKey: subject.kp.secretKey,
        },
      ),
    ).rejects.toThrow(/SUBJECT_CANNOT_BE_GUARDIAN/)

    // Duplicate guardian genesis fingerprint
    await expect(
      signGuardianSetCommitment(
        {
          ...setClaims,
          guardians: [
            setClaims.guardians[0]!,
            { guardianIdentity: guardians[1]!.urn, guardianGenesisFingerprint: guardians[0]!.genesisFingerprint },
            ...setClaims.guardians.slice(2),
          ],
        },
        {
          credentialId: subject.credentialId,
          algorithm: subject.algorithm,
          publicKeyBase64Url: subject.pubB64,
          secretKey: subject.kp.secretKey,
        },
      ),
    ).rejects.toThrow(/DUPLICATE_GUARDIAN_FORBIDDEN/)

    // Stale policyVersion rollback protection
    const a1 = await approveBy(guardians[0]!)
    const a2 = await approveBy(guardians[1]!)
    const a3 = await approveBy(guardians[2]!)
    const stale = await verifyGuardianRecoveryQuorum(guardianSet, [a1, a2, a3], {
      subjectManifest: subject.manifest,
      guardianManifests,
      recoveryRequestId: RECOVERY_REQ_ID,
      proposedCredential: PROPOSED_CRED,
      challengeNonce: CHALLENGE_NONCE,
      minPolicyVersion: 3,
      nowSeconds: NOW + 60 * 3_600,
    })
    expect(stale.valid).toBe(false)
    expect(stale.errorCode).toBe('POLICY_VERSION_STALE')

    // Duplicate approvals from one guardian count only once
    const dup1 = await approveBy(guardians[0]!, { approvalId: 'dup-1', issuedAt: NOW })
    const dup2 = await approveBy(guardians[0]!, { approvalId: 'dup-2', issuedAt: NOW + 10 })
    const dup3 = await approveBy(guardians[0]!, { approvalId: 'dup-3', issuedAt: NOW + 20 })
    const dupRes = await verifyGuardianRecoveryQuorum(guardianSet, [dup1, dup2, dup3], {
      subjectManifest: subject.manifest,
      guardianManifests,
      recoveryRequestId: RECOVERY_REQ_ID,
      proposedCredential: PROPOSED_CRED,
      challengeNonce: CHALLENGE_NONCE,
      nowSeconds: NOW + 60 * 3_600,
    })
    expect(dupRes.valid).toBe(false)
    expect(dupRes.validApprovalCount).toBe(1)
    expect(dupRes.rejectedApprovals.filter((r) => r.errorCode === 'DUPLICATE_GUARDIAN_APPROVAL')).toHaveLength(2)

    // Credential substitution attack fails closed
    const subRes = await verifyGuardianRecoveryQuorum(guardianSet, [a1, a2, a3], {
      subjectManifest: subject.manifest,
      guardianManifests,
      recoveryRequestId: RECOVERY_REQ_ID,
      proposedCredential: COMPETING_CRED,
      challengeNonce: CHALLENGE_NONCE,
      nowSeconds: NOW + 60 * 3_600,
    })
    expect(subRes.valid).toBe(false)
    expect(subRes.validApprovalCount).toBe(0)
    expect(subRes.rejectedApprovals.every((r) => r.errorCode === 'PROPOSED_CREDENTIAL_MISMATCH')).toBe(true)
  })

  it('resists approval-spam DoS and halts on conflicting recovery requests', async () => {
    const { subject, guardians, guardianSet, guardianManifests, approveBy } = await setup3Of5Scenario()
    const outsider = await makeIdentityFixture(9, 'eve', 'ML-DSA-65')

    const valid1 = await approveBy(guardians[0]!)
    const valid2 = await approveBy(guardians[1]!)
    const valid3 = await approveBy(guardians[2]!)

    // DoS spam: bogus object, tampered signature, outsider guardian, expired approval, wrong nonce
    const tampered = { ...valid1, approvalId: 'tampered-1', challengeNonce: 'wrong-nonce-1234567890' }
    const outsiderApproval = await signGuardianRecoveryApproval(
      {
        version: 1,
        kind: 'guardian_recovery_approval',
        approvalId: 'outsider-1',
        recoveryRequestId: RECOVERY_REQ_ID,
        guardianSetId: guardianSet.setId,
        guardianSetHash: valid1.guardianSetHash,
        subjectIdentity: subject.urn,
        subjectGenesisFingerprint: subject.genesisFingerprint,
        guardianIdentity: outsider.urn,
        guardianGenesisFingerprint: outsider.genesisFingerprint,
        proposedCredential: PROPOSED_CRED,
        challengeNonce: CHALLENGE_NONCE,
        issuedAt: NOW,
        expiresAt: NOW + 5 * 86_400,
      },
      {
        credentialId: outsider.credentialId,
        algorithm: outsider.algorithm,
        publicKeyBase64Url: outsider.pubB64,
        secretKey: outsider.kp.secretKey,
      },
    )
    const expiredApproval = await approveBy(guardians[3]!, {
      approvalId: 'expired-g4',
      issuedAt: NOW - 3 * 86_400,
      expiresAt: NOW, // expired by execution time
    })

    const dosRes = await verifyGuardianRecoveryQuorum(
      guardianSet,
      [{ junk: true }, tampered, outsiderApproval, expiredApproval, valid1, valid2, valid3],
      {
        subjectManifest: subject.manifest,
        guardianManifests: { ...guardianManifests, [outsider.urn]: outsider.manifest },
        recoveryRequestId: RECOVERY_REQ_ID,
        proposedCredential: PROPOSED_CRED,
        challengeNonce: CHALLENGE_NONCE,
        nowSeconds: NOW + 49 * 3_600,
      },
    )
    expect(dosRes.valid).toBe(true)
    expect(dosRes.executable).toBe(true)
    expect(dosRes.acceptedApprovals).toHaveLength(3)
    expect(dosRes.rejectedApprovals).toHaveLength(4)

    // Conflicting recovery request from a valid designated guardian targeting a different proposed key -> HALT
    const conflictingApproval = await approveBy(guardians[4]!, {
      approvalId: 'conflict-g5',
      recoveryRequestId: 'rec-req-0002',
      proposedCredential: COMPETING_CRED,
      challengeNonce: 'nonce-competing-request-0002',
      issuedAt: NOW + 60,
    })

    const conflictRes = await verifyGuardianRecoveryQuorum(guardianSet, [valid1, valid2, valid3], {
      subjectManifest: subject.manifest,
      guardianManifests,
      recoveryRequestId: RECOVERY_REQ_ID,
      proposedCredential: PROPOSED_CRED,
      challengeNonce: CHALLENGE_NONCE,
      concurrentApprovals: [conflictingApproval],
      nowSeconds: NOW + 49 * 3_600,
    })
    expect(conflictRes.valid).toBe(false)
    expect(conflictRes.executable).toBe(false)
    expect(conflictRes.status).toBe('conflicting_requests')
    expect(conflictRes.errorCode).toBe('CONFLICTING_RECOVERY_REQUESTS')

    // NaN/Infinity clock options MUST NOT bypass the mandatory 48h hold window
    for (const clockOpts of [
      { nowSeconds: Number.NaN },
      { nowSeconds: NOW + 60, clockSkewSeconds: Number.POSITIVE_INFINITY },
      { nowSeconds: NOW + 60, clockSkewSeconds: -1 },
    ]) {
      const badClock = await verifyGuardianRecoveryQuorum(guardianSet, [valid1, valid2, valid3], {
        subjectManifest: subject.manifest,
        guardianManifests,
        recoveryRequestId: RECOVERY_REQ_ID,
        proposedCredential: PROPOSED_CRED,
        challengeNonce: CHALLENGE_NONCE,
        ...clockOpts,
      })
      expect(badClock.valid).toBe(false)
      expect(badClock.executable).toBe(false)
      expect(badClock.errorCode).toBe('SCHEMA_INVALID')
    }

    // One corrupted guardian manifest publicKeyRaw must be rejected into rejectedApprovals without crashing an honest quorum
    const brokenG4Manifest: PublicKeyManifestV1 = {
      ...guardians[3]!.manifest,
      credentials: [{ ...guardians[3]!.manifest.credentials[0]!, publicKeyRaw: 'AAAA' }],
    }
    const g4Approval = await approveBy(guardians[3]!, { approvalId: 'broken-key-g4' })
    const resilientRes = await verifyGuardianRecoveryQuorum(guardianSet, [g4Approval, valid1, valid2, valid3], {
      subjectManifest: subject.manifest,
      guardianManifests: { ...guardianManifests, [guardians[3]!.urn]: brokenG4Manifest },
      recoveryRequestId: RECOVERY_REQ_ID,
      proposedCredential: PROPOSED_CRED,
      challengeNonce: CHALLENGE_NONCE,
      nowSeconds: NOW + 49 * 3_600,
    })
    expect(resilientRes.valid).toBe(true)
    expect(resilientRes.executable).toBe(true)
    expect(resilientRes.acceptedApprovals).toHaveLength(3)
    expect(resilientRes.rejectedApprovals).toHaveLength(1)
    expect(resilientRes.rejectedApprovals[0]!.errorCode).toBe('GUARDIAN_SIGNATURE_INVALID')
  })
})
