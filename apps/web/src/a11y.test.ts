import { rovingTabIndex, rovingTarget } from './lib/roving'
import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { trapTab } from './lib/use-dialog'

/**
 * Accessibility checks over the source (LIV-42): every form field has a name a screen reader can say, and the theme's
 * text grays are readable on the dashboard's surfaces (WCAG AA, 4.5:1 for body text).
 */

const SRC = fileURLToPath(new URL('.', import.meta.url))

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return tsxFiles(p)
    return p.endsWith('.tsx') && !p.includes('.test.') ? [p] : []
  })
}

/** Where a JSX tag that starts at `i` ends: the first `>` outside braces and strings (so `onChange={e => …}` is skipped). */
function tagEnd(s: string, i: number): number {
  let depth = 0
  let quote: string | null = null
  for (; i < s.length; i++) {
    const c = s[i]
    if (quote) { if (c === quote) quote = null; continue }
    if (c === '"' || ((c === "'" || c === '`') && depth > 0)) quote = c
    else if (c === '{') depth++
    else if (c === '}') depth--
    else if (c === '>' && depth === 0) return i
  }
  return -1
}

/** Strips comments, so a field named in one (`like an <input accept>`) isn't taken for a field. */
const withoutComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:])\/\/.*$/gm, (m, a) => a + ' '.repeat(m.length - a.length))

