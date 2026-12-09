'use client'
import { useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { svgToDataUrl } from '@/lib/safe-url'
import { Breadcrumbs } from '@/components/ui'

/** Show a claim code (LIV-181): a QR at the door that changes every 30 seconds; attendees scan it to claim. */
export default function ShowClaimCode() {
  const { t } = useI18n()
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
        setError(e?.body?.message ?? t('beats.noConnRetry'))
        timer = setTimeout(load, 3000)
      }
    }
    load()
    return () => { alive = false; clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beatId, token])

  useEffect(() => {
    const timer = setInterval(() => setLeft(qr ? Math.max(0, Math.ceil((qr.until - Date.now()) / 1000)) : 0), 500)
    return () => clearInterval(timer)
  }, [qr])

  if (!beatId) return <p className="text-sm text-gray-400">{t('beats.openFromBeatPage')}</p>
  return (
    <div className="mx-auto max-w-lg space-y-4">
      <Breadcrumbs crumbs={[t('library.crumbWorkspace'), { label: t('rewards.title'), href: '/rewards' }, { label: 'BEAT', href: `/beats/_/?id=${encodeURIComponent(beatId)}` }, t('beats.crumbClaimQr')]} />
      <div className="space-y-4 text-center">
        <h1 className="text-2xl font-semibold text-white">{t('beats.scanToClaimTitle')}</h1>
        <p className="text-sm text-gray-300">{t('beats.scanToClaimDesc')}</p>
        {error && <p role="status" className="text-sm text-amber-300">{error}</p>}
        {qr ? (
          <div className="mx-auto w-full max-w-sm rounded-2xl bg-white p-4">
            <img src={qr.svg} alt={t('beats.claimCodeAlt')} className="h-auto w-full" />
          </div>
        ) : <p className="text-sm text-gray-400">{t('studioWs.loading')}</p>}
        <p className="text-xs text-gray-400" aria-live="off">{t('beats.newCodeIn', { seconds: left })}</p>
      </div>
    </div>
  )
}
