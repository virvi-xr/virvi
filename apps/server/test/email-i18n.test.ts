import { describe, expect, it } from 'vitest'
import { SUPPORTED_LOCALES } from '@virvixr/shared'
import {
  buildDesignInviteEmail,
  buildOrgInviteEmail,
  buildPasswordResetEmail,
  buildVerifyEmail,
} from '../src/services/email.js'

describe('LIV-28: Localized transactional emails (9 metaverse languages)', () => {
  it('builds localized verify, password reset, org invite, and design invite emails for all 9 languages', () => {
    for (const locale of SUPPORTED_LOCALES) {
      const verify = buildVerifyEmail('https://virvi.io/auth/verify-email?token=abc', locale)
      expect(verify.locale).toBe(locale)
      expect(verify.subject.length).toBeGreaterThan(5)
      expect(verify.html).toContain(`<div lang="${locale}" dir="ltr">`)
      expect(verify.html).toContain('https://virvi.io/auth/verify-email?token=abc')

      const reset = buildPasswordResetEmail('tok123', locale)
      expect(reset.locale).toBe(locale)
      expect(reset.subject.length).toBeGreaterThan(5)
      expect(reset.html).toContain(`<div lang="${locale}" dir="ltr">`)
      expect(reset.html).toContain('token=tok123')

      const orgInvite = buildOrgInviteEmail('Neon Collective', 'Alex', 'inv456', locale)
      expect(orgInvite.locale).toBe(locale)
      expect(orgInvite.subject).toContain('Neon Collective')
      expect(orgInvite.html).toContain(`<div lang="${locale}" dir="ltr">`)
      expect(orgInvite.html).toContain('Alex')

      const designInvite = buildDesignInviteEmail('Cyber Jacket', 'Sam', 'https://virvi.io/studio/invite/xyz', locale)
      expect(designInvite.locale).toBe(locale)
      expect(designInvite.subject).toContain('Cyber Jacket')
      expect(designInvite.subject).toContain('Sam')
      expect(designInvite.html).toContain(`<div lang="${locale}" dir="ltr">`)
      expect(designInvite.html).toContain('https://virvi.io/studio/invite/xyz')
    }
  })

  it('normalizes BCP-47 tags, falls back to English for unknown locales, and escapes dynamic HTML', () => {
    const ja = buildVerifyEmail('https://virvi.io/auth/verify-email?token=t', 'ja-JP')
    expect(ja.locale).toBe('ja')
    expect(ja.subject).toContain('メールアドレス')

    const fallback = buildPasswordResetEmail('t', 'xx-Unknown')
    expect(fallback.locale).toBe('en')
    expect(fallback.subject).toBe('Reset your Virvi password')

    const escaped = buildDesignInviteEmail('<script>x</script>', 'Bob & Co', 'https://virvi.io/studio/invite/1', 'es')
    expect(escaped.locale).toBe('es')
    expect(escaped.html).not.toContain('<script>')
    expect(escaped.html).toContain('&lt;script&gt;x&lt;/script&gt;')
    expect(escaped.html).toContain('Bob &amp; Co')
  })
})
