/**
 * Extensible World / Metaverse Registry (LIV-289).
 * Built-in worlds are seeded idempotently; any authenticated user or metaverse operator can submit a new world
 * (immediately usable on their own events; admins can verify it so it appears in the global dropdown for everyone).
 */
import { asc, eq, or, sql } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { metaversePlatforms, type MetaversePlatformCategory } from '../db/schema.js'
import { assertPublicHttpUrl } from '../net/public-url.js'
import { isUuid } from '../auth/scene-from.js'

export interface BuiltInPlatformSeed {
  slug: string
  name: string
  category: MetaversePlatformCategory
  homepageUrl: string | null
  accentColor: string
  joinUrlTemplate?: string | null
  joinHint: string
}

export const PLATFORM_CATEGORIES: ReadonlySet<MetaversePlatformCategory> = new Set([
  'virvi',
  'web3',
  'webxr',
  'vr',
  'gaming',
  'spatial',
  'stream',
  'physical',
  'custom',
])

export const BUILT_IN_PLATFORMS: readonly BuiltInPlatformSeed[] = [
  // First-class Virvi-integrated worlds
  {
    slug: 'decentraland',
    name: 'Decentraland',
    category: 'virvi',
    homepageUrl: 'https://decentraland.org',
    accentColor: '#ff2d55',
    joinUrlTemplate: 'https://decentraland.org/play/?position={x},{y}',
    joinHint: 'Parcel (e.g. 10,-20) or World (e.g. myworld.dcl.eth)',
  },
  {
    slug: 'hyperfy',
    name: 'Hyperfy',
    category: 'virvi',
    homepageUrl: 'https://hyperfy.io',
    accentColor: '#38bdf8',
    joinUrlTemplate: 'https://{world}',
    joinHint: 'https://your-world.virvi.world or self-hosted Hyperfy URL',
  },
  {
    slug: 'virvi-ar',
    name: 'Virvi AR / In-Person',
    category: 'physical',
    homepageUrl: 'https://virvi.io',
    accentColor: '#34d399',
    joinHint: 'Venue name & city (optional map link)',
  },

  // WebXR & Open Metaverse
  { slug: 'spatial', name: 'Spatial', category: 'webxr', homepageUrl: 'https://www.spatial.io', accentColor: '#818cf8', joinHint: 'https://www.spatial.io/s/...' },
  { slug: 'voxels', name: 'Voxels', category: 'web3', homepageUrl: 'https://www.voxels.com', accentColor: '#f59e0b', joinHint: 'https://www.voxels.com/play?coords=...' },
  { slug: 'somnium-space', name: 'Somnium Space', category: 'web3', homepageUrl: 'https://somniumspace.com', accentColor: '#22d3ee', joinHint: 'https://somniumspace.com/parcel/...' },
  { slug: 'mona', name: 'Mona', category: 'web3', homepageUrl: 'https://monaverse.com', accentColor: '#a78bfa', joinHint: 'https://monaverse.com/spaces/...' },
  { slug: 'oncyber', name: 'OnCyber', category: 'web3', homepageUrl: 'https://oncyber.io', accentColor: '#e879f9', joinHint: 'https://oncyber.io/...' },
  { slug: 'viverse', name: 'VIVERSE', category: 'webxr', homepageUrl: 'https://www.viverse.com', accentColor: '#60a5fa', joinHint: 'https://worlds.viverse.com/...' },
  { slug: 'frame-vr', name: 'Frame VR', category: 'webxr', homepageUrl: 'https://learn.framevr.io', accentColor: '#34d399', joinHint: 'https://framevr.io/...' },
  { slug: 'hubs', name: 'Hubs', category: 'webxr', homepageUrl: 'https://hubsfoundation.org', accentColor: '#fb7185', joinHint: 'https://... (Hubs room URL)' },
  { slug: 'secondlife', name: 'Second Life', category: 'webxr', homepageUrl: 'https://secondlife.com', accentColor: '#fb923c', joinUrlTemplate: 'https://maps.secondlife.com/secondlife/{region}/{x}/{y}/{z}', joinHint: 'https://maps.secondlife.com/secondlife/Region/128/128/25' },
  { slug: 'opensimulator', name: 'OpenSimulator', category: 'webxr', homepageUrl: 'http://opensimulator.org', accentColor: '#94a3b8', joinHint: 'https://... (grid / hop web link)' },
  { slug: 'resonite', name: 'Resonite', category: 'vr', homepageUrl: 'https://resonite.com', accentColor: '#c084fc', joinHint: 'https://... (Resonite session or community page)' },
  { slug: 'chilloutvr', name: 'ChilloutVR', category: 'vr', homepageUrl: 'https://abinteractive.net', accentColor: '#2dd4bf', joinHint: 'https://... (ChilloutVR world / event link)' },
  { slug: 'overte', name: 'Overte / Vircadia', category: 'webxr', homepageUrl: 'https://overte.org', accentColor: '#4ade80', joinHint: 'https://... (Overte / Vircadia destination URL)' },
  { slug: 'webxr', name: 'Custom WebXR', category: 'webxr', homepageUrl: null, accentColor: '#38bdf8', joinHint: 'https://... (WebXR experience URL)' },

  // Social VR & Gaming Platforms
  { slug: 'vrchat', name: 'VRChat', category: 'vr', homepageUrl: 'https://vrchat.com', accentColor: '#22d3ee', joinHint: 'https://vrchat.com/home/world/wrld_... or group link' },
  { slug: 'rec-room', name: 'Rec Room', category: 'vr', homepageUrl: 'https://recroom.com', accentColor: '#f97316', joinHint: 'https://rec.net/room/...' },
  { slug: 'horizon-worlds', name: 'Meta Horizon Worlds', category: 'vr', homepageUrl: 'https://horizon.meta.com', accentColor: '#3b82f6', joinHint: 'https://horizon.meta.com/world/...' },
  { slug: 'cluster', name: 'Cluster', category: 'vr', homepageUrl: 'https://cluster.mu', accentColor: '#06b6d4', joinHint: 'https://cluster.mu/e/...' },
  { slug: 'banter', name: 'Banter', category: 'vr', homepageUrl: 'https://bantervr.com', accentColor: '#f43f5e', joinHint: 'https://bantervr.com/...' },
  { slug: 'engage-xr', name: 'Engage XR', category: 'vr', homepageUrl: 'https://engagevr.io', accentColor: '#6366f1', joinHint: 'https://app.engagevr.io/...' },
  { slug: 'bigscreen', name: 'Bigscreen', category: 'vr', homepageUrl: 'https://www.bigscreenvr.com', accentColor: '#ec4899', joinHint: 'https://www.bigscreenvr.com/...' },
  { slug: 'roblox', name: 'Roblox', category: 'gaming', homepageUrl: 'https://www.roblox.com', accentColor: '#e2e8f0', joinHint: 'https://www.roblox.com/games/...' },
  { slug: 'fortnite', name: 'Fortnite Creative (UEFN)', category: 'gaming', homepageUrl: 'https://www.fortnite.com', accentColor: '#60a5fa', joinHint: 'https://www.fortnite.com/@...' },
  { slug: 'the-sandbox', name: 'The Sandbox', category: 'web3', homepageUrl: 'https://www.sandbox.game', accentColor: '#38bdf8', joinHint: 'https://www.sandbox.game/en/experiences/...' },
  { slug: 'minecraft', name: 'Minecraft', category: 'gaming', homepageUrl: 'https://www.minecraft.net', accentColor: '#4ade80', joinHint: 'https://... (server info or join page)' },
  { slug: 'core', name: 'Core', category: 'gaming', homepageUrl: 'https://www.coregames.com', accentColor: '#fbbf24', joinHint: 'https://www.coregames.com/games/...' },
  { slug: 'imvu', name: 'IMVU', category: 'gaming', homepageUrl: 'https://www.imvu.com', accentColor: '#f472b6', joinHint: 'https://www.imvu.com/...' },
  { slug: 'zepeto', name: 'Zepeto', category: 'gaming', homepageUrl: 'https://web.zepeto.me', accentColor: '#818cf8', joinHint: 'https://web.zepeto.me/...' },
  { slug: 'avakin-life', name: 'Avakin Life', category: 'gaming', homepageUrl: 'https://avakin.com', accentColor: '#c084fc', joinHint: 'https://avakin.com/...' },
  { slug: 'sansar', name: 'Sansar', category: 'vr', homepageUrl: 'https://www.sansar.com', accentColor: '#a3e635', joinHint: 'https://atlas.sansar.com/experiences/...' },

  // 2D / Spatial Web & Virtual Venues
  { slug: 'gather', name: 'Gather', category: 'spatial', homepageUrl: 'https://www.gather.town', accentColor: '#818cf8', joinHint: 'https://app.gather.town/app/...' },
  { slug: 'topia', name: 'Topia', category: 'spatial', homepageUrl: 'https://topia.io', accentColor: '#2dd4bf', joinHint: 'https://topia.io/...' },
  { slug: 'virbela', name: 'Virbela', category: 'spatial', homepageUrl: 'https://www.virbela.com', accentColor: '#38bdf8', joinHint: 'https://www.virbela.com/...' },
  { slug: 'kumospace', name: 'Kumospace', category: 'spatial', homepageUrl: 'https://www.kumospace.com', accentColor: '#f59e0b', joinHint: 'https://www.kumospace.com/...' },
  { slug: 'workadventure', name: 'WorkAdventure', category: 'spatial', homepageUrl: 'https://workadventu.re', accentColor: '#fb7185', joinHint: 'https://play.workadventu.re/...' },

  // Livestream & Audio Stages (simulcast companion locations)
  { slug: 'youtube-live', name: 'YouTube Live', category: 'stream', homepageUrl: 'https://youtube.com', accentColor: '#ef4444', joinHint: 'https://youtube.com/live/...' },
  { slug: 'twitch', name: 'Twitch', category: 'stream', homepageUrl: 'https://www.twitch.tv', accentColor: '#a855f7', joinHint: 'https://www.twitch.tv/channel' },
  { slug: 'kick', name: 'Kick', category: 'stream', homepageUrl: 'https://kick.com', accentColor: '#22c55e', joinHint: 'https://kick.com/channel' },
  { slug: 'x-spaces', name: 'X Spaces', category: 'stream', homepageUrl: 'https://x.com', accentColor: '#e2e8f0', joinHint: 'https://x.com/i/spaces/...' },
  { slug: 'discord-stage', name: 'Discord Stage', category: 'stream', homepageUrl: 'https://discord.com', accentColor: '#5865f2', joinHint: 'https://discord.gg/...' },
  { slug: 'custom-web', name: 'Custom Web / Stream', category: 'stream', homepageUrl: null, accentColor: '#94a3b8', joinHint: 'https://... (any web page or livestream URL)' },
] as const

