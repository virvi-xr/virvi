'use client'
import { useCallback, useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { ConfirmAction, PrimaryButton, SelectField } from '@/components/ui'
import type { StudioDetail, StudioMember } from '@/lib/studio'
import {
  INVITE_ROLES, inviteExpiry, inviteTarget, invitee, peopleRefusal, resendDone, roleLabel, shortWallet, type InviteRole, type InviteTarget, type StudioInvite,
} from '@/lib/studio-people'
import { useI18n } from '@/lib/i18n/context'

type Props = { designId: string; detail: StudioDetail; meId: string | null; onChanged: () => Promise<void>; onClose: () => void }

const small = 'rounded-md bg-gray-800 px-3 py-1.5 text-xs hover:bg-gray-700 disabled:opacity-50'

/**
 * The design's People panel (LIV-159). The owner invites by email or wallet address with a role, changes roles, removes people, and
 * copies, resends or cancels pending invites; everyone else sees who is on the design and can leave it.
 */
export default function People({ designId, detail, meId, onChanged, onClose }: Props) {
  const { t } = useI18n()
  const nameOf = (m: Pick<StudioMember, 'displayName'>) => m.displayName?.trim() || t('studioTools.someone')
  const api = useApi()
  const owner = detail.role === 'owner'
  const [members, setMembers] = useState<StudioMember[]>(detail.members ?? [])
  const [invites, setInvites] = useState<StudioInvite[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const r = await api.getStudioPeople(designId)
      setMembers(r.members)
      setInvites(r.invites ?? [])
    } catch (err) {
      setError(peopleRefusal(err as never))
    }
  }, [designId]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [load])

  /**
   * One change: the panel and the design both re-read after it (a role change or removal changes the page too). `to`:
   * what an invite was sent to, for its refusal's wording.
   */
  const run = async (fn: () => Promise<unknown>, done?: string, to?: 'email' | 'wallet'): Promise<boolean> => {
    setBusy(true)
    setError(null)
    setStatus(null)
    try {
      await fn()
      if (done) setStatus(done)
      await load()
      await onChanged()
      return true
    } catch (err) {
      setError(peopleRefusal(err as never, to))
      return false
    } finally {
      setBusy(false)
    }
  }

  const leave = async () => {
    if (!meId) return
    setBusy(true)
    setError(null)
    try {
      await api.removeStudioMember(designId, meId)
      window.location.assign('/studio/')
    } catch (err) {
      setError(peopleRefusal(err as never))
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby="people-heading" className="mb-6 rounded-lg border border-gray-800 bg-gray-900">
      <div className="flex items-center justify-between gap-3 border-b border-gray-800 px-4 py-3">
        <h2 id="people-heading" className="font-semibold">{t('studioWs.people')}</h2>
        <button type="button" onClick={onClose} className="text-sm text-gray-400 hover:text-white">{t('studio.close')}</button>
      </div>

      {owner && <InviteForm busy={busy} onInvite={(to, role) => run(() => api.inviteToStudioDesign(designId, to, role),
        t('studioTools.invitedStatus', { target: 'wallet' in to ? shortWallet(to.wallet) : to.email }), 'wallet' in to ? 'wallet' : 'email')} />}
      {status && <p className="px-4 pt-3 text-sm text-emerald-300" role="status">{status}</p>}
      {error && <p className="px-4 pt-3 text-sm text-amber-300" role="alert">{error}</p>}

      <ul className="divide-y divide-gray-800" aria-label={t('studioTools.onThisDesignAria')}>
        {members.map((m) => (
          <li key={m.userId} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
            <div className="min-w-0">
              <p className="truncate font-medium">{nameOf(m)}{m.userId === meId && <span className="ml-2 text-xs text-gray-500">{t('studioTools.youBadge')}</span>}</p>
              {(!owner || m.role === 'owner') && <p className="text-xs text-gray-500">{roleLabel(m.role)}</p>}
            </div>
            {owner && m.role !== 'owner' && (
              <div className="flex flex-wrap items-center gap-2">
                <SelectField label={t('studioTools.membersRoleAria', { name: nameOf(m) })} value={m.role} className="w-40"
                  onChange={(role) => run(() => api.setStudioMemberRole(designId, m.userId, role as InviteRole))}>
                  {INVITE_ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
                </SelectField>
                <ConfirmAction prompt={t('studioTools.removePrompt', { name: nameOf(m) })} confirmLabel={t('studioTools.remove')} disabled={busy} className={small}
                  onConfirm={() => run(() => api.removeStudioMember(designId, m.userId), t('studioTools.removedStatus', { name: nameOf(m) }))}>
                  {t('studioTools.remove')}
                </ConfirmAction>
              </div>
            )}
          </li>
        ))}
      </ul>

      {owner && invites.length > 0 && (
        <div className="border-t border-gray-800">
          <h3 className="px-4 pt-3 text-xs font-medium uppercase tracking-wide text-gray-400">{t('studioTools.pendingInvites')}</h3>
          <ul className="divide-y divide-gray-800">
            {invites.map((i) => (
              <PendingInvite key={i.id} invite={i} busy={busy}
                onResend={() => run(() => api.resendStudioInvite(designId, i.id), resendDone(i))}
                onCancel={() => run(() => api.cancelStudioInvite(designId, i.id))} />
            ))}
          </ul>
        </div>
      )}

      {!owner && meId && (
        <div className="border-t border-gray-800 px-4 py-3">
          <ConfirmAction prompt={t('studioTools.leavePrompt')} confirmLabel={t('studioTools.leaveConfirm')} disabled={busy} className={small} onConfirm={leave}>
            {t('studioTools.leaveDesign')}
          </ConfirmAction>
        </div>
      )}
    </section>
  )
}

function InviteForm({ busy, onInvite }: { busy: boolean; onInvite: (to: InviteTarget, role: InviteRole) => Promise<boolean> }) {
  const { t } = useI18n()
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<InviteRole>('collaborator')
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const to = inviteTarget(email)
    if (!to) return
    if (await onInvite(to, role)) setEmail('')
  }
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2 border-b border-gray-800 px-4 py-3">
      <label className="min-w-0 flex-1 basis-56">
        <span className="mb-1 block text-xs text-gray-400">{t('studioTools.emailOrWallet')}</span>
        <input type="text" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={254} autoComplete="off"
          autoCapitalize="none" spellCheck={false} placeholder={t('studioTools.emailOrWalletPlaceholder')}
          className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400" />
      </label>
      <SelectField label={t('studioTools.roleLabel')} value={role} onChange={(r) => setRole(r as InviteRole)} className="w-40">
        {INVITE_ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}
      </SelectField>
      <PrimaryButton type="submit" disabled={busy || !email.trim()}>{t('studioTools.inviteBtn')}</PrimaryButton>
    </form>
  )
}

