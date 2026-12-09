'use client'
import { useEffect, useState } from 'react'
import { MIN_PRESENT_MAX_MINUTES, RAFFLE_HOST_TERMS, RAFFLE_WINNERS_MAX } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { CopyWallet } from '@/components/CopyWallet'
import { ConfirmDialog } from '@/components/ui'
import {
  AUTO_SNAPSHOT_CHOICES, blankRaffle, drawBody, editBody, entryLabel, fillRules, minutesPresent,
  raffleActions, raffleBody, raffleErrorMessage, raffleFormError, raffleToInput, rulesHost, scheduleLine, spinCountDefault, winnerLabel,
} from '@/lib/raffles'
import type { HostRaffle, RaffleDetail, RaffleInput, RaffleMode, RaffleStatus, RaffleWinner } from '@/lib/raffles'

type RaffleActionKey = 'open' | 'snapshot' | 'draw' | 'close' | 'cancel'

const ACTION_KEYS: Record<RaffleActionKey, MessageKey> = {
  open: 'sceneEd.raffleAct.open',
  snapshot: 'sceneEd.raffleAct.snapshot',
  draw: 'sceneEd.raffleAct.draw',
  close: 'sceneEd.raffleAct.close',
  cancel: 'sceneEd.raffleAct.cancel',
}

const STATUS_KEYS: Record<RaffleStatus, MessageKey> = {
  draft: 'sceneEd.raffleStatus.draft',
  open: 'sceneEd.raffleStatus.open',
  drawn: 'sceneEd.raffleStatus.drawn',
  closed: 'sceneEd.raffleStatus.closed',
  cancelled: 'sceneEd.raffleStatus.cancelled',
}

const MODE_KEYS: Record<RaffleMode, MessageKey> = {
  one_per_person: 'sceneEd.raffleMode.one_per_person',
  weighted: 'sceneEd.raffleMode.weighted',
}
const MODES: RaffleMode[] = ['one_per_person', 'weighted']

const CHIP: Record<RaffleStatus, string> = {
  draft: 'bg-gray-700 text-gray-200', open: 'bg-green-900 text-green-300', drawn: 'bg-orange-900 text-orange-300',
  closed: 'bg-gray-800 text-gray-400', cancelled: 'bg-gray-800 text-gray-500',
}
const INPUT = 'rounded-md bg-gray-950 px-3 py-2 text-sm text-white outline-none border border-gray-800 focus:border-blue-400'
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '—')

function StatusChip({ status }: { status: RaffleStatus }) {
  const { t } = useI18n()
  return <span className={`rounded-full px-2 py-0.5 text-xs ${CHIP[status]}`}>{t(STATUS_KEYS[status])}</span>
}

function Winner({ w }: { w: RaffleWinner }) {
  const { name, wallet } = winnerLabel(w)
  return (
    <li className="flex items-center justify-between gap-2 text-sm">
      <span className={wallet ? 'text-gray-100' : 'text-gray-500 italic'}>{name}</span>
      {wallet && <CopyWallet wallet={wallet} />}
    </li>
  )
}

/** "Opens {time}" or "Didn't open at {time}: {reason}" beside a draft's status. */
function ScheduleNote({ raffle }: { raffle: HostRaffle }) {
  const line = scheduleLine(raffle, when)
  if (!line) return null
  return <span className={`text-xs ${raffle.opensAt ? 'text-gray-400' : 'text-amber-300'}`}>{line}</span>
}

