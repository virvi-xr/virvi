'use client'
// A booking's crew (LIV-341): the host, or a co-host, adds people by wallet and chooses what each can do.
import { useCallback, useEffect, useState } from 'react'
import type { VenueRole, VenueScope } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import {
  CREW_ROLES,
  CREW_SCOPES,
  ROLE_KEYS,
  UNUSED_SCOPES,
  canEditGrant,
  canGrantRole,
  canGrantScope,
  isWalletAddress,
  shortWallet,
  sortedCrew,
  toggledScopes,
  type BookingGrant,
  type CrewCaller,
} from '@/lib/venue-crew'
import { venueErrorText } from '@/lib/venue-errors'
import { Badge, ConfirmAction, Skeleton } from '@/components/ui'

const INPUT = 'rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400'

const SCOPE_KEYS: Record<VenueScope, MessageKey> = {
  screens: 'crew.scopeScreens',
  playlist: 'crew.scopePlaylist',
  'lights.cue': 'crew.scopeLightsCue',
  'lights.faders': 'crew.scopeLightsFaders',
  schedule: 'crew.scopeSchedule',
  presets: 'crew.scopePresets',
  audio: 'crew.scopeAudio',
  moderation: 'crew.scopeModeration',
  crew: 'crew.scopeCrew',
}

export function BookingCrewPanel({ bookingId, caller }: { bookingId: string; caller: CrewCaller }) {
  const { t } = useI18n()
  const api = useApi()
  const [grants, setGrants] = useState<BookingGrant[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [wallet, setWallet] = useState('')
  const grantableRoles = CREW_ROLES.filter((r) => canGrantRole(caller, r))
  const [role, setRole] = useState<VenueRole>(grantableRoles[0] ?? 'door')

  const load = useCallback(async () => {
    try {
      setGrants(sortedCrew((await api.getBookingCrew(bookingId)).grants))
    } catch (err: any) {
      setGrants([])
      setError(venueErrorText(err, t, 'crew.loadError'))
    }
  }, [api, bookingId, t])

  useEffect(() => {
    void load()
  }, [load])

  /** Run one change, then show the crew as the server now has it. */
  const change = async (work: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      await work()
      await load()
    } catch (err: any) {
      setError(venueErrorText(err, t, 'crew.saveError'))
    } finally {
      setBusy(false)
    }
  }

  const add = (e: React.FormEvent) => {
    e.preventDefault()
    const address = wallet.trim()
    if (!isWalletAddress(address)) return setError(t('crew.walletInvalid'))
    void change(async () => {
      await api.addBookingCrew(bookingId, { walletAddress: address, role })
      setWallet('')
    })
  }

  return (
    <div className="w-full space-y-4 rounded-md border border-gray-800 bg-gray-950/60 p-4">
      <div>
        <h3 className="text-sm font-semibold text-white">{t('crew.title')}</h3>
        <p className="mt-0.5 text-xs text-gray-400">{t('crew.lead')}</p>
      </div>

      {error && <p role="alert" className="text-sm text-amber-300">{error}</p>}

      {grants === null ? (
        <Skeleton rows={1} className="h-12" />
      ) : (
        <ul className="divide-y divide-gray-800 rounded-md border border-gray-800">
          {grants.map((g) => {
            const editable = canEditGrant(caller, g)
            const isYou = g.id === caller.grantId
            return (
              <li key={g.id} className="space-y-2 px-3 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-gray-200" title={g.walletAddress ?? undefined}>
                      {g.walletAddress ? shortWallet(g.walletAddress) : t('crew.noWallet')}
                    </span>
                    {isYou && <Badge tone="info">{t('crew.you')}</Badge>}
                    {!editable && <Badge tone="neutral">{t(ROLE_KEYS[g.role])}</Badge>}
                  </div>
                  {editable && (
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="flex items-center gap-1.5 text-xs text-gray-400">
                        <span>{t('crew.role')}</span>
                        <select
                          value={g.role}
                          disabled={busy}
                          onChange={(e) => change(() => api.updateBookingCrew(g.id, { role: e.target.value }))}
                          className={`${INPUT} py-1 text-xs`}
                        >
                          {CREW_ROLES.map((r) => (
                            <option key={r} value={r} disabled={r !== g.role && !canGrantRole(caller, r)}>
                              {t(ROLE_KEYS[r])}
                            </option>
                          ))}
                        </select>
                      </label>
                      <ConfirmAction
                        prompt={t('crew.removePrompt')}
                        confirmLabel={t('crew.remove')}
                        disabled={busy}
                        onConfirm={() => change(() => api.removeBookingCrew(g.id))}
                        className="rounded-md bg-red-900/30 px-2.5 py-1 text-xs text-red-300 hover:bg-red-900/50 disabled:opacity-50"
                      >
                        {t('crew.remove')}
                      </ConfirmAction>
                    </div>
                  )}
                </div>
                <fieldset className="flex flex-wrap gap-x-4 gap-y-1.5" disabled={busy || !editable}>
                  <legend className="sr-only">{t('crew.permissions')}</legend>
                  {CREW_SCOPES.map((scope) => {
                    const held = g.scopes.includes(scope)
                    // A permission can always be taken away; it can only be given by someone allowed to give it.
                    const allowed = editable && (held || canGrantScope(caller, scope))
                    return (
                      <label key={scope} className={`flex items-center gap-1.5 text-xs ${allowed ? 'text-gray-300' : 'text-gray-500'}`}>
                        <input
                          type="checkbox"
                          checked={held}
                          disabled={!allowed}
                          onChange={() => change(() => api.updateBookingCrew(g.id, { scopes: toggledScopes(g.scopes, scope) }))}
                          className="rounded border-gray-600"
                        />
                        <span>
                          {t(SCOPE_KEYS[scope])}
                          {UNUSED_SCOPES.includes(scope) && <span className="text-gray-500"> ({t('crew.notUsedYet')})</span>}
                        </span>
                      </label>
                    )
                  })}
                </fieldset>
              </li>
            )
          })}
        </ul>
      )}

      {grantableRoles.length > 0 && (
        <form onSubmit={add} className="flex flex-wrap items-end gap-2">
          <label className="block min-w-0 flex-1">
            <span className="mb-1 block text-xs text-gray-400">{t('crew.walletLabel')}</span>
            <input
              type="text"
              value={wallet}
              onChange={(e) => setWallet(e.target.value)}
              placeholder="0x…"
              spellCheck={false}
              autoComplete="off"
              className={`${INPUT} w-full font-mono`}
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-gray-400">{t('crew.role')}</span>
            <select value={role} onChange={(e) => setRole(e.target.value as VenueRole)} className={INPUT}>
              {grantableRoles.map((r) => (
                <option key={r} value={r}>{t(ROLE_KEYS[r])}</option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            disabled={busy || !wallet.trim()}
            className="rounded-md bg-accent px-3.5 py-2 text-sm font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-50"
          >
            {t('crew.add')}
          </button>
        </form>
      )}
      <p className="text-xs text-gray-500">{t('crew.walletHint')}</p>
    </div>
  )
}
