'use client'
import { useRef, useState } from 'react'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useInstance } from '@/lib/instance'
import { importSummary } from '@/lib/account-import'

/** LIV-249: on a self-hosted server, bring in a Virvi export (from virvi.io or another server) as this account's own. */
export function ImportExport() {
  const api = useApi()
  const { user, scenePass } = useAuth()
  const instance = useInstance()
  const input = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!user || user.trial || scenePass || !instance || instance.mode === 'cloud') return null
  const pick = async (file: File | undefined) => {
    if (!file) return
    setBusy(true)
    setError(null)
    setDone(null)
    try {
      setDone(importSummary(await api.importAccountExport(file)))
    } catch (err: any) {
      setError(err?.body?.message ?? "That file didn't import. Nothing was changed.")
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }
  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h3 className="text-sm font-medium text-gray-300">Import a Virvi export</h3>
          <p className="mt-1 text-sm text-gray-500">
            Bring scenes and events from virvi.io or another Virvi server into this account, from the zip that server&apos;s
            Export your data gives you. Everything gets new ids here; the original stays as it is.{' '}
            <a href="/docs/dashboard/export-your-data/#move-to-a-self-hosted-server" target="_blank" rel="noopener" className="underline underline-offset-2 hover:text-gray-300">How it works</a>
          </p>
          {done && <ul role="status" className="mt-2 list-disc pl-5 text-sm text-green-300">{done.map((l) => <li key={l}>{l}</li>)}</ul>}
          {error && <p role="alert" className="mt-2 text-xs text-red-400">{error}</p>}
        </div>
        <label className="mt-1 shrink-0 cursor-pointer rounded-md border border-gray-700 px-3 py-1.5 text-sm text-gray-200 hover:border-gray-500 focus-within:ring-2 focus-within:ring-blue-400">
          {busy ? 'Importing…' : 'Choose zip'}
          <input ref={input} type="file" accept=".zip,application/zip" className="sr-only" disabled={busy} onChange={(e) => void pick(e.target.files?.[0])} />
        </label>
      </div>
    </div>
  )
}
