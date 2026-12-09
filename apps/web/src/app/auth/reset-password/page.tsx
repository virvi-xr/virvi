'use client'
import { useSearchParams } from 'next/navigation'
import { useState, Suspense } from 'react'
import { useI18n } from '@/lib/i18n/context'

function ResetPasswordForm() {
  const { t } = useI18n()
  const searchParams = useSearchParams()
  const token = searchParams.get('token')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const [loading, setLoading] = useState(false)

  if (!token) {
    return (
      <main className="flex min-h-screen items-center justify-center">
        <div className="w-full max-w-md rounded-xl bg-gray-900 p-8 text-center">
          <h1 className="mb-4 text-xl font-semibold text-white">{t('auth.reset.title')}</h1>
          <p className="mb-4 text-red-400">{t('auth.reset.invalidToken')}</p>
          <a href="/signin/" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">{t('auth.backToLogin')}</a>
        </div>
      </main>
    )
  }

  if (success) {
    return (
      <main className="flex min-h-screen items-center justify-center">
        <div className="w-full max-w-md rounded-xl bg-gray-900 p-8 text-center">
          <h1 className="mb-4 text-xl font-semibold text-white">{t('auth.reset.successTitle')}</h1>
          <p className="mb-6 text-gray-400">{t('auth.reset.successBody')}</p>
          <a
            href="/signin/"
            className="inline-block rounded-lg bg-blue-600 px-6 py-2 text-white hover:bg-blue-700"
          >
            {t('auth.goToLogin')}
          </a>
        </div>
      </main>
    )
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)

    if (password.length < 8) {
      setError(t('auth.reset.minLength'))
      return
    }

    if (password !== confirmPassword) {
      setError(t('auth.reset.mismatch'))
      return
    }

    setLoading(true)
    try {
      const res = await fetch('/api/auth/reset-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token, newPassword: password }),
      })

      if (!res.ok) {
        const data = await res.json()
        setError(data.error || t('auth.reset.failed'))
        return
      }

      setSuccess(true)
    } catch {
      setError(t('common.networkError'))
    } finally {
      setLoading(false)
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center">
      <div className="w-full max-w-md rounded-xl bg-gray-900 p-8">
        <h1 className="mb-6 text-center text-xl font-semibold text-white">{t('auth.reset.title')}</h1>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="password" className="mb-1 block text-sm text-gray-400">
              {t('auth.reset.newPassword')}
            </label>
            <input
              id="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={8}
              className="w-full rounded-lg border border-gray-700 bg-gray-800 px-4 py-2 text-white focus:border-blue-500 focus:outline-none"
            />
          </div>
          <div>
            <label htmlFor="confirmPassword" className="mb-1 block text-sm text-gray-400">
              {t('auth.reset.confirmPassword')}
            </label>
            <input
              id="confirmPassword"
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              required
              minLength={8}
              className="w-full rounded-lg border border-gray-700 bg-gray-800 px-4 py-2 text-white focus:border-blue-500 focus:outline-none"
            />
          </div>
          {error && <p className="text-sm text-red-400">{error}</p>}
          <button
            type="submit"
            disabled={loading}
            className="w-full rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            {loading ? t('auth.reset.submitting') : t('auth.reset.submit')}
          </button>
        </form>
      </div>
    </main>
  )
}

function ResetFallback() {
  const { t } = useI18n()
  return (
    <main className="flex min-h-screen items-center justify-center">
      <p className="text-gray-400">{t('common.loading')}</p>
    </main>
  )
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<ResetFallback />}>
      <ResetPasswordForm />
    </Suspense>
  )
}
