import { describe, expect, it } from 'vitest'
import {
  buildDuressAlertEmail,
  buildDuressAllClearEmail,
  buildDuressWebhookPayload,
  decryptDuressPhrase,
  encryptDuressPhrase,
  extractSilentLocation,
  formatLocationForAlert,
  maskWebhookUrl,
  matchesDuressPhrase,
  normalizeEmergencyContacts,
  validateDuressWebhookUrl,
} from '../src/proof/duress.js'

describe('Virvi Proof Duress Protection / Silent Alarm (unit)', () => {
  it('encrypts, decrypts, and matches secret duress phrases case-insensitively with whitespace normalization', () => {
    const enc = encryptDuressPhrase('  Blue   Umbrella  ', 'test-secret-key')
    expect(enc).toMatch(/^v1:/)
    expect(enc).not.toContain('Blue')
    expect(enc).not.toContain('Umbrella')

    const plain = decryptDuressPhrase(enc, 'test-secret-key')
    expect(plain).toBe('  Blue   Umbrella  ')
    expect(decryptDuressPhrase(enc, 'wrong-secret')).toBeNull()
    expect(decryptDuressPhrase('corrupted', 'test-secret-key')).toBeNull()

    expect(matchesDuressPhrase(plain, ['Confirming transfer, bring the blue umbrella please'])).toBe(true)
    expect(matchesDuressPhrase(plain, ['Normal identity confirmation'])).toBe(false)
    // Phrases shorter than 3 chars never trigger accidentally
    expect(matchesDuressPhrase('ok', ['ok this is me'])).toBe(false)
  })

  it('validates and masks HTTPS webhook URLs while blocking SSRF targets', () => {
    const discordUrl = 'https://discord.com/api/webhooks/123456789/secretTokenAbcd1234'
    expect(validateDuressWebhookUrl(discordUrl)).toBe(discordUrl)
    expect(maskWebhookUrl(discordUrl)).toBe('https://discord.com/api/…/1234')

    expect(validateDuressWebhookUrl('')).toBeNull()
    expect(() => validateDuressWebhookUrl('http://discord.com/api/webhooks/1/2')).toThrow()
    expect(() => validateDuressWebhookUrl('https://127.0.0.1/hook')).toThrow()
    expect(() => validateDuressWebhookUrl('https://localhost:8080/hook')).toThrow()
    expect(() => validateDuressWebhookUrl('https://169.254.169.254/latest/meta-data')).toThrow()
    expect(() => validateDuressWebhookUrl('https://10.0.0.1/internal')).toThrow()
    expect(() => validateDuressWebhookUrl('https://user:pass@example.com/hook')).toThrow()
  })

  it('validates, deduplicates, and caps emergency contacts', () => {
    const contacts = normalizeEmergencyContacts([
      { email: 'Alice@Example.com', label: 'Spouse' },
      { email: 'alice@example.com', label: 'Duplicate' },
      { email: 'bob@example.com' },
    ])
    expect(contacts).toEqual([
      { email: 'alice@example.com', label: 'Spouse' },
      { email: 'bob@example.com' },
    ])

    expect(() => normalizeEmergencyContacts([{ email: 'not-an-email' }])).toThrow()
    expect(() =>
      normalizeEmergencyContacts([
        { email: '1@a.co' },
        { email: '2@a.co' },
        { email: '3@a.co' },
        { email: '4@a.co' },
        { email: '5@a.co' },
        { email: '6@a.co' },
      ]),
    ).toThrow()
  })

  it('extracts silent IP geolocation headers and pre-authorized GPS safely without throwing on bad inputs', () => {
    const loc = extractSilentLocation({
      headers: {
        'cf-ipcity': 'Miami',
        'cf-region': 'Florida',
        'cf-ipcountry': 'US',
        'cf-iplatitude': '25.7617',
        'cf-iplongitude': '-80.1918',
      },
      clientGeo: { lat: 25.77427, lon: -80.19366, accuracyM: 18.4 },
      now: new Date('2026-12-22T12:00:00Z'),
    })

    expect(loc).toEqual({
      ipCity: 'Miami',
      ipRegion: 'Florida',
      ipCountry: 'US',
      ipLat: 25.7617,
      ipLon: -80.1918,
      gpsLat: 25.77427,
      gpsLon: -80.19366,
      gpsAccuracyM: 18,
      capturedAt: '2026-12-22T12:00:00.000Z',
    })

    const formatted = formatLocationForAlert(loc)
    expect(formatted.summary).toContain('GPS: 25.77427, -80.19366 (±18m)')
    expect(formatted.summary).toContain('Approx. IP area: Miami, Florida, US')
    expect(formatted.mapsUrl).toContain('openstreetmap.org/?mlat=25.77427&mlon=-80.19366')

    // Invalid coordinates are ignored gracefully
    const invalidOnly = extractSilentLocation({
      headers: {},
      clientGeo: { lat: 999, lon: -999 },
    })
    expect(invalidOnly).toBeNull()
  })

  it('builds escaped HTML emails and Discord vs custom webhook payloads for alerts, test drills, and all-clear', () => {
    const email = buildDuressAlertEmail({
      isTest: false,
      handle: 'alice',
      displayName: 'Alice <script>alert(1)</script>',
      triggeredAt: '2026-12-22T12:00:00Z',
      customInstructions: 'Do NOT transfer <funds> — stall normally.',
      location: { ipCity: 'Austin', ipRegion: 'TX', ipCountry: 'US', ipLat: 30.2672, ipLon: -97.7431 },
      proofSummary: { mode: 'live', purpose: 'identity-verification', description: 'OTC trade check' },
      verifyUrl: 'https://virvi.io/proof/challenge/abc123',
    })
    expect(email.subject).toContain('[SILENT DURESS ALERT]')
    expect(email.html).toContain('Do NOT reply mentioning this message')
    expect(email.html).not.toContain('<script>')
    expect(email.html).toContain('&lt;script&gt;')
    expect(email.html).toContain('Austin, TX, US')

    const testEmail = buildDuressAlertEmail({
      isTest: true,
      handle: 'alice',
      displayName: 'Alice',
      triggeredAt: '2026-12-22T12:00:00Z',
      customInstructions: null,
      location: null,
    })
    expect(testEmail.subject).toContain('[TEST DRILL — NO EMERGENCY]')

    const allClear = buildDuressAllClearEmail({
      handle: 'alice',
      displayName: 'Alice',
      resolvedAt: '2026-12-22T13:00:00Z',
    })
    expect(allClear.subject).toContain('[ALL CLEAR]')
    expect(allClear.html).toContain('primary non-duress passkey')

    const discordPayload = buildDuressWebhookPayload(
      'https://discord.com/api/webhooks/123/abc',
      {
        kind: 'alert',
        handle: 'alice',
        displayName: 'Alice',
        timestamp: '2026-12-22T12:00:00Z',
        customInstructions: 'Call spouse',
      },
    )
    expect(String(discordPayload.content)).toContain('SILENT DURESS ALERT')
    expect(Array.isArray(discordPayload.embeds)).toBe(true)

    const customPayload = buildDuressWebhookPayload('https://hooks.example.com/security', {
      kind: 'test',
      handle: 'alice',
      displayName: 'Alice',
      timestamp: '2026-12-22T12:00:00Z',
    })
    expect(customPayload.event).toBe('virvi.proof.duress.test')
  })
})
