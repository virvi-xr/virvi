import type { FastifyInstance } from 'fastify'
import { desc, eq } from 'drizzle-orm'
import {
  APP_LAUNCH_APPS,
  type AdminAppLaunchSignup,
  type AdminAppLaunchSignups,
  type AppLaunchApp,
  type AppLaunchSignupError,
  type AppLaunchSignupInput,
} from '@virvixr/shared'
import { db } from '../db/connection.js'
import { appLaunchSignups } from '../db/schema.js'
import { authenticate } from '../middleware/auth.js'
import { requireAdmin } from '../auth/admin.js'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Parsed = { ok: true; email: string; apps: AppLaunchApp[] } | { ok: false; error: AppLaunchSignupError }

function parse(body: Partial<Record<keyof AppLaunchSignupInput, unknown>> | null | undefined): Parsed {
  const b = body ?? {}
  const email = (typeof b.email === 'string' ? b.email.trim() : '').toLowerCase()
  if (email.length > 254 || !EMAIL.test(email)) return { ok: false, error: 'invalid_email' }
  if (!Array.isArray(b.apps) || b.apps.length === 0 || b.apps.length > 20) return { ok: false, error: 'apps_required' }
  if (b.apps.some((a) => !APP_LAUNCH_APPS.includes(a as AppLaunchApp))) return { ok: false, error: 'invalid_app' }
  if (b.consent !== true) return { ok: false, error: 'consent_required' }
  // In the list's own order, each once
  return { ok: true, email, apps: APP_LAUNCH_APPS.filter((a) => (b.apps as unknown[]).includes(a)) }
}

const toAdmin = (r: typeof appLaunchSignups.$inferSelect): AdminAppLaunchSignup => ({
  id: r.id,
  email: r.email,
  apps: r.apps as AppLaunchApp[],
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
})

/** Launch news for the Virvi AR apps (virvi.io/downloads): a public sign-up and the admin list. */
export default async function appLaunchSignupRoutes(app: FastifyInstance) {
  app.post<{ Body: Partial<AppLaunchSignupInput> }>(
    '/api/app-launch-signups',
    { config: { rateLimit: { max: 5, timeWindow: '1 hour' } } },
    async (request, reply) => {
      // Honeypot: answer like a success so bots learn nothing, store nothing
      if (typeof request.body?.nickname === 'string' && request.body.nickname !== '') return reply.status(201).send({ ok: true })
      const p = parse(request.body)
      if (!p.ok) return reply.status(400).send({ error: p.error })
      const now = new Date()
      await db
        .insert(appLaunchSignups)
        .values({ email: p.email, apps: p.apps, consentAt: now, createdAt: now, updatedAt: now })
        .onConflictDoUpdate({ target: appLaunchSignups.email, set: { apps: p.apps, consentAt: now, updatedAt: now } })
      return reply.status(201).send({ ok: true })
    },
  )

  app.get('/api/admin/app-launch-signups', { preHandler: [authenticate, requireAdmin] }, async (_request, reply) => {
    const rows = await db.select().from(appLaunchSignups).orderBy(desc(appLaunchSignups.createdAt)).limit(5000)
    const signups = rows.map(toAdmin)
    const totals = Object.fromEntries(APP_LAUNCH_APPS.map((a) => [a, signups.filter((s) => s.apps.includes(a)).length])) as Record<AppLaunchApp, number>
    const body: AdminAppLaunchSignups = { signups, totals }
    return reply.header('Cache-Control', 'private, no-store').send(body)
  })

  // Deletion on request (the privacy policy's promise), from the admin list
  app.delete<{ Params: { id: string } }>('/api/admin/app-launch-signups/:id', { preHandler: [authenticate, requireAdmin] }, async (request, reply) => {
    reply.header('Cache-Control', 'private, no-store')
    if (!UUID.test(request.params.id)) return reply.status(404).send({ error: 'not_found' })
    const gone = await db.delete(appLaunchSignups).where(eq(appLaunchSignups.id, request.params.id)).returning({ id: appLaunchSignups.id })
    if (!gone.length) return reply.status(404).send({ error: 'not_found' })
    return reply.status(204).send()
  })
}
