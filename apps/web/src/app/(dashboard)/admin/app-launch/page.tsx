'use client'

import { useEffect, useState } from 'react'
import type { AdminAppLaunchSignups } from '@virvixr/shared'
import { useAuth } from '@/lib/auth'
import { useApi } from '@/lib/api'
import { AR_APPS } from '@/lib/downloads'
import { appLaunchCsv } from '@/lib/app-launch-csv'
import { PageHeader, PrimaryButton, Skeleton, TableScroll } from '@/components/ui'

/** Admin: people who asked on virvi.io/downloads to hear when the Virvi AR apps launch, with a CSV export. */
export default function AdminAppLaunchPage() {
  const { user } = useAuth()
  const api = useApi()
  const [data, setData] = useState<AdminAppLaunchSignups | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (user?.role !== 'admin') return
    api.getAdminAppLaunchSignups().then(setData, (e) => setError(e?.message ?? 'Something went wrong'))
  }, [user?.role])

  if (user?.role !== 'admin') return <p className="text-gray-400">Admin access required.</p>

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
        crumbs={['System', { label: 'Admin', href: '/admin' }, 'AR launch list']}
        title="AR launch list"
        count={data ? String(data.signups.length) : undefined}
        subtitle="People who asked on virvi.io/downloads to be emailed once when a Virvi AR app launches. Delete the list 90 days after the last app launches."
        actions={data?.signups.length ? <PrimaryButton onClick={exportCsv}>Export CSV</PrimaryButton> : undefined}
      />
      {error && <p role="alert" className="mb-4 text-sm text-red-400">{error}</p>}
      {!data ? <Skeleton rows={3} className="h-12" /> : (
        <>
          <ul className="mb-6 flex flex-wrap gap-3 text-sm text-gray-300">
            {AR_APPS.map((a) => <li key={a.id} className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2">{a.name}: <span className="font-semibold text-white">{data.totals[a.id]}</span></li>)}
          </ul>
          {data.signups.length === 0 ? <p className="text-gray-400">No one has signed up yet.</p> : (
            <TableScroll label="AR launch sign-ups">
              <table className="w-full text-left text-sm">
                <thead className="text-gray-400"><tr><th className="py-2 pr-4 font-medium">Email</th><th className="py-2 pr-4 font-medium">Apps</th><th className="py-2 font-medium">Signed up</th></tr></thead>
                <tbody>
                  {data.signups.map((s) => (
                    <tr key={s.id} className="border-t border-gray-800">
                      <td className="py-2 pr-4 text-white">{s.email}</td>
                      <td className="py-2 pr-4 text-gray-300">{s.apps.map(name).join(', ')}</td>
                      <td className="py-2 text-gray-400">{new Date(s.createdAt).toLocaleDateString()}</td>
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