function PendingInvite({ invite, busy, onResend, onCancel }: { invite: StudioInvite; busy: boolean; onResend: () => void; onCancel: () => void }) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  const [showLink, setShowLink] = useState(false)
  const who = invitee(invite)
  const copy = async () => {
    if (!invite.link) return
    try {
      await navigator.clipboard.writeText(invite.link)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setShowLink(true)  // the clipboard is blocked: show the link to copy by hand
    }
  }
  return (
    <li className="space-y-2 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate font-medium" title={who.title}>{who.label}</p>
          <p className="text-xs text-gray-500">{roleLabel(invite.role)} · {inviteExpiry(invite.expiresAt, new Date())}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {invite.link && <button type="button" onClick={copy} className={small}>{copied ? t('studioTools.copied') : t('studioTools.copyLink')}</button>}
          <button type="button" disabled={busy} onClick={onResend} className={small}>{t('studioTools.resend')}</button>
          <button type="button" disabled={busy} onClick={onCancel} className={small}>{t('studio.cancel')}</button>
        </div>
      </div>
      {showLink && invite.link && (
        <input readOnly value={invite.link} aria-label={t('studioTools.inviteLinkForAria', { who: who.label })} onFocus={(e) => e.currentTarget.select()}
          className="w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-1.5 font-mono text-xs text-gray-300" />
      )}
    </li>
  )
}
