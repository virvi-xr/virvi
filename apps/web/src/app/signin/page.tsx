'use client'
import { getBrowserWallet, useAuth } from '@/lib/auth'
import { API_URL } from '@/lib/config'
import { safeNextPath } from '@/lib/next-path'
import { startOAuth } from '@/lib/oauth-start'
import { APP_CODE_SIGN_IN_HINT, isAppSignInNext } from '@/lib/app-sign-in'
import { useRouter, useSearchParams } from 'next/navigation'
import { Suspense, useEffect, useState } from 'react'
import { BrandMark } from '@/components/BrandMark'
import { LanguagePicker } from '@/components/LanguagePicker'
import { useI18n } from '@/lib/i18n/context'
import { TERMS_VERSION } from '@virvixr/shared'
import { TermsCheckbox } from '@/components/TermsCheckbox'

function SignIn() {
  const { user, loading, scenePass, login, register, loginWithWallet, oauthUrl } = useAuth()
  const { t } = useI18n()
  const router = useRouter()
  const searchParams = useSearchParams()
  const dest = safeNextPath(searchParams.get('next')) ?? '/scenes'
  const rememberNext = () => {
    try { if (dest !== '/scenes') sessionStorage.setItem('vlm_next', dest) } catch {}
  }
  const [agreed, setAgreed] = useState(false)
  const [mode, setMode] = useState<'login' | 'register'>(searchParams.get('mode') === 'register' ? 'register' : 'login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [hasWallet, setHasWallet] = useState(false)
  const [providers, setProviders] = useState<{ google: boolean; discord: boolean; apple?: boolean }>({ google: false, discord: false, apple: false })

  useEffect(() => {
    // A trial visitor signing in stays here: the sign-in carries their trial designs into the account
    if (!loading && user && !user.trial && !scenePass) router.push(dest)
  }, [user, loading, scenePass, router])

  useEffect(() => {
    setHasWallet(getBrowserWallet() !== null)
  }, [])

  useEffect(() => {
    fetch(`${API_URL}/api/auth/providers`).then(r => r.json()).then(setProviders).catch(() => {})
  }, [])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    setSubmitting(true)
    try {
      if (mode === 'login') {
        await login(email, password)
      } else {
        await register(email, password, displayName, undefined, TERMS_VERSION)
      }
      router.push(dest)
    } catch (err: any) {
      setError(err.message)
    } finally {
      setSubmitting(false)
    }
  }

  // From a trial, this tab keeps the trial so the callback page moves its designs into the account
  const handleOAuth = async (provider: 'google' | 'discord' | 'apple') => {
    setError('')
    setSubmitting(true)
    try {
      await startOAuth(provider, { oauthUrl: (p) => oauthUrl(p), remember: rememberNext, navigate: (url) => { window.location.href = url } })
    } catch (err: any) {
      setError(err?.message || 'Something went wrong')
      setSubmitting(false)
    }
  }

  const handleWallet = async () => {
    setError('')
    setSubmitting(true)
    try {
      await loginWithWallet()
      router.push(dest)
    } catch (err: any) {
      // 4001 = the user closed or rejected the wallet prompt
      setError(err?.code === 4001 ? 'Wallet sign-in cancelled' : err.message)
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) return <div className="flex h-screen items-center justify-center"><p>{t('common.loading')}</p></div>
  if (user && !user.trial && !scenePass) return null

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 p-4">
      <div className="flex w-full max-w-md items-center justify-between gap-3">
        <a href="/" className="text-sm text-gray-400 hover:text-white">{t('signin.back')}</a>
        <LanguagePicker compact id="signin-language-select" />
      </div>
      <div className="w-full max-w-md rounded-xl bg-gray-900 p-8">
        <h1 className="mb-2"><BrandMark textClass="text-2xl font-bold" /></h1>
        <p className="mb-6 text-sm text-gray-400">{mode === 'login' ? t('signin.subtitleLogin') : t('signin.subtitleRegister')}</p>
        {/* LIV-34: sent here when the account's session stopped because it's suspended */}
        {searchParams.get('suspended') === '1' && (
          <p role="alert" className="mb-6 rounded-md border border-red-900 bg-red-950/40 p-3 text-sm text-red-200">
            {t('signin.suspended')}
          </p>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'register' && (
            <div>
              <label className="mb-1 block text-sm text-gray-400">{t('settings.displayName')}</label>
              <input aria-label={t('settings.displayName')} type="text" value={displayName} onChange={e => setDisplayName(e.target.value)}
                className="w-full rounded-lg bg-gray-800 px-4 py-2 text-white outline-none focus:ring-2 focus:ring-blue-500"
                required />
            </div>
          )}
          <div>
            <label className="mb-1 block text-sm text-gray-400">{t('signin.email')}</label>
            <input aria-label={t('signin.email')} type="email" value={email} onChange={e => setEmail(e.target.value)}
              className="w-full rounded-lg bg-gray-800 px-4 py-2 text-white outline-none focus:ring-2 focus:ring-blue-500"
              required />
          </div>
          <div>
            <label className="mb-1 block text-sm text-gray-400">{t('signin.password')}</label>
            <input aria-label={t('signin.password')} type="password" value={password} onChange={e => setPassword(e.target.value)}
              className="w-full rounded-lg bg-gray-800 px-4 py-2 text-white outline-none focus:ring-2 focus:ring-blue-500"
              required />
          </div>
          {mode === 'register' && <TermsCheckbox checked={agreed} onChange={setAgreed} />}
          {error && <p className="text-sm text-red-400">{error}</p>}
          <button type="submit" disabled={submitting || (mode === 'register' && !agreed)}
            className="w-full rounded-lg bg-blue-600 py-2 font-medium hover:bg-blue-700 disabled:opacity-50">
            {submitting ? '...' : mode === 'login' ? t('signin.submitLogin') : t('signin.submitRegister')}
          </button>
        </form>

        {(hasWallet || providers.google || providers.discord || providers.apple) && (
          <>
            <div className="flex items-center gap-3 my-4"><div className="flex-1 border-t border-gray-700" /><span className="text-xs text-gray-500">{t('signin.or')}</span><div className="flex-1 border-t border-gray-700" /></div>
            <div className="space-y-3">
              {hasWallet && (
                <button type="button" onClick={handleWallet} disabled={submitting}
                  className="block w-full rounded-lg bg-orange-700 py-2 text-center font-medium text-white hover:bg-orange-800 disabled:opacity-50">
                  {t('signin.wallet')}
                </button>
              )}
              {providers.google && (
                <button type="button" onClick={() => handleOAuth('google')} disabled={submitting}
                  className="block w-full rounded-lg bg-white py-2 text-center font-medium text-gray-900 hover:bg-gray-100 disabled:opacity-50">
                  {t('signin.google')}
                </button>
              )}
              {providers.apple && (
                <button type="button" onClick={() => handleOAuth('apple')} disabled={submitting}
                  className="block w-full rounded-lg bg-black py-2 text-center font-medium text-white ring-1 ring-gray-600 hover:bg-gray-950 disabled:opacity-50">
                  {t('signin.apple')}
                </button>
              )}
              {providers.discord && (
                <button type="button" onClick={() => handleOAuth('discord')} disabled={submitting}
                  className="block w-full rounded-lg bg-[#5865F2] py-2 text-center font-medium text-white hover:bg-[#4752C4] disabled:opacity-50">
                  {t('signin.discord')}
                </button>
              )}
            </div>
          </>
        )}

        {isAppSignInNext(dest) && <p className="mt-4 text-center text-sm text-gray-400">{APP_CODE_SIGN_IN_HINT}</p>}

        <p className="mt-4 text-center text-sm text-gray-500">
          {mode === 'login' ? (
            <>{t('signin.noAccount')} <button onClick={() => setMode('register')} className="text-blue-400 underline underline-offset-2 hover:text-blue-300">{t('signin.register')}</button></>
          ) : (
            <>{t('signin.haveAccount')} <button onClick={() => setMode('login')} className="text-blue-400 underline underline-offset-2 hover:text-blue-300">{t('auth.signIn')}</button></>
          )}
        </p>
      </div>
    </main>
  )
}

export default function SignInPage() {
  return (
    <Suspense fallback={<div className="flex h-screen items-center justify-center"><p>Loading...</p></div>}>
      <SignIn />
    </Suspense>
  )
}
