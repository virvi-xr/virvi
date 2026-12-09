import { describe, it, expect } from 'vitest'
import { partitionManagedBindings, type PublicProofBinding } from './proof'

function makeBinding(overrides: Partial<PublicProofBinding> & Pick<PublicProofBinding, 'id' | 'kind' | 'externalId' | 'status'>): PublicProofBinding {
  return {
    displayLabel: overrides.externalId,
    verificationMethod: 'github_gist',
    anchorsGenesisFingerprint: false,
    disputeReason: null,
    disputedAgainstBindingId: null,
    authorizedByCredentialId: null,
    verifiedAt: '2026-12-09T00:00:00.000Z',
    revokedAt: overrides.status === 'revoked' ? '2026-12-09T01:00:00.000Z' : null,
    compromisedAt: null,
    compromiseNote: null,
    archivedAt: null,
    createdAt: '2026-12-09T00:00:00.000Z',
    ...overrides,
  }
}

describe('partitionManagedBindings', () => {
  it('hides an archived revoked binding once the same (kind, externalId) is actively bound again', () => {
    const activeGh = makeBinding({ id: 'b-active', kind: 'github', externalId: 'stevenwritescode', status: 'active' })
    const archivedSuperseded = makeBinding({
      id: 'b-old-disputed',
      kind: 'github',
      externalId: 'StevenWritesCode',
      status: 'revoked',
      disputeReason: 'Already bound elsewhere',
      archivedAt: '2026-12-09T02:00:00.000Z',
    })
    const activeX = makeBinding({ id: 'b-x', kind: 'x', externalId: 'stillwritescode', status: 'active' })

    const res = partitionManagedBindings([activeX, activeGh, archivedSuperseded])
    expect(res.visible.map((b) => b.id)).toEqual(['b-x', 'b-active'])
    expect(res.archived).toEqual([])
  })

  it('moves non-superseded archived revoked bindings into the archived drawer while keeping unarchived & disputed ones visible', () => {
    const archivedOldDomain = makeBinding({
      id: 'b-arch',
      kind: 'website',
      externalId: 'old.example.com',
      status: 'revoked',
      archivedAt: '2026-12-09T02:00:00.000Z',
    })
    const unarchivedRevoked = makeBinding({
      id: 'b-rev',
      kind: 'github',
      externalId: 'unarchived-user',
      status: 'revoked',
      archivedAt: null,
    })
    const activeDisputed = makeBinding({
      id: 'b-disp',
      kind: 'github',
      externalId: 'disputed-user',
      status: 'disputed',
      disputeReason: 'Conflict',
    })
    const compromised = makeBinding({
      id: 'b-comp',
      kind: 'ethereum',
      externalId: '0x1111111111111111111111111111111111111111',
      status: 'compromised',
    })

    const res = partitionManagedBindings([archivedOldDomain, unarchivedRevoked, activeDisputed, compromised])
    expect(res.visible.map((b) => b.id)).toEqual(['b-rev', 'b-disp', 'b-comp'])
    expect(res.archived.map((b) => b.id)).toEqual(['b-arch'])
  })
})
