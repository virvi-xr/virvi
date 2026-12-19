'use client'

import { useAuth } from '@/lib/auth'
import { useApi, type AdminArReport } from '@/lib/api'
import { reportReasonLabel } from '@/lib/ar'
import { useState, useEffect } from 'react'
import Link from 'next/link'
import { ConfirmAction, PageHeader, Skeleton, tableHead, TableScroll } from '@/components/ui'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'
import { StatCard } from '@/components/analytics/StatCard'
import AssetReports from './AssetReports'
import { UserModeration } from './UserModeration'
import ListingReports from './ListingReports'
import Moderation from './Moderation'
import DmcaQueue from './DmcaQueue'
import OnboardingFunnel from './OnboardingFunnel'
import { adminPrivacyLabel, adminTermsLabel } from '@/lib/privacy'
import { useI18n } from '@/lib/i18n/context'
import CommunityStreamsReview from './CommunityStreamsReview'
import PlatformsReview from './PlatformsReview'
import ContinuitySwitch from './ContinuitySwitch'

type Tab = 'users' | 'orgs'

interface Stats {
  totalUsers: number
  trialGuests?: number
  totalOrgs: number
  totalScenes: number
  totalMedia: number
  totalStorageBytes: number
  activeSubscriptionsByTier: Record<string, number>
}

