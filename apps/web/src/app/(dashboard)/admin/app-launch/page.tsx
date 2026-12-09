'use client'

import { useEffect, useState } from 'react'
import type { AdminAppLaunchSignups } from '@virvixr/shared'
import { useAuth } from '@/lib/auth'
import { useApi } from '@/lib/api'
import { AR_APPS } from '@/lib/downloads'
import { appLaunchCsv } from '@/lib/app-launch-csv'
import { PageHeader, PrimaryButton, Skeleton, TableScroll } from '@/components/ui'
import { useI18n } from '@/lib/i18n/context'

/** Admin: people who asked on virvi.io/downloads to hear when the Virvi AR apps launch, with a CSV export. */
export default function AdminAppLaunchPage() {
  const { user } = useAuth()
  const api = useApi()
  const { t } = useI18n()
  const [data, setData] = useState<AdminAppLaunchSignups | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmId, setConfirmId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = () => api.getAdminAppLaunchSignups().then(setData, (e) => setError(e?.message ?? t('admin.somethingWrong')))

  useEffect(() => {
    if (user?.role !== 'admin') return
    load()
  }, [user?.role])

  // Someone asked to be deleted: remove their row (two presses, no browser dialog)
  const remove = async (id: string) => {
    if (confirmId !== id) return setConfirmId(id)
    setError(null)
    setBusyId(id)
    try {
      await api.deleteAdminAppLaunchSignup(id)
      setConfirmId(null)
      await load()
    } catch (e: any) {
      setError(e?.message ?? t('admin.somethingWrong'))
    } finally {
      setBusyId(null)
    }
  }

  if (user?.role !== 'admin') return <p className="text-gray-400">{t('admin.accessRequired')}</p>

  const exportCsv = () => {
    if (!data) return
    const url = URL.createObjectURL(new Blob([appLaunchCsv(data.signups)], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `virvi-ar-launch-list-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }
  const name = (id: string) => AR_APPS.find((a) => a.id === id)?.name ?? id

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        crumbs={[t('admin.crumbSystem'), { label: t('admin.crumbAdmin'), href: '/admin' }, t('admin.linkAppLaunch')]}
        title={t('admin.linkAppLaunch')}
        count={data ? String(data.signups.length) : undefined}
        subtitle={t('adminApp.subtitle')}
        actions={data?.signups.length ? <PrimaryButton onClick={exportCsv}>{t('admin.exportCsv')}</PrimaryButton> : undefined}
      />
      {error && <p role="alert" className="mb-4 text-sm text-red-400">{error}</p>}
      {!data ? <Skeleton rows={3} className="h-12" /> : (
        <>
          <ul className="mb-6 flex flex-wrap gap-3 text-sm text-gray-300">
            {AR_APPS.map((a) => <li key={a.id} className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2">{a.name}: <span className="font-semibold text-white">{data.totals[a.id]}</span></li>)}
          </ul>
          {data.signups.length === 0 ? <p className="text-gray-400">{t('admin.summitEmpty')}</p> : (
            <TableScroll label={t('adminApp.tableAria')}>
              <table className="w-full text-left text-sm">
                <thead className="text-gray-400"><tr><th className="py-2 pr-4 font-medium">{t('admin.email')}</th><th className="py-2 pr-4 font-medium">{t('adminApp.colApps')}</th><th className="py-2 pr-4 font-medium">{t('admin.summitColSignedUp')}</th><th className="py-2 font-medium"><span className="sr-only">{t('admin.delete')}</span></th></tr></thead>
                <tbody>
                  {data.signups.map((s) => (
                    <tr key={s.id} className="border-t border-gray-800">
                      <td className="py-2 pr-4 text-white">{s.email}</td>
                      <td className="py-2 pr-4 text-gray-300">{s.apps.map(name).join(', ')}</td>
                      <td className="py-2 pr-4 text-gray-400">{new Date(s.createdAt).toLocaleDateString()}</td>
                      <td className="py-2 text-right">
                        <button type="button" onClick={() => remove(s.id)} disabled={busyId === s.id} className="rounded-md border border-gray-800 px-2 py-1 text-xs text-gray-300 hover:border-red-500 hover:text-red-300 disabled:opacity-50">
                          {confirmId === s.id ? t('adminApp.pressAgainDelete') : t('admin.delete')}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
          )}
        </>
      )}
    </div>
  )
}
