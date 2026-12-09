'use client'
import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { BrandMark } from '@/components/BrandMark'
import { KindPicker } from '@/components/KindPicker'
import { PrimaryButton } from '@/components/ui'
import { Turnstile, type TurnstileHandle } from '@/components/Turnstile'
import { beginTrial } from '@/lib/trial'
import { choiceBody, choiceKind, keepUnsent, refusalMessage, type DesignChoice } from '@/lib/studio'
import { startingAgent } from '@/lib/studio-ratings'

const MAX_PROMPT = 4000
const PLACEHOLDER_KEYS: Record<DesignChoice, MessageKey> = {
  wearable: 'try.studio.placeholder.wearable',
  emote: 'try.studio.placeholder.emote',
  building: 'try.studio.placeholder.building',
  decor: 'try.studio.placeholder.decor',
}

/** The public way in: describe something, and the first prompt starts a trial (no account, no sign-in redirect). */
export default function TryStudioPage() {
  const { t } = useI18n()
  const { user, token, loading, startTrial } = useAuth()
  const api = useApi()
  const apiRef = useRef(api)
  apiRef.current = api
  const router = useRouter()
  const [kind, setKind] = useState<DesignChoice>('wearable')
  const [text, setText] = useState('')
  const [botToken, setBotToken] = useState<string | null>(null)
  const turnstile = useRef<TurnstileHandle>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Set once the trial session exists: the effect below runs with an api that carries its token
  const [go, setGo] = useState<{ kind: DesignChoice; text: string } | null>(null)

  // A signed-in account has the real Studio
  useEffect(() => {
    if (!loading && user && !user.trial) router.replace('/studio')
  }, [loading, user, router])

  useEffect(() => {
    if (!go || !token || !user?.trial) return
    setGo(null)
    ;(async () => {
      try {
        // An admin's default agent for the kind (LIV-142), else Claude Code, as trials always started on
        const defaults = await apiRef.current.getStudioDefaults().then((r) => r.agents).catch(() => null)
        const d = await apiRef.current.createStudioDesign({ ...choiceBody(go.kind), agent: startingAgent(choiceKind(go.kind), defaults, 'claude') })
        // The design page is one static page for every id, loaded in full (as the Studio's own links do)
        try {
          await apiRef.current.sendStudioPrompt(d.id, { text: go.text })
        } catch (err) {
          // The design exists: go to it (its composer has the prompt again) so a retry doesn't start a second design
          let store: Storage | null = null
          try { store = sessionStorage } catch { /* blocked storage */ }
          keepUnsent(store, d.id, go.text, refusalMessage(err as never, new Date()).text || t('try.studio.promptNotSent'))
          window.location.assign(`/studio/${d.id}/`)
          return
        }
        window.location.assign(`/studio/${d.id}/`)
      } catch (err) {
        setError(refusalMessage(err as never, new Date()).text || (err as Error).message)
        setBusy(false)
      }
    })()
  }, [go, token, user?.trial, t])

  const start = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = text.trim()
    if (!trimmed || busy || loading) return
    setBusy(true)
    setError(null)
    const began = await beginTrial({
      signedIn: !!user,
      botToken,
      startTrial,
      // The bot-check token was spent on the refused start: get a fresh one for the retry
      resetBotCheck: () => { setBotToken(null); turnstile.current?.reset() },
    })
    if (began.ok) setGo({ kind, text: trimmed })
    else {
      setError(began.error)
      setBusy(false)
    }
  }

  const needsCheck = !loading && !user
  return (
    <div className="min-h-screen bg-gray-950">
      <header className="border-b border-gray-800">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4 sm:px-6">
          <BrandMark href="/" />
          <a href="/signin/" className="text-sm text-gray-400 hover:text-white">{t('auth.signIn')}</a>
        </div>
      </header>
      <main className="mx-auto max-w-3xl px-4 py-10 sm:px-6 md:py-16">
        <h1 className="text-3xl font-semibold tracking-tight">{t('try.studio.title')}</h1>
        <p className="mt-3 max-w-xl text-gray-400">
          {t('try.studio.subtitle')}
        </p>
        <form onSubmit={start} className="mt-8 space-y-4 rounded-lg border border-gray-800 bg-gray-900 p-4 sm:p-6">
          <fieldset>
            <legend className="mb-2 text-sm text-gray-400">{t('try.studio.whatMaking')}</legend>
            <KindPicker value={kind} onChange={setKind} />
          </fieldset>
          <label className="block">
            <span className="mb-2 block text-sm text-gray-400">{t('try.studio.describeIt')}</span>
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={MAX_PROMPT} placeholder={t(PLACEHOLDER_KEYS[kind])}
              className="w-full resize-y rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-white outline-none focus:border-blue-400" />
          </label>
          {needsCheck && <Turnstile onToken={setBotToken} handle={turnstile} />}
          {error && <p className="text-sm text-amber-300" role="alert">{error}</p>}
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs text-gray-500">
              {t('try.termsPrefix')}{' '}
              <a href="/terms/" target="_blank" rel="noopener" className="underline hover:text-white">{t('try.termsLink')}</a>.
            </p>
            <PrimaryButton type="submit" disabled={busy || loading || !text.trim() || (needsCheck && botToken === null)}>
              {busy ? t('try.studio.starting') : t('try.studio.start')}
            </PrimaryButton>
          </div>
        </form>
      </main>
    </div>
  )
}
