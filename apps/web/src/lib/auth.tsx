'use client'
import { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react'
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { API_URL } from './config'
import { readSession, readTrialSession, type ScenePass } from './session'
import { deviceId, noteMovedHeadsets, renewedTrialBearer, randomState, stashTrialHandover, trialBearerStale, trialEndedOutcome, type TrialEntry } from './trial'
import { rememberOAuthState } from './auth-callback'
import { adoptDraftOnSignIn, clearDraft } from './wizard/draft'
import { clearDemoStores } from './demo/store'
import { AUTH_KEY, readStoredAuth } from './auth-storage'
import { refreshStoredSession } from './session-refresh'

interface User {
  id: string
  displayName: string
  email: string | null
  role: string
  /** A signed-out visitor's trial (the Design Studio and the scene builder). */
  trial?: boolean
  expiresAt?: string
}

interface AuthState {
  user: User | null
  token: string | null
  loading: boolean
  scenePass: ScenePass | null
  /** Sign in / create an account / sign in with a passkey or wallet. From a trial the trial bearer goes along, so the trial's designs move into the account; `fromAction` is the blocked action. Each returns the new access token. */
  login: (email: string, password: string, fromAction?: string) => Promise<string>
  /** `acceptedTerms`: the Terms version the form's box was ticked for (the account is asked on first visit otherwise) */
  register: (email: string, password: string, displayName: string, fromAction?: string, acceptedTerms?: string) => Promise<string>
  loginWithPasskey: (email?: string, fromAction?: string) => Promise<string>
  registerWithPasskey: (email: string, displayName: string, fromAction?: string, acceptedTerms?: string, label?: string) => Promise<string>
  loginWithWallet: (fromAction?: string) => Promise<string>
  /** Starts a trial session (a signed-out visitor trying Virvi); `entry` is the page it started from. */
  startTrial: (turnstileToken: string, entry?: TrialEntry) => Promise<void>
  /** The URL for Google or Discord sign-in; from a trial it keeps the trial in this tab for the callback page to move in. */
  oauthUrl: (provider: 'google' | 'discord' | 'apple', fromAction?: string) => Promise<string>
  logout: () => void
  /** The person signing out: also forgets this browser's wizard draft. (Not for a session that merely ended: a trial that
   *  became an account keeps its draft.) */
  signOut: () => void
  /** Swaps the stored refresh token for a new access token: the new token, or null (signed out when refused). */
  renew: () => Promise<string | null>
  updateUser: (updates: Partial<User>) => void
  /** A trial ended (converted elsewhere): adopt the account session stored by another tab and return its token, or sign out and return null. */
  swapToStoredAccount: (staleToken: string) => string | null
}

/** Demo state (`virvi.demo.<trialId>`) lives only as long as the trial in this browser. */
const dropDemos = () => { try { clearDemoStores(localStorage) } catch {} }

const postRefresh = (refreshToken: string) =>
  fetch(`${API_URL}/api/auth/refresh`, { method: 'POST', headers: { Authorization: `Bearer ${refreshToken}` } })

const AuthContext = createContext<AuthState | null>(null)

export interface Eip1193Provider {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>
}

/** Whether this browser supports WebAuthn passkeys. */
export function browserSupportsPasskeys(): boolean {
  return typeof window !== 'undefined' && browserSupportsWebAuthn()
}

/** The browser wallet (MetaMask, Rabby, Coinbase Wallet…) if one is injected. */
export function getBrowserWallet(): Eip1193Provider | null {
  if (typeof window === 'undefined') return null
  return ((window as unknown as { ethereum?: Eip1193Provider }).ethereum) ?? null
}

function toHex(text: string): string {
  return '0x' + Array.from(new TextEncoder().encode(text), (b) => b.toString(16).padStart(2, '0')).join('')
}

async function errorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const code = (await res.json()).error
    if (code === 'trial_expired') return 'Your trial session ran out. Reload the page and try again.'
    // LIV-11: a wallet blocked after a BEAT reissue (or by an admin) can't sign in to, or be linked back to, that account
    if (code === 'wallet_blocked') return 'This wallet can no longer sign in to this account.'
    if (code === 'wallet_unlinked') return 'This wallet is no longer linked to this account.'
    return code || fallback
  } catch {
    return fallback
  }
}

