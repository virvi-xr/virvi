import { afterEach, describe, expect, it } from 'vitest'
import {
  expectedSocialProofToken,
  normalizeDomain,
  setBindingExternalIo,
  verifyExistingXPostForIdentity,
  verifyGitHubGistBinding,
  verifyWellKnownWebsiteBinding,
  verifyXPostBinding,
} from '../src/proof/bindings.js'
import { validateSignCount } from '../src/proof/cose.js'

const URN = 'urn:virvi:identity:11111111-2222-3333-4444-555555555555'
const NONCE = 'abcdef0123456789abcdef0123456789'
const TOKEN = expectedSocialProofToken(URN, NONCE)

afterEach(() => {
  setBindingExternalIo(null)
})

describe('Virvi Proof external binding & COSE security', () => {
  it('normalizeDomain rejects private/internal suffixes including .flycast and .localdomain', () => {
    expect(normalizeDomain('https://Alice.Example/path').externalId).toBe('alice.example')
    expect(() => normalizeDomain('db.flycast')).toThrow()
    expect(() => normalizeDomain('host.localdomain')).toThrow()
    expect(() => normalizeDomain('svc.internal..')).toThrow()
    expect(() => normalizeDomain('localhost')).toThrow()
  })

  it('verifyWellKnownWebsiteBinding handles null and non-object JSON without throwing', async () => {
    setBindingExternalIo({
      fetchPublicText: async () => ({ status: 200, text: 'null' }),
    })
    const nullRes = await verifyWellKnownWebsiteBinding({
      domain: 'alice.example',
      identityUrn: URN,
      genesisFingerprint: 'a'.repeat(96),
      nonce: NONCE,
    })
    expect(nullRes.ok).toBe(false)

    setBindingExternalIo({
      fetchPublicText: async () => ({ status: 200, text: '["array"]' }),
    })
    const arrRes = await verifyWellKnownWebsiteBinding({
      domain: 'alice.example',
      identityUrn: URN,
      genesisFingerprint: 'a'.repeat(96),
      nonce: NONCE,
    })
    expect(arrRes.ok).toBe(false)
  })

  it('verifyGitHubGistBinding checks authoritative owner via Gist API even for raw gist URLs', async () => {
    const requested: string[] = []
    setBindingExternalIo({
      fetchPublicText: async (url) => {
        requested.push(url)
        return {
          status: 200,
          text: JSON.stringify({
            owner: { login: 'attacker' },
            files: { 'proof.txt': { content: TOKEN } },
          }),
        }
      },
    })

    // Attacker submits victim username in raw gist URL pointing to attacker's gist ID
    const spoofed = await verifyGitHubGistBinding({
      username: 'victim',
      gistUrl: 'https://gist.githubusercontent.com/victim/deadbeef1234/raw/proof.txt',
      identityUrn: URN,
      nonce: NONCE,
    })
    expect(spoofed.ok).toBe(false)
    expect(requested).toEqual(['https://api.github.com/gists/deadbeef1234'])

    // Rejects embedded credentials and non-default ports before any fetch
    const credRes = await verifyGitHubGistBinding({
      username: 'victim',
      gistUrl: 'https://user:pass@gist.github.com/victim/deadbeef1234',
      identityUrn: URN,
      nonce: NONCE,
    })
    expect(credRes.ok).toBe(false)

    const portRes = await verifyGitHubGistBinding({
      username: 'victim',
      gistUrl: 'https://gist.github.com:8443/victim/deadbeef1234',
      identityUrn: URN,
      nonce: NONCE,
    })
    expect(portRes.ok).toBe(false)
    expect(requested).toHaveLength(1)

    // Succeeds when API confirms owner matches claimed username
    setBindingExternalIo({
      fetchPublicText: async () => ({
        status: 200,
        text: JSON.stringify({
          owner: { login: 'Victim' },
          files: { 'proof.txt': { content: `Verify ${TOKEN}` } },
        }),
      }),
    })
    const valid = await verifyGitHubGistBinding({
      username: 'victim',
      gistUrl: 'https://gist.githubusercontent.com/victim/deadbeef1234/raw/proof.txt',
      identityUrn: URN,
      nonce: NONCE,
    })
    expect(valid).toEqual({ ok: true, verifiedUrl: 'https://gist.github.com/victim/deadbeef1234' })
  })

  it('X post verifiers fail closed on non-JSON, missing/foreign author_url, or token outside html', async () => {
    // 1. Non-JSON 200 response (previously bypassed author check via fallback)
    setBindingExternalIo({
      fetchPublicText: async () => ({ status: 200, text: `<html>${TOKEN}</html>` }),
    })
    expect(
      (
        await verifyXPostBinding({
          username: 'alice',
          postUrl: 'https://x.com/alice/status/12345',
          identityUrn: URN,
          nonce: NONCE,
        })
      ).ok,
    ).toBe(false)
    expect(
      (
        await verifyExistingXPostForIdentity({
          postUrl: 'https://x.com/alice/status/12345',
          identityUrn: URN,
        })
      ).ok,
    ).toBe(false)

    // 2. Missing author_url and url
    setBindingExternalIo({
      fetchPublicText: async () => ({
        status: 200,
        text: JSON.stringify({ html: `<p>${TOKEN}</p>` }),
      }),
    })
    expect(
      (
        await verifyXPostBinding({
          username: 'alice',
          postUrl: 'https://x.com/alice/status/12345',
          identityUrn: URN,
          nonce: NONCE,
        })
      ).ok,
    ).toBe(false)

    // 3. Foreign author_url host
    setBindingExternalIo({
      fetchPublicText: async () => ({
        status: 200,
        text: JSON.stringify({
          author_url: 'https://evil.example/alice',
          html: `<p>${TOKEN}</p>`,
        }),
      }),
    })
    expect(
      (
        await verifyXPostBinding({
          username: 'alice',
          postUrl: 'https://x.com/alice/status/12345',
          identityUrn: URN,
          nonce: NONCE,
        })
      ).ok,
    ).toBe(false)

    // 4. Token present only in metadata (not oembed.html)
    setBindingExternalIo({
      fetchPublicText: async () => ({
        status: 200,
        text: JSON.stringify({
          author_url: 'https://x.com/alice',
          author_name: TOKEN,
          html: '<p>ordinary post</p>',
        }),
      }),
    })
    expect(
      (
        await verifyXPostBinding({
          username: 'alice',
          postUrl: 'https://x.com/alice/status/12345',
          identityUrn: URN,
          nonce: NONCE,
        })
      ).ok,
    ).toBe(false)
  })

  it('validateSignCount rejects counter rollback to zero on device-bound credentials', () => {
    expect(
      validateSignCount({ storageClass: 'device_bound', previousCount: 5, newCount: 0 }).ok,
    ).toBe(false)
    expect(
      validateSignCount({ storageClass: 'device_bound', previousCount: 5, newCount: 5 }).ok,
    ).toBe(false)
    expect(
      validateSignCount({ storageClass: 'device_bound', previousCount: 5, newCount: 6 }),
    ).toEqual({ ok: true, nextCount: 6 })
    expect(
      validateSignCount({ storageClass: 'synced', previousCount: 5, newCount: 0 }),
    ).toEqual({ ok: true, nextCount: 5 })
  })
})
