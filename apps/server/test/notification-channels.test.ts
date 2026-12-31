import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { inWorldNoticeText, SUPPORTED_LOCALES } from '@virvixr/shared'
import { config } from '../src/config.js'
import { db } from '../src/db/connection.js'
import { notifications, users } from '../src/db/schema.js'
import {
  buildNotificationDigestEmail,
  buildNotificationEmail,
  deliverInstantNotificationEmail,
  MAX_INSTANT_EMAILS_PER_HOUR,
  sendNotificationDigests,
} from '../src/notifications/email.js'
import { notify } from '../src/notifications/notifications.js'
import { resetDb } from './helpers/db.js'
import { createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

describe('LIV-30: Per-channel notification preferences, email rate limits, daily digests, and 9-language i18n', () => {
  it('links notifications, digests and preferences to the configured dashboard when the API is separate', () => {
    const original = { webAppUrl: config.webAppUrl, publicUrl: config.publicUrl }
    try {
      Object.assign(config, { webAppUrl: 'https://web.example/', publicUrl: 'https://api.example' })
      const instant = buildNotificationEmail('proof_security_alert', {})
      const digest = buildNotificationDigestEmail([{ kind: 'studio_invite', data: { designId: 'a b' } }])
      expect(instant.html).toContain('href="https://web.example/proof"')
      expect(digest.html).toContain('href="https://web.example/studio/a%20b"')
      expect(digest.html).toContain('href="https://web.example"')
      for (const email of [instant, digest]) {
        expect(email.html).toContain('href="https://web.example/settings"')
        expect(email.html).not.toContain('https://api.example')
      }
    } finally {
      Object.assign(config, original)
    }
  })

  it('renders localized in-world notices, instant emails, and daily digests for all 9 supported languages', () => {
    for (const locale of SUPPORTED_LOCALES) {
      const iw = inWorldNoticeText('beat_minted', { beatName: 'Opening Night', wallet: '0x1234567890abcdef1234567890abcdef12345678' }, locale)
      expect(iw).toBeTruthy()
      expect(iw).toContain('Opening Night')

      const instant = buildNotificationEmail('scene_update', { sceneId: 's1', sceneName: 'Club Neon', latest: '2.30.0' }, locale)
      expect(instant.locale).toBe(locale)
      expect(instant.html).toContain('Club Neon')
      expect(instant.html).toContain('2.30.0')

      const digest = buildNotificationDigestEmail(
        [
          { kind: 'scene_update', data: { sceneId: 's1', sceneName: 'Club Neon', latest: '2.30.0' } },
          { kind: 'beat_minted', data: { beatName: 'Opening Night' } },
        ],
        locale,
      )
      expect(digest.locale).toBe(locale)
      expect(digest.html).toContain('Club Neon')
      expect(digest.html).toContain('Opening Night')
    }
    // Verify Japanese actually translates copy
    const ja = buildNotificationDigestEmail([{ kind: 'scene_update', data: { sceneName: 'Club', latest: '2.30.0' } }], 'ja')
    expect(ja.subject).toContain('ダイジェスト')
  })

  describe('HTTP settings, instant rate limit, and daily digest runner', () => {
    let app: Awaited<ReturnType<typeof testApp>>
    let user: TestUser

    beforeEach(async () => {
      await resetDb()
      app = await testApp()
      user = await createUser({ email: 'creator@virvi.io', name: 'Creator' })
      await db.update(users).set({ locale: 'es' }).where(eq(users.id, user.id))
    })

    afterEach(async () => {
      await app.close()
    })

    const as = (u: TestUser) => ({ authorization: `Bearer ${tokenFor(u)}` })

    it('reads and updates per-channel preferences (inApp, inWorld, email, emailDigestEnabled) while staying backwards compatible', async () => {
      const initial = await app.inject({ method: 'GET', url: '/api/notifications/settings', headers: as(user) })
      expect(initial.statusCode).toBe(200)
      expect(initial.json().emailDigestEnabled).toBe(true)
      const rewards = initial.json().groups.find((g: any) => g.id === 'rewards')
      expect(rewards).toMatchObject({ on: true, inApp: true, inWorld: true, supportsInWorld: true, email: 'daily' })

      // Turn off inWorld only, switch email to instant, keep inApp on
      const patched = await app.inject({
        method: 'PUT',
        url: '/api/notifications/settings',
        headers: as(user),
        payload: { group: 'rewards', inApp: true, inWorld: false, email: 'instant' },
      })
      expect(patched.statusCode).toBe(200)
      expect(patched.json().groups.find((g: any) => g.id === 'rewards')).toMatchObject({
        on: true,
        inApp: true,
        inWorld: false,
        email: 'instant',
      })

      // Toggle account-level emailDigestEnabled independently
      const digestOff = await app.inject({
        method: 'PUT',
        url: '/api/notifications/settings',
        headers: as(user),
        payload: { emailDigestEnabled: false },
      })
      expect(digestOff.statusCode).toBe(200)
      expect(digestOff.json().emailDigestEnabled).toBe(false)

      // Invalid email mode -> 400
      const bad = await app.inject({
        method: 'PUT',
        url: '/api/notifications/settings',
        headers: as(user),
        payload: { group: 'rewards', email: 'weekly' },
      })
      expect(bad.statusCode).toBe(400)
    })

    it('enforces hourly instant email rate limits and rolls overflow into ONE localized daily digest without duplicates', async () => {
      const sent: Array<{ to: string; subject: string; html: string }> = []
      const fakeSender = async (to: string, subject: string, html: string) => {
        sent.push({ to, subject, html })
        return true
      }

      const t0 = new Date('2026-12-08T12:00:00Z')
      // Create MAX_INSTANT_EMAILS_PER_HOUR + 2 notifications and deliver instant emails
      const ids: string[] = []
      for (let i = 0; i < MAX_INSTANT_EMAILS_PER_HOUR + 2; i++) {
        const [row] = await db
          .insert(notifications)
          .values({ userId: user.id, kind: 'beat_minted', data: { beatName: `Beat #${i}` } })
          .returning({ id: notifications.id })
        ids.push(row.id)
        const outcome = await deliverInstantNotificationEmail(user.id, row.id, 'beat_minted', { beatName: `Beat #${i}` }, t0, fakeSender)
        if (i < MAX_INSTANT_EMAILS_PER_HOUR) expect(outcome).toBe('sent')
        else expect(outcome).toBe('rate_limited')
      }
      expect(sent).toHaveLength(MAX_INSTANT_EMAILS_PER_HOUR)

      // Also add a scene_update (default email: 'daily') and a muted-email studio notice (email: 'off')
      await app.inject({
        method: 'PUT',
        url: '/api/notifications/settings',
        headers: as(user),
        payload: { group: 'studio', email: 'off' },
      })
      await notify(user.id, 'scene_update', { sceneId: 'sc1', sceneName: 'Plaza', latest: '2.30.0' })
      await notify(user.id, 'studio_package_ready', { designId: 'd1', designName: 'Hidden Studio Item', category: 'hat' })

      // Run daily digest -> should bundle the 2 rate-limited beats + 1 scene_update (3 items total), EXCLUDING studio (email: 'off'), in Spanish!
      const digestRes = await sendNotificationDigests(new Date('2026-12-09T09:00:00Z'), fakeSender)
      expect(digestRes).toEqual({ usersEmailed: 1, notificationsIncluded: 3 })
      const digestMail = sent[sent.length - 1]
      expect(digestMail.to).toBe('creator@virvi.io')
      expect(digestMail.subject).toContain('resumen de Virvi')
      expect(digestMail.html).toContain('Plaza')
      expect(digestMail.html).toContain(`Beat #${MAX_INSTANT_EMAILS_PER_HOUR}`)
      expect(digestMail.html).not.toContain('Hidden Studio Item')

      // Running digest again within 20 hours sends nothing (cooldown + emailedAt already set)
      const secondRun = await sendNotificationDigests(new Date('2026-12-09T10:00:00Z'), fakeSender)
      expect(secondRun).toEqual({ usersEmailed: 0, notificationsIncluded: 0 })
    })

    it('renders streaming and Studio prompt meter emails in Spanish and links to the right pack (LIV-176, LIV-299)', () => {
      const warn = buildNotificationEmail('streaming_meter_warning', { remainingMinutes: 30 }, 'es')
      expect(warn.locale).toBe('es')
      expect(warn.html).toContain('quedan 30 minutos')
      expect(warn.html).toContain('Ajustes')

      const full = buildNotificationEmail('streaming_meter_exhausted', {}, 'es')
      expect(full.locale).toBe('es')
      expect(full.html).toContain('100% de tu cuota de transmisión')

      const grace = buildNotificationEmail('streaming_meter_exhausted', { liveGraceMinutes: 15 }, 'es')
      expect(grace.locale).toBe('es')
      expect(grace.html).toContain('periodo de gracia de 15 minutos')

      const promptWarn = buildNotificationEmail('studio_prompt_meter_warning', { remaining: 3 }, 'es')
      expect(promptWarn.locale).toBe('es')
      expect(promptWarn.html).toContain('te quedan 3')
      expect(promptWarn.html).toContain('/studio/checkout/?topup=1')

      const promptFull = buildNotificationEmail('studio_prompt_meter_exhausted', {}, 'en')
      expect(promptFull.locale).toBe('en')
      expect(promptFull.html).toContain('100% of your included Design Studio prompts')
      expect(promptFull.html).toContain('/studio/checkout/?topup=1')
    })
  })
})
