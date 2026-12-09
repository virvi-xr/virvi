'use client'

import { useEffect, useState } from 'react'
import type { AdminAdvertiserLead } from '@virvixr/shared'
import { useAuth } from '@/lib/auth'
import { useApi } from '@/lib/api'
import { PageHeader, PrimaryButton, Skeleton, tableHeadBand, TableScroll } from '@/components/ui'
import { safeHttpUrl } from '@/lib/safe-url'
import { useI18n } from '@/lib/i18n/context'

const dateFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' })

/** Admin: advertisers who asked for early access from the landing page, newest first. */
export default function AdminAdvertisersPage() {
  const { user } = useAuth()
  const api = useApi()
  const { t } = useI18n()
  const [leads, setLeads] = useState<AdminAdvertiserLead[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (user?.role !== 'admin') return
    api.getAdminAdvertiserLeads().then((d) => setLeads(d.leads), (e) => setError(e?.message ?? t('admin.somethingWrong')))
  }, [user?.role])

  if (user?.role !== 'admin') return <p className="text-gray-400">{t('admin.accessRequired')}</p>

  const copyEmails = async () => {
    try {
      await navigator.clipboard.writeText((leads ?? []).map((l) => l.email).join(', '))
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setError(t('adminAdv.copyErr'))
    }
  }

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        crumbs={[t('admin.crumbSystem'), { label: t('admin.crumbAdmin'), href: '/admin' }, t('admin.linkAdvertisers')]}
        title={t('admin.linkAdvertisers')}
        count={leads ? String(leads.length) : undefined}
        subtitle={t('adminAdv.subtitle')}
        actions={leads?.length ? <PrimaryButton onClick={copyEmails}>{copied ? t('adminAdv.copied') : t('adminAdv.copyEmails')}</PrimaryButton> : undefined}
      />
      {error && <p className="mb-4 text-sm text-red-400">{error}</p>}
      {!leads ? (
        <Skeleton rows={2} className="h-12" />
      ) : leads.length === 0 ? (
        <p className="text-gray-400">{t('adminAdv.empty')}</p>
      ) : (
        <TableScroll label={t('admin.linkAdvertisers')} className="rounded-lg border border-gray-800">
          <table className="w-full text-sm">
            <thead className={tableHeadBand}>
              <tr>
                <th className="p-2">{t('admin.email')}</th>
                <th className="p-2">{t('admin.name')}</th>
                <th className="p-2">{t('adminAdv.colCompany')}</th>
                <th className="p-2">{t('adminAdv.colWebsite')}</th>
                <th className="p-2">{t('adminAdv.colWants')}</th>
                <th className="p-2">{t('adminAdv.colSubmitted')}</th>
              </tr>
            </thead>
            <tbody>
              {leads.map((l) => (
                <tr key={l.id} className="border-t border-gray-800 align-top">
                  <td className="p-2"><a href={`mailto:${l.email}`} className="text-blue-400 hover:text-blue-300 underline underline-offset-2">{l.email}</a></td>
                  <td className="p-2">{l.name ?? '—'}</td>
                  <td className="p-2">{l.company ?? '—'}</td>
                  <td className="p-2">
                    {safeHttpUrl(l.website) ? <a href={safeHttpUrl(l.website)!} target="_blank" rel="noopener noreferrer" className="text-blue-400 hover:text-blue-300 underline underline-offset-2">{l.website}</a> : '—'}
                  </td>
                  <td className="p-2 max-w-xs whitespace-pre-wrap text-gray-300">{l.message ?? '—'}</td>
                  <td className="p-2 whitespace-nowrap text-gray-400">{dateFmt.format(new Date(l.createdAt))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </div>
  )
}