function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const i = Math.floor(Math.log(bytes) / Math.log(1024))
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`
}

export default function AdminPage() {
  const { user } = useAuth()
  const api = useApi()
  const { t } = useI18n()
  const [tab, setTab] = useState<Tab>('users')
  const [stats, setStats] = useState<Stats | null>(null)
  const [statsLoading, setStatsLoading] = useState(true)

  // Users state
  const [users, setUsers] = useState<any[]>([])
  const [usersTotal, setUsersTotal] = useState(0)
  const [usersOffset, setUsersOffset] = useState(0)
  const [usersSearch, setUsersSearch] = useState('')
  const [usersSearchInput, setUsersSearchInput] = useState('')
  const [usersLoading, setUsersLoading] = useState(false)
  const PAGE_SIZE = 25

  // Orgs state
  const [orgs, setOrgs] = useState<any[]>([])
  const [orgsTotal, setOrgsTotal] = useState(0)
  const [orgsOffset, setOrgsOffset] = useState(0)
  const [orgsLoading, setOrgsLoading] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  // Space reports (Virvi Spaces visitors)
  const [reports, setReports] = useState<AdminArReport[]>([])
  const [reportsResolved, setReportsResolved] = useState(false)
  const [reportsLoading, setReportsLoading] = useState(true)

  useEffect(() => {
    if (user?.role !== 'admin') return
    setReportsLoading(true)
    api.getAdminArReports(reportsResolved ? 'resolved' : 'open')
      .then(data => setReports(data.reports))
      .catch(err => console.error('Failed to load space reports:', err))
      .finally(() => setReportsLoading(false))
  }, [user?.role, reportsResolved])

  useEffect(() => {
    if (user?.role !== 'admin') return
    setStatsLoading(true)
    api.getAdminStats()
      .then(data => setStats(data))
      .catch(err => console.error('Failed to load stats:', err))
      .finally(() => setStatsLoading(false))
  }, [user?.role])

  useEffect(() => {
    if (user?.role !== 'admin' || tab !== 'users') return
    setUsersLoading(true)
    api.getAdminUsers({ limit: PAGE_SIZE, offset: usersOffset, search: usersSearch || undefined })
      .then(data => { setUsers(data.users); setUsersTotal(data.total) })
      .catch(err => console.error('Failed to load users:', err))
      .finally(() => setUsersLoading(false))
  }, [user?.role, tab, usersOffset, usersSearch])

  useEffect(() => {
    if (user?.role !== 'admin' || tab !== 'orgs') return
    setOrgsLoading(true)
    api.getAdminOrgs({ limit: PAGE_SIZE, offset: orgsOffset })
      .then(data => { setOrgs(data.organizations); setOrgsTotal(data.total) })
      .catch(err => console.error('Failed to load orgs:', err))
      .finally(() => setOrgsLoading(false))
  }, [user?.role, tab, orgsOffset])

  if (user?.role !== 'admin') {
    return (
      <div className="flex h-full items-center justify-center">
        <p className="text-gray-400">{t('admin.accessDenied')}</p>
      </div>
    )
  }

  const handleRoleChange = async (userId: string, newRole: string) => {
    setActionError(null)
    try {
      await api.updateUserRole(userId, newRole)
      setUsers((prev) =>
        prev.map((u) => (u.id === userId ? { ...u, role: newRole } : u)),
      )
    } catch (err) {
      setActionError(t('admin.errUpdateRole', { msg: (err as Error).message }))
    }
  }

  const handleReportStatus = async (id: string, status: 'open' | 'resolved') => {
    setActionError(null)
    try {
      await api.setAdminArReportStatus(id, status)
      setReports((prev) => prev.filter((r) => r.id !== id))
    } catch (err) {
      setActionError(t('admin.errUpdateReport', { msg: (err as Error).message }))
    }
  }

  const refreshStats = () => {
    api.getAdminStats().then(data => setStats(data)).catch(() => {})
  }

  const handleDeleteUser = async (userId: string, displayName: string) => {
    setActionError(null)
    try {
      await api.deleteUser(userId)
      setUsers((prev) => prev.filter((u) => u.id !== userId))
      setUsersTotal((prev) => prev - 1)
      refreshStats()
    } catch (err) {
      setActionError(t('admin.errDeleteUser', { name: displayName, msg: (err as Error).message }))
    }
  }

  const handleDeleteOrg = async (orgId: string, name: string) => {
    setActionError(null)
    try {
      await api.deleteOrg(orgId)
      setOrgs((prev) => prev.filter((o) => o.id !== orgId))
      setOrgsTotal((prev) => prev - 1)
      refreshStats()
    } catch (err) {
      setActionError(t('admin.errDeleteOrg', { name, msg: (err as Error).message }))
    }
  }

  const handleUsersSearch = (e: React.FormEvent) => {
    e.preventDefault()
    setUsersOffset(0)
    setUsersSearch(usersSearchInput)
  }

  const totalUsersPages = Math.ceil(usersTotal / PAGE_SIZE)
  const currentUsersPage = Math.floor(usersOffset / PAGE_SIZE) + 1
  const totalOrgsPages = Math.ceil(orgsTotal / PAGE_SIZE)
  const currentOrgsPage = Math.floor(orgsOffset / PAGE_SIZE) + 1

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader
        crumbs={[t('admin.crumbSystem'), t('admin.crumbAdmin')]}
        title={t('admin.title')}
        subtitle={t('admin.subtitle')}
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href="/admin/costs" className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200 hover:border-emerald-400">{t('admin.linkCosts')}</Link>
            <Link href="/admin/payouts" className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200 hover:border-emerald-400">{t('admin.linkPayouts')}</Link>
            <Link href="/admin/ads" className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-sm hover:border-gray-700">{t('admin.linkAds')}</Link>
            <Link href="/admin/advertisers" className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-sm hover:border-gray-700">{t('admin.linkAdvertisers')}</Link>
            <Link href="/admin/beats" className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-sm hover:border-gray-700">{t('admin.linkBeats')}</Link>
            <Link href="/admin/catalog" className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-sm hover:border-gray-700">{t('admin.linkCatalog')}</Link>
            <Link href="/admin/errors" className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-sm hover:border-gray-700">{t('admin.linkErrors')}</Link>
            <Link href="/admin/status" className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-sm hover:border-gray-700">{t('admin.linkStatus')}</Link>
            <Link href="/admin/summit" className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-sm hover:border-gray-700">{t('admin.linkSummit')}</Link>
            <Link href="/admin/app-launch" className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-sm hover:border-gray-700">{t('admin.linkAppLaunch')}</Link>
            <Link href="/admin/welcome-back" className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-200 hover:border-amber-400">{t('admin.linkWelcomeBack')}</Link>
            <Link href="/admin/welcome-drop" className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-200 hover:border-emerald-400">{t('admin.linkWelcomeDrop')}</Link>
            <Link href="/admin/studio" className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-sm hover:border-gray-700">{t('admin.linkStudioFlags')}</Link>
            <Link href="/admin/studio/gift-codes" className="rounded-md border border-gray-800 bg-gray-900 px-3 py-2 text-sm hover:border-gray-700">{t('admin.linkGiftCodes')}</Link>
          </div>
        }
      />

      {actionError && <p className="text-sm text-red-400" role="alert">{actionError}</p>}

      {/* Stats Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        {statsLoading ? (
          <div className="col-span-full"><Skeleton rows={1} /></div>
        ) : stats ? (
          <>
            <StatCard label={t('admin.statUsers')} value={String(stats.totalUsers)} hint={stats.trialGuests ? t('admin.statTrialGuests', { count: stats.trialGuests }) : undefined} />
            <StatCard label={t('admin.statOrgs')} value={String(stats.totalOrgs)} />
            <StatCard label={t('admin.statScenes')} value={String(stats.totalScenes)} />
            <StatCard label={t('admin.statStorage')} value={formatBytes(stats.totalStorageBytes)} />
          </>
        ) : null}
      </div>

      {/* Operator Continuity Check-in ("dead man's switch") */}
      <ContinuitySwitch />

      {/* Space reports */}
      <div className="rounded-lg border border-gray-800 bg-gray-900 p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-semibold">{t('admin.spaceReportsTitle')}</h2>
          <label className="flex items-center gap-2 text-sm text-gray-400">
            <input type="checkbox" checked={reportsResolved} onChange={(e) => setReportsResolved(e.target.checked)} />
            {t('admin.showResolved')}
          </label>
        </div>
        {reportsLoading ? (
          <Skeleton rows={1} className="h-12" />
        ) : reports.length === 0 ? (
          <p className="text-sm text-gray-400">{reportsResolved ? t('admin.noResolvedReports') : t('admin.noOpenReports')}</p>
        ) : (
          <TableScroll label={t('admin.spaceReportsTitle')}>
            <table className="w-full text-sm text-left">
              <thead className={`${tableHead} border-b border-gray-800`}>
                <tr>
                  <th className="px-3 py-2">{t('admin.time')}</th>
                  <th className="px-3 py-2">{t('admin.colSpace')}</th>
                  <th className="px-3 py-2">{t('admin.scene')}</th>
                  <th className="px-3 py-2">{t('admin.reason')}</th>
                  <th className="px-3 py-2">{t('admin.platform')}</th>
                  <th className="px-3 py-2" />
                </tr>
              </thead>
              <tbody>
                {reports.map((r) => (
                  <tr key={r.id} className="border-b border-gray-800 hover:bg-gray-800/50">
                    <td className="px-3 py-2 whitespace-nowrap text-gray-400">{new Date(r.createdAt).toLocaleString()}</td>
                    <td className="px-3 py-2 text-white">{r.spaceName}</td>
                    <td className="px-3 py-2 text-gray-300">
                      <Link href={`/scenes?id=${r.sceneId}`} className="hover:underline">{r.sceneName}</Link>
                    </td>
                    <td className="px-3 py-2 text-gray-300">{reportReasonLabel(r.reason)}</td>
                    <td className="px-3 py-2 text-gray-400">{r.platform}</td>
                    <td className="px-3 py-2 text-right">
                      <button
                        onClick={() => handleReportStatus(r.id, reportsResolved ? 'open' : 'resolved')}
                        className="rounded-md border border-gray-700 px-3 py-1 text-xs hover:border-gray-500"
                      >
                        {reportsResolved ? t('admin.reopen') : t('admin.resolved')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </div>

      <AssetReports />
      <ListingReports />
      <Moderation />
      <DmcaQueue />
      <CommunityStreamsReview />
      <PlatformsReview />
      <OnboardingFunnel />

      {/* Tabs */}
      <div role="tablist" aria-label={t('admin.sectionsAria')} onKeyDown={rovingKeys} className="flex gap-2 border-b border-gray-700 pb-0">
        <button
          type="button"
          role="tab"
          id="admin-tab-users"
          aria-selected={tab === 'users'}
          aria-controls="admin-panel-users"
          tabIndex={rovingTabIndex(tab === 'users', 0, true)}
          onClick={() => setTab('users')}
          className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px ${
            tab === 'users'
              ? 'border-white text-white'
              : 'border-transparent text-gray-400 hover:text-white'
          }`}
        >
          {t('admin.tabUsers')}
        </button>
        <button
          type="button"
          role="tab"
          id="admin-tab-orgs"
          aria-selected={tab === 'orgs'}
          aria-controls="admin-panel-orgs"
          tabIndex={rovingTabIndex(tab === 'orgs', 1, true)}
          onClick={() => setTab('orgs')}
          className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px ${
            tab === 'orgs'
              ? 'border-white text-white'
              : 'border-transparent text-gray-400 hover:text-white'
          }`}
        >
          {t('admin.tabOrgs')}
        </button>
      </div>

      {/* Users Tab */}
      {tab === 'users' && (
        <div role="tabpanel" id="admin-panel-users" aria-labelledby="admin-tab-users" className="space-y-4">
          <form onSubmit={handleUsersSearch} className="flex gap-2">
            <input aria-label={t('admin.searchUsersAria')}
              type="text"
              placeholder={t('admin.searchUsersPlaceholder')}
              value={usersSearchInput}
              onChange={(e) => setUsersSearchInput(e.target.value)}
              className="flex-1 rounded-md bg-gray-800 border border-gray-700 px-3 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-gray-500"
            />
            <button
              type="submit"
              className="rounded-md bg-gray-700 px-4 py-2 text-sm text-white hover:bg-gray-600"
            >
              {t('admin.search')}
            </button>
          </form>

          {usersLoading ? (
            <Skeleton rows={2} className="h-12" />
          ) : (
            <>
              <TableScroll label={t('admin.tabUsers')}>
                <table className="w-full text-sm text-left">
                  <thead className={`${tableHead} border-b border-gray-800`}>
                    <tr>
                      <th className="px-3 py-2">{t('admin.name')}</th>
                      <th className="px-3 py-2">{t('admin.email')}</th>
                      <th className="px-3 py-2">{t('admin.role')}</th>
                      <th className="px-3 py-2">{t('admin.created')}</th>
                      <th className="px-3 py-2">{t('admin.colTermsPrivacy')}</th>
                      <th className="px-3 py-2">{t('admin.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {users.map((u) => (
                      <tr key={u.id} className="border-b border-gray-800 hover:bg-gray-800/50">
                        <td className="px-3 py-2 text-white">{u.displayName}</td>
                        <td className="px-3 py-2 text-gray-300">{u.email || '-'}</td>
                        <td className="px-3 py-2">
                          <select aria-label={t('admin.roleForAria', { name: u.displayName })}
                            value={u.role}
                            onChange={(e) => handleRoleChange(u.id, e.target.value)}
                            className="bg-gray-700 border border-gray-600 text-white text-xs rounded px-2 py-1 focus:outline-none"
                          >
                            <option value="admin">admin</option>
                            <option value="creator">creator</option>
                            <option value="viewer">viewer</option>
                          </select>
                        </td>
                        <td className="px-3 py-2 text-gray-400">
                          {new Date(u.createdAt).toLocaleDateString()}
                        </td>
                        <td className="px-3 py-2 text-xs text-gray-400">
                          <div>{adminTermsLabel(u.terms)}</div>
                          <div>{adminPrivacyLabel(u.privacy)}</div>
                        </td>
                        <td className="px-3 py-2">
                          <ConfirmAction
                            prompt={t('admin.deleteUserPrompt', { name: u.displayName })}
                            confirmLabel={t('admin.delete')}
                            onConfirm={() => handleDeleteUser(u.id, u.displayName)}
                            className="text-red-400 hover:text-red-300 text-xs"
                            disabled={u.id === user?.id}
                            title={u.id === user?.id ? t('admin.cannotDeleteSelf') : t('admin.deleteUserTitle')}
                          >
                            {t('admin.delete')}
                          </ConfirmAction>
                          <UserModeration u={u} self={u.id === user?.id} onChange={(patch) => setUsers((prev) => prev.map((x) => (x.id === u.id ? { ...x, ...patch } : x)))} />
                        </td>
                      </tr>
                    ))}
                    {users.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-3 py-8 text-center text-gray-500">
                          {t('admin.noUsers')}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </TableScroll>

              {/* Pagination */}
              {usersTotal > PAGE_SIZE && (
                <div className="flex items-center justify-between text-sm text-gray-400">
                  <span>
                    {t('admin.showingRange', { from: usersOffset + 1, to: Math.min(usersOffset + PAGE_SIZE, usersTotal), total: usersTotal })}
                  </span>
                  <div className="flex gap-2">
                    <button
                      onClick={() => setUsersOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
                      disabled={usersOffset === 0}
                      className="px-3 py-1 rounded bg-gray-800 hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {t('admin.prev')}
                    </button>
                    <span className="px-2 py-1">
                      {t('admin.pageOf', { page: currentUsersPage, total: totalUsersPages })}
                    </span>
                    <button
                      onClick={() => setUsersOffset((prev) => prev + PAGE_SIZE)}
                      disabled={usersOffset + PAGE_SIZE >= usersTotal}
                      className="px-3 py-1 rounded bg-gray-800 hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {t('admin.next')}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Organizations Tab */}
      {tab === 'orgs' && (
        <div role="tabpanel" id="admin-panel-orgs" aria-labelledby="admin-tab-orgs" className="space-y-4">
          {orgsLoading ? (
            <Skeleton rows={2} className="h-12" />
          ) : (
            <>
              <TableScroll label={t('admin.tabOrgs')}>
                <table className="w-full text-sm text-left">
                  <thead className={`${tableHead} border-b border-gray-800`}>
                    <tr>
                      <th className="px-3 py-2">{t('admin.name')}</th>
                      <th className="px-3 py-2">{t('admin.colSlug')}</th>
                      <th className="px-3 py-2">{t('admin.colMembers')}</th>
                      <th className="px-3 py-2">{t('admin.colScenes')}</th>
                      <th className="px-3 py-2">{t('admin.created')}</th>
                      <th className="px-3 py-2">{t('admin.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {orgs.map((o) => (
                      <tr key={o.id} className="border-b border-gray-800 hover:bg-gray-800/50">
                        <td className="px-3 py-2 text-white">{o.name}</td>
                        <td className="px-3 py-2 text-gray-300">{o.slug}</td>
                        <td className="px-3 py-2 text-gray-300">{o.memberCount}</td>
                        <td className="px-3 py-2 text-gray-300">{o.sceneCount}</td>
                        <td className="px-3 py-2 text-gray-400">
                          {new Date(o.createdAt).toLocaleDateString()}
                        </td>
                        <td className="px-3 py-2">
                          <ConfirmAction
                            prompt={t('admin.deleteOrgPrompt', { name: o.name })}
                            confirmLabel={t('admin.delete')}
                            onConfirm={() => handleDeleteOrg(o.id, o.name)}
                            className="text-red-400 hover:text-red-300 text-xs"
                          >
                            {t('admin.delete')}
                          </ConfirmAction>
                        </td>
                      </tr>
                    ))}
                    {orgs.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-3 py-8 text-center text-gray-500">
                          {t('admin.noOrgs')}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </TableScroll>

              {/* Pagination */}
              {orgsTotal > PAGE_SIZE && (
                <div className="flex items-center justify-between text-sm text-gray-400">
                  <span>
                    {t('admin.showingRange', { from: orgsOffset + 1, to: Math.min(orgsOffset + PAGE_SIZE, orgsTotal), total: orgsTotal })}
                  </span>
                  <div className="flex gap-2">
                    <button
                      onClick={() => setOrgsOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
                      disabled={orgsOffset === 0}
                      className="px-3 py-1 rounded bg-gray-800 hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {t('admin.prev')}
                    </button>
                    <span className="px-2 py-1">
                      {t('admin.pageOf', { page: currentOrgsPage, total: totalOrgsPages })}
                    </span>
                    <button
                      onClick={() => setOrgsOffset((prev) => prev + PAGE_SIZE)}
                      disabled={orgsOffset + PAGE_SIZE >= orgsTotal}
                      className="px-3 py-1 rounded bg-gray-800 hover:bg-gray-700 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      {t('admin.next')}
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
