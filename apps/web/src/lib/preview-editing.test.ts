import { describe, it, expect } from 'vitest'
import { hoursLeft, shortWallet } from './preview-editing'

describe('preview editing list', () => {
  const now = new Date('2026-12-12T10:00:00Z')
  it('counts the hours left, rounding up, never below 1', () => {
    expect(hoursLeft('2026-12-13T09:00:00Z', now)).toBe(23)
    expect(hoursLeft('2026-12-12T10:20:00Z', now)).toBe(1)
    expect(hoursLeft('2026-12-12T09:00:00Z', now)).toBe(1)
  })
  it('shortens a wallet', () => {
    expect(shortWallet('0x1234567890abcdef1234567890abcdef12345678')).toBe('0x1234…5678')
    expect(shortWallet('0xabc')).toBe('0xabc')
  })
})
