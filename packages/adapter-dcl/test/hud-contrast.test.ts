import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'

/**
 * LIV-42: HUD text passes WCAG 2.2 AA (4.5:1) against the panel colours it sits on. Read from the sources, so a palette
 * change that breaks a pair fails here. Panels are drawn nearly opaque (0.94 to 0.96), so their colour is taken as solid.
 */
type RGB = [number, number, number]
const src = (p: string) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')
const num = (s: string) => {
  const [a, b] = s.split('/').map((x) => Number(x.trim()))
  return b === undefined ? a : a / b
}
const rgb = (args: string): RGB => args.split(',').slice(0, 3).map(num) as RGB

/** The `const C = { name: Color4.create(...) }` palette of a file. */
function palette(file: string): Record<string, RGB> {
  const s = src(file)
  const body = s.slice(s.indexOf('const C = {'), s.indexOf('\n}', s.indexOf('const C = {')))
  return Object.fromEntries([...body.matchAll(/(\w+): Color4\.create\(([^)]*)\)/g)].map((m) => [m[1], rgb(m[2])]))
}
/** Top-level `const NAME = Color4.create(...)` colours of a file. */
function consts(file: string): Record<string, RGB> {
  return Object.fromEntries([...src(file).matchAll(/^const (\w+) = Color4\.create\(([^)]*)\)/gm)].map((m) => [m[1], rgb(m[2])]))
}

const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const lum = ([r, g, b]: RGB) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
export const contrast = (a: RGB, b: RGB) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p)
  return (x + 0.05) / (y + 0.05)
}

function failures(p: Record<string, RGB>, fgs: string[], bgs: string[]): string[] {
  const out: string[] = []
  for (const f of fgs) for (const b of bgs) {
    expect(p[f], `${f} in palette`).toBeDefined()
    expect(p[b], `${b} in palette`).toBeDefined()
    const r = contrast(p[f], p[b])
    if (r < 4.5) out.push(`${f} on ${b}: ${r.toFixed(2)}`)
  }
  return out
}

describe('HUD contrast (LIV-42)', () => {
  it('the main HUD: every text colour on every panel, and white on every filled button', () => {
    const C = palette('DclHUDRenderer.tsx')
    expect(failures(C, ['text', 'textDim', 'textMuted', 'accentText', 'dangerText', 'warning', 'success', 'virvi'], ['bg', 'bgLight', 'bgCard', 'bgHover'])).toEqual([])
    expect(failures(C, ['text'], ['accent', 'danger', 'bgHover', 'bgLight'])).toEqual([])
    // Warning buttons carry the panel colour as text
    expect(failures(C, ['bg'], ['warning'])).toEqual([])
  })

  it('the BEAT, giveaway, raffle and consent cards', () => {
    for (const file of ['beat/BeatOverlay.tsx', 'giveaway/GiveawayOverlay.tsx', 'raffle/RaffleOverlay.tsx', 'consent/ConsentOverlay.tsx', 'notice/NoticeCard.tsx']) {
      const C = palette(file)
      const texts = ['text', 'textDim', 'danger', 'success', 'virvi', 'test', 'link'].filter((k) => C[k])
      expect(failures(C, texts, ['bg', 'row']), file).toEqual([])
      expect(failures(C, ['text'], ['accent', 'btn']), file).toEqual([])
    }
  })

  it('no HUD text smaller than 10', () => {
    for (const file of ['DclHUDRenderer.tsx', 'hud/EditModeBar.tsx', 'beat/BeatOverlay.tsx', 'giveaway/GiveawayOverlay.tsx', 'raffle/RaffleOverlay.tsx', 'open-mic/OpenMicOverlay.tsx', 'consent/ConsentOverlay.tsx', 'notice/NoticeCard.tsx']) {
      const small = [...src(file).matchAll(/fontSize=\{(\d+)\}|_FONT = (\d+)/g)].map((m) => Number(m[1] ?? m[2])).filter((n) => n < 10)
      expect(small, file).toEqual([])
    }
  })

  it('the edit-mode bar', () => {
    const K = consts('hud/EditModeBar.tsx')
    expect(failures(K, ['WHITE', 'DIM', 'WARN'], ['BG', 'BTN', 'BTN_OFF'])).toEqual([])
    expect(failures(K, ['WHITE'], ['ACCENT', 'DANGER'])).toEqual([])
  })

  it('uses only DCL-font-safe status glyphs (no missing-glyph tofu boxes like ⟳)', () => {
    const hud = src('DclHUDRenderer.tsx')
    expect(hud).not.toContain('⟳')
    expect(hud).not.toContain('✕')
  })
})