/** Form fields with no accessible name: no aria-label(ledby), not inside a <label>, and no id that a htmlFor names. */
export function unlabelledFields(source: string): number[] {
  const s = withoutComments(source)
  const lines: number[] = []
  for (const m of s.matchAll(/<(input|textarea|select)\b/g)) {
    const start = m.index!
    const attrs = s.slice(start + m[0].length, tagEnd(s, start + m[0].length))
    if (/type=["'](hidden|file|submit)["']/.test(attrs)) continue
    if (/aria-label|aria-labelledby|aria-hidden="true"|\{\.\.\./.test(attrs)) continue
    const before = s.slice(Math.max(0, start - 600), start)
    if (before.lastIndexOf('<label') > before.lastIndexOf('</label>')) continue
    const id = /\bid="([^"]+)"/.exec(attrs)?.[1]
    if (id ? s.includes(`htmlFor="${id}"`) : /\bid=\{/.test(attrs) && s.includes('htmlFor')) continue
    lines.push(s.slice(0, start).split('\n').length)
  }
  return lines
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe('accessibility (LIV-42)', () => {
  it('every form field has a name a screen reader can say', () => {
    const missing = tsxFiles(SRC).flatMap((f) => unlabelledFields(readFileSync(f, 'utf8')).map((line) => `${relative(SRC, f)}:${line}`))
    // Give the field a <label htmlFor>, wrap it in a <label>, or add aria-label: a placeholder isn't a name
    expect(missing).toEqual([])
  })

  it('the check finds an unlabelled field and accepts the ways of naming one', () => {
    expect(unlabelledFields('<input value={x} onChange={e => set(e.target.value)} placeholder="Name" />')).toEqual([1])
    expect(unlabelledFields('<input aria-label="Name" />')).toEqual([])
    expect(unlabelledFields('<label>Name <input /></label>')).toEqual([])
    expect(unlabelledFields('<label htmlFor="n">Name</label><input id="n" />')).toEqual([])
    expect(unlabelledFields('<input type="hidden" name="x" />')).toEqual([])
    expect(unlabelledFields('// like an <input accept>\n')).toEqual([])
  })

  it('secondary text (gray-400, gray-500) is readable on the page and on cards', () => {
    const css = readFileSync(join(SRC, 'styles/globals.css'), 'utf8')
    const color = (name: string) => new RegExp(`--color-${name}:\\s*(#[0-9a-f]{6})`, 'i').exec(css)![1]
    for (const text of ['gray-400', 'gray-500']) {
      for (const surface of ['gray-950', 'gray-900']) {
        expect(contrast(color(text), color(surface)), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('reduced motion is respected', () => {
    const css = readFileSync(join(SRC, 'styles/globals.css'), 'utf8')
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/)
  })

  it('every modal (a full-screen overlay) is a named dialog that handles the keyboard', () => {
    const wrong = tsxFiles(SRC).flatMap((f) => {
      const src = withoutComments(readFileSync(f, 'utf8'))
      if (!/className="fixed inset-0\b/.test(src)) return []
      const problems = [
        !/role="dialog"/.test(src) && 'no role="dialog"',
        !/aria-modal="true"/.test(src) && 'no aria-modal',
        !/aria-label(ledby)?=/.test(src) && 'no name',
        // Escape to close, Tab kept inside, focus moved in and given back: see lib/use-dialog.ts
        !/useDialog\(/.test(src) && 'no useDialog',
      ].filter(Boolean)
      return problems.length ? [`${relative(SRC, f)}: ${problems.join(', ')}`] : []
    })
    expect(wrong).toEqual([])
  })

  it('Tab wraps around inside a dialog, and pulls focus back in from outside', () => {
    const [a, b, c] = ['a', 'b', 'c']
    expect(trapTab([a, b, c], c, false)).toBe(a)
    expect(trapTab([a, b, c], a, true)).toBe(c)
    expect(trapTab([a, b, c], a, false)).toBeNull() // the browser moves to b
    expect(trapTab([a, b, c], b, true)).toBeNull()
    expect(trapTab([a, b, c], 'outside', false)).toBe(a)
    expect(trapTab([a, b, c], 'outside', true)).toBe(c)
    expect(trapTab([], a, false)).toBeNull()
  })
})

describe('signed-in dashboard pages (axe scan, LIV-42)', () => {
  it('a table that scrolls sideways is a named region the keyboard can reach (TableScroll)', () => {
    // A bare overflow-x-auto div can't take focus, so keyboard users can't scroll it. <pre> blocks are left out.
    const offenders = tsxFiles(SRC).filter((f) => /<div className="overflow-x-auto[ "]/.test(readFileSync(f, 'utf8'))).map((f) => relative(SRC, f))
    expect(offenders).toEqual([])
  })

  it('white text never sits on orange-500 or orange-600 (2.8:1 and 3.6:1); orange-700 passes', () => {
    const offenders = tsxFiles(SRC).filter((f) => /bg-orange-[56]00[^'"`]*text-white|text-white[^'"`]*\sbg-orange-[56]00/.test(readFileSync(f, 'utf8'))).map((f) => relative(SRC, f))
    expect(offenders).toEqual([])
  })

  it('breadcrumb steps are list items, so a link is not set in gray text told apart only by color', () => {
    const ui = readFileSync(join(SRC, 'components/ui.tsx'), 'utf8')
    expect(ui).toMatch(/aria-label="Breadcrumb"[\s\S]*?<ol[\s\S]*?<li/)
  })

  it('headings on the scene page start at h2 under the title (no h4 in its tabs)', () => {
    const dir = join(SRC, 'app/(dashboard)/scenes/[sceneId]')
    const h4 = readdirSync(dir).filter((f) => f.endsWith('.tsx')).filter((f) => /<h4[\s>]/.test(readFileSync(join(dir, f), 'utf8')))
    expect(h4).toEqual([])
  })
})

describe('public pages have a main landmark', () => {
  // Pages outside the dashboard (whose layout has its own <main>), or the component each one renders. Redirect-only and
  // hand-off pages are left out. An axe scan of the built site found these missing (LIV-42).
  const PAGES = [
    'app/page.tsx', 'app/about/page.tsx', 'app/advertise/page.tsx', 'app/privacy/page.tsx', 'app/terms/page.tsx', 'app/transparency/page.tsx',
    'app/trust/page.tsx', 'app/trust/reputation/page.tsx', 'app/signin/page.tsx', 'app/auth/reset-password/page.tsx', 'app/auth/world-login/page.tsx', 'app/credits/page.tsx',
    'components/beats/BeatLanding.tsx', 'components/beats/HowBeatsWork.tsx', 'app/w/[address]/client.tsx',
  ]
  it.each(PAGES)('%s', (p) => {
    expect(readFileSync(join(SRC, p), 'utf8')).toMatch(/<main[\s>]/)
  })

  it('inline links are underlined, not told apart by color alone', () => {
    const offenders = tsxFiles(SRC).filter((f) => /text-blue-[34]00[^'"`]*hover:underline/.test(readFileSync(f, 'utf8'))).map((f) => relative(SRC, f))
    expect(offenders).toEqual([])
  })
})

describe('keyboard (LIV-42)', () => {
  const files = tsxFiles(SRC)
  const rel = (f: string) => f.slice(SRC.length)

  it('every tab list and radio group moves with the arrow keys and has one Tab stop', () => {
    const missing = files.filter((f) => {
      const s = readFileSync(f, 'utf8')
      if (!/role="(tab|radio)"/.test(s)) return false
      return !(/onKeyDown=\{rovingKeys\}/.test(s) && /tabIndex=\{/.test(s)) && !/Arrow(Left|Right)/.test(s)
    }).map(rel)
    expect(missing).toEqual([])
  })

  it('the arrow keys wrap, and Home and End go to the ends', () => {
    expect(rovingTarget('ArrowRight', 2, 3)).toBe(0)
    expect(rovingTarget('ArrowLeft', 0, 3)).toBe(2)
    expect(rovingTarget('ArrowDown', 0, 3)).toBe(1)
    expect(rovingTarget('Home', 2, 3)).toBe(0)
    expect(rovingTarget('End', 0, 3)).toBe(2)
    expect(rovingTarget('a', 0, 3)).toBeNull()
    expect(rovingTabIndex(false, 0, false)).toBe(0)
    expect(rovingTabIndex(false, 1, false)).toBe(-1)
    expect(rovingTabIndex(true, 2, true)).toBe(0)
  })

  it('a visually hidden input shows its focus on the label around it', () => {
    expect(readFileSync(join(SRC, 'styles/globals.css'), 'utf8')).toMatch(/label:has\(> input\.sr-only:focus-visible\)/)
    // Each one sits directly inside a label (text may come before it), so the rule above can reach it
    const loose = files.filter((f) => {
      const s = readFileSync(f, 'utf8')
      return [...s.matchAll(/<input[^>]*className="sr-only"/g)].some((m) => !/<label[^>]*>[^<]*$/.test(s.slice(Math.max(0, m.index! - 400), m.index)))
    })
    expect(loose.map(rel)).toEqual([])
  })

  it('the Studio conversation is a log new replies are read from, and the keyboard can scroll it', () => {
    const s = readFileSync(join(SRC, 'app/(dashboard)/studio/[designId]/Conversation.tsx'), 'utf8')
    expect(s).toMatch(/role="log" aria-label=("Messages"|\{t\('studioTools\.messagesAria'\)\}) tabIndex=\{0\}/)
  })
})
