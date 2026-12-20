import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { runtimeFiles, DCL_RUNTIME_VERSION } from '../src/services/dcl/runtime.js'

describe('dcl runtime', () => {
  it('returns the built generic runtime', async () => {
    const files = await runtimeFiles()
    const js = files.get('bin/index.js')
    expect(js && js.byteLength).toBeGreaterThan(0)
    const src = Buffer.from(js!).toString('utf8')
    expect(src).toContain('getSceneInformation')
    // The HUD registers with a virtual canvas (scales on high-DPI screens) and textures its launcher from the icon
    expect(src).toContain('virtualWidth')
    expect(src).toContain('images/virvi/hud-v.png')
    expect(DCL_RUNTIME_VERSION).toBe(39)
  })

  it('ships the large World analytics and setup fix (v39, @virvixr/dcl 2.31.0)', async () => {
    const src = Buffer.from((await runtimeFiles(39)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('"2.31.0"')
    expect(src).toContain('maxSceneParcels')
    expect(src).toContain('/api/setup/status')
    expect(src).toContain('/api/analytics/consent')
    expect(src).not.toContain('new XMLHttpRequest')
  })

  it('uses DCL-font-safe Needs sync status glyph without tofu box ⟳ and zero XHR calls (v38)', async () => {
    const src = Buffer.from((await runtimeFiles(38)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('! Needs sync')
    expect(src).not.toContain('⟳')
    expect(src).not.toContain('new XMLHttpRequest')
  })

  it('carries scrollable paginated HUD Scene Library & Layout item selection and zero XHR calls (v37)', async () => {
    const src = Buffer.from((await runtimeFiles(37)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('layout_select')
    expect(src).toContain('Click an item name to select & move it')
    expect(src).toContain('Select copy (')
    expect(src).not.toContain('new XMLHttpRequest')
  })

  it('carries automatic Animator playback for embedded GLB animations and zero XHR calls (v36)', async () => {
    const src = Buffer.from((await runtimeFiles(36)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('modelAnims')
    expect(src).toContain('playing:!0')
    expect(src).not.toContain('new XMLHttpRequest')
  })

  it('carries vertical height bounds (minY/maxY) in the admin-only city zones overlay and zero XHR calls (v35)', async () => {
    const src = Buffer.from((await runtimeFiles(35)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('minY')
    expect(src).toContain('maxY')
    expect(src).toContain('zones_nudge')
    expect(src).not.toContain('new XMLHttpRequest')
  })

  it('carries admin-only opt-in city zones 3D overlay and corner controls and zero XHR calls (v34)', async () => {
    const src = Buffer.from((await runtimeFiles(34)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('zones_toggle')
    expect(src).toContain('zones_set_corner')
    expect(src).toContain('Hide zones')
    expect(src).not.toContain('new XMLHttpRequest')
  })

  it('carries HUD sound upload and placement support and zero XHR calls (v33)', async () => {
    const src = Buffer.from((await runtimeFiles(33)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('Upload models, images or sounds')
    expect(src).toContain('audioSrc')
    expect(src).not.toContain('new XMLHttpRequest')
  })

  it('carries HUD duplicate actions for models and images and zero XHR calls (v32)', async () => {
    const src = Buffer.from((await runtimeFiles(32)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('edit_duplicate')
    expect(src).toContain('layout_duplicate')
    expect(src).not.toContain('new XMLHttpRequest')
  })

  it('carries collapsible and dismissible BEAT notification card and zero XHR calls (v31)', async () => {
    const src = Buffer.from((await runtimeFiles(31)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('Claim ready')
    expect(src).toContain('collapse')
    expect(src).not.toContain('new XMLHttpRequest')
  })

  it('carries managed interactive packs (dcl-cat-kit + dcl-sittables), 2.26.2 editing flow, and zero XHR calls (v30)', async () => {
    const src = Buffer.from((await runtimeFiles(30)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('assets/dcl-cat-kit/sounds')
    expect(src).toContain('assets/dcl-sittables/')
    expect(src).toContain('Editing is off here')
    expect(src).not.toContain('new XMLHttpRequest')
  })

  it('carries built-in Decentraland Stream Key & Cast controls in the Stream tab (v29)', async () => {
    const src = Buffer.from((await runtimeFiles(29)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('Decentraland Stream Key & Cast')
    expect(src).toContain('Generate Stream Key')
    expect(src).toContain('Copy RTMP URL')
    expect(src).toContain('cast/generate-stream-link')
  })

  it('carries full Open Mic HUD crew console and visitor/performer card (v28, LIV-288)', async () => {
    const src = Buffer.from((await runtimeFiles(28)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('open_mic_changed')
    expect(src).toContain('Start Open Mic')
    expect(src).toContain('Sign up to perform')
    expect(src).toContain('Backstage & Cues')
  })

  it('names Virvi items for analytics (v4)', async () => {
    const src = Buffer.from((await runtimeFiles()).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('Video screen')
    expect(src).toContain('Unnamed object')
  })

  it('falls back to a plain V when the HUD icon is missing, and tells an out-of-date HUD to redeploy (v5)', async () => {
    const src = Buffer.from((await runtimeFiles()).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('is not in this scene, so the HUD launcher shows a plain V')
    expect(src).toContain('This scene needs a redeploy to edit')
  })

  it('plays scheduled showings and has the HUD Presets section (v6)', async () => {
    const src = Buffer.from((await runtimeFiles()).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('screen_showings')
    expect(src).toContain('Now showing')
    expect(src).toContain('Presets')
  })

  it('has the HUD Stream panel, off image picker, Clear copies and the next scheduled switch (v7)', async () => {
    const src = Buffer.from((await runtimeFiles()).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('streams_choose')
    expect(src).toContain('streams_off_image')
    expect(src).toContain('layout_clear')
    expect(src).toContain('Next switch')
  })

  it('has the showings list and host controls on Schedule-mode screens (v8)', async () => {
    const src = Buffer.from((await runtimeFiles()).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('showings_open')
    expect(src).toContain('showings_control')
    expect(src).toContain('Close showings')
  })

  it('runs placed items\' click actions: link, sound, move and teleport (v9)', async () => {
    const src = Buffer.from((await runtimeFiles()).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('.teleportTo=="string"')
    expect(src).toContain('.teleportPlayer(')
    expect(src).toContain('.movePlayer(')
  })

  it('places the deployed models from virvi/placements.json before connecting (v10)', async () => {
    const src = Buffer.from((await runtimeFiles()).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('virvi/placements.json')
    // The bundle is run in a Decentraland LOD sandbox by packages/adapter-dcl/test/lod-sandbox.test.ts
  })

  it('frames images and video screens, and sets frames from the HUD Layout panel (v11)', async () => {
    const src = Buffer.from((await runtimeFiles()).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('layout_frame')
    expect(src).toContain('A white mat with a slim frame around it')
    expect(src).toContain("entity limit for its parcels") // frames are left off rather than go over it
  })

  it("titles the scene library panel 3D Models (v12, LIV-132)", async () => {
    const src = Buffer.from((await runtimeFiles(12)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('3D Models')
    expect(src).toContain("This scene's models and images")
    expect(src).not.toContain('Media Library')
  })

  it('names the panel Scene Library and reports its HUD release with every request (v13, @virvixr/dcl 2.14.0, LIV-132, LIV-33)', async () => {
    const src = Buffer.from((await runtimeFiles(13)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('x-virvi-hud-version')
    expect(src).toContain('2.14.0')
    expect(src).toContain('Scene Library')
  })

  it('carries the raffle card and its live draw event (v14, @virvixr/dcl 2.15.0, LIV-55)', async () => {
    const src = Buffer.from((await runtimeFiles(14)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('Enter raffle')
    expect(src).toContain('raffle_draw')
    expect(src).toContain('2.15.0')
  })

  it('carries the BEAT attendance card and claim (v15, @virvixr/dcl 2.16.0, LIV-11)', async () => {
    const src = Buffer.from((await runtimeFiles(15)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('Track my attendance')
    expect(src).toContain('Claim your BEAT')
    expect(src).toContain('2.16.0')
  })

  it('carries the BEAT card fixes: consent v2, I agree, Stop tracking until a claim, final failures (v16, @virvixr/dcl 2.17.0, LIV-11)', async () => {
    const src = Buffer.from((await runtimeFiles(16)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('The scene checks in every 30 seconds')
    expect(src).toContain('I agree')
    expect(src).toContain("we've stopped trying")
    expect(src).toContain('This wallet can no longer use Virvi.')
    expect(src).toContain('2.17.0')
  })

  it('carries the giveaway card: consent, the time left, Claim, On its way (v17, LIV-194)', async () => {
    const src = Buffer.from((await runtimeFiles(17)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('giveaway_available')
    expect(src).toContain('/giveaway/current')
    expect(src).toContain('Agree and continue')
    expect(src).toContain('Free: ')
    expect(src).toContain('The host sees that this wallet claimed.')
    expect(src).toContain('On its way.')
    expect(src).toContain('this giveaway ran out.')
    expect(src).toContain('2.18.0')
  })

  it('carries giveaway kiosks: the booth, mannequins, and the card opened from a kiosk (v18, @virvixr/dcl 2.19.0)', async () => {
    const src = Buffer.from((await runtimeFiles(18)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('kiosk_click')
    expect(src).toContain('kiosks_changed')
    expect(src).toContain('Not open right now.')
    expect(src).toContain('virvi-kiosk-')
    expect(src).toContain('urn:decentraland:off-chain:base-avatars:BaseFemale')
    // Still the giveaway card
    expect(src).toContain('Agree and continue')
    expect(src).toContain('2.19.0')
  })

  it('carries the visitor privacy notice: nothing sent before a decision, the card, and Privacy (v19, @virvixr/dcl 2.20.0)', async () => {
    const src = Buffer.from((await runtimeFiles(19)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('/api/analytics/consent')
    expect(src).toContain('under a pseudonym')
    expect(src).toContain('virvi.io/privacy/')
    expect(src).toContain("You declined: Virvi isn't recording your visit.")
    // Still the kiosks and the giveaway card
    expect(src).toContain('kiosk_click')
    expect(src).toContain('Agree and continue')
  })

  it('carries BEAT auto-claim: consent v3 with its sentence, the tracking line, On its way (v20, @virvixr/dcl 2.21.0, LIV-180)', async () => {
    const src = Buffer.from((await runtimeFiles(20)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain("Agreeing also claims this BEAT to your wallet once you've been here long enough.")
    expect(src).toContain("It's claimed for you once you've been here long enough.")
    expect(src).toContain('Your BEAT is on its way.')
    // It reports DCL_HUD_VERSION, the package's own version
    expect(src).toContain('"2.21.1"')
    // Still the privacy notice and the giveaway card
    expect(src).toContain('/api/analytics/consent')
    expect(src).toContain('Agree and continue')
  })

  it('carries the update notice for people who work on the scene (v21, @virvixr/dcl 2.22.0, LIV-13)', async () => {
    const src = Buffer.from((await runtimeFiles(21)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('Redeploy it from the Virvi dashboard to update.')
    expect(src).toContain('"2.22.0"')
    // Still BEAT auto-claim, the privacy notice and the giveaway card
    expect(src).toContain('Your BEAT is on its way.')
    expect(src).toContain('/api/analytics/consent')
    expect(src).toContain('Agree and continue')
  })

  it('keeps v3 to v20 for deploys still waiting to be signed', async () => {
    for (const v of [3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]) expect((await runtimeFiles(v)).has('bin/index.js')).toBe(true)
  })

  it('speaks the Virvi protocol only', async () => {
    const src = Buffer.from((await runtimeFiles()).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('virvi_scene')
    expect(src).not.toMatch(/vlm_scene|vlm\.gg|models\/vlm\//) // virvi-rename: keep
  })

  it('deploys the HUD icon with the runtime', async () => {
    const files = await runtimeFiles()
    expect([...files.keys()].sort()).toEqual(['bin/index.js', 'images/virvi/hud-v.png'])
    const icon = files.get('images/virvi/hud-v.png')!
    const asset = readFileSync(new URL('../../../packages/dcl/assets/hud-v.png', import.meta.url))
    expect(Buffer.from(icon).equals(asset)).toBe(true)
  })

  it('ships no pre-Virvi runtime (clean break: v1 and v2 used the old protocol)', async () => {
    await expect(runtimeFiles(1)).rejects.toThrow()
    await expect(runtimeFiles(2)).rejects.toThrow()
  })

  it('rejects an unknown version', async () => {
    await expect(runtimeFiles(99)).rejects.toThrow()
    await expect(runtimeFiles(0)).rejects.toThrow()
  })

  it('shims missing console.warn/info/debug/trace onto console.log for third-party bundles (v27)', async () => {
    const src = Buffer.from((await runtimeFiles(27)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('"2.25.1"')
    expect(src).toContain('"warn","info","debug","trace"')
    expect(src).not.toMatch(/console\.warn\(["'`]\[(Virvi|HUD|VirviHttpClient)/)
  })

  it('is @virvixr/dcl 2.25.1: Virvi never calls console.warn, which Decentraland scenes lack (v26)', async () => {
    const src = Buffer.from((await runtimeFiles(26)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('"2.25.1"')
    // Virvi's own notes go to console.log ("console.warn is not a function" stopped the HUD on The Silt, 2026-12-07)
    expect(src).not.toMatch(/console\.warn\(["'`]\[(Virvi|HUD|VirviHttpClient)/)
    expect(src).toMatch(/console\.log\(`\[Virvi\] Scene \$\{[^}]+\} is not set up at this location/)
  })

  it('is @virvixr/dcl 2.25.0: one Virvi per scene, Privacy button placement, item update notice (v25)', async () => {
    const src = Buffer.from((await runtimeFiles(25)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('"2.25.0"')
    expect(src).toContain('__virviSceneRuntime_v1')
    expect(src).toContain('privacyButton')
    expect(src).toContain('Download the newest Virvi Manager from virvi.io/downloads')
  })

  it('carries optional & positionable in-scene Privacy button controls (v24)', async () => {
    const src = Buffer.from((await runtimeFiles(24)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('privacyButton')
    expect(src).toContain('bottom-right')
    expect(src).toContain('top-left')
  })

  it('carries the 2.24.0 batch: click rules, captions and the scene-state store (v23)', async () => {
    const src = Buffer.from((await runtimeFiles(23)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('"2.24.0"')
    expect(src).toContain('rule_click')
    expect(src).toContain('captions')
    expect(src).toContain('pollSoundEvents')
    expect(src).toContain('Redeploy it from the Virvi dashboard to update.')
    expect(src).toContain('Agree and continue')
  })

  it('records sound plays for analytics (v22, @virvixr/dcl 2.23.0, LIV-38)', async () => {
    const src = Buffer.from((await runtimeFiles(22)).get('bin/index.js')!).toString('utf8')
    expect(src).toContain('pollSoundEvents')
    expect(src).toContain('"2.23.0"')
    // Still the update notice, BEAT auto-claim, the privacy notice and the giveaway card
    expect(src).toContain('Redeploy it from the Virvi dashboard to update.')
    expect(src).toContain('Your BEAT is on its way.')
    expect(src).toContain('/api/analytics/consent')
    expect(src).toContain('Agree and continue')
  })
})
