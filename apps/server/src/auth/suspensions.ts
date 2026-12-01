import { isNotNull } from 'drizzle-orm'
import { db } from '../db/connection.js'
import { users } from '../db/schema.js'

/**
 * LIV-34: suspended accounts. Sessions don't read the user row on every request, so the suspended ids are kept in
 * memory, read again at most every REFRESH_MS on each server: a suspension takes hold everywhere within that.
 * `authenticate` waits for a fresh list; the rooms' synchronous token check reads whatever was last loaded.
 */
export const SUSPENSIONS_REFRESH_MS = 30_000
export const ACCOUNT_SUSPENDED = { error: 'account_suspended', message: 'This account is suspended. Check your email for why, or contact support.' }

let ids = new Set<string>()
let loadedAt = 0
let loading: Promise<void> | null = null

async function load(): Promise<void> {
  const rows = await db.select({ id: users.id }).from(users).where(isNotNull(users.suspendedAt))
  ids = new Set(rows.map((r) => r.id))
  loadedAt = Date.now()
}

/** Reads the list again when it's older than SUSPENSIONS_REFRESH_MS (or `force`); one read at a time. */
export async function freshSuspensions(force = false): Promise<void> {
  if (!force && Date.now() - loadedAt < SUSPENSIONS_REFRESH_MS) return
  loading ??= load().finally(() => { loading = null })
  await loading
}

export const isSuspended = (userId: string | null | undefined): boolean => !!userId && ids.has(userId)

/** This server learns at once (others within SUSPENSIONS_REFRESH_MS). */
export function noteSuspension(userId: string, suspended: boolean): void {
  if (suspended) ids.add(userId)
  else ids.delete(userId)
}

/** Tests: forget the list. */
export function resetSuspensions(): void { ids = new Set(); loadedAt = 0 }
