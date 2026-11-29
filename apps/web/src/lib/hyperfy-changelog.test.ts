import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { HYPERFY_APP_VERSION } from '@virvixr/shared'
import { HYPERFY_CHANGELOG, appMissingNote } from './hyperfy-changelog'

describe('Hyperfy app changelog (LIV-33)', () => {
  it('matches the public changelog: every release and its bold headlines, in order', () => {
    const md = readFileSync(new URL('../../../docs/src/content/docs/sdk/hyperfy/changelog.md', import.meta.url), 'utf8')
    const fromDocs = [...md.matchAll(/^## (\S+) — \S+\n([\s\S]*?)(?=^## |$(?![\s\S]))/gm)]
      .map((m) => ({ version: m[1], highlights: [...m[2].matchAll(/^- \*\*(.+?):\*\*/gm)].map((h) => h[1]) }))
    expect(fromDocs.length).toBeGreaterThan(5)
    expect(HYPERFY_CHANGELOG).toEqual(fromDocs)
  })

  it('starts with the app release Virvi serves now', () => {
    expect(HYPERFY_CHANGELOG[0].version).toBe(HYPERFY_APP_VERSION)
  })

  it('says what a world that is behind is missing', () => {
    expect(appMissingNote({ version: '1.5.0', latest: '1.7.0', behind: true })).toBe('New since 1.5.0: Captions on scheduled showings and Readable alerts.')
    expect(appMissingNote({ version: '1.0.0', latest: '1.7.0', behind: true })).toBe('New since 1.0.0: Captions on scheduled showings, Readable alerts, Captions, BEATs, Widgets for your apps and 2 more.')
    expect(appMissingNote({ version: '1.7.0', latest: '1.7.0', behind: false })).toBeNull()
    expect(appMissingNote({ version: null, latest: '1.7.0', behind: true })).toBeNull()
    expect(appMissingNote(null)).toBeNull()
  })
})
