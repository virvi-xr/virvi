'use client'
import { useEffect, useRef, useState } from 'react'
import { getBrowserWallet, useAuth } from '@/lib/auth'
import { API_URL } from '@/lib/config'
import { useI18n } from '@/lib/i18n/context'
import { blockedCopy, signUpButtons, dismissSignUp, resolveSignUp, signUpAutoDismiss, subscribeSignUp, SIGN_IN_UNLOCKS, type SignUpRequest } from '@/lib/trial'
import { TERMS_VERSION } from '@virvixr/shared'
import { TermsCheckbox } from '@/components/TermsCheckbox'
import { useDialog } from '@/lib/use-dialog'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'

const BUTTON_STYLE = {
  wallet: 'bg-orange-700 text-white hover:bg-orange-800',
  google: 'bg-white text-gray-900 hover:bg-gray-100',
  discord: 'bg-[#5865F2] text-white hover:bg-[#4752C4]',
  apple: 'bg-black text-white ring-1 ring-gray-600 hover:bg-gray-950',
} as const

const input = 'w-full rounded-lg bg-gray-800 px-4 py-2 text-white outline-none focus:ring-2 focus:ring-blue-500'

function titleWithEmphasis(title: string, emphasis?: string) {
  const i = emphasis ? title.indexOf(emphasis) : -1
  if (!emphasis || i < 0) return title
  return <>{title.slice(0, i)}<em>{emphasis}</em>{title.slice(i + emphasis.length)}</>
}

/** One sheet for the whole app (mounted in the root layout). It opens only for a trial session, when an account-only action was refused. */
export function SignUpSheet() {
  const { t } = useI18n()
  const { user, login, register, loginWithWallet, oauthUrl } = useAuth()
  const [req, setReq] = useState<SignUpRequest | null>(null)
  const [tab, setTab] = useState<'create' | 'signin'>('create')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [agreed, setAgreed] = useState(false)
  const [providers, setProviders] = useState<{ google: boolean; discord: boolean; apple?: boolean }>({ google: false, discord: false, apple: false })
  const [hasWallet, setHasWallet] = useState(false)
  // Set synchronously around the sheet's own sign-up/sign-in: the new user can land (and this re-render) before it resolves
  const submitting = useRef(false)

  useEffect(() => subscribeSignUp(setReq), [])
  useEffect(() => {
    if (!req) return
    setError('')
    setTab(req.tab ?? 'create')
    setHasWallet(getBrowserWallet() !== null)
    fetch(`${API_URL}/api/auth/providers`).then(r => r.json()).then(setProviders).catch(() => {})
  }, [req])
  const dialog = useDialog(!!req && !!user?.trial, dismissSignUp)

  // The session stopped being a trial while a sign-up was pending: let the waiting call give up instead of hanging
  const isTrial = !!user?.trial
  // (not while the sheet's own call is in flight: it resolves the request itself, so the blocked action is retried)
  useEffect(() => {
    if (signUpAutoDismiss({ pending: !!req, isTrial, submitting: submitting.current })) dismissSignUp()
  }, [req, isTrial, busy])

  if (!req || !isTrial) return null
  const copy = blockedCopy(req.action, req.ctx)
  const buttons = signUpButtons(tab, providers, hasWallet)

  const run = async (go: () => Promise<string>) => {
    setError('')
    setBusy(true)
    submitting.current = true
    try {
      resolveSignUp(await go())
    } catch (err: any) {
      setError(err?.code === 4001 ? t('trial.sheet.walletCancelled') : err?.message || t('common.somethingWentWrong'))
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    run(() => (tab === 'create' ? register(email, password, displayName, req.action, TERMS_VERSION) : login(email, password, req.action)))
  }

  // Google and Discord leave the page: come back to this page, which says "You're signed in" (the blocked action is not replayed)
  const oauth = async (provider: 'google' | 'discord' | 'apple') => {
    setError('')
    setBusy(true)
    try {
      const url = await oauthUrl(provider, req.action)
      try {
        sessionStorage.setItem('vlm_next', window.location.pathname + window.location.search)
        sessionStorage.setItem('virvi.signedInFrom', req.action)
      } catch {}
      window.location.href = url
    } catch (err: any) {
      setError(err?.message || t('common.somethingWentWrong'))
      setBusy(false)
    }
  }

  const providerLabel = (id: 'wallet' | 'google' | 'discord' | 'apple', fallback: string) => {
    if (id === 'wallet') return t('signin.wallet')
    if (id === 'google') return t('signin.google')
    if (id === 'discord') return t('signin.discord')
    if (id === 'apple') return t('signin.apple')
    return fallback
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center" onClick={dismissSignUp}>
      <div ref={dialog} role="dialog" aria-modal="true" aria-label={t('trial.sheet.aria')} className="w-full max-w-md rounded-xl bg-gray-900 p-6" onClick={e => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-4">
          <h2 className="text-lg font-semibold">{titleWithEmphasis(copy.title, copy.emphasis)}</h2>
          <button type="button" onClick={dismissSignUp} aria-label={t('common.close')} className="text-gray-400 hover:text-white">✕</button>
        </div>
        <p className="mt-1 text-sm text-gray-400">{tab === 'signin' ? SIGN_IN_UNLOCKS : copy.unlocks}</p>

        <div className="mt-4 flex gap-2 text-sm" role="tablist" aria-label={t('trial.sheet.tabsAria')} onKeyDown={rovingKeys}>
          {([['create', t('trial.sheet.tabCreate')], ['signin', t('auth.signIn')]] as const).map(([id, label], i) => (
            <button key={id} type="button" role="tab" aria-selected={tab === id} tabIndex={rovingTabIndex(tab === id, i, true)} onClick={() => { setTab(id); setError('') }}
              className={`rounded-lg px-3 py-1 ${tab === id ? 'bg-gray-700 text-white' : 'text-gray-400 hover:text-white'}`}>{label}</button>
          ))}
        </div>

        <form onSubmit={submit} className="mt-4 space-y-3">
          {tab === 'create' && <input aria-label={t('settings.displayName')} placeholder={t('settings.displayName')} className={input} value={displayName} onChange={e => setDisplayName(e.target.value)} required />}
          <input type="email" aria-label={t('signin.email')} placeholder={t('signin.email')} className={input} value={email} onChange={e => setEmail(e.target.value)} required />
          <input type="password" aria-label={t('signin.password')} placeholder={t('signin.password')} className={input} value={password} onChange={e => setPassword(e.target.value)} required />
          {tab === 'create' && <TermsCheckbox checked={agreed} onChange={setAgreed} />}
          {error && <p className="text-sm text-red-400">{error}</p>}
          <button type="submit" disabled={busy || (tab === 'create' && !agreed)} className="w-full rounded-lg bg-blue-600 py-2 font-medium hover:bg-blue-700 disabled:opacity-50">
            {busy ? '...' : tab === 'create' ? t('signin.submitRegister') : t('signin.submitLogin')}
          </button>
        </form>

        {buttons.length > 0 && (
          <div className="mt-3 space-y-2">
            {buttons.map((b) => (
              <button key={b.id} type="button" disabled={busy}
                onClick={() => (b.id === 'wallet' ? run(() => loginWithWallet(req.action)) : oauth(b.id))}
                className={`block w-full rounded-lg py-2 text-center font-medium disabled:opacity-50 ${BUTTON_STYLE[b.id]}`}>{providerLabel(b.id, b.label)}</button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
