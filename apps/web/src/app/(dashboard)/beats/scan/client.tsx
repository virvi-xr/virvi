'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import jsQR from 'jsqr'
import type { PublicBeat } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { scanOutcome, SAME_CODE_MS, type ScanTone } from '@/lib/beat-scan'
import { Breadcrumbs } from '@/components/ui'

const TONE: Record<ScanTone, string> = {
  ok: 'border-emerald-500 bg-emerald-950 text-emerald-100',
  warn: 'border-amber-400 bg-amber-950 text-amber-100',
  bad: 'border-red-500 bg-red-950 text-red-100',
}

/** Scan attendees (LIV-181): staff at the door scan each attendee's wallet QR code, and each scan claims their BEAT. */
export default function ScanAttendees() {
  const beatId = useSearchParams().get('beat') ?? ''
  const api = useApi()
  const { token } = useAuth()
  const [beat, setBeat] = useState<PublicBeat | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [camera, setCamera] = useState<'off' | 'on' | 'denied' | 'none'>('off')
  const [result, setResult] = useState<ReturnType<typeof scanOutcome> | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [typed, setTyped] = useState('')
  const [count, setCount] = useState(0)
  const video = useRef<HTMLVideoElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const stream = useRef<MediaStream | null>(null)
  const last = useRef<{ code: string; at: number }>({ code: '', at: 0 })
  const busyRef = useRef(false)

  useEffect(() => {
    if (!beatId) return
    api.getBeat(beatId).then(setBeat).catch((e: any) => setLoadError(e?.message ?? 'Could not load the BEAT'))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beatId, token])

  const send = useCallback(async (code: string) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      const res = await api.scanBeatAttendee(beatId, code)
      setResult(scanOutcome(res, null))
      setPending(null)
      setCount((n) => n + 1)
      navigator.vibrate?.(80)
    } catch (e: any) {
      const lost = e instanceof TypeError || /fetch|network/i.test(String(e?.message))
      setResult(scanOutcome(null, lost ? { code: 'lost' } : { code: e?.body?.error, message: e?.body?.message }))
      setPending(lost ? code : null)
      navigator.vibrate?.([60, 60, 60])
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }, [api, beatId])

  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia) { setCamera('none'); return }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      stream.current = s
      if (video.current) { video.current.srcObject = s; await video.current.play() }
      setCamera('on')
    } catch {
      setCamera('denied')
    }
  }

  // Read the camera a few times a second
  useEffect(() => {
    if (camera !== 'on') return
    let alive = true
    const tick = () => {
      if (!alive) return
      const v = video.current, c = canvas.current
      if (v && c && v.videoWidth) {
        const w = Math.min(640, v.videoWidth), h = Math.round(v.videoHeight * (w / v.videoWidth))
        c.width = w; c.height = h
        const ctx = c.getContext('2d', { willReadFrequently: true })
        if (ctx) {
          ctx.drawImage(v, 0, 0, w, h)
          const found = jsQR(ctx.getImageData(0, 0, w, h).data, w, h, { inversionAttempts: 'dontInvert' })
          const now = Date.now()
          if (found?.data && !(found.data === last.current.code && now - last.current.at < SAME_CODE_MS)) {
            last.current = { code: found.data, at: now }
            void send(found.data)
          }
        }
      }
      setTimeout(tick, 250)
    }
    tick()
    return () => { alive = false }
  }, [camera, send])

  useEffect(() => () => { stream.current?.getTracks().forEach((t) => t.stop()) }, [])

  if (!beatId) return <p className="text-sm text-gray-400">Open this page from a BEAT&apos;s page.</p>
  return (
    <div className="mx-auto max-w-md space-y-4">
      <div>
        <Breadcrumbs crumbs={['Workspace', { label: 'Rewards', href: '/rewards' }, { label: beat ? beat.name : 'BEAT', href: `/beats/_/?id=${encodeURIComponent(beatId)}` }, 'Scan']} />
        <h1 className="text-xl font-semibold text-white">Scan attendees</h1>
        <p className="text-sm text-gray-400">{beat ? beat.name : loadError ?? 'Loading…'}</p>
      </div>
      <p className="text-sm text-gray-300">Ask each attendee to show their wallet address as a QR code (in their wallet app, under Receive), or, without a wallet, their BEAT pass from virvi.io. Each scan claims their BEAT, and it&apos;s sent like any other.</p>

      {result && (
        <div role="status" aria-live="assertive" className={`rounded-xl border-2 p-5 ${TONE[result.tone]}`}>
          <p className="text-2xl font-bold">{result.title}</p>
          <p className="mt-1 text-sm">{result.detail}</p>
          {pending && <button type="button" disabled={busy} onClick={() => send(pending)} className="mt-3 rounded-md bg-white px-4 py-2 text-sm font-medium text-gray-900 disabled:opacity-50">Retry</button>}
        </div>
      )}

      <div className="overflow-hidden rounded-xl border border-gray-800 bg-black">
        <video ref={video} playsInline muted aria-label="Camera" className={`w-full ${camera === 'on' ? '' : 'hidden'}`} />
        <canvas ref={canvas} className="hidden" />
        {camera !== 'on' && (
          <div className="flex flex-col items-center gap-3 p-6 text-center">
            {camera === 'denied' && <p className="text-sm text-red-300">The camera is blocked. Allow it in your browser&apos;s site settings, or type the address below.</p>}
            {camera === 'none' && <p className="text-sm text-gray-400">This browser can&apos;t use the camera here. Type the address below.</p>}
            <button type="button" onClick={start} className="rounded-md bg-blue-600 px-5 py-3 text-base font-medium text-white hover:bg-blue-500">Start the camera</button>
          </div>
        )}
      </div>

      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (typed.trim()) { void send(typed.trim()); setTyped('') } }}>
        <label htmlFor="scan-typed" className="sr-only">Wallet address</label>
        <input id="scan-typed" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Or type a wallet address (0x…) or .eth name"
          className="min-w-0 flex-1 rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400" />
        <button type="submit" disabled={busy || !typed.trim()} className="rounded-md bg-gray-800 px-4 py-2 text-sm text-gray-200 hover:bg-gray-700 disabled:opacity-50">Claim</button>
      </form>
      <p className="text-xs text-gray-400">{count} claimed from this page. The BEAT&apos;s claim window and supply still apply, and each wallet can claim once.</p>
    </div>
  )
}