export class PlatformError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message)
  }
}

export type MetaversePlatformRow = typeof metaversePlatforms.$inferSelect

const NAME_MAX = 80
const URL_MAX = 500
const HINT_MAX = 200
const COLOR_RE = /^#[0-9a-f]{6}$/i

export function slugifyPlatformName(name: string): string {
  const base = name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return base || 'world'
}

/**
 * Idempotently ensure all built-in metaverse platforms exist in Postgres.
 * Safe to call repeatedly (uses ON CONFLICT DO NOTHING on unique slug).
 */
export async function ensureBuiltInPlatforms(): Promise<void> {
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(metaversePlatforms)
    .where(eq(metaversePlatforms.verified, true))
  if (Number(n ?? 0) >= BUILT_IN_PLATFORMS.length) return
  await db
    .insert(metaversePlatforms)
    .values(
      BUILT_IN_PLATFORMS.map((p) => ({
        slug: p.slug,
        name: p.name,
        category: p.category,
        homepageUrl: p.homepageUrl,
        accentColor: p.accentColor,
        joinUrlTemplate: p.joinUrlTemplate ?? null,
        joinHint: p.joinHint,
        verified: true,
        createdByUserId: null,
      })),
    )
    .onConflictDoNothing({ target: metaversePlatforms.slug })
}