/** Host-side raffles for one scene: a list, a create form and a page to run each raffle. */
export function Raffles({ sceneId, sceneName }: { sceneId: string; sceneName: string }) {
  const { t } = useI18n()
  const { token } = useAuth()
  const api = useApi()
  const [raffles, setRaffles] = useState<HostRaffle[] | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const load = async () => {
    try { setRaffles((await api.listRaffles(sceneId)).raffles); setError(null) } catch (err) { setError(raffleErrorMessage(err)) }
  }
  // useApi() returns new functions every render; reload when the scene or session changes
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [sceneId, token])

  if (openId) return <RafflePage raffleId={openId} sceneId={sceneId} sceneName={sceneName} onBack={() => { setOpenId(null); load() }} />
  if (creating) return <RaffleForm sceneId={sceneId} sceneName={sceneName} onCancel={() => setCreating(false)} onCreated={(r) => { setCreating(false); setOpenId(r.id) }} />

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-6">
      <div className="mb-4 flex items-center justify-between">
        <h2 className="text-sm font-medium text-gray-300">{t('sceneEd.raffleTitle')}</h2>
        <button type="button" onClick={() => setCreating(true)} className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700">{t('sceneEd.raffleNewBtn')}</button>
      </div>
      {error && <div className="mb-3 rounded-md bg-red-900/50 border border-red-700 px-4 py-2 text-sm text-red-300">{error}</div>}
      {raffles && raffles.length === 0 && <p className="text-sm text-gray-500">{t('sceneEd.raffleEmpty')}</p>}
      <ul className="space-y-2">
        {raffles?.map((r) => (
          <li key={r.id}>
            <button type="button" onClick={() => setOpenId(r.id)} className="flex w-full items-center justify-between rounded-md bg-gray-800 px-4 py-2 text-left text-sm hover:bg-gray-700">
              <span className="text-gray-100">{r.name}</span>
              <span className="flex items-center gap-3">
                <StatusChip status={r.status} />
                <ScheduleNote raffle={r} />
                <span className="text-xs text-gray-400">
                  {r.entryCount === 1
                    ? t('sceneEd.raffleEntryOne', { count: 1 })
                    : t('sceneEd.raffleEntryMany', { count: r.entryCount })}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The create form, or with `editing` the edit form for a draft or open raffle (same fields, no host terms). */
function RaffleForm({ sceneId, sceneName, editing, onCancel, onCreated }: {
  sceneId: string; sceneName: string; editing?: HostRaffle; onCancel: () => void; onCreated: (r: HostRaffle) => void
}) {
  const { t } = useI18n()
  const api = useApi()
  const { user } = useAuth()
  const host = rulesHost(user?.displayName, sceneName)
  const [f, setF] = useState<RaffleInput>(() => (editing ? raffleToInput(editing) : { ...blankRaffle(), rules: fillRules('', 1, host) }))
  // The rules follow the prize and winners until the host edits them (an existing raffle's rules are left as they are)
  const [rulesEdited, setRulesEdited] = useState(!!editing)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const set = (patch: Partial<RaffleInput>) => setF((cur) => {
    const next = { ...cur, ...patch }
    return rulesEdited || patch.rules !== undefined ? next : { ...next, rules: fillRules(next.prize, next.winnersCount, host) }
  })
  const blocked = raffleFormError(f, { editing: !!editing, original: editing })

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (blocked) { setError(blocked); return }
    setBusy(true)
    try {
      onCreated(editing ? (await api.updateRaffle(editing.id, editBody(f, editing))).raffle : (await api.createRaffle(sceneId, raffleBody(f))).raffle)
    } catch (err) { setError(raffleErrorMessage(err)) } finally { setBusy(false) }
  }

  return (
    <form onSubmit={submit} className="rounded-lg border border-gray-800 bg-gray-900 p-6 space-y-4">
      <h2 className="text-sm font-medium text-gray-300">{editing ? t('sceneEd.raffleEditTitle') : t('sceneEd.raffleNewBtn')}</h2>
      {error && <div role="alert" className="rounded-md bg-red-900/50 border border-red-700 px-4 py-2 text-sm text-red-300">{error}</div>}
      <label className="block text-xs text-gray-400">{t('sceneEd.raffleName')}
        <input className={`${INPUT} mt-1 w-full`} value={f.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} />
      </label>
      <label className="block text-xs text-gray-400">{t('sceneEd.rafflePrize')}
        <input className={`${INPUT} mt-1 w-full`} value={f.prize} maxLength={200} onChange={(e) => set({ prize: e.target.value })} />
      </label>
      <div className="flex flex-wrap gap-4">
        <label className="text-xs text-gray-400">{t('sceneEd.raffleWinners')}
          <input type="number" min={1} max={RAFFLE_WINNERS_MAX} className={`${INPUT} mt-1 block w-24`} value={f.winnersCount}
            onChange={(e) => set({ winnersCount: Number(e.target.value) })} />
        </label>
        <label className="text-xs text-gray-400">{t('sceneEd.raffleMode')}
          <select className={`${INPUT} mt-1 block`} value={f.mode} onChange={(e) => set({ mode: e.target.value as RaffleMode })}>
            {MODES.map((m) => <option key={m} value={m}>{t(MODE_KEYS[m])}</option>)}
          </select>
        </label>
        <label className="text-xs text-gray-400">{t('sceneEd.raffleMinPresent')}
          <input type="number" min={0} max={MIN_PRESENT_MAX_MINUTES} className={`${INPUT} mt-1 block w-24`} value={f.minPresentMinutes}
            onChange={(e) => set({ minPresentMinutes: Number(e.target.value) })} />
        </label>
        <label className="text-xs text-gray-400">{t('sceneEd.raffleAutoSnapshot')}
          <select className={`${INPUT} mt-1 block`} value={f.autoSnapshotMinutes ?? ''} onChange={(e) => set({ autoSnapshotMinutes: e.target.value === '' ? null : Number(e.target.value) })}>
            {AUTO_SNAPSHOT_CHOICES.map((m) => <option key={m ?? 'off'} value={m ?? ''}>{m === null ? t('sceneEd.raffleAutoOff') : t('sceneEd.raffleAutoEvery', { min: m })}</option>)}
          </select>
        </label>
      </div>
      <label className="block text-xs text-gray-400">{t('sceneEd.raffleRules')}
        <textarea className={`${INPUT} mt-1 w-full font-mono`} rows={8} value={f.rules} onChange={(e) => { setRulesEdited(true); set({ rules: e.target.value }) }} />
      </label>
      {(!editing || editing.status === 'draft') && (
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-xs text-gray-400">{t('sceneEd.raffleOpenAt')}
            <input type="datetime-local" className={`${INPUT} mt-1 block`} value={f.opensAt} onChange={(e) => set({ opensAt: e.target.value })} />
          </label>
          {f.opensAt && <button type="button" onClick={() => set({ opensAt: '' })} className="rounded-md bg-gray-800 px-3 py-2 text-sm text-gray-300 hover:bg-gray-700">{t('sceneEd.raffleClear')}</button>}
          <p className="basis-full text-xs text-gray-500">{t('sceneEd.raffleOpenAtHint')}</p>
        </div>
      )}
      {!editing && (
        <label className="flex items-start gap-2 text-xs text-gray-300">
          <input type="checkbox" className="mt-0.5" checked={f.acceptHostTerms} onChange={(e) => set({ acceptHostTerms: e.target.checked })} />
          <span>{RAFFLE_HOST_TERMS}</span>
        </label>
      )}
      <div className="flex gap-2">
        <button type="submit" disabled={busy || blocked !== null} className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">{editing ? t('sceneEd.raffleSaveChanges') : t('sceneEd.raffleCreateBtn')}</button>
        <button type="button" onClick={onCancel} className="rounded-md bg-gray-800 px-3 py-1.5 text-sm text-gray-300 hover:bg-gray-700">{t('sceneEd.raffleBack')}</button>
      </div>
    </form>
  )
}

function RafflePage({ raffleId, sceneId, sceneName, onBack }: { raffleId: string; sceneId: string; sceneName: string; onBack: () => void }) {
  const { t } = useI18n()
  const { token } = useAuth()
  const api = useApi()
  const [detail, setDetail] = useState<RaffleDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // The last spin's winners, until the next action
  const [spun, setSpun] = useState<RaffleWinner[] | null>(null)
  const [record, setRecord] = useState<{ id: string; json: string } | null>(null)
  const [editing, setEditing] = useState(false)
  // The next spin: how many winners (null: the default) and the snapshots left out (new ones are included)
  const [spinCount, setSpinCount] = useState<number | null>(null)
  const [leftOut, setLeftOut] = useState<Set<string>>(new Set())

  const load = async () => {
    try { setDetail(await api.getRaffle(raffleId)) } catch (err) { setError(raffleErrorMessage(err)) }
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [raffleId, token])

  const r = detail?.raffle
  const count = spinCount ?? (r && detail ? spinCountDefault(r.winnersCount, detail.draws.length) : 1)
  const allSnapshots = detail?.snapshots.map((s) => s.id) ?? []

  const [pendingAction, setPendingAction] = useState<{ action: RaffleActionKey; question: string } | null>(null)

  const runAction = async (action: RaffleActionKey) => {
    setPendingAction(null)
    setBusy(true); setError(null); setSpun(null)
    try {
      if (action === 'draw') {
        setSpun((await api.drawRaffle(raffleId, drawBody(count, allSnapshots.filter((id) => !leftOut.has(id)), allSnapshots))).winners)
        setSpinCount(null)
      } else await api.raffleAction(raffleId, action)
      await load()
    } catch (err) { setError(raffleErrorMessage(err)) } finally { setBusy(false) }
  }

  const act = (action: RaffleActionKey) => {
    const question =
      action === 'close' ? t('sceneEd.raffleConfirmClose')
      : action === 'cancel' ? t('sceneEd.raffleConfirmCancel')
      : null
    if (question) { setPendingAction({ action, question }); return }
    void runAction(action)
  }

  const toggleSnapshot = (id: string) => setLeftOut((cur) => {
    const next = new Set(cur)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  const viewRecord = async (drawId: string) => {
    try { setRecord({ id: drawId, json: JSON.stringify(await api.getRaffleDraw(raffleId, drawId), null, 2) }) } catch (err) { setError(raffleErrorMessage(err)) }
  }

  if (editing && r) {
    return <RaffleForm sceneId={sceneId} sceneName={sceneName} editing={r} onCancel={() => setEditing(false)} onCreated={() => { setEditing(false); load() }} />
  }

  const canSpin = r?.status === 'open' || r?.status === 'drawn'
  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-6 space-y-6">
      <button type="button" onClick={onBack} className="text-xs text-blue-300 underline underline-offset-2 hover:text-white">{t('sceneEd.raffleAllBack')}</button>
      <ConfirmDialog
        open={!!pendingAction}
        title={t('sceneEd.raffleConfirmTitle')}
        message={pendingAction?.question ?? ''}
        confirmLabel={pendingAction ? t(ACTION_KEYS[pendingAction.action]) : t('sceneEd.raffleConfirm')}
        danger={pendingAction?.action === 'cancel' || pendingAction?.action === 'close'}
        busy={busy}
        onClose={() => setPendingAction(null)}
        onConfirm={() => { if (pendingAction) void runAction(pendingAction.action) }}
      />
      {error && <div role="alert" className="rounded-md bg-red-900/50 border border-red-700 px-4 py-2 text-sm text-red-300">{error}</div>}
      {r && detail && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-medium text-white">{r.name}</h2>
              <p className="text-xs text-gray-400">
                {r.winnersCount === 1
                  ? t('sceneEd.raffleDetailSubOne', { prize: r.prize, count: 1, mode: t(MODE_KEYS[r.mode]) })
                  : t('sceneEd.raffleDetailSubMany', { prize: r.prize, count: r.winnersCount, mode: t(MODE_KEYS[r.mode]) })}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <StatusChip status={r.status} />
              <ScheduleNote raffle={r} />
              {(r.status === 'draft' || r.status === 'open') && (
                <button type="button" disabled={busy} onClick={() => { setSpun(null); setEditing(true) }}
                  className="rounded-md bg-gray-800 px-3 py-1.5 text-sm text-gray-300 hover:bg-gray-700 disabled:opacity-50">{t('sceneEd.editBtn')}</button>
              )}
              {raffleActions(r.status).map((a) => (
                <button key={a} type="button" disabled={busy} onClick={() => act(a)}
                  className={`rounded-md px-3 py-1.5 text-sm font-medium disabled:opacity-50 ${a === 'cancel' || a === 'close' ? 'bg-gray-800 text-gray-300 hover:bg-gray-700' : 'bg-blue-600 text-white hover:bg-blue-700'}`}>
                  {t(ACTION_KEYS[a])}
                </button>
              ))}
            </div>
          </div>

          {canSpin && (
            <section aria-label={t('sceneEd.raffleNextSpinAria')} className="flex flex-wrap items-end gap-4 text-xs text-gray-400">
              <label>{t('sceneEd.raffleWinnersThisSpin')}
                <input type="number" min={1} max={r.winnersCount} className={`${INPUT} mt-1 block w-24`} value={count}
                  onChange={(e) => setSpinCount(Number(e.target.value))} />
              </label>
              {detail.snapshots.length > 0 && (
                <fieldset>
                  <legend className="mb-1">{t('sceneEd.raffleSnapshotsLegend')}</legend>
                  <div className="flex flex-wrap gap-3">
                    {detail.snapshots.map((s) => (
                      <label key={s.id} className="inline-flex items-center gap-1 text-gray-300">
                        <input type="checkbox" checked={!leftOut.has(s.id)} onChange={() => toggleSnapshot(s.id)} />
                        {when(s.takenAt)} ({s.entryIds.length})
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
            </section>
          )}

          {spun && (
            <section aria-label={t('sceneEd.raffleWinners')}>
              <h3 className="mb-2 text-sm font-medium text-gray-300">{t('sceneEd.raffleWinners')}</h3>
              <ul className="space-y-1 rounded-md bg-gray-800 p-3">{spun.map((w) => <Winner key={w.entryId} w={w} />)}</ul>
            </section>
          )}

          <section>
            <h3 className="mb-2 text-sm font-medium text-gray-300">{t('sceneEd.raffleEntriesCount', { count: detail.entries.length })}</h3>
            {detail.entries.length === 0 ? <p className="text-sm text-gray-500">{t('sceneEd.raffleEntriesEmpty')}</p> : (
              <table className="w-full text-left text-sm">
                <thead className="text-xs text-gray-500"><tr><th className="py-1">{t('sceneEd.raffleName')}</th><th>{t('sceneEd.raffleColWallet')}</th><th>{t('sceneEd.raffleColMinPresent')}</th><th>{t('sceneEd.raffleColLastSeen')}</th></tr></thead>
                <tbody>
                  {detail.entries.map((e) => {
                    const { name, wallet } = entryLabel(e)
                    return (
                    <tr key={e.id} className="border-t border-gray-800">
                      <td className={`py-1 ${wallet ? 'text-gray-100' : 'text-gray-500 italic'}`}>{name}</td>
                      <td>{wallet && <CopyWallet wallet={wallet} />}</td>
                      <td className="text-gray-300">{minutesPresent(e.secondsPresent)}</td>
                      <td className="text-gray-400">{when(e.lastSeenAt)}</td>
                    </tr>
                    )
                  })}
                </tbody>
              </table>
            )}
          </section>

          <section>
            <h3 className="mb-2 text-sm font-medium text-gray-300">{t('sceneEd.raffleSnapshotsCount', { count: detail.snapshots.length })}</h3>
            {detail.snapshots.length === 0 ? <p className="text-sm text-gray-500">{t('sceneEd.raffleSnapshotsEmpty')}</p> : (
              <ul className="space-y-1 text-sm text-gray-300">
                {detail.snapshots.map((s) => (
                  <li key={s.id}>
                    {t('sceneEd.raffleSnapRow', {
                      time: when(s.takenAt),
                      kind: s.trigger === 'auto' ? t('sceneEd.raffleSnapAuto') : t('sceneEd.raffleSnapManual'),
                      count: s.entryIds.length,
                    })}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section>
            <h3 className="mb-2 text-sm font-medium text-gray-300">{t('sceneEd.raffleDrawsCount', { count: detail.draws.length })}</h3>
            {detail.draws.length === 0 ? <p className="text-sm text-gray-500">{t('sceneEd.raffleDrawsEmpty')}</p> : (
              <ul className="space-y-3">
                {detail.draws.map((d) => (
                  <li key={d.id} className="rounded-md bg-gray-800 p-3">
                    <div className="mb-2 flex items-center justify-between text-xs text-gray-400">
                      <span>{when(d.drawnAt)}</span>
                      <button type="button" onClick={() => (record?.id === d.id ? setRecord(null) : viewRecord(d.id))} className="text-orange-400 hover:underline">{t('sceneEd.raffleViewRecord')}</button>
                    </div>
                    <ul className="space-y-1">{d.winners.map((w) => <Winner key={w.entryId} w={w} />)}</ul>
                    {record?.id === d.id && <pre className="mt-2 max-h-64 overflow-auto rounded bg-gray-950 p-2 text-xs text-gray-300">{record.json}</pre>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  )
}
