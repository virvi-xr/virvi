import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Wallet } from 'ethers'
import { config } from '../src/config.js'
import { resetDb } from './helpers/db.js'
import { testApp } from './helpers/factories.js'

describe('wallet sign-in origin', () => {
  const web = 'https://virvi.io'
  const api = 'https://api.virvi.io'
  const original = { webAppUrl: config.webAppUrl, publicUrl: config.publicUrl }
  const wallet = Wallet.createRandom()
  let app: Awaited<ReturnType<typeof testApp>>

  beforeAll(async () => {
    await resetDb()
    Object.assign(config, { webAppUrl: web + '/', publicUrl: api })
    app = await testApp()
  })
  afterAll(async () => {
    Object.assign(config, original)
    await app.close()
  })

  function challenge(origin?: string) {
    return app.inject({
      method: 'POST', url: '/api/auth/wallet/challenge', payload: { address: wallet.address },
      headers: { host: 'api.virvi.io', ...(origin === undefined ? {} : { origin }) },
    })
  }

  async function verify({ message, nonce }: { message: string; nonce: string }, origin: string) {
    return app.inject({
      method: 'POST', url: '/api/auth/wallet/verify', headers: { origin },
      payload: { address: wallet.address, nonce, signature: await wallet.signMessage(message) },
    })
  }

  it.each([web, api])('issues and verifies an exact sign-in for %s', async (origin) => {
    const res = await challenge(origin)
    expect(res.statusCode).toBe(200)
    const lines = res.json().message.split('\n')
    expect(lines[0]).toBe(`${new URL(origin).host} wants you to sign in with your Ethereum account:`)
    expect(lines).toContain(`URI: ${origin}`)
    expect((await verify(res.json(), origin)).statusCode).toBe(200)
  })

  it('defaults to the dashboard for clients without an Origin', async () => {
    expect((await challenge()).json().message).toContain(`\nURI: ${web}\n`)
  })

  it.each(['null', 'http://virvi.io', 'https://virvi.io:8443', 'https://virvi.io.example', 'https://other.virvi.io'])(
    'refuses an unconfigured origin %s', async (origin) => {
      expect((await challenge(origin)).statusCode).toBe(403)
    },
  )

  it('rejects a signed challenge from the other dashboard and consumes it', async () => {
    const proof = (await challenge(api)).json()
    expect((await verify(proof, web)).statusCode).toBe(401)
    expect((await verify(proof, api)).statusCode).toBe(401)
  })
})
