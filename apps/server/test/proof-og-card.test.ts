import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { db } from '../src/db/connection.js'
import { identities, identityCredentials } from '../src/db/schema.js'
import { withProofProfileMeta, type ProofOgCardInput } from '../src/proof/og-card.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp } from './helpers/factories.js'

describe('Virvi Proof social embed cards (Open Graph / Twitter / Discord / iMessage)', () => {
  let app: Awaited<ReturnType<typeof testApp>>

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
  })

  afterEach(async () => {
    await app.close()
  })

  it('injects rich Open Graph, Twitter summary_large_image, and theme-color meta tags safely', () => {
    const baseHtml =
      '<!doctype html><html><head><title>Virvi</title><meta name="description" content="old"/><meta property="og:title" content="old"/><meta name="twitter:card" content="summary"/></head><body></body></html>'
    const card: ProofOgCardInput = {
      handle: 'alice-xr',
      displayName: 'Alice <XR> "Builder"',
      bio: 'Building open worlds & AR spaces',
      avatarUrl: null,
      bannerUrl: null,
      shortGenesisFingerprint: 'ab12cd34ef56',
      chainValid: true,
      activeKeyCount: 2,
      independentFactorCount: 2,
      activeBindingCount: 3,
      activeBindingKinds: ['x', 'github', 'ethereum'],
      hasOfflineRecoveryKit: true,
      karma: 14.5,
      trustTierLabel: 'Verified Contributor',
    }
    const out = withProofProfileMeta(
      baseHtml,
      card,
      'https://virvi.io/proof/alice-xr/',
      'https://virvi.io/api/proof/profiles/alice-xr/og.png?v=abc123',
    )
    expect(out).toContain('<title>Alice &lt;XR&gt; &quot;Builder&quot; (@alice-xr) · Virvi Proof</title>')
    expect(out).toContain('<meta name="theme-color" content="#2563eb"/>')
    expect(out).toContain('<meta property="og:site_name" content="Virvi Proof"/>')
    expect(out).toContain('<meta property="og:type" content="profile"/>')
    expect(out).toContain('<meta property="og:image" content="https://virvi.io/api/proof/profiles/alice-xr/og.png?v=abc123"/>')
    expect(out).toContain('<meta property="og:image:width" content="1200"/>')
    expect(out).toContain('<meta property="og:image:height" content="630"/>')
    expect(out).toContain('<meta name="twitter:card" content="summary_large_image"/>')
    expect(out).toContain('14.5 Karma')
    expect(out).not.toContain('content="old"')

    // $' / $& / $` sequences in displayName or bio must never trigger String.prototype.replace backreference expansion
    const dollarHtml = '<!doctype html><html><head><title>old</title></head><body>SENTINEL_BODY</body></html>'
    const dollarOut = withProofProfileMeta(
      dollarHtml,
      { ...card, displayName: "Alice $' $& $`", bio: "Bio $' end" },
      'https://virvi.io/proof/alice-xr/',
      'https://virvi.io/api/proof/profiles/alice-xr/og.png',
    )
    expect(dollarOut.match(/SENTINEL_BODY/g)).toHaveLength(1)
    expect(dollarOut).toContain("<title>Alice $' $&amp; $` (@alice-xr) · Virvi Proof</title>")
  })

  it('serves a 1200x630 PNG social card at /api/proof/profiles/:handle/og.png and 404 for unknown handles', async () => {
    const owner = await createUser({ email: 'og-alice@example.com' })
    const id = randomUUID()
    await db.insert(identities).values({
      id,
      urn: `urn:virvi:identity:${id}`,
      ownerUserId: owner.id,
      handle: 'og-alice',
      displayName: 'Alice Builder',
      bio: 'Metaverse & AR architect on Virvi.',
      genesisFingerprint: 'a'.repeat(96),
      status: 'active',
    })
    await db.insert(identityCredentials).values({
      identityId: id,
      credentialId: `cred-${id}`,
      label: 'YubiKey 5C',
      algorithm: 'ES256',
      publicKeyCose: 'cose',
      keyFingerprint: 'b'.repeat(96),
      storageClass: 'device_bound',
      attestationType: 'none',
      status: 'active',
      isGenesis: true,
    })

    const res = await app.inject({
      method: 'GET',
      url: '/api/proof/profiles/og-alice/og.png',
    })
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('image/png')
    expect(res.headers['cache-control']).toContain('public')

    const meta = await sharp(res.rawPayload).metadata()
    expect(meta.format).toBe('png')
    expect(meta.width).toBe(1200)
    expect(meta.height).toBe(630)

    const missing = await app.inject({
      method: 'GET',
      url: '/api/proof/profiles/does-not-exist-xyz/og.png',
    })
    expect(missing.statusCode).toBe(404)
  })
})
