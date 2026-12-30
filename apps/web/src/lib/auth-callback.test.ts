import { describe, expect, it } from 'vitest'
import { callbackBackToLogin, callbackErrorMessage, rememberOAuthState, takeOAuthState } from './auth-callback'

describe('callbackErrorMessage', () => {
  it('says plainly when the person cancelled', () => {
    for (const code of ['access_denied', 'cancelled', 'user_cancelled_authorize']) expect(callbackErrorMessage(code)).toMatch(/cancelled/i)
  })
  it('says what failed for the codes the server sends', () => {
    expect(callbackErrorMessage('oauth_failed')).toMatch(/couldn.t sign you in/i)
    for (const code of ['missing_code', 'invalid_token', 'token_exchange_failed', 'user_fetch_failed']) expect(callbackErrorMessage(code)).toMatch(/try signing in again/i)
  })
  it('never shows a code it does not know, or markup', () => {
    expect(callbackErrorMessage('<b>x</b>')).toBe(callbackErrorMessage('whatever'))
    expect(callbackErrorMessage('whatever')).not.toMatch(/whatever/)
  })
  it('keeps the old message when there is no code at all', () => {
    expect(callbackErrorMessage(null)).toBe('Missing authentication parameters. Please try signing in again.')
  })
  it('explains how to link when an OAuth email already belongs to another account', () => {
    const msg = callbackErrorMessage('email_already_registered')
    expect(msg).toMatch(/already exists/i)
    expect(msg).toMatch(/link.*Settings/i)
  })
})

describe('callbackBackToLogin', () => {
  it('keeps where the person was going', () => {
    expect(callbackBackToLogin('/app-sign-in')).toBe('/signin/?next=%2Fapp-sign-in')
  })
  it('goes to plain sign-in when there is nothing safe to keep', () => {
    expect(callbackBackToLogin(null)).toBe('/signin/')
    expect(callbackBackToLogin('https://evil.example')).toBe('/signin/')
    expect(callbackBackToLogin('//evil.example')).toBe('/signin/')
  })
})

describe('the sign-in state (LIV-258)', () => {
  const store = () => {
    const m = new Map<string, string>()
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v) }, removeItem: (k: string) => { m.delete(k) } }
  }
  it('takes only the state this tab left with, once', () => {
    const s = store()
    rememberOAuthState(s, 'abcdefghijklmnop1234')
    expect(takeOAuthState(s, 'abcdefghijklmnop1234')).toBe(true)
    expect(takeOAuthState(s, 'abcdefghijklmnop1234')).toBe(false)
  })
  it('refuses a sign-in this tab never started, or another state', () => {
    const s = store()
    expect(takeOAuthState(s, 'abcdefghijklmnop1234')).toBe(false)
    rememberOAuthState(s, 'abcdefghijklmnop1234')
    expect(takeOAuthState(s, 'zzzzzzzzzzzzzzzzzzzz')).toBe(false)
    expect(takeOAuthState(s, 'abcdefghijklmnop1234')).toBe(false)
    rememberOAuthState(s, 'abcdefghijklmnop1234')
    expect(takeOAuthState(s, null)).toBe(false)
  })
  it('says plainly why a sign-in from elsewhere stopped', () => {
    expect(callbackErrorMessage('state_mismatch')).toMatch(/wasn't started in this browser/)
  })
})
