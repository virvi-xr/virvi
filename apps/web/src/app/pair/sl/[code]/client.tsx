'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useAuth } from '@/lib/auth'
import { useApi } from '@/lib/api'
import { PrimaryButton } from '@/components/ui'

type SlPairingInfo = Awaited<ReturnType<ReturnType<typeof useApi>['getSlPairingForCode']>>['pairing']

function readCodeFromPath(): string {
  if (typeof window === 'undefined') return ''
  const parts = window.location.pathname.split('/').filter(Boolean)
  const raw = parts[parts.length - 1] ?? ''
  return raw === '_' ? '' : decodeURIComponent(raw)
}

/** Approval page for pairing a Second Life in-world Virvi HUD to a Virvi scene (LIV-199). */
export default function SlPairClient() {
  const { user, loading: authLoading } = useAuth()
  const api = useApi()
  const [code, setCode] = useState('')
  const [info, setInfo] = useState<SlPairingInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [approved, setApproved] = useState(false)

  useEffect(() => {
    setCode(readCodeFromPath())
  }, [])

  useEffect(() => {
    if (!code || authLoading || !user || user.trial) return
    let live = true
    setError(null)
    api.getSlPairingForCode(code)
      .then((res) => {
        if (!live) return
        setInfo(res.pairing)
        if (res.pairing.approved) setApproved(true)
      })
      .catch((err: any) => {
        if (live) setError(err?.message ?? 'This pairing code is invalid or expired.')
      })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code, authLoading, user?.id])

  const approve = async () => {
    if (!code) return
    setBusy(true)
    setError(null)
    try {
      await api.approveSlPairing(code)
      setApproved(true)
    } catch (err: any) {
      setError(err?.message ?? 'Could not approve Second Life HUD pairing.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-gray-950 px-4 py-12">
      <div className="w-full max-w-md rounded-xl border border-gray-800 bg-gray-900 p-6 shadow-xl">
        <p className="text-xs font-semibold uppercase tracking-wider text-blue-400">Second Life HUD</p>
        <h1 className="mt-1 text-xl font-semibold text-white">Pair Second Life HUD</h1>

        {authLoading ? (
          <p className="mt-4 text-sm text-gray-400">Checking your Virvi session…</p>
        ) : !user || user.trial ? (
          <div className="mt-4 space-y-3 text-sm text-gray-300">
            <p>Sign in to your Virvi account to approve pairing code <strong className="text-white">{code || '—'}</strong>.</p>
            <Link
              href={`/signin?next=${encodeURIComponent(`/pair/sl/${code}`)}`}
              className="inline-block rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-500"
            >
              Sign in to Virvi
            </Link>
          </div>
        ) : error ? (
          <div role="alert" className="mt-4 rounded-lg border border-red-800 bg-red-950/40 p-3 text-sm text-red-200">
            {error}
          </div>
        ) : !info ? (
          <p className="mt-4 text-sm text-gray-400">Loading pairing details…</p>
        ) : approved ? (
          <div role="status" className="mt-4 space-y-3 rounded-lg border border-emerald-700/60 bg-emerald-950/30 p-4 text-sm text-emerald-200">
            <p className="font-medium text-white">Second Life HUD paired!</p>
            <p>
              <strong>{info.avatarName}</strong> can now manage <strong>{info.sceneName}</strong> ({info.role ?? 'editor'}) from inside Second Life. You can close this tab and return to Second Life.
            </p>
          </div>
        ) : (
          <div className="mt-4 space-y-4 text-sm text-gray-300">
            <div className="rounded-lg border border-gray-800 bg-gray-950 p-3 space-y-1">
              <p><span className="text-gray-500">Scene:</span> <strong className="text-white">{info.sceneName}</strong></p>
              <p><span className="text-gray-500">SL Resident:</span> <strong className="text-white">{info.avatarName}</strong></p>
              <p className="font-mono text-xs text-gray-500">{info.avatarKey}</p>
              <p><span className="text-gray-500">Access level:</span> <strong className="text-white">{info.role ?? 'No edit access'}</strong></p>
            </div>
            {!info.canApprove ? (
              <p role="alert" className="text-xs text-amber-300">
                Your account does not have host, co-host, or editor access to this scene.
              </p>
            ) : (
              <PrimaryButton type="button" disabled={busy} onClick={approve} className="w-full justify-center">
                {busy ? 'Approving…' : 'Approve Second Life HUD'}
              </PrimaryButton>
            )}
          </div>
        )}
      </div>
    </main>
  )
}
