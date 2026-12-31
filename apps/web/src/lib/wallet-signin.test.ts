import { afterEach, describe, expect, it, vi } from 'vitest'
import { signWalletChallenge } from './auth'

const address = '0x' + '1'.repeat(40)
const nonce = 'abcd1234'

function challenge(host: string, origin: string) {
  return [
    `${host} wants you to sign in with your Ethereum account:`,
    address, '', 'Sign in to Virvi to manage your scenes and analytics.', '',
    `URI: ${origin}`, 'Version: 1', 'Chain ID: 1', `Nonce: ${nonce}`, 'Issued At: 2026-12-31T00:00:00.000Z',
  ].join('\n')
}

function setup(origin: string, message: unknown) {
  const request = vi.fn(async ({ method }: { method: string }) => method === 'eth_requestAccounts' ? [address] : 'signature')
  vi.stubGlobal('window', { location: new URL('/signin/', origin), ethereum: { request } })
  vi.stubGlobal('fetch', async () => Response.json({ nonce, message }))
  return request
}

describe('wallet sign-in', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it.each(['https://virvi.io', 'https://api.virvi.io', 'http://localhost:3000'])('signs the original message for %s', async (origin) => {
    const message = challenge(new URL(origin).host, origin)
    const request = setup(origin, message)
    await expect(signWalletChallenge()).resolves.toEqual({ address, nonce, signature: 'signature' })
    expect(request).toHaveBeenCalledWith({ method: 'personal_sign', params: ['0x' + Buffer.from(message).toString('hex'), address] })
  })

  it.each([
    ['another site', challenge('virvi.io', 'https://virvi.io')],
    ['wrong domain', challenge('api.virvi.io.example', 'https://api.virvi.io')],
    ['wrong URI', challenge('api.virvi.io', 'http://api.virvi.io')],
    ['duplicate URI', challenge('api.virvi.io', 'https://api.virvi.io\nURI: https://virvi.io')],
    ['missing message', undefined],
  ])('stops before personal_sign for %s', async (_, message) => {
    const request = setup('https://api.virvi.io', message)
    await expect(signWalletChallenge()).rejects.toThrow(/does not match this site/i)
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith({ method: 'eth_requestAccounts' })
  })
})
