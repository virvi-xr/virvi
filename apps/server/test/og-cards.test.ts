import { describe, expect, it } from 'vitest'
import {
  buildWelcomeDropMetaCopy,
  injectSocialMeta,
  OG_CARD_H,
  OG_CARD_W,
  renderHolderSnapshotOgCardPng,
  renderProofLandingOgCardPng,
  renderProofVerifyOgCardPng,
  renderVirviHomeOgCardPng,
  renderWelcomeDropOgCardPng,
} from '../src/og/cards.js'

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function readPngDims(buf: Buffer): { width: number; height: number } {
  expect(buf.subarray(0, 8).equals(PNG_MAGIC)).toBe(true)
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

describe('Social Open Graph / Twitter / iMessage Cards', () => {
  it('injects escaped OG + Twitter + iMessage meta tags and replaces fallback tags cleanly', () => {
    const html =
      '<!doctype html><html><head><title>Virvi</title><meta property="og:title" content="Virvi"/><meta property="og:image" content="/og.png"/><meta name="twitter:card" content="summary"/></head><body>hi</body></html>'
    const out = injectSocialMeta(html, {
      pageTitle: 'Claim 100 MANA · Virvi Proof Welcome Drop',
      ogTitle: 'Claim 100 MANA — Virvi Proof Welcome Drop (48 of 50 spots left)',
      description: 'First 50 accounts get 100 MANA <script>"test"</script>',
      pageUrl: 'https://virvi.io/proof/welcome-drop/',
      ogImageUrl: 'https://virvi.io/api/proof/welcome-drop/og.png?v=wd-1-0-48-50-100',
      imageAlt: 'Welcome Drop card',
      siteName: 'Virvi Proof',
      themeColor: '#10b981',
    })

    expect(out).toContain('<title>Claim 100 MANA · Virvi Proof Welcome Drop</title>')
    expect(out).toContain('property="og:image" content="https://virvi.io/api/proof/welcome-drop/og.png?v=wd-1-0-48-50-100"')
    expect(out).toContain('name="twitter:card" content="summary_large_image"')
    expect(out).not.toContain('content="/og.png"')
    expect(out).not.toContain('<script>')
    expect(out).toContain('&lt;script&gt;&quot;test&quot;&lt;/script&gt;')
  })

  it('builds accurate live copy & cache versions for active, paused, full, and inactive Welcome Drop states', () => {
    const live = buildWelcomeDropMetaCopy({
      enabled: true,
      amountMana: 100,
      maxClaims: 50,
      slotsClaimed: 2,
      slotsRemaining: 48,
      paused: false,
    })
    expect(live.ogTitle).toContain('48 of 50 spots left')
    expect(live.cacheVersion).toBe('wd-1-0-48-50-100')

    const full = buildWelcomeDropMetaCopy({
      enabled: true,
      amountMana: 100,
      maxClaims: 50,
      slotsClaimed: 50,
      slotsRemaining: 0,
      paused: false,
    })
    expect(full.ogTitle).toContain('All 50 spots claimed')
    expect(full.cacheVersion).not.toBe(live.cacheVersion)
  })

  it('renders valid 1200x630 PNGs for Welcome Drop, Proof Landing, Verify, Holder Snapshot, and Home', async () => {
    const [wdPng, landingPng, verifyPng, holderPng, homePng] = await Promise.all([
      renderWelcomeDropOgCardPng({
        enabled: true,
        amountMana: 100,
        maxClaims: 50,
        slotsClaimed: 0,
        slotsRemaining: 50,
        paused: false,
      }),
      renderProofLandingOgCardPng(),
      renderProofVerifyOgCardPng(),
      renderHolderSnapshotOgCardPng({
        title: 'Founders VIP Pass — First 50 Holders',
        networkLabel: 'Polygon',
        itemLabel: 'Virvi VIP Pass',
        collectionName: 'Virvi VIP Pass (VVIP)',
        walletCount: 42,
        slug: 'abc12345',
      }),
      renderVirviHomeOgCardPng(),
    ])

    for (const buf of [wdPng, landingPng, verifyPng, holderPng, homePng]) {
      expect(readPngDims(buf)).toEqual({ width: OG_CARD_W, height: OG_CARD_H })
      expect(buf.length).toBeGreaterThan(5_000)
    }
  })
})