export async function listPlatforms(opts: {
  userId?: string | null
  includeUnverified?: boolean
} = {}): Promise<MetaversePlatformRow[]> {
  await ensureBuiltInPlatforms()
  if (opts.includeUnverified) {
    return db
      .select()
      .from(metaversePlatforms)
      .orderBy(asc(metaversePlatforms.category), asc(metaversePlatforms.name))
  }
  const where = opts.userId
    ? or(eq(metaversePlatforms.verified, true), eq(metaversePlatforms.createdByUserId, opts.userId))
    : eq(metaversePlatforms.verified, true)
  return db
    .select()
    .from(metaversePlatforms)
    .where(where)
    .orderBy(asc(metaversePlatforms.name))
}

async function validateOptionalPublicUrl(raw: unknown, field: string): Promise<string | null> {
  if (raw === undefined || raw === null || raw === '') return null
  if (typeof raw !== 'string') throw new PlatformError(400, 'bad_url', `${field} must be a valid https:// URL.`)
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.length > URL_MAX || /[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new PlatformError(400, 'bad_url', `${field} must be a valid https:// URL.`)
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    throw new PlatformError(400, 'bad_url', `${field} must be a valid https:// URL.`)
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new PlatformError(400, 'bad_url', `${field} must start with https://.`)
  }
  try {
    await assertPublicHttpUrl(trimmed)
  } catch {
    throw new PlatformError(400, 'bad_url', `${field} must point to a public website.`)
  }
  return trimmed
}

