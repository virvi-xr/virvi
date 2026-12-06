import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { createHash } from 'node:crypto'
import { unzipSync } from 'fflate'
import { db } from '../src/db/connection.js'
import { beatClaims, beats, events, giveaways, mediaAssets, sceneCodeVersions, sceneRules, userAuthMethods } from '../src/db/schema.js'
import { clean, toCsv, EXPORT_FORMAT } from '../src/services/export/account.js'
import { resetDb } from './helpers/db.js'
import { createElement, createInstance, createScene, createUser, testApp, tokenFor, type TestUser } from './helpers/factories.js'

/** LIV-249: an account's own data, as JSON and CSV with a SHA-256 manifest. */
describe('account export', () => {
  let app: Awaited<ReturnType<typeof testApp>>
  beforeEach(async () => { await resetDb(); app = await testApp() })
  afterEach(() => app.close())

  const dec = (b: Uint8Array) => new TextDecoder().decode(b)
  const download = (u: TestUser) => app.inject({ method: 'GET', url: '/api/me/export.zip', headers: { authorization: `Bearer ${tokenFor(u)}` } })
  const T0 = new Date('2026-11-01T18:00:00Z')

  it("holds what the account owns, nothing of anyone else's, no secrets, and a manifest that checks out", async () => {
    const me = await createUser({ name: 'Ada', wallet: '0x' + 'a'.repeat(40) })
    const other = await createUser({ name: 'Bo' })
    await db.insert(userAuthMethods).values({ userId: me.id, type: 'email', identifier: 'ada@test.dev', credentialHash: 'SECRET-PASSWORD-HASH' })

    const { scene, preset } = await createScene(me, 'Gallery')
    const el = await createElement(preset.id, { type: 'image', name: 'Poster' })
    await createInstance(el.id)
    await db.insert(sceneRules).values({ presetId: preset.id, name: 'Lights', trigger: { type: 'click', elementId: el.id }, actions: [{ type: 'hide', elementId: el.id }] })
    await db.insert(sceneCodeVersions).values({ sceneId: scene.id, version: 1, files: { 'scene.ts': 'export {}' }, buildStatus: 'ok', bundleKey: 'private/SECRET-KEY', buildTokenHash: 'SECRET-TOKEN' })
    const { scene: theirs } = await createScene(other, 'Not mine')

    await db.insert(events).values({ ownerId: me.id, name: '=HYPERLINK("x") party', startTime: T0, endTime: new Date(T0.getTime() + 3600_000) })
    await db.insert(events).values({ ownerId: other.id, name: 'Their event', startTime: T0, endTime: T0 })
    await db.insert(giveaways).values({ ownerId: me.id, name: 'Drop', walletAddress: '0x' + 'b'.repeat(40), walletKeyEnc: 'v1:SECRET-WALLET-KEY' })
    await db.insert(mediaAssets).values({ ownerId: me.id, filename: 'poster.png', contentType: 'image/png', sizeBytes: 1234, storageKey: 'media/SECRET-STORAGE', publicUrl: 'https://cdn.virvi.test/poster.png', status: 'ready' })

    const [b] = await db.insert(beats).values({
      chain: 'polygon-amoy', ownerUserId: me.id, name: 'Opening', description: '', imageUrl: 'https://cdn.virvi.test/b.webp',
      startsAt: T0, endsAt: new Date(T0.getTime() + 3600_000), status: 'live',
    }).returning()
    await db.insert(beatClaims).values({ beatId: b.id, wallet: '0x' + 'c'.repeat(40), displayName: 'Guest', consentVersion: 1, status: 'claimed', claimedAt: T0 })
    await db.insert(beatClaims).values({ beatId: b.id, wallet: '0x' + 'd'.repeat(40), displayName: 'Gone', consentVersion: 1, status: 'minting', deleteRequested: true })

    const res = await download(me)
    expect(res.statusCode).toBe(200)
    expect(res.headers['content-type']).toBe('application/zip')
    expect(res.headers['cache-control']).toBe('private, no-store')
    expect(res.headers['x-content-type-options']).toBe('nosniff')
    const files = unzipSync(new Uint8Array(res.rawPayload))
    const all = Object.values(files).map(dec).join('\n')

    // What the account owns
    const sceneJson = JSON.parse(dec(files[`scenes/${scene.id}/scene.json`]))
    expect(sceneJson.scene.name).toBe('Gallery')
    expect(sceneJson.presets[0].elements[0]).toMatchObject({ name: 'Poster', instances: [expect.objectContaining({ elementId: el.id })] })
    expect(sceneJson.presets[0].rules[0].name).toBe('Lights')
    expect(sceneJson.code[0].files).toEqual({ 'scene.ts': 'export {}' })
    expect(dec(files[`scenes/${scene.id}/elements.csv`])).toContain('Poster')
    expect(JSON.parse(dec(files['account.json'])).signIn.map((m: any) => m.identifier)).toEqual(expect.arrayContaining(['ada@test.dev']))
    expect(dec(files['events.csv'])).toContain("'=HYPERLINK") // a spreadsheet won't run it
    expect(dec(files['assets.csv'])).toContain('https://cdn.virvi.test/poster.png')
    expect(JSON.parse(dec(files['giveaways.json']))[0].name).toBe('Drop')
    const attendance = dec(files[`beats/${b.id}/attendance.csv`])
    expect(attendance).toContain('Guest')
    expect(attendance).not.toContain('Gone') // asked to be deleted

    // Nobody else's, and no secrets
    expect(Object.keys(files).some((f) => f.includes(theirs.id))).toBe(false)
    expect(all).not.toContain('Their event')
    expect(all).not.toMatch(/SECRET-/)

    // The manifest names every other file, with its size and SHA-256
    const manifest = JSON.parse(dec(files['manifest.json']))
    expect(manifest).toMatchObject({ format: EXPORT_FORMAT, version: 1, accountId: me.id, counts: { scenes: 1, events: 1, beats: 1, giveaways: 1, media: 1 } })
    expect(manifest.files.map((f: any) => f.path).sort()).toEqual(Object.keys(files).filter((f) => f !== 'manifest.json').sort())
    for (const f of manifest.files) {
      expect(f.bytes).toBe(files[f.path].byteLength)
      expect(f.sha256).toBe(createHash('sha256').update(files[f.path]).digest('hex'))
    }
  })

  it('needs a signed-in person', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/me/export.zip' })).statusCode).toBe(401)
  })

  it('writes CSV a spreadsheet reads safely', () => {
    expect(toCsv(['a', 'b'], [{ a: 'x,y', b: 'say "hi"' }, { a: '+1', b: null }, { a: new Date('2026-01-02T03:04:05Z'), b: { k: 1 } }]))
      .toBe('a,b\r\n"x,y","say ""hi"""\r\n\'+1,\r\n2026-01-02T03:04:05.000Z,"{""k"":1}"\r\n')
    expect(toCsv(['v'], [{ v: ' =HYPERLINK("x")' }, { v: '\n+2+2' }, { v: '\t-3' }, { v: '  @SUM(A1)' }]))
      .toBe('v\r\n"\' =HYPERLINK(""x"")"\r\n"\'\n+2+2"\r\n\'\t-3\r\n\'  @SUM(A1)\r\n')
  })

  it('scrubs defensive secret column names in clean()', () => {
    const row = clean({
      id: 'u1',
      name: 'Ada',
      credentialHash: 's1',
      secretEnc: 's2',
      secretHash: 's3',
      passwordHash: 's4',
      signingSecret: 's5',
      webhookSecret: 's6',
    })
    expect(row).toEqual({ id: 'u1', name: 'Ada' })
  })
})
