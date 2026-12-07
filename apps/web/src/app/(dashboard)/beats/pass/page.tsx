'use client'
import { useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { svgToDataUrl } from '@/lib/safe-url'
import { Breadcrumbs } from '@/components/ui'

/** Your BEAT pass (LIV-181): a QR code for the door, for claiming without a wallet to show. Changes every minute. */
export default function BeatPassPage() {
  const api = useApi()
  const { token } = useAuth()
  const [svg, setSvg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const r = await api.getBeatPass()
        if (!alive) return
        const dataUrl = svgToDataUrl(r.svg)
        if (dataUrl) setSvg(dataUrl)
        setError(null)
        timer = setTimeout(load, Math.max(1000, r.refreshInMs + 200))
      } catch (e: any) {
        if (!alive) return
        setError(e?.body?.message ?? 'No connection: retrying')
        timer = setTimeout(load, 5000)
      }
    }
    load()
    return () => { alive = false; clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  return (
    <div className="mx-auto max-w-sm space-y-4">
      <Breadcrumbs crumbs={['Workspace', { label: 'Rewards', href: '/rewards' }, { label: 'BEATs', href: '/rewards?tab=beats' }, 'BEAT pass']} />
      <div className="space-y-4 text-center">
        <h1 className="text-2xl font-semibold text-white">Your BEAT pass</h1>
        <p className="text-sm text-gray-300">At an in-person event, show this to the staff at the door. Scanning it claims the event&apos;s BEAT for your account: it goes to your wallet, or waits until you link one.</p>
        {error && <p role="status" className="text-sm text-amber-300">{error}</p>}
        {svg ? <div className="mx-auto w-full rounded-2xl bg-white p-4"><img src={svg} alt="Your BEAT pass" className="h-auto w-full" /></div>
          : <p className="text-sm text-gray-400">Loading…</p>}
        <p className="text-xs text-gray-400">It changes every minute, so a screenshot shared with someone else soon stops working.</p>
      </div>
    </div>
  )
}
