'use client'
import { useState } from 'react'
import type { AppLaunchApp } from '@virvixr/shared'
import { AR_APPS, submitAppLaunchSignup } from '@/lib/downloads'
import { useI18n } from '@/lib/i18n/context'
import { siteLinks } from '@/lib/site'

const inputClass = 'w-full rounded-lg bg-gray-800 px-4 py-2 text-white outline-none focus:ring-2 focus:ring-accent'
const labelClass = 'mb-1 block text-sm text-gray-400'

/** Launch news for the Virvi AR apps: an email and which apps. */
export function LaunchSignupForm() {
  const { t } = useI18n()
  const [email, setEmail] = useState('')
  const [apps, setApps] = useState<AppLaunchApp[]>([])
  const [consent, setConsent] = useState(false)
  const [nickname, setNickname] = useState('')
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [done, setDone] = useState(false)
  const { privacy } = siteLinks()

  const toggle = (id: AppLaunchApp) => setApps((a) => (a.includes(id) ? a.filter((x) => x !== id) : [...a, id]))

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError('')
    if (!apps.length) return setError(t('downloads.launch.chooseApp'))
    setSubmitting(true)
    try {
      await submitAppLaunchSignup({ email, apps, consent, ...(nickname ? { nickname } : {}) })
      setDone(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('common.somethingWentWrong'))
    } finally {
      setSubmitting(false)
    }
  }

  if (done) {
    return (
      <div role="status" className="rounded-xl border border-gray-800 bg-gray-900 p-6">
        <h3 className="text-xl font-semibold text-white">{t('downloads.launch.doneTitle')}</h3>
        <p className="mt-2 text-gray-300">{t('downloads.launch.doneBody')}</p>
      </div>
    )
  }

  return (
    <form onSubmit={handleSubmit} aria-labelledby="launch-news" className="space-y-5 rounded-xl border border-gray-800 bg-gray-900 p-6">
      <h3 id="launch-news" className="text-xl font-semibold text-white">{t('downloads.launch.heading')}</h3>
      <fieldset>
        <legend className={labelClass}>{t('downloads.launch.whichApps')}</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {AR_APPS.map((a) => (
            <label key={a.id} className="flex cursor-pointer items-center gap-3 text-gray-300">
              <input type="checkbox" name="apps" value={a.id} checked={apps.includes(a.id)} onChange={() => toggle(a.id)} className="accent-cyan-400" />
              {a.name}
            </label>
          ))}
        </div>
      </fieldset>
      <div>
        <label htmlFor="launch-email" className={labelClass}>{t('earlyAccess.email')}</label>
        <input id="launch-email" type="email" required autoComplete="email" maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} />
      </div>
      {/* Honeypot: hidden from people, filled by bots */}
      <input type="text" name="nickname" tabIndex={-1} autoComplete="off" aria-hidden="true" value={nickname} onChange={(e) => setNickname(e.target.value)} className="absolute -left-[9999px] h-px w-px opacity-0" />
      <label className="flex cursor-pointer items-start gap-3 text-sm text-gray-300">
        <input type="checkbox" required checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-0.5 accent-cyan-400" />
        <span>
          {t('downloads.launch.consent')}{' '}
          <a href={privacy} target="_blank" rel="noopener noreferrer" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">{t('landing.privacy')}</a>
        </span>
      </label>
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      <button type="submit" disabled={submitting} className="clip-corner w-full bg-accent py-3 font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50 sm:w-auto sm:px-8">
        {submitting ? t('common.sending') : t('downloads.launch.submit')}
      </button>
    </form>
  )
}
