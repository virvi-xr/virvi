import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { eq } from 'drizzle-orm'
import { db } from '../src/db/connection.js'
import { beatClaims, beats, events, eventSceneLinks, sceneElements, scenes } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { createElement, createScene, createUser, testApp, tokenFor } from './helpers/factories.js'
// @ts-expect-error: dependency-free standalone CLI
import { parseCsv, readZip } from '../../../tools/virvi-recover/virvi-recover.mjs'

const TOOL = fileURLToPath(new URL('../../../tools/virvi-recover/virvi-recover.mjs', import.meta.url))

/**
 * LIV-254: Reproducible disaster recovery drill — run an event without hosted Virvi.
 *
 * 1. Organizer runs a scene, event and BEAT on hosted Virvi and captures a customer-owned export backup.
 * 2. Hosted Virvi disappears completely (app closed + DB wiped).
 * 3. Backup is verified and inspected completely offline using standalone `virvi-recover.mjs`.
 * 4. Organizer boots an independent self-hosted server, restores from the backup zip, runs the event,
 *    and reconciles new attendance against prior minted wallets with zero duplicates.
 */
describe('Disaster recovery drill: run an event without hosted Virvi (LIV-254)', () => {
  let dir: string

  beforeEach(async () => {
    await resetDb()
    dir = mkdtempSync(join(tmpdir(), 'virvi-dr-drill-'))
  })

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true })
  })

  it('recovers from a customer-owned backup after full hosted loss, runs the event, and reconciles attendance without duplicates', async () => {
    const T0 = new Date('2027-02-03T17:00:00Z')
    const T1 = new Date('2027-02-03T21:00:00Z')
    const alreadyMintedWallet = '0x' + '1'.repeat(40)
    const pendingWallet = '0x' + '2'.repeat(40)
    const newAttendeeWallet = '0x' + '3'.repeat(40)

    // ── Phase 1: Hosted Virvi state before outage ──────────────────────────
    const hostedApp = await testApp()
    const organizer = await createUser({ email: 'host@studio.example', displayName: 'DR Organizer' })
    const { scene, preset } = await createScene(organizer, 'Main Stage')
    await createElement(preset.id, {
      type: 'video',
      name: 'Stage Screen',
      properties: { liveSrc: 'https://live.example/stream.m3u8' },
    })

    const [event] = await db
      .insert(events)
      .values({
        ownerId: organizer.id,
        name: 'Launch Showcase',
        description: 'Multi-world opening night',
        startTime: T0,
        endTime: T1,
        timezone: 'America/New_York',
      })
      .returning()
    await db.insert(eventSceneLinks).values({ eventId: event.id, sceneId: scene.id })

    const [beat] = await db
      .insert(beats)
      .values({
        chain: 'polygon-amoy',
        ownerUserId: organizer.id,
        name: 'Launch Showcase BEAT',
        description: 'Attended opening night',
        imageUrl: 'https://cdn.example/beat.webp',
        startsAt: T0,
        endsAt: T1,
        status: 'live',
      })
      .returning()

    await db.insert(beatClaims).values([
      {
        beatId: beat.id,
        wallet: alreadyMintedWallet,
        displayName: 'Early VIP',
        consentVersion: 1,
        status: 'minted',
        mintTx: '0x' + 'a'.repeat(64),
      },
      {
        beatId: beat.id,
        wallet: pendingWallet,
        displayName: 'Pending Guest',
        consentVersion: 1,
        status: 'queued',
      },
    ])

    // ── Phase 2: Customer-owned backup (same zip written by Automatic Backups) ──
    const exportRes = await hostedApp.inject({
      method: 'GET',
      url: '/api/me/export.zip',
      headers: { authorization: `Bearer ${tokenFor(organizer)}` },
    })
    expect(exportRes.statusCode).toBe(200)
    const backupPath = join(dir, 'customer-backup.zip')
    writeFileSync(backupPath, exportRes.rawPayload)

    // ── Phase 3: Simulate total hosted Virvi outage (API, auth, DB gone) ──
    await hostedApp.close()
    await resetDb()
    expect(await db.select().from(scenes)).toHaveLength(0)
    expect(await db.select().from(events)).toHaveLength(0)

    const recoveryStartMs = Date.now()

    // ── Phase 4: Offline verification & attendance inspection (zero API/network) ──
    const verifyOut = execFileSync(process.execPath, [TOOL, 'verify', backupPath], { encoding: 'utf8' })
    expect(verifyOut).toMatch(/^OK: all \d+ files match manifest\.json/)

    const eventsOut = execFileSync(process.execPath, [TOOL, 'events', backupPath], { encoding: 'utf8' })
    expect(eventsOut).toContain('Launch Showcase')

    const attendanceOut = execFileSync(process.execPath, [TOOL, 'attendance', backupPath], { encoding: 'utf8' })
    expect(attendanceOut).toContain('Early VIP')
    expect(attendanceOut).toContain('Pending Guest')

    // Parse already-minted wallets offline so reconciliation never double-mints
    const archiveFiles = readZip(readFileSync(backupPath))
    const attendanceCsvName = [...archiveFiles.keys()].find((k) => k.endsWith('/attendance.csv'))
    expect(attendanceCsvName).toBeDefined()
    const priorRows = parseCsv(new TextDecoder().decode(archiveFiles.get(attendanceCsvName!)!)) as Record<string, string>[]
    const alreadyMinted = new Set(
      priorRows.filter((r) => r.status === 'minted').map((r) => r.wallet.toLowerCase()),
    )
    expect(alreadyMinted.has(alreadyMintedWallet)).toBe(true)
    expect(alreadyMinted.has(pendingWallet)).toBe(false)

    // ── Phase 5: Boot independent self-hosted server & restore backup ──
    const selfHostedApp = await testApp()
    try {
      const localAdmin = await createUser({ email: 'local-admin@selfhosted.example', displayName: 'Self-Hosted Admin' })
      const localAuth = { authorization: `Bearer ${tokenFor(localAdmin)}` }

      const importRes = await selfHostedApp.inject({
        method: 'POST',
        url: '/api/me/import',
        headers: { ...localAuth, 'content-type': 'application/zip' },
        payload: readFileSync(backupPath),
      })
      expect(importRes.statusCode).toBe(200)
      const imported = importRes.json()
      expect(imported.scenes).toBe(1)
      expect(imported.events).toBe(1)

      // Restored scene, elements, and event link are intact on the independent server
      const restoredScenes = await db.select().from(scenes).where(eq(scenes.ownerId, localAdmin.id))
      expect(restoredScenes).toHaveLength(1)
      expect(restoredScenes[0].name).toBe('Main Stage')
      const restoredElements = await db.select().from(sceneElements)
      expect(restoredElements.some((el) => el.name === 'Stage Screen')).toBe(true)

      const restoredEvents = await db.select().from(events).where(eq(events.ownerId, localAdmin.id))
      expect(restoredEvents).toHaveLength(1)
      expect(restoredEvents[0].name).toBe('Launch Showcase')

      // Capture event attendance independently & reconcile without duplicating already-minted wallets
      const [localBeat] = await db
        .insert(beats)
        .values({
          chain: 'polygon-amoy',
          ownerUserId: localAdmin.id,
          name: 'Launch Showcase BEAT (Recovered)',
          description: 'Independent self-hosted attendance run',
          imageUrl: 'https://cdn.example/beat.webp',
          startsAt: T0,
          endsAt: T1,
          status: 'live',
        })
        .returning()

      const attendeesToMint = [alreadyMintedWallet, pendingWallet, newAttendeeWallet].filter(
        (w) => !alreadyMinted.has(w.toLowerCase()),
      )
      expect(attendeesToMint).toEqual([pendingWallet, newAttendeeWallet])

      await db
        .insert(beatClaims)
        .values(
          attendeesToMint.map((wallet) => ({
            beatId: localBeat.id,
            wallet,
            displayName: wallet === pendingWallet ? 'Pending Guest' : 'Walk-In Guest',
            consentVersion: 1,
            status: 'queued' as const,
          })),
        )
        .onConflictDoNothing()

      const reconciledClaims = await db.select().from(beatClaims).where(eq(beatClaims.beatId, localBeat.id))
      expect(reconciledClaims).toHaveLength(2)
      expect(reconciledClaims.map((c) => c.wallet).sort()).toEqual([pendingWallet, newAttendeeWallet].sort())

      const recoveryMs = Date.now() - recoveryStartMs
      // Sanity check: automated offline verify + self-hosted restore + reconciliation completes in seconds
      expect(recoveryMs).toBeLessThan(15_000)
    } finally {
      await selfHostedApp.close()
    }
  })
})