/**
 * Sign-In with Ethereum, first half: the server issues a one-time message and the browser
 * wallet signs it (no transaction, no gas). POST the result to /api/auth/wallet/verify — without
 * a session to sign in, with one to link the wallet to the signed-in account.
 */
export async function signWalletChallenge(): Promise<{ address: string; nonce: string; signature: string }> {
  const wallet = getBrowserWallet()
  if (!wallet) throw new Error('No browser wallet found. Install MetaMask or another Ethereum wallet.')
  const accounts = (await wallet.request({ method: 'eth_requestAccounts' })) as string[]
  const address = accounts?.[0]
  if (!address) throw new Error('No wallet account selected')

  const challengeRes = await fetch(`${API_URL}/api/auth/wallet/challenge`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address }),
  })
  if (!challengeRes.ok) throw new Error(await errorMessage(challengeRes, 'Could not start wallet sign-in'))
  const { nonce, message } = await challengeRes.json()

  // The wallet checks the site that opened it, which can differ from the API host.
  const { host, origin } = window.location
  const lines: string[] = typeof message === 'string' ? message.split('\n') : []
  const uris = lines.filter((line) => line.startsWith('URI:'))
  if (lines[0] !== `${host} wants you to sign in with your Ethereum account:` ||
      uris.length !== 1 || uris[0] !== `URI: ${origin}`) {
    throw new Error('Wallet sign-in stopped because the request does not match this site. Check the address and reload the page.')
  }

  const signature = (await wallet.request({ method: 'personal_sign', params: [toHex(message), address] })) as string
  return { address, nonce, signature }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [token, setToken] = useState<string | null>(null)
  const [scenePass, setScenePass] = useState<ScenePass | null>(null)
  const [loading, setLoading] = useState(true)

  // Load from localStorage on mount
  useEffect(() => {
    const restore = async () => {
      const data = readStoredAuth(localStorage)
      if (!data) return
      let token = data.token
      // An access token that ran out is renewed with the stored refresh token before giving up on the session
      if (!readSession(token, Date.now()).ok && !readTrialSession(token, Date.now()) && data.refresh) {
        const r = await refreshStoredSession(localStorage, postRefresh)
        if ('token' in r) token = r.token
      }
      // Drop expired, kind-less (pre-scene-pass) and visitor sessions: the user signs in again once.
      const session = readSession(token, Date.now())
      const trial = !session.ok && readTrialSession(token, Date.now())
      if (trial) {
        setToken(token)
        setUser(readStoredAuth(localStorage)?.user as User)
      } else if (session.ok) {
        setToken(token)
        setUser(data.user as User)
        setScenePass(session.scenePass)
      } else {
        localStorage.removeItem(AUTH_KEY)
      }
    }
    restore().finally(() => setLoading(false))
  }, [])

  /** `trialCarried`: the request carried this tab's trial into the account, so the trial's wizard draft goes with it. */
  const adopt = (data: { accessToken: string; refreshToken?: string; user: User }, trialCarried = false) => {
    adoptDraftOnSignIn(user, data.user, trialCarried)
    // A merge moved the trial's paired headset onto the account: the dashboard says so once
    noteMovedHeadsets(localStorage, data)
    // The trial ended here (it became an account): its demos go
    if (user?.trial && !data.user.trial) dropDemos()
    setToken(data.accessToken)
    setUser(data.user)
    setScenePass(null)
    localStorage.setItem(AUTH_KEY, JSON.stringify({ token: data.accessToken, refresh: data.refreshToken, user: data.user }))
    return data.accessToken
  }

  /**
   * A sign-up/sign-in POST. From a trial the trial bearer goes along so the trial moves into the account: a token that ran
   * out (or is about to) is renewed first, and a `401 trial_expired` renews and sends once more. `carried` says whether the
   * request that answered went with the trial's bearer.
   */
  const post = async (path: string, body: object) => {
    const send = (bearer: string | null) =>
      fetch(`${API_URL}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
        body: JSON.stringify(body),
      })
    let bearer = token && user?.trial ? token : null
    // A refused renewal means the trial is over (signed out): carry on as a plain sign-up. An unreachable server throws.
    const renewed = async () => renewedTrialBearer(await renew(), !!readStoredAuth(localStorage))
    if (bearer && trialBearerStale(bearer, Date.now())) bearer = await renewed()
    let res = await send(bearer)
    let carried = !!bearer
    if (res.status === 401 && bearer && (await res.clone().json().catch(() => null))?.error === 'trial_expired') {
      const fresh = await renewed()
      if (fresh) res = await send(fresh)
      carried = !!fresh
    }
    return { res, carried }
  }

  const login = async (email: string, password: string, fromAction?: string) => {
    const { res, carried } = await post('/api/auth/login', { email, password, ...(fromAction ? { fromAction } : {}) })
    if (!res.ok) throw new Error(await errorMessage(res, 'Login failed'))
    return adopt(await res.json(), carried)
  }

  const register = async (email: string, password: string, displayName: string, fromAction?: string, acceptedTerms?: string) => {
    let locale: string | null = null
    try { locale = localStorage.getItem('virvi.locale') } catch {}
    const { res, carried } = await post('/api/auth/register', {
      email,
      password,
      displayName,
      ...(fromAction ? { fromAction } : {}),
      ...(acceptedTerms ? { acceptTerms: acceptedTerms } : {}),
      ...(locale ? { locale } : {}),
    })
    if (!res.ok) throw new Error(await errorMessage(res, 'Registration failed'))
    return adopt(await res.json(), carried)
  }

  const loginWithPasskey = async (email?: string, fromAction?: string) => {
    const { res: optRes } = await post('/api/auth/passkey/login/options', email?.trim() ? { email: email.trim() } : {})
    if (!optRes.ok) throw new Error(await errorMessage(optRes, 'Could not start passkey sign-in'))
    const { challengeId, options } = await optRes.json()
    let assertion
    try {
      assertion = await startAuthentication({ optionsJSON: options })
    } catch (err: any) {
      if (err?.name === 'NotAllowedError') throw new Error('Passkey sign-in was cancelled.')
      throw new Error(err?.message || 'Passkey sign-in failed.')
    }
    const { res, carried } = await post('/api/auth/passkey/login/verify', {
      challengeId,
      response: assertion,
      ...(fromAction ? { fromAction } : {}),
    })
    if (!res.ok) throw new Error(await errorMessage(res, 'Passkey sign-in failed'))
    return adopt(await res.json(), carried)
  }

  const registerWithPasskey = async (
    email: string,
    displayName: string,
    fromAction?: string,
    acceptedTerms?: string,
    label?: string,
  ) => {
    let locale: string | null = null
    try { locale = localStorage.getItem('virvi.locale') } catch {}
    const { res: optRes } = await post('/api/auth/passkey/register/options', {
      email,
      displayName,
      ...(acceptedTerms ? { acceptTerms: acceptedTerms } : {}),
      ...(locale ? { locale } : {}),
    })
    if (!optRes.ok) throw new Error(await errorMessage(optRes, 'Could not start passkey setup'))
    const { challengeId, options } = await optRes.json()
    let attestation
    try {
      attestation = await startRegistration({ optionsJSON: options })
    } catch (err: any) {
      if (err?.name === 'NotAllowedError') throw new Error('Passkey creation was cancelled.')
      throw new Error(err?.message || 'Could not create passkey on this device.')
    }
    const { res, carried } = await post('/api/auth/passkey/register/verify', {
      challengeId,
      response: attestation,
      ...(label ? { label } : {}),
      ...(fromAction ? { fromAction } : {}),
    })
    if (!res.ok) throw new Error(await errorMessage(res, 'Passkey registration failed'))
    return adopt(await res.json(), carried)
  }

  const loginWithWallet = async (fromAction?: string) => {
    const proof = await signWalletChallenge()
    const { res, carried } = await post('/api/auth/wallet/verify', { ...proof, ...(fromAction ? { fromAction } : {}) })
    if (!res.ok) throw new Error(await errorMessage(res, 'Wallet sign-in failed'))
    return adopt(await res.json(), carried)
  }

  const startTrial = async (turnstileToken: string, entry?: TrialEntry) => {
    const res = await fetch(`${API_URL}/api/auth/trial`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ turnstileToken, deviceId: deviceId(), ...(entry ? { entry } : {}) }),
    })
    if (!res.ok) throw new Error(await errorMessage(res, 'Could not start a trial'))
    adopt(await res.json())
  }

  const oauthUrl = async (provider: 'google' | 'discord' | 'apple', fromAction?: string) => {
    // From a trial, this tab keeps the trial's token; the callback page moves it in when the sign-in brings `state` back
    // Every sign-in leaves with a state this tab remembers, so the callback takes only a sign-in this tab started
    let state: string | null = null
    try { state = stashTrialHandover(sessionStorage, user?.trial ? readStoredAuth(localStorage) : null, fromAction, Date.now()) } catch {}
    state ??= randomState()
    try { rememberOAuthState(sessionStorage, state) } catch {}
    return `${API_URL}/api/auth/${provider}?state=${state}`
  }

  const logout = useCallback(() => {
    // Signed out, or the session ended (`trial_ended` with no account to follow, a refused renewal): demos go too
    dropDemos()
    setToken(null)
    setUser(null)
    setScenePass(null)
    localStorage.removeItem(AUTH_KEY)
  }, [])

  const signOut = useCallback(() => {
    clearDraft()
    logout()
  }, [logout])

  const renew = useCallback(async () => {
    const r = await refreshStoredSession(localStorage, postRefresh)
    if ('token' in r) {
      setToken(r.token)
      // Another tab may have turned the trial into an account: follow the stored session's user
      const stored = readStoredAuth(localStorage)?.user as User | undefined
      if (stored) setUser(stored)
      return r.token
    }
    if ('refused' in r) logout()
    return null
  }, [logout])

  const swapToStoredAccount = useCallback((staleToken: string) => {
    const stored = readStoredAuth(localStorage)
    if (stored && trialEndedOutcome(stored, staleToken) === 'swap') {
      // `trial_ended`: the trial became the stored account, so its demos go
      dropDemos()
      setToken(stored.token)
      setUser(stored.user as User)
      setScenePass(null)
      return stored.token
    }
    logout()
    return null
  }, [logout])

  const updateUser = useCallback((updates: Partial<User>) => {
    setUser(prev => {
      if (!prev) return prev
      const updated = { ...prev, ...updates }
      // Sync to localStorage
      const stored = localStorage.getItem(AUTH_KEY)
      if (stored) {
        try {
          const data = JSON.parse(stored)
          data.user = updated
          localStorage.setItem(AUTH_KEY, JSON.stringify(data))
        } catch {}
      }
      return updated
    })
  }, [])

  return (
    <AuthContext.Provider value={{ user, token, loading, scenePass, login, register, loginWithPasskey, registerWithPasskey, loginWithWallet, startTrial, oauthUrl, logout, signOut, renew, updateUser, swapToStoredAccount }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be inside AuthProvider')
  return ctx
}
