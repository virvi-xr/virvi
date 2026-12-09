'use client'
import { useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { ConfirmAction } from '@/components/ui'
import { VerifyCollaboratorModal } from '@/components/proof/VerifyCollaboratorModal'
import { areaFields, areaFromFields, areaLine, blankArea, type AreaFields, type EditArea } from '@/lib/edit-areas'
import { formatHostVerificationLine, type HostVerificationSummary } from '@/lib/proof-host-check'

type Role = 'cohost' | 'editor' | 'viewer'
const ROLE_KEYS: Record<Role, MessageKey> = {
  cohost: 'sceneEd.rolesRole.cohost',
  editor: 'sceneEd.rolesRole.editor',
  viewer: 'sceneEd.rolesRole.viewer',
}
const ROLES_LIST: Role[] = ['cohost', 'editor', 'viewer']
const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

const ERROR_KEYS: Record<string, MessageKey> = {
  Forbidden: 'sceneEd.rolesErrForbidden',
  is_host: 'sceneEd.rolesErrIsHost',
  not_a_signed_in_cohost: 'sceneEd.rolesErrNotSignedIn',
  host_has_no_wallet: 'sceneEd.rolesErrNoWallet',
}

const AXES: Array<[keyof AreaFields, string]> = [['minX', 'Min x'], ['maxX', 'Max x'], ['minZ', 'Min z'], ['maxZ', 'Max z']]

/** The four bounds of an editor's area, in metres in the scene's coordinates (LIV-32). */
function AreaInputs({ value, onChange, label }: { value: AreaFields; onChange: (v: AreaFields) => void; label: string }) {
  return (
    <fieldset className="flex flex-wrap items-center gap-2">
      <legend className="sr-only">{label}</legend>
      {AXES.map(([k, name]) => (
        <label key={k} className="flex items-center gap-1 text-xs text-gray-400">
          {name}
          <input type="number" step="any" inputMode="decimal" value={value[k]} onChange={(e) => onChange({ ...value, [k]: e.target.value })}
            className="w-20 rounded bg-gray-950 px-2 py-1 text-xs text-white border border-gray-700" />
        </label>
      ))}
    </fieldset>
  )
}

/** Host and co-hosts manage who can run this scene. Roles go to wallet addresses. */
export function SceneRoles({ sceneId }: { sceneId: string }) {
  const { t } = useI18n()
  const { token, user } = useAuth()
  const api = useApi()
  const [data, setData] = useState<Awaited<ReturnType<typeof api.getSceneRoles>> | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [wallet, setWallet] = useState('')
  const [role, setRole] = useState<Role>('editor')
  const [busy, setBusy] = useState(false)
  /** Add form: limit the new editor to an area */
  const [limited, setLimited] = useState(false)
  const [newArea, setNewArea] = useState<AreaFields>(blankArea())
  /** The editor whose area is being set, and the fields */
  const [areaFor, setAreaFor] = useState<string | null>(null)
  const [areaEdit, setAreaEdit] = useState<AreaFields>(blankArea())
  const [verifyOpen, setVerifyOpen] = useState(false)
  const [lastVerified, setLastVerified] = useState<HostVerificationSummary | null>(null)

  const friendly = (err: any): string =>
    (err?.message && ERROR_KEYS[err.message] ? t(ERROR_KEYS[err.message]) : err?.message) ?? t('sceneEd.somethingWrong')

  const load = async () => {
    try {
      setData(await api.getSceneRoles(sceneId))
      setError(null)
    } catch (err: any) {
      setError(friendly(err))
    }
  }
  // useApi() returns new functions every render; reload when the scene or session changes
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [sceneId, token])

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    try { await fn(); await load() } catch (err: any) { setError(friendly(err)) } finally { setBusy(false) }
  }
  const isHost = !!data && data.host.userId === user?.id

  const saveArea = (w: string, fields: AreaFields) => {
    const a = areaFromFields(fields)
    if (!a.ok) return setError(a.error)
    run(async () => { await api.addSceneRole(sceneId, w, 'editor', a.value); setAreaFor(null) })
  }
  const openArea = (w: string, area: EditArea | null) => {
    setAreaFor(areaFor === w ? null : w)
    setAreaEdit(area ? areaFields(area) : blankArea())
  }

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-6">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium text-gray-300">{t('sceneEd.rolesTitle')}</h2>
        <button
          type="button"
          onClick={() => setVerifyOpen(true)}
          className="rounded-md border border-blue-700 bg-blue-950/60 px-2.5 py-1 text-xs font-medium text-blue-200 hover:bg-blue-900/70 hover:text-white"
        >
          {t('sceneEd.rolesVerifyBtn')}
        </button>
      </div>
      <p className="text-xs text-gray-400 mb-4">{t('sceneEd.rolesDesc')} <a href="/docs/dashboard/roles-and-permissions/" className="text-blue-400 underline underline-offset-2 hover:text-blue-300">{t('sceneEd.rolesDocLink')}</a></p>
      {lastVerified && (
        <div role="status" className="mb-3 rounded-md border border-emerald-700 bg-emerald-950/50 px-4 py-2 text-xs text-emerald-200">
          {formatHostVerificationLine(lastVerified)}
        </div>
      )}
      <VerifyCollaboratorModal
        open={verifyOpen}
        onClose={() => setVerifyOpen(false)}
        contextLabel={t('sceneEd.rolesVerifyContext', { id: sceneId.slice(0, 8) })}
        platform="virvi-spaces"
        defaultDescription={t('sceneEd.rolesVerifyDesc')}
        onVerified={(summary) => setLastVerified(summary)}
      />
      {error && <div className="mb-3 rounded-md bg-red-900/50 border border-red-700 px-4 py-2 text-sm text-red-300">{error}</div>}
      {data && (
        <>
          <ul className="mb-4 space-y-2">
            <li className="flex items-center justify-between rounded-md bg-gray-800 px-4 py-2 text-sm">
              <span className="text-gray-200">{data.host.displayName || (data.host.wallets[0] ? short(data.host.wallets[0]) : t('sceneEd.rolesHost'))}</span>
              <span className="text-xs text-orange-400">{t('sceneEd.rolesHost')}</span>
            </li>
            {data.roles.map((r) => {
              const who = r.displayName || short(r.wallet)
              return (
                <li key={r.wallet} className="rounded-md bg-gray-800 px-4 py-2 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0">
                    <span className="block font-mono text-gray-200" title={r.wallet}>{who}</span>
                    {r.role === 'editor' && r.area && <span className="block text-xs text-gray-400">{areaLine(r.area)}</span>}
                  </span>
                  <span className="flex items-center gap-2">
                    <select aria-label={t('sceneEd.rolesRoleForAria', { who })} value={r.role} disabled={busy} onChange={(e) => run(() => api.addSceneRole(sceneId, r.wallet, e.target.value as Role))}
                      className="rounded bg-gray-700 px-2 py-1 text-xs text-white">
                      {ROLES_LIST.map((k) => <option key={k} value={k}>{t(ROLE_KEYS[k])}</option>)}
                    </select>
                    {isHost && r.role === 'cohost' && r.userId && (
                      <ConfirmAction disabled={busy} danger={false} confirmLabel={t('sceneEd.rolesMakeHost')}
                        prompt={t('sceneEd.rolesMakeHostPrompt', { who })}
                        onConfirm={() => run(() => api.transferHost(sceneId, r.wallet))}
                        className="text-xs text-orange-400 hover:underline">{t('sceneEd.rolesMakeHost')}</ConfirmAction>
                    )}
                    {r.role === 'editor' && (
                      <button type="button" disabled={busy} onClick={() => openArea(r.wallet, r.area)} aria-expanded={areaFor === r.wallet}
                        className="text-xs text-blue-400 underline underline-offset-2 hover:text-blue-300">{r.area ? t('sceneEd.rolesChangeArea') : t('sceneEd.rolesLimitArea')}</button>
                    )}
                    <button disabled={busy} onClick={() => run(() => api.removeSceneRole(sceneId, r.wallet))} className="text-xs text-red-400 hover:underline">{t('sceneEd.rolesRemove')}</button>
                  </span>
                </div>
                {areaFor === r.wallet && (
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <AreaInputs label={t('sceneEd.rolesAreaForAria', { who })} value={areaEdit} onChange={setAreaEdit} />
                    <button type="button" disabled={busy} onClick={() => saveArea(r.wallet, areaEdit)} className="rounded-md bg-blue-600 px-3 py-1 text-xs font-medium hover:bg-blue-700 disabled:opacity-50">{t('sceneEd.rolesSaveArea')}</button>
                    {r.area && (
                      <button type="button" disabled={busy} onClick={() => run(async () => { await api.addSceneRole(sceneId, r.wallet, 'editor', null); setAreaFor(null) })}
                        className="text-xs text-gray-300 hover:underline">{t('sceneEd.rolesEditEverywhere')}</button>
                    )}
                  </div>
                )}
                </li>
              )
            })}
          </ul>
          <form className="flex flex-wrap gap-2" onSubmit={(e) => {
            e.preventDefault()
            const a = role === 'editor' && limited ? areaFromFields(newArea) : null
            if (a && !a.ok) return setError(a.error)
            run(async () => { await api.addSceneRole(sceneId, wallet.trim(), role, a ? a.value : undefined); setWallet(''); setLimited(false); setNewArea(blankArea()) })
          }}>
            <input aria-label={t('sceneEd.rolesWalletPlaceholder')} value={wallet} onChange={(e) => setWallet(e.target.value)} placeholder={t('sceneEd.rolesWalletPlaceholder')} pattern="^0x[0-9a-fA-F]{40}$" required
              className="flex-1 rounded-md bg-gray-950 px-4 py-2 text-sm text-white outline-none focus:border-blue-400 border border-gray-800" />
            <select aria-label={t('sceneEd.rolesRoleAria')} value={role} onChange={(e) => setRole(e.target.value as Role)} className="rounded-md bg-gray-800 px-3 py-2 text-sm text-white">
              {ROLES_LIST.map((k) => <option key={k} value={k}>{t(ROLE_KEYS[k])}</option>)}
            </select>
            <button type="submit" disabled={busy} className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium hover:bg-blue-700 disabled:opacity-50">{t('sceneEd.rolesAdd')}</button>
            {role === 'editor' && (
              <div className="basis-full space-y-2">
                <label className="flex items-center gap-2 text-xs text-gray-300">
                  <input type="checkbox" checked={limited} onChange={(e) => setLimited(e.target.checked)} />
                  {t('sceneEd.rolesOnlyInsideArea')}
                </label>
                {limited && <AreaInputs label={t('sceneEd.rolesNewEditorAreaAria')} value={newArea} onChange={setNewArea} />}
              </div>
            )}
          </form>
        </>
      )}
    </div>
  )
}
