'use client'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { svgToDataUrl } from '@/lib/safe-url'
import { Breadcrumbs } from '@/components/ui'

/** Show a claim code (LIV-181): a QR at the door that changes every 30 seconds; attendees scan it to claim. */
export default function ShowClaimCode() {
  const beatId = useSearchParams().get('beat') ?? ''
  const api = useApi()
  const { token } = useAuth()
  const [qr, setQr] = useState<{ svg: string; url: string; until: number } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [left, setLeft] = useState(0)

  useEffect(() => {
    if (!beatId) return
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const r = await api.getBeatClaimCode(beatId)
        if (!alive) return
        // Render QR SVG via <img src="data:image/svg+xml,..."> so scripts can never execute
        const dataUrl = svgToDataUrl(r.svg)
        if (dataUrl) setQr({ svg: dataUrl, url: r.url, until: Date.now() + r.refreshInMs })
        setError(null)
        timer = setTimeout(load, Math.max(1000, r.refreshInMs + 200))
      } catch (e: any) {
        if (!alive) return
        setError(e?.body?.message ?? 'No connection: retrying')
        timer = setTimeout(load, 3000)
      }
    }
    load()
    return () => { alive = false; clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beatId, token])

  useEffect(() => {
    const t = setInterval(() => setLeft(qr ? Math.max(0, Math.ceil((qr.until - Date.now()) / 1000)) : 0), 500)
    return () => clearInterval(t)
  }, [qr])

  if (!beatId) return <p className="text-sm text-gray-400">Open this page from a BEAT&apos;s page.</p>
  return (
    <div className="mx-auto max-w-lg space-y-4">
      <Breadcrumbs crumbs={['Workspace', { label: 'Rewards', href: '/rewards' }, { label: 'BEAT', href: `/beats/_/?id=${encodeURIComponent(beatId)}` }, 'Claim QR']} />
      <div className="space-y-4 text-center">
        <h1 className="text-2xl font-semibold text-white">Scan to claim your BEAT</h1>
        <p className="text-sm text-gray-300">Open your phone&apos;s camera and point it at the code.</p>
        {error && <p role="status" className="text-sm text-amber-300">{error}</p>}
        {qr ? (
          <div className="mx-auto w-full max-w-sm rounded-2xl bg-white p-4">
            <img src={qr.svg} alt="Claim code" className="h-auto w-full" />
          </div>
        ) : <p className="text-sm text-gray-400">Loading…</p>}
        <p className="text-xs text-gray-400" aria-live="off">A new code in {left}s. Codes stop working about a minute after they change, so a photo shared online won&apos;t work.</p>
      </div>
    </div>
  )
}
