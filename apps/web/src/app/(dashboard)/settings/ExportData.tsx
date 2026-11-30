'use client'
import { useState } from 'react'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { saveBlob } from '../studio/[designId]/PaidRevisions'

/** LIV-249: download everything the account owns, as JSON and CSV, without asking anyone. */
export function ExportData() {
  const api = useApi()
  const { user, scenePass } = useAuth()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  if (!user || scenePass) return null
  const download = async () => {
    setBusy(true)
    setError(null)
    try {
      const { blob, filename } = await api.downloadAccountExport()
      saveBlob(blob, filename)
    } catch (err: any) {
      setError(err?.status === 429 ? 'You can export 5 times an hour. Try again later.' : "The export didn't download. Try again in a moment.")
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-sm font-medium text-gray-300">Export your data</h3>
          <p className="mt-1 text-sm text-gray-500">
            A zip of everything your account owns: scenes with their items, rules and code, events, BEATs and their claimants,
            giveaways, and a list of your uploaded files with their addresses. JSON and CSV, with a checksum for every file.{' '}
            <a href="/docs/dashboard/export-your-data/" target="_blank" rel="noopener" className="underline underline-offset-2 hover:text-gray-300">What's in it</a>
          </p>
          {error && <p role="alert" className="mt-2 text-xs text-red-400">{error}</p>}
        </div>
        <button type="button" disabled={busy} onClick={download}
          className="mt-1 shrink-0 rounded-md border border-gray-700 px-3 py-1.5 text-sm text-gray-200 hover:border-gray-500 disabled:opacity-50">
          {busy ? 'Preparing…' : 'Download'}
        </button>
      </div>
    </div>
  )
}
