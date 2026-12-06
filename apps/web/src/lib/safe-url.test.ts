import { describe, expect, it } from 'vitest'
import { requireSafeHttpUrl, safeApiPath, safeHttpUrl, svgToDataUrl } from './safe-url'

describe('safeHttpUrl', () => {
  it('accepts valid http and https URLs', () => {
    expect(safeHttpUrl('https://virvi.io/events')).toBe('https://virvi.io/events')
    expect(safeHttpUrl('  http://example.com/a?b=1  ')).toBe('http://example.com/a?b=1')
  })

  it('rejects javascript:, data:, vbscript:, embedded credentials, control chars, and invalid values', () => {
    for (const bad of [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      'file:///etc/passwd',
      'https://user:pass@virvi.io/phish',
      'https://virvi.io/\nfoo',
      '',
      '   ',
      null,
      undefined,
    ]) {
      expect(safeHttpUrl(bad), String(bad)).toBeNull()
    }
  })
})

describe('requireSafeHttpUrl', () => {
  it('returns safe http(s) URLs and throws on unsafe redirect schemes', () => {
    expect(requireSafeHttpUrl('https://checkout.stripe.com/c/pay/cs_test')).toBe('https://checkout.stripe.com/c/pay/cs_test')
    expect(() => requireSafeHttpUrl('javascript:alert(1)', 'checkout URL')).toThrow('Refused unsafe checkout URL.')
    expect(() => requireSafeHttpUrl('https://evil:pass@checkout.stripe.com/', 'billing URL')).toThrow('Refused unsafe billing URL.')
  })
})

describe('svgToDataUrl', () => {
  it('encodes valid SVG into an inert data:image/svg+xml URL with xmlns', () => {
    const bare = svgToDataUrl('<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>')
    expect(bare).toMatch(/^data:image\/svg\+xml;charset=utf-8,/)
    expect(decodeURIComponent(bare!.slice('data:image/svg+xml;charset=utf-8,'.length))).toContain('xmlns="http://www.w3.org/2000/svg"')

    const withNs = svgToDataUrl('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"></svg>')
    const decoded = decodeURIComponent(withNs!.slice('data:image/svg+xml;charset=utf-8,'.length))
    expect(decoded.match(/xmlns=/g)).toHaveLength(1)
  })

  it('rejects non-SVG markup and empty values', () => {
    expect(svgToDataUrl('<script>alert(1)</script>')).toBeNull()
    expect(svgToDataUrl('<div>hi</div>')).toBeNull()
    expect(svgToDataUrl('')).toBeNull()
    expect(svgToDataUrl(null)).toBeNull()
  })
})

describe('safeApiPath', () => {
  it('accepts single-leading-slash relative paths', () => {
    expect(safeApiPath('/api/scenes')).toBe('/api/scenes')
    expect(safeApiPath('/api/scenes/123?tab=a')).toBe('/api/scenes/123?tab=a')
  })

  it('rejects protocol-relative, absolute, backslash, control-char, and empty paths', () => {
    for (const bad of ['//evil.example/steal', 'https://evil.example/steal', 'api/scenes', '', '/api/\r\nx', '/api\\x']) {
      expect(() => safeApiPath(bad), bad).toThrow('Invalid API path')
    }
  })
})