export async function createCustomPlatform(
  userId: string,
  body: {
    name?: unknown
    homepageUrl?: unknown
    category?: unknown
    iconUrl?: unknown
    accentColor?: unknown
    joinUrlTemplate?: unknown
    joinHint?: unknown
  },
  isAdmin = false,
): Promise<MetaversePlatformRow> {
  await ensureBuiltInPlatforms()
  const rawName = typeof body.name === 'string' ? body.name.replace(/[\x00-\x1f\x7f]/g, '').trim() : ''
  if (!rawName || rawName.length > NAME_MAX) {
    throw new PlatformError(400, 'bad_name', `World name is required (1–${NAME_MAX} characters).`)
  }

  const homepageUrl = await validateOptionalPublicUrl(body.homepageUrl, 'Homepage URL')
  if (!homepageUrl) {
    throw new PlatformError(400, 'bad_url', 'Homepage URL is required and must start with https://.')
  }
  const iconUrl = await validateOptionalPublicUrl(body.iconUrl, 'Icon URL')

  const category: MetaversePlatformCategory =
    typeof body.category === 'string' && PLATFORM_CATEGORIES.has(body.category as MetaversePlatformCategory)
      ? (body.category as MetaversePlatformCategory)
      : 'custom'

  const accentColor =
    typeof body.accentColor === 'string' && COLOR_RE.test(body.accentColor.trim())
      ? body.accentColor.trim().toLowerCase()
      : '#60a5fa'

  const joinHint =
    typeof body.joinHint === 'string' && body.joinHint.trim()
      ? body.joinHint.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, HINT_MAX)
      : `${homepageUrl.replace(/\/+$/, '')}/...`

  const joinUrlTemplate =
    typeof body.joinUrlTemplate === 'string' && body.joinUrlTemplate.trim()
      ? body.joinUrlTemplate.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, URL_MAX)
      : null

  // Per-user cap for unverified custom worlds
  if (!isAdmin) {
    const [{ n }] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(metaversePlatforms)
      .where(eq(metaversePlatforms.createdByUserId, userId))
    if (Number(n ?? 0) >= 25) {
      throw new PlatformError(409, 'too_many', 'You can submit up to 25 custom worlds.')
    }
  }

  const baseSlug = slugifyPlatformName(rawName)
  // Pick a unique slug cleanly
  let slug = baseSlug
  for (let i = 0; i < 20; i++) {
    const candidate = i === 0 ? baseSlug : `${baseSlug}-${i + 1}`
    const existing = await db.query.metaversePlatforms.findFirst({
      where: eq(metaversePlatforms.slug, candidate),
      columns: { id: true },
    })
    if (!existing) {
      slug = candidate
      break
    }
    if (i === 19) slug = `${baseSlug}-${Date.now().toString(36)}`
  }

  const [created] = await db
    .insert(metaversePlatforms)
    .values({
      slug,
      name: rawName,
      category,
      homepageUrl,
      iconUrl,
      accentColor,
      joinUrlTemplate,
      joinHint,
      verified: isAdmin,
      createdByUserId: userId,
    })
    .returning()

  return created
}

