import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SUPPORTED_LOCALES } from '@virvixr/shared'
import { HUD_EN_MESSAGES, HUD_MESSAGES, tHud } from '../dist/i18n.js'

describe('LIV-28: In-world HUD multi-language support', () => {
  it('has 100% non-empty key parity across all 9 supported metaverse languages', () => {
    const enKeys = Object.keys(HUD_EN_MESSAGES).sort()
    assert.ok(enKeys.length >= 18)

    for (const locale of SUPPORTED_LOCALES) {
      const catalog = HUD_MESSAGES[locale]
      assert.ok(catalog, `Missing HUD catalog for ${locale}`)
      assert.deepEqual(Object.keys(catalog).sort(), enKeys)
      for (const key of enKeys) {
        assert.equal(typeof catalog[key], 'string')
        assert.ok(catalog[key].trim().length > 0, `Empty HUD translation ${locale}.${key}`)
      }
    }
  })

  it('resolves BCP-47 variants, interpolates variables, and falls back to English', () => {
    assert.equal(tHud('ja-JP', 'hud.panel.openMic'), 'オープンマイク')
    assert.equal(tHud('pt-br', 'hud.action.claimReward'), 'Resgatar recompensa')
    assert.equal(tHud('zh-Hans', 'hud.status.visitors', { count: 42 }), '42 位访客')
    assert.equal(tHud('de-DE', 'hud.status.visitors', { count: 7 }), '7 Besucher')
    assert.equal(tHud('unknown', 'hud.panel.openMic'), 'Open Mic')
    assert.equal(tHud(null, 'hud.action.joinStage'), 'Join Stage')
  })
})
