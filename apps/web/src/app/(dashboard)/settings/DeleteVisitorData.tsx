'use client'
// LIV-36: delete what Virvi recorded about you as a visitor in scenes, from Settings (it was an API call only).
import { useState } from 'react'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { ConfirmAction } from '@/components/ui'
import { deletedSummary } from '@/lib/visitor-data'

export function DeleteVisitorData() {
  const api = useApi()
  const { user, scenePass } = useAuth()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!user || user.trial || scenePass) return null
  const run = async () => {
    setBusy(true)
    setError(null)
    try {
      setResult(deletedSummary((await api.deleteVisitorData()).deleted))
    } catch (err: any) {
      setError(err?.status === 429 ? 'You just did this. Try again in a minute.' : err?.body?.error === 'Sign in with your wallet to delete your visitor data'
        ? 'Link a wallet to your account first: visits are recorded by wallet.' : err?.body?.message ?? "That didn't work. Try again in a moment.")
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-sm font-medium text-gray-300">Delete my visitor data</h3>
          <p className="mt-1 text-sm text-gray-500">
            Removes what Virvi recorded when you visited scenes with your wallets: your visits and where you walked, raffle entries, BEAT
            claims not yet sent and ad views, in every scene. BEATs already sent stay in your wallet.{' '}
            <a href="/privacy/#deleting-your-data" className="underline underline-offset-2 hover:text-gray-300">Privacy</a>
          </p>
          {result && <p role="status" className="mt-2 text-sm text-green-300">{result}</p>}
          {error && <p role="alert" className="mt-2 text-sm text-red-300">{error}</p>}
        </div>
        <ConfirmAction prompt="Delete your visitor data from every scene? This can't be undone." confirmLabel="Delete" onConfirm={() => void run()} disabled={busy}
          className="mt-1 shrink-0 rounded-md border border-gray-700 px-3 py-1.5 text-sm text-gray-200 hover:border-red-500 hover:text-red-200 disabled:opacity-50">
          {busy ? 'Deleting…' : 'Delete'}
        </ConfirmAction>
      </div>
    </div>
  )
}
