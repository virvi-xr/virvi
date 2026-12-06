import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { unzipSync, zipSync, Zip, ZipPassThrough } from 'fflate'
import { db } from '../src/db/connection.js'
import { beatClaims, beats, beatTrackingGaps, events } from '../src/db/schema.js'
import { resetDb } from './helpers/db.js'
import { createElement, createScene, createUser, testApp, tokenFor } from './helpers/factories.js'
// @ts-expect-error: a plain .mjs with no types, kept dependency-free on purpose
import { extract, parseCsv, readZip, verify, run } from '../../../tools/virvi-recover/virvi-recover.mjs'

/**
 * LIV-250: the standalone recovery tool reads a real Virvi export offline. It's checked against the export route
 * itself, so a change to the export that breaks the tool fails here.
 */
const TOOL = fileURLToPath(new URL('../../../tools/virvi-recover/virvi-recover.mjs', import.meta.url))

describe('virvi-recover', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  let dir: string
  beforeEach(async () => { await resetDb(); app = await testApp(); dir = mkdtempSync(join(tmpdir(), 'recover-')) })
  afterEach(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }) })

  const T0 = new Date('2026-12-05T19:00:00Z')
  async function exportZip(): Promise<string> {
    const u = await createUser({ name: 'Ada' })
    const { preset } = await createScene(u, 'Gallery')
    await createElement(preset.id, { type: 'image', name: 'Poster' })
    await db.insert(events).values({ ownerId: u.id, name: 'Opening night', startTime: T0, endTime: new Date(T0.getTime() + 3600_000), timezone: 'Europe/London' })
    const [b] = await db.insert(beats).values({ chain: 'polygon-amoy', ownerUserId: u.id, name: 'Opening', description: '', imageUrl: 'https://cdn.virvi.test/b.webp', startsAt: T0, endsAt: T0, status: 'live' }).returning()
    await db.insert(beatClaims).values({ beatId: b.id, wallet: '0x' + 'c'.repeat(40), displayName: 'Guest, "the first"', consentVersion: 1, status: 'minted', mintTx: '0xabc', secondsBridged: 600 })
    await db.insert(beatTrackingGaps).values({ beatId: b.id, startedAt: new Date(T0.getTime() + 5 * 60_000), endedAt: new Date(T0.getTime() + 15 * 60_000) })
    const res = await app.inject({ method: 'GET', url: '/api/me/export.zip', headers: { authorization: `Bearer ${tokenFor(u)}` } })
    const path = join(dir, 'export.zip')
    writeFileSync(path, res.rawPayload)
    return path
  }
  const cli = (...args: string[]) => {
    try {
      return { code: 0, out: execFileSync(process.execPath, [TOOL, ...args], { encoding: 'utf8' }) }
    } catch (e: any) {
      return { code: e.status as number, out: `${e.stdout ?? ''}${e.stderr ?? ''}` }
    }
  }

  it('verifies, summarizes and lists a real export, as a separate program with no dependencies', async () => {
    const zip = await exportZip()
    const v = cli('verify', zip)
    expect(v.code).toBe(0)
    expect(v.out).toMatch(/^OK: all \d+ files match manifest\.json/)
    const s = cli('summary', zip)
    expect(s.out).toContain('Account: Ada')
    expect(s.out).toMatch(/Gallery \(.+\): 1 presets, 1 items/)
    expect(s.out).toContain('Opening (')
    expect(s.out).toContain('1 claimants')
    expect(cli('events', zip).out).toContain('2026-12-05 19:00 UTC to 2026-12-05 20:00 UTC (Europe/London)  Opening night')
    const a = cli('attendance', zip, 'opening')
    expect(a.out).toContain('1 claimants, 1 minted')
    expect(a.out).toContain('Guest, "the first"')
    expect(a.out).toContain('tx 0xabc')
    expect(a.out).toContain('(10 min carried across an outage)')
    expect(a.out).toContain('Attendance tracking was interrupted 1 time; time may be short across:')
    expect(a.out).toContain('2026-12-05 19:05 UTC to 2026-12-05 19:15 UTC')
    expect(cli('extract', zip, join(dir, 'out')).code).toBe(0)
    expect(JSON.parse(readFileSync(join(dir, 'out', 'manifest.json'), 'utf8')).format).toBe('virvi-account-export')
    // The tool imports nothing but Node's own modules
    expect(readFileSync(TOOL, 'utf8').match(/from '([^']+)'/g)!.every((m) => m.includes("'node:"))).toBe(true)
  })

  it('reads a copy someone unzipped and zipped again with compression', async () => {
    const zip = await exportZip()
    const files = unzipSync(new Uint8Array(readFileSync(zip)))
    const again = join(dir, 'again.zip')
    writeFileSync(again, zipSync(files, { level: 9 }))
    expect(cli('verify', again).code).toBe(0)
  })

  it('fails a changed, missing or added file, and won\'t go on with it', async () => {
    const zip = await exportZip()
    const files = unzipSync(new Uint8Array(readFileSync(zip)))
    // Same size, different text: only the checksum can tell
    files['events.json'] = new TextEncoder().encode(new TextDecoder().decode(files['events.json']).replace('Opening night', 'Closing night'))
    delete files['account.json']
    files['extra.txt'] = new Uint8Array([1])
    const bad = join(dir, 'bad.zip')
    writeFileSync(bad, zipSync(files))
    const v = cli('verify', bad)
    expect(v.code).toBe(1)
    expect(v.out).toContain('Changed or damaged: events.json')
    expect(v.out).toContain('Missing: account.json')
    files['events.json'] = new Uint8Array([1])
    writeFileSync(bad, zipSync(files))
    expect(cli('verify', bad).out).toMatch(/Wrong size: events\.json \(1 bytes, the manifest says \d+\)/)
    files['account.json'] = new Uint8Array([1])
    expect(v.out).toContain('Not in the manifest (added later?): extra.txt')
    expect(cli('summary', bad).code).toBe(1)
    expect(cli('extract', bad, join(dir, 'x')).code).toBe(1)
    expect(existsSync(join(dir, 'x'))).toBe(false)
  })

  it('says plainly when a file isn\'t an export', () => {
    const notZip = join(dir, 'a.txt')
    writeFileSync(notZip, 'hello')
    expect(cli('verify', notZip)).toEqual({ code: 2, out: "That isn't a zip file.\n" })
    expect(cli('verify', join(dir, 'nope.zip')).code).toBe(2)
    expect(cli('frobnicate', notZip).out).toContain('Unknown command')
    expect(cli('help').code).toBe(0)
    const plain = join(dir, 'plain.zip')
    writeFileSync(plain, zipSync({ 'a.txt': new Uint8Array([1]) }))
    expect(verify(readZip(readFileSync(plain))).problems[0]).toMatch(/no manifest\.json/)
  })

  it('never unpacks outside the folder it was given', () => {
    expect(() => extract(new Map([['../escape.txt', Buffer.from('x')]]), join(dir, 'safe'))).toThrow(/outside/)
    expect(() => extract(new Map([['.', Buffer.from('x')]]), join(dir, 'safe'))).toThrow(/outside/)
    expect(() => extract(new Map([['', Buffer.from('x')]]), join(dir, 'safe'))).toThrow(/outside/)
    expect(() => extract(new Map([['a\\..\\escape.txt', Buffer.from('x')]]), join(dir, 'safe'))).toThrow(/outside/)
    expect(() => extract(new Map([['a\x00b.txt', Buffer.from('x')]]), join(dir, 'safe'))).toThrow(/outside/)
    expect(existsSync(join(dir, 'escape.txt'))).toBe(false)
  })

  it('refuses symlink traversal, duplicate entries, and zip bombs', () => {
    // Symlinked directory and dangling target symlink inside destination are refused
    const dest = join(dir, 'dest')
    mkdirSync(dest)
    const outsideDir = join(dir, 'outside')
    mkdirSync(outsideDir)
    symlinkSync(outsideDir, join(dest, 'linked'))
    expect(() => extract(new Map([['linked/pwn.txt', Buffer.from('x')]]), dest)).toThrow(/not a real folder/)
    expect(existsSync(join(outsideDir, 'pwn.txt'))).toBe(false)

    const danglingTarget = join(outsideDir, 'dangling.txt')
    symlinkSync(danglingTarget, join(dest, 'dangling.txt'))
    expect(() => extract(new Map([['dangling.txt', Buffer.from('x')]]), dest)).toThrow(/not a regular file/)
    expect(existsSync(danglingTarget)).toBe(false)

    // Duplicate entry names in a zip are rejected instead of silently overwritten
    const chunks: Uint8Array[] = []
    const dup = new Zip((err, chunk) => { if (err) throw err; chunks.push(chunk) })
    for (const body of ['first', 'second']) {
      const f = new ZipPassThrough('manifest.json')
      dup.add(f)
      f.push(new TextEncoder().encode(body), true)
    }
    dup.end()
    expect(() => readZip(Buffer.concat(chunks))).toThrow(/more than once/)

    // Oversized uncompressed zip (zip bomb) is rejected cleanly before exhausting memory
    const big = Buffer.from(zipSync({ 'bomb.txt': new Uint8Array(64 * 1024).fill(65) }, { level: 9 }))
    expect(big.length).toBeLessThan(1024)
    expect(() => readZip(big, { maxBytes: 4096 })).toThrow(/uncompressed limit/)
    expect(() => readZip(big, { maxEntries: 0 })).toThrow(/more than 0 entries/)
  })

  it('reads CSV with quotes, commas and line breaks in cells', () => {
    expect(parseCsv('a,b\r\n"x,y","say ""hi""\nthere"\r\n1,\r\n')).toEqual([{ a: 'x,y', b: 'say "hi"\nthere' }, { a: '1', b: '' }])
    expect(run(['help'], () => {})).toBe(0)
    const lines: string[] = []
    expect(run(['version'], (l: string) => lines.push(l))).toBe(0)
    expect(lines[0]).toMatch(/^virvi-recover \d+\.\d+\.\d+ \(reads Virvi exports up to version 1\)$/)
  })
})
