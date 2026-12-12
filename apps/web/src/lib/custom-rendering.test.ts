import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CUSTOM_RENDER_TYPES, cleanCustomId, isCustomRendered, supportsCustomRendering } from './custom-rendering'
import { loadLocaleCatalog, translate } from '@/lib/i18n/messages'

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

describe('custom rendering controls (LIV-350)', () => {
  it('offers the switch for the four kinds scene code can draw, and no others', () => {
    for (const type of ['image', 'video', 'model', 'sound']) expect(supportsCustomRendering(type), type).toBe(true)
    for (const type of ['widget', 'ad_space', 'claim_point', 'custom']) expect(supportsCustomRendering(type), type).toBe(false)
  })

  it('lists the same kinds as the SDK', () => {
    const core = source('../../../../packages/core/src/CustomRendering.ts')
    const sdk = /DRAWN_TYPES = \[([^\]]+)\]/.exec(core)?.[1].replace(/['\s]/g, '').split(',').filter(Boolean).sort()
    expect(sdk).toEqual([...CUSTOM_RENDER_TYPES].sort())
  })

  it('saves a custom ID trimmed, and empty as none', () => {
    expect(cleanCustomId('  main-screen ')).toBe('main-screen')
    expect(cleanCustomId('   ')).toBeNull()
    expect(cleanCustomId('x'.repeat(200))).toHaveLength(128)
  })

  it('a copy is custom rendered by its own switch or its item\'s', () => {
    expect(isCustomRendered({ customRendering: true }, {})).toBe(true)
    expect(isCustomRendered({}, { customRendering: true })).toBe(true)
    expect(isCustomRendered({ customRendering: false }, { customRendering: false })).toBe(false)
  })

  it('the scene editor shows the fields on the item and on each placed copy', () => {
    const editor = source('../app/(dashboard)/scenes/[sceneId]/client.tsx')
    expect(editor).toContain('function SceneCodeFields')
    expect(editor).toContain('onUpdateElement(element.id, { customRendering')
    expect(editor).toContain('onUpdate({ customRendering')
    expect(editor).toContain('cleanCustomId(')
    // Every editor of a drawn kind passes its item to the copies, so each copy gets the switch
    expect(editor.match(/item=\{element\}/g)?.length).toBe(4)
  })

  it('has the strings in English and Spanish', async () => {
    await loadLocaleCatalog('es')
    for (const key of ['sceneEd.core.codeTitle', 'sceneEd.core.customId', 'sceneEd.core.customIdHint', 'sceneEd.core.customRendering', 'sceneEd.core.customRenderingHint', 'sceneEd.core.customRenderingCopyHint', 'sceneEd.core.customRenderingByItem', 'sceneEd.core.customRenderingOn'] as const) {
      expect(translate('en', key), key).not.toBe(key)
      expect(translate('es', key), key).not.toBe(translate('en', key))
    }
  })
})
