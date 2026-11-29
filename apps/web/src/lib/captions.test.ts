import { describe, expect, it } from 'vitest'
import { captionErrorMessage, captionFileProblem, captionSummary, defaultCaptionLabel } from './captions'

describe('captions in the media library (LIV-42)', () => {
  it('labels, summaries and file checks', () => {
    expect(defaultCaptionLabel('ja')).toBe('日本語')
    expect(defaultCaptionLabel('it')).toBe('it')
    expect(captionSummary({ id: '1', lang: 'en', label: 'English', url: '', cueCount: 1 })).toBe('English · 1 line')
    expect(captionSummary({ id: '1', lang: 'en', label: 'English', url: '', cueCount: 42 })).toBe('English · 42 lines')
    expect(captionFileProblem({ name: 'film.SRT', size: 10 })).toBeNull()
    expect(captionFileProblem({ name: 'film.vtt', size: 10 })).toBeNull()
    expect(captionFileProblem({ name: 'film.txt', size: 10 })).toMatch(/\.vtt/)
    expect(captionFileProblem({ name: 'film.vtt', size: 2_000_000 })).toMatch(/1 MB/)
    expect(captionErrorMessage({ body: { message: 'That file has too many captions.' } })).toBe('That file has too many captions.')
    expect(captionErrorMessage(null)).toMatch(/Try again/)
  })
})
