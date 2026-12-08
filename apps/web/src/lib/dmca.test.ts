import { describe, expect, it } from 'vitest'
import { dmcaStatusLabel, parseInfringingUrls, strikeSummary } from './dmca'
import { logLine } from './moderation'

describe('IP & DMCA helpers (LIV-35)', () => {
  it('parses and deduplicates newline-separated infringing URLs', () => {
    expect(parseInfringingUrls('  https://virvi.io/a \n\n https://virvi.io/b\r\nhttps://virvi.io/a  ')).toEqual([
      'https://virvi.io/a',
      'https://virvi.io/b',
    ])
    expect(parseInfringingUrls('   ')).toEqual([])
  })

  it('formats DMCA statuses, strike summaries, and admin moderation log lines', () => {
    expect(dmcaStatusLabel('upheld')).toBe('Upheld (removed)')
    expect(dmcaStatusLabel('restored')).toBe('Restored (strike cleared)')
    expect(strikeSummary(0, 3)).toBe('No active copyright strikes on your account.')
    expect(strikeSummary(1, 3)).toBe('1 of 3 active copyright strike on your account.')
    expect(strikeSummary(2, 3)).toBe('2 of 3 active copyright strikes on your account.')
    expect(strikeSummary(3, 3)).toContain('suspension threshold reached')
    expect(logLine({ action: 'dmca_upheld', targetType: 'dmca_notice', owner: 'Sam' })).toBe('Upheld DMCA notice (Sam)')
    expect(logLine({ action: 'dmca_counter_restored', targetType: 'dmca_counter_notice', owner: 'Sam' })).toBe('Restored content after DMCA counter-notice (Sam)')
  })
})