export async function updatePlatform(
  platformId: string,
  body: {
    name?: unknown
    category?: unknown
    homepageUrl?: unknown
    accentColor?: unknown
    joinHint?: unknown
    verified?: unknown
  },
): Promise<MetaversePlatformRow> {
  if (!isUuid(platformId)) throw new PlatformError(404, 'not_found', 'Platform not found')
  const existing = await db.query.metaversePlatforms.findFirst({ where: eq(metaversePlatforms.id, platformId) })
  if (!existing) throw new PlatformError(404, 'not_found', 'Platform not found')

  const updates: Partial<typeof metaversePlatforms.$inferInsert> = {}
  if (body.name !== undefined) {
    const trimmed = typeof body.name === 'string' ? body.name.replace(/[\x00-\x1f\x7f]/g, '').trim() : ''
    if (!trimmed || trimmed.length > NAME_MAX) throw new PlatformError(400, 'bad_name', `World name must be 1–${NAME_MAX} characters.`)
    updates.name = trimmed
  }
  if (body.category !== undefined) {
    if (typeof body.category !== 'string' || !PLATFORM_CATEGORIES.has(body.category as MetaversePlatformCategory)) {
      throw new PlatformError(400, 'bad_category', 'Invalid platform category.')
    }
    updates.category = body.category as MetaversePlatformCategory
  }
  if (body.homepageUrl !== undefined) {
    updates.homepageUrl = await validateOptionalPublicUrl(body.homepageUrl, 'Homepage URL')
  }
  if (body.accentColor !== undefined) {
    if (typeof body.accentColor !== 'string' || !COLOR_RE.test(body.accentColor.trim())) {
      throw new PlatformError(400, 'bad_color', 'Accent color must be a 6-digit hex color like #60a5fa.')
    }
    updates.accentColor = body.accentColor.trim().toLowerCase()
  }
  if (body.joinHint !== undefined) {
    updates.joinHint = typeof body.joinHint === 'string' ? body.joinHint.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, HINT_MAX) || null : null
  }
  if (typeof body.verified === 'boolean') {
    updates.verified = body.verified
  }

  if (Object.keys(updates).length === 0) return existing
  const [updated] = await db
    .update(metaversePlatforms)
    .set(updates)
    .where(eq(metaversePlatforms.id, platformId))
    .returning()
  return updated
}

export async function deletePlatform(
  platformId: string,
  user: { id: string; isAdmin: boolean },
): Promise<void> {
  if (!isUuid(platformId)) throw new PlatformError(404, 'not_found', 'Platform not found')
  const existing = await db.query.metaversePlatforms.findFirst({ where: eq(metaversePlatforms.id, platformId) })
  if (!existing) throw new PlatformError(404, 'not_found', 'Platform not found')
  if (!user.isAdmin && (existing.verified || existing.createdByUserId !== user.id)) {
    throw new PlatformError(403, 'forbidden', 'Forbidden')
  }
  await db.delete(metaversePlatforms).where(eq(metaversePlatforms.id, platformId))
}
