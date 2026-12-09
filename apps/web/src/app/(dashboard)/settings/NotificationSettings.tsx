'use client'
import { useCallback, useEffect, useState } from 'react'
import { useAuth } from '@/lib/auth'
import { useApi, type NotificationEmailMode, type NotificationGroupSetting } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { Skeleton } from '@/components/ui'

/**
 * Account settings card (LIV-30): per-channel notification preferences across In-app (bell),
 * In-world (HUD toast), and Email (Off / Daily digest / Instant). Invitations, moderation notices,
 * backup failures, and Virvi Proof security alerts always arrive.
 */
export function NotificationSettings() {
  const { t } = useI18n()
  const { token } = useAuth()
  const api = useApi()
  const [groups, setGroups] = useState<NotificationGroupSetting[] | null>(null)
  const [emailDigestEnabled, setEmailDigestEnabled] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await api.getNotificationSettings()
      setGroups(res.groups)
      setEmailDigestEnabled(res.emailDigestEnabled)
    } catch (err: any) {
      setError(err?.message ?? t('settings.notifLoadErr'))
      setGroups([])
    }
    // useApi() returns new functions every render; reload only when the session changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  useEffect(() => { load() }, [load])

  const patchChannel = async (
    key: string,
    patch: { group?: string; inApp?: boolean; inWorld?: boolean; email?: NotificationEmailMode; emailDigestEnabled?: boolean },
  ) => {
    setError(null)
    setBusy(key)
    try {
      const res = await api.setNotificationChannels(patch)
      setGroups(res.groups)
      setEmailDigestEnabled(res.emailDigestEnabled)
    } catch (err: any) {
      setError(err?.message ?? t('settings.notifSaveErr'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-6">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-medium text-gray-300">{t('settings.notifTitle')}</h3>
          <p className="mt-1 text-xs text-gray-500">{t('settings.notifDesc')}</p>
        </div>
        <label className="flex items-center gap-2 rounded-md border border-gray-800 bg-gray-950 px-3 py-1.5 text-xs text-gray-300">
          <input
            type="checkbox"
            role="switch"
            checked={emailDigestEnabled}
            disabled={busy === 'digest'}
            onChange={(e) => patchChannel('digest', { emailDigestEnabled: e.target.checked })}
            className="h-4 w-4 accent-blue-500"
          />
          <span>{t('settings.notifDailyDigest')}</span>
        </label>
      </div>
      {error && <div role="alert" className="mb-3 rounded-md bg-red-900/50 border border-red-700 px-4 py-2 text-sm text-red-300">{error}</div>}
      {groups === null ? (
        <Skeleton rows={3} className="h-12" />
      ) : (
        <ul className="space-y-2">
          {groups.map((g) => (
            <li key={g.id} className="flex flex-col gap-3 rounded-md bg-gray-800/80 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <span className="block font-medium text-gray-200">{g.label}</span>
                <span className="block text-xs text-gray-400">{g.description}</span>
              </div>
              <div className="flex flex-wrap items-center gap-3 shrink-0 text-xs text-gray-300">
                <label className="flex items-center gap-1.5 cursor-pointer">
                  <input
                    id={`notify-${g.id}-inapp`}
                    type="checkbox"
                    role="switch"
                    checked={g.inApp}
                    disabled={busy === g.id}
                    onChange={(e) => patchChannel(g.id, { group: g.id, inApp: e.target.checked })}
                    className="h-4 w-4 accent-blue-500"
                  />
                  <span>{t('settings.notifBell')}</span>
                </label>
                {g.supportsInWorld && (
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      id={`notify-${g.id}-inworld`}
                      type="checkbox"
                      role="switch"
                      checked={g.inWorld}
                      disabled={busy === g.id}
                      onChange={(e) => patchChannel(g.id, { group: g.id, inWorld: e.target.checked })}
                      className="h-4 w-4 accent-blue-500"
                    />
                    <span>{t('settings.notifInWorld')}</span>
                  </label>
                )}
                <select
                  aria-label={t('settings.notifEmailAria', { label: g.label })}
                  value={g.email}
                  disabled={busy === g.id}
                  onChange={(e) => patchChannel(g.id, { group: g.id, email: e.target.value as NotificationEmailMode })}
                  className="rounded border border-gray-700 bg-gray-900 px-2 py-1 text-xs text-gray-200 outline-none focus:border-blue-400 disabled:opacity-50"
                >
                  <option value="daily">{t('settings.notifEmailDaily')}</option>
                  <option value="instant">{t('settings.notifEmailInstant')}</option>
                  <option value="off">{t('settings.notifEmailOff')}</option>
                </select>
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-xs text-gray-500">{t('settings.notifRateLimit')}</p>
    </div>
  )
}
