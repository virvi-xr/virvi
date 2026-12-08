import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SUPPORTED_LOCALES } from '@virvixr/shared'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

describe('LIV-28: User preferred locale endpoints', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let user: TestUser

  beforeEach(async () => {
    await resetDb()
    app = await testApp()
    user = await createUser({ name: 'Polyglot Creator' })
  })

  afterEach(async () => {
    await app.close()
  })

  const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })

  it('defaults to null, persists normalized locales across all 9 supported languages, and clears back to null', async () => {
    const initial = await app.inject({ method: 'GET', url: '/api/auth/locale', headers: as(user) })
    expect(initial.statusCode).toBe(200)
    expect(initial.json()).toEqual({ locale: null })

    // Normalizes BCP-47 variants
    const pt = await app.inject({
      method: 'PUT',
      url: '/api/auth/locale',
      headers: as(user),
      payload: { locale: 'pt-br' },
    })
    expect(pt.statusCode).toBe(200)
    expect(pt.json()).toEqual({ locale: 'pt-BR' })

    const zh = await app.inject({
      method: 'PUT',
      url: '/api/auth/locale',
      headers: as(user),
      payload: { locale: 'zh-Hans-CN' },
    })
    expect(zh.statusCode).toBe(200)
    expect(zh.json()).toEqual({ locale: 'zh-CN' })

    const readBack = await app.inject({ method: 'GET', url: '/api/auth/locale', headers: as(user) })
    expect(readBack.statusCode).toBe(200)
    expect(readBack.json()).toEqual({ locale: 'zh-CN' })

    // Every canonical supported locale is accepted
    for (const code of SUPPORTED_LOCALES) {
      const res = await app.inject({
        method: 'PUT',
        url: '/api/auth/locale',
        headers: as(user),
        payload: { locale: code },
      })
      expect(res.statusCode).toBe(200)
      expect(res.json()).toEqual({ locale: code })
    }

    // Clears preference back to automatic (null)
    const cleared = await app.inject({
      method: 'PUT',
      url: '/api/auth/locale',
      headers: as(user),
      payload: { locale: null },
    })
    expect(cleared.statusCode).toBe(200)
    expect(cleared.json()).toEqual({ locale: null })

    const afterClear = await app.inject({ method: 'GET', url: '/api/auth/locale', headers: as(user) })
    expect(afterClear.json()).toEqual({ locale: null })
  })

  it('rejects unsupported locales with 400 and rejects unauthenticated or API-key callers', async () => {
    const bad = await app.inject({
      method: 'PUT',
      url: '/api/auth/locale',
      headers: as(user),
      payload: { locale: 'xx-YY' },
    })
    expect(bad.statusCode).toBe(400)
    expect(bad.json().error).toBe('unsupported_locale')
    expect(bad.json().supported).toEqual([...SUPPORTED_LOCALES])

    const unauth = await app.inject({ method: 'GET', url: '/api/auth/locale' })
    expect(unauth.statusCode).toBe(401)

    const createdKey = await app.inject({
      method: 'POST',
      url: '/api/keys',
      headers: as(user),
      payload: { name: 'Locale test key', access: 'full' },
    })
    expect(createdKey.statusCode).toBe(201)
    const rawKey = createdKey.json().key as string
    const keyPut = await app.inject({
      method: 'PUT',
      url: '/api/auth/locale',
      headers: { authorization: `Bearer ${rawKey}` },
      payload: { locale: 'ja' },
    })
    expect(keyPut.statusCode).toBe(403)
    expect(keyPut.json().error).toBe('account_required')
  })
})
