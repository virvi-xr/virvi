import Fastify from 'fastify'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { config } from '../src/config.js'
import authRoutes from '../src/routes/auth.js'
import { verifyLink } from '../src/auth/email-verification.js'
import { buildOrgInviteEmail, buildPasswordResetEmail } from '../src/services/email.js'

describe('account links when the API and dashboard have different origins', () => {
  const web = 'https://dashboard.example'
  const api = 'https://api.example'
  const prev = { ...config }
  const app = Fastify()
  beforeAll(async () => {
    Object.assign(config, {
      webAppUrl: web + '/', publicUrl: api, oauthCallbackUrl: api,
      googleClientId: 'google', googleClientSecret: 'test',
      discordClientId: 'discord', discordClientSecret: 'test',
      appleSigninServiceId: 'apple', appleSigninTeamId: 'team', appleSigninKeyId: 'key', appleSigninPrivateKey: 'test',
    })
    await app.register(authRoutes)
  })
  afterAll(async () => {
    Object.assign(config, prev)
    await app.close()
  })

  it.each(['google', 'discord', 'apple'])('%s keeps provider callbacks on the API and browser errors on the dashboard', async (provider) => {
    const path = `/api/auth/${provider}`
    const state = 'abcd1234abcd1234'
    const start = await app.inject({ method: 'GET', url: `${path}?state=${state}` })
    const consent = new URL(start.headers.location!)
    expect(consent.searchParams.get('redirect_uri')).toBe(`${api}${path}/callback`)
    expect(consent.searchParams.get('state')).toBe(state)
    expect(String(start.headers['set-cookie'])).toContain(`virvi_oauth_${state}=1; Path=/api/auth;`)
    const callback = (data: string) => provider === 'apple'
      ? app.inject({ method: 'POST', url: `${path}/callback`, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: data })
      : app.inject({ method: 'GET', url: `${path}/callback?${data}` })
    const denied = await callback('error=access_denied%26code%3Dfoo')
    expect(denied.headers.location).toBe(`${web}/auth/callback?error=access_denied%26code%3Dfoo`)
    const missingCookie = await callback(`code=c&state=${state}`)
    expect(missingCookie.headers.location).toBe(`${web}/auth/callback?error=state_mismatch`)
  })

  it('sends account email links to the dashboard with the token intact', () => {
    expect(verifyLink('a+b')).toBe(`${web}/auth/verify-email?token=a%2Bb`)
    expect(buildPasswordResetEmail('a+b').html).toContain(`href="${web}/auth/reset-password?token=a%2Bb"`)
    expect(buildOrgInviteEmail('Org', 'Bob', 'a+b').html).toContain(`href="${web}/auth/invite?token=a%2Bb"`)
  })
})
