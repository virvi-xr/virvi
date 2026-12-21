import { describe, it, expect } from 'vitest'
import { bytesToBase64Url } from '@virvixr/proof-verify'
import {
  extractPrfOutputFromAssertion,
  findWrappingCredentialInOptions,
  stripPrfFromAssertion,
  withPrfEvalExtension,
  withPrfRegistrationExtension,
} from './proof-pq'

describe('WebAuthn PRF helpers for ML-DSA pairing', () => {
  it('encodes extensions.prf.eval.first as a BufferSource (Uint8Array), not a string', () => {
    const rawSalt = new Uint8Array(32).map((_, i) => i + 1)
    const saltB64Url = bytesToBase64Url(rawSalt)

    const out = withPrfEvalExtension(
      { challenge: 'abc', rpId: 'virvi.io' },
      saltB64Url,
    )

    const first = (out.extensions as unknown as { prf: { eval: { first: unknown } } }).prf.eval.first
    expect(ArrayBuffer.isView(first)).toBe(true)
    expect(first).toBeInstanceOf(Uint8Array)
    expect(Array.from(first as Uint8Array)).toEqual(Array.from(rawSalt))
  })

  it('pins allowCredentials to wrappingCredentialId when multiple passkeys exist on an identity', () => {
    const saltB64Url = bytesToBase64Url(new Uint8Array(32).fill(7))
    const options = {
      challenge: 'abc',
      rpId: 'virvi.io',
      allowCredentials: [
        { id: 'cred-other', type: 'public-key' as const },
        { id: 'cred-wrapper', type: 'public-key' as const },
      ],
    }

    expect(findWrappingCredentialInOptions(options, 'cred-wrapper')).toBe('present')
    expect(findWrappingCredentialInOptions(options, 'cred-revoked')).toBe('missing')
    expect(findWrappingCredentialInOptions(options, undefined)).toBe('unpinned')

    const pinned = withPrfEvalExtension(options, saltB64Url, 'cred-wrapper')
    expect(pinned.allowCredentials).toEqual([{ id: 'cred-wrapper', type: 'public-key' }])

    const unpinned = withPrfEvalExtension(options, saltB64Url)
    expect(unpinned.allowCredentials).toHaveLength(2)
  })

  it('adds extensions.prf = {} on passkey registration without dropping existing extensions', () => {
    const out = withPrfRegistrationExtension({
      challenge: 'abc',
      rp: { name: 'Virvi', id: 'virvi.io' },
      user: { id: 'u1', name: 'alice', displayName: 'Alice' },
      pubKeyCredParams: [{ alg: -7, type: 'public-key' }],
      extensions: { credProps: true },
    })

    expect(out.extensions).toMatchObject({ credProps: true, prf: {} })
  })

  it('extracts PRF output from ArrayBuffer/Uint8Array and strips prf from clientExtensionResults before server submission', () => {
    const secret = new Uint8Array(32).fill(0xab)
    const assertion = {
      id: 'cred-1',
      rawId: 'cred-1',
      type: 'public-key',
      response: {
        clientDataJSON: 'e30',
        authenticatorData: 'AA',
        signature: 'AA',
      },
      clientExtensionResults: {
        appid: false,
        prf: { results: { first: secret.buffer } },
      },
    } as any

    const extracted = extractPrfOutputFromAssertion(assertion)
    expect(extracted).toBeInstanceOf(Uint8Array)
    expect(Array.from(extracted!)).toEqual(Array.from(secret))

    const stripped = stripPrfFromAssertion(assertion)
    expect((stripped.clientExtensionResults as Record<string, unknown>).prf).toBeUndefined()
    expect((stripped.clientExtensionResults as Record<string, unknown>).appid).toBe(false)
  })
})
