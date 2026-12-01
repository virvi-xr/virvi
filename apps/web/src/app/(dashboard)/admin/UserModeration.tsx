'use client'
// LIV-34: warn or suspend one account, or lift its suspension. Each asks for a reason the person sees.
import { useState } from 'react'
import { useApi } from '@/lib/api'

export function UserModeration({ u, self, onChange }: {
  u: { id: string; displayName: string; role: string; suspendedAt?: string | null; suspendedReason?: string | null }
  self: boolean
  onChange: (patch: { suspendedAt: string | null; suspendedReason: string | null }) => void
}) {
  const api = useApi()
  const [doing, setDoing] = useState<'warn' | 'suspend' | null>(null)
  const [why, setWhy] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  if (self) return null
  const run = async (fn: () => Promise<void>) => {
    setBusy(true)
    setNote(null)
    try { await fn(); setDoing(null); setWhy('') } catch (e: any) { setNote(e?.body?.message ?? "That didn't work.") } finally { setBusy(false) }
  }
  if (u.suspendedAt) {
    return (
      <div className="mt-1 text-xs">
        <span className="text-red-300" title={u.suspendedReason ?? undefined}>Suspended</span>{' '}
        <button type="button" disabled={busy} onClick={() => run(async () => { await api.unsuspendUser(u.id); onChange({ suspendedAt: null, suspendedReason: null }) })}
          className="text-gray-300 underline underline-offset-2 hover:text-white disabled:opacity-50">Lift</button>
        {note && <span role="alert" className="ml-2 text-red-400">{note}</span>}
      </div>
    )
  }
  return (
    <div className="mt-1 text-xs">
      {!doing ? (
        <span className="flex gap-3">
          <button type="button" onClick={() => setDoing('warn')} className="text-amber-300 hover:text-amber-200">Warn</button>
          {u.role !== 'admin' && <button type="button" onClick={() => setDoing('suspend')} className="text-red-400 hover:text-red-300">Suspend</button>}
        </span>
      ) : (
        <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => {
          e.preventDefault()
          const reason = why.trim()
          void run(async () => {
            if (doing === 'warn') { await api.warnUser(u.id, reason); setNote('Warned.') }
            else { const r = await api.suspendUser(u.id, reason); onChange({ suspendedAt: r.suspendedAt, suspendedReason: reason }) }
          })
        }}>
          <input autoFocus value={why} maxLength={1000} onChange={(e) => setWhy(e.target.value)}
            aria-label={`Why (${u.displayName} sees this)`} placeholder={`Why (${u.displayName} sees this)`}
            className="w-48 rounded border border-gray-700 bg-gray-950 px-2 py-1 text-xs outline-none focus:border-blue-400" />
          <button type="submit" disabled={!why.trim() || busy} className={`rounded px-2 py-1 text-white disabled:opacity-50 ${doing === 'warn' ? 'bg-amber-700 hover:bg-amber-600' : 'bg-red-700 hover:bg-red-600'}`}>
            {doing === 'warn' ? 'Send warning' : 'Suspend'}
          </button>
          <button type="button" onClick={() => { setDoing(null); setWhy('') }} className="rounded bg-gray-800 px-2 py-1 hover:bg-gray-700">Cancel</button>
        </form>
      )}
      {note && <span role={note === 'Warned.' ? 'status' : 'alert'} className={`ml-2 ${note === 'Warned.' ? 'text-gray-400' : 'text-red-400'}`}>{note}</span>}
    </div>
  )
}
