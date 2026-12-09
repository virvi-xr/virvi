'use client'
// The admin reissue queue (LIV-11): requests to move a person's BEATs off a compromised wallet, with the red flags,
// the account's wallet history, per-BEAT checks, review, the Safe files and their steps, withdraw, unlink and lift block.
import { useState } from 'react'
import { BEAT_REISSUE_NOTE_MAX, type BeatChain } from '@virvixr/shared'
import { CopyWallet } from '@/components/CopyWallet'
import { Badge, ConfirmAction, tableHeadBand, TableScroll } from '@/components/ui'
import {
  APPROVE_WARNING, FLAG_LABELS, REISSUE_STATUS_LABELS, REVIEW_WHY, SAFE_ORDER_NOTE, SAFE_STATE_NOTE, SAFE_STEPS, UNLINK_WARNING, WITHDRAW_WARNING,
  blockerLabel, chainLabel, itemStateLabel, linkedByLabel, lossLabel, requestChains, revocationNote,
  type AdminReissueFile, type AdminReissueRequest, type ProposedReissueFile, type SafeBatchPreview,
} from '@/lib/reissue'
import { useI18n } from '@/lib/i18n/context'

const btn = 'rounded-md border border-gray-700 px-3 py-1.5 text-xs hover:border-gray-500 disabled:opacity-50'
const primary = 'rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50'
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—')

export interface ReissueActions {
  busy: boolean
  /** The signed-in admin's account id: an admin can't review (approve or reject) their own request. */
  me?: string
  approve: (r: AdminReissueRequest, note: string, wallets: { wallet: string; action: 'keep' | 'unlink' }[]) => void
  reject: (r: AdminReissueRequest, note: string) => void
  preview: (r: AdminReissueRequest, chain: BeatChain) => Promise<SafeBatchPreview | null>
  propose: (r: AdminReissueRequest, chain: BeatChain) => Promise<ProposedReissueFile[] | null>
  download: (r: AdminReissueRequest, f: AdminReissueFile) => void
  saveFile: (f: ProposedReissueFile) => void
  withdraw: (r: AdminReissueRequest, body: { fileId?: string; note?: string }) => void
  unlink: (r: AdminReissueRequest, wallet: string) => void
  liftBlock: (wallet: string, note: string) => void
}

/** The steps the Safe's signers follow, with the order rule. */
export function SafeSteps() {
  const { t } = useI18n()
  return (
    <div className="rounded-md border border-gray-700 bg-gray-950 p-3 text-sm text-gray-200">
      <p className="font-medium">{t('admin.reissueSafeOrder')}</p>
      <ol className="mt-1 list-decimal space-y-0.5 pl-5">{SAFE_STEPS.map((s) => <li key={s}>{s}</li>)}</ol>
      <p className="mt-2 text-gray-300">{SAFE_ORDER_NOTE}</p>
      <p className="mt-1 text-gray-400">{SAFE_STATE_NOTE}</p>
    </div>
  )
}

function NoteBox({ id, label, value, onChange, required }: { id: string; label: string; value: string; onChange: (v: string) => void; required?: boolean }) {
  const { t } = useI18n()
  return (
    <div>
      <label htmlFor={id} className="block text-xs text-gray-400">{label}{required ? '' : t('admin.reissueOptional')}</label>
      <textarea id={id} rows={2} maxLength={BEAT_REISSUE_NOTE_MAX} value={value} onChange={(e) => onChange(e.target.value)}
        className="mt-1 w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-sm text-white outline-none focus:border-blue-400" />
    </div>
  )
}

/** Whether this is the signed-in admin's own request, which another admin has to review. */
const ownRequest = (r: AdminReissueRequest, a: ReissueActions) => !!a.me && r.account?.id === a.me

function Review({ r, a }: { r: AdminReissueRequest; a: ReissueActions }) {
  const { t } = useI18n()
  const [note, setNote] = useState('')
  const [choice, setChoice] = useState<Record<string, 'keep' | 'unlink'>>({})
  const decided = r.reviewWallets.every((w) => choice[w.wallet])
  if (ownRequest(r, a)) {
    return (
      <div className="space-y-1 border-t border-gray-800 pt-3">
        <h4 className="text-sm font-semibold">{t('admin.reissueReviewHeading')}</h4>
        <p className="text-sm text-amber-200">{t('admin.reissueOwnNotice')}</p>
      </div>
    )
  }
  return (
    <div className="space-y-3 border-t border-gray-800 pt-3">
      <h4 className="text-sm font-semibold">{t('admin.reissueReviewHeading')}</h4>
      {r.reviewWallets.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="text-sm text-amber-200">{t('admin.reissueDecideWallets')}</legend>
          {r.reviewWallets.map((w) => (
            <div key={w.wallet} className="flex flex-wrap items-center gap-3 text-sm">
              <CopyWallet wallet={w.wallet} />
              <span className="text-xs text-gray-400">{t('admin.reissueLinkedMeta', { why: REVIEW_WHY[w.why], when: when(w.linkedAt), by: linkedByLabel(w.linkedBy) })}</span>
              {(['keep', 'unlink'] as const).map((act) => (
                <label key={act} className="inline-flex items-center gap-1 text-xs">
                  <input type="radio" name={`rw-${r.id}-${w.wallet}`} checked={choice[w.wallet] === act} onChange={() => setChoice((c) => ({ ...c, [w.wallet]: act }))} />
                  {act === 'keep' ? t('admin.reissueKeep') : t('admin.reissueUnlinkBlock')}
                </label>
              ))}
            </div>
          ))}
        </fieldset>
      )}
      <NoteBox id={`note-${r.id}`} label={t('admin.reissueNoteLabel')} value={note} onChange={setNote} required />
      <p className="text-xs text-amber-200">{APPROVE_WARNING}</p>
      <div className="flex flex-wrap gap-2">
        <ConfirmAction prompt={t('admin.reissueApprovePrompt', { warn: APPROVE_WARNING })} confirmLabel={t('admin.approve')} danger={false} disabled={a.busy || !decided} className={primary}
          onConfirm={() => a.approve(r, note, r.reviewWallets.map((w) => ({ wallet: w.wallet, action: choice[w.wallet] })))}>
          {t('admin.approve')}
        </ConfirmAction>
        <ConfirmAction prompt={t('admin.reissueRejectPrompt')} confirmLabel={t('admin.reject')} disabled={a.busy || !note.trim()} className={btn}
          onConfirm={() => a.reject(r, note)}>
          {t('admin.reject')}
        </ConfirmAction>
      </div>
      {!decided && <p className="text-xs text-gray-400">{t('admin.reissueDecideAllHint')}</p>}
    </div>
  )
}

function SafeChain({ r, chain, a }: { r: AdminReissueRequest; chain: BeatChain; a: ReissueActions }) {
  const { t } = useI18n()
  const [preview, setPreview] = useState<SafeBatchPreview | null>(null)
  const [made, setMade] = useState<ProposedReissueFile[] | null>(null)
  const recorded = r.files.filter((f) => f.chain === chain)
  return (
    <div className="space-y-2 rounded-md border border-gray-800 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h5 className="text-sm font-semibold">{chainLabel(chain)}</h5>
        <button type="button" className={btn} disabled={a.busy} onClick={async () => setPreview(await a.preview(r, chain))}>{t('admin.reissueCheckSend')}</button>
        <ConfirmAction prompt={t('admin.reissuePreparePrompt')} confirmLabel={t('admin.reissuePrepareConfirm')} danger={false}
          disabled={a.busy} className={primary} onConfirm={async () => { const f = await a.propose(r, chain); if (f) setMade(f) }}>
          {t('admin.reissuePrepareBtn')}
        </ConfirmAction>
      </div>
      {preview && (
        <p className="text-xs text-gray-300">
          {t('admin.reissuePreviewLine', {
            count: preview.files.length,
            word: preview.files.length === 1 ? t('admin.reissueFileWordOne') : t('admin.reissueFileWordMany'),
            summary: preview.files.map((f) => `${f.kind === 'plain' ? t('admin.reissueNonTradeable') : t('admin.reissueTradeable')}: ${f.tokenIds.join(', ')}`).join('; ') || t('admin.reissueNothingEligible'),
          })}
        </p>
      )}
      {made && made.length > 0 && (
        <div className="space-y-2">
          <ul className="space-y-1 text-sm">
            {made.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center gap-2">
                <span>{t('admin.reissueFileOf', { n: f.callIndex + 1, total: made.length, kind: f.kind === 'plain' ? t('admin.reissueNonTradeable') : t('admin.reissueTradeable'), ids: f.tokenIds.join(', ') })}</span>
                <button type="button" className={primary} onClick={() => a.saveFile(f)}>{t('admin.reissueDownloadFile', { filename: f.filename })}</button>
              </li>
            ))}
          </ul>
          <SafeSteps />
        </div>
      )}
      {recorded.length > 0 && (
        <table className="w-full text-xs">
          <thead className={tableHeadBand}><tr><th className="p-1">{t('admin.reissueColFile')}</th><th className="p-1">BEATs</th><th className="p-1">{t('admin.status')}</th><th className="p-1"><span className="sr-only">{t('admin.actionsSr')}</span></th></tr></thead>
          <tbody>
            {recorded.map((f) => (
              <tr key={f.id} className="border-t border-gray-800">
                <td className="p-1">{f.callIndex + 1} ({f.kind === 'plain' ? t('admin.reissueNonTradeable') : t('admin.reissueTradeable')}) · {when(f.proposedAt)}</td>
                <td className="p-1 tabular-nums">{f.tokenIds.join(', ')}</td>
                <td className="p-1"><Badge tone={f.status === 'done' ? 'success' : f.status === 'voided' ? 'neutral' : 'info'}>{f.status === 'proposed' ? t('admin.reissueWaitingSafe') : f.status === 'done' ? t('admin.reissueDone') : t('admin.reissueWithdrawn')}</Badge></td>
                <td className="p-1 text-right">
                  {f.status !== 'voided' && <button type="button" className={btn} onClick={() => a.download(r, f)}>{t('admin.download')}</button>}
                  {f.status === 'proposed' && (
                    <ConfirmAction prompt={t('admin.reissueWithdrawFilePrompt', { warn: WITHDRAW_WARNING })} confirmLabel={t('admin.reissueWithdrawFileBtn')} disabled={a.busy} className={`${btn} ml-2`}
                      onConfirm={() => a.withdraw(r, { fileId: f.id })}>
                      {t('admin.reissueWithdrawFileBtn')}
                    </ConfirmAction>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

function Wallets({ r, a }: { r: AdminReissueRequest; a: ReissueActions }) {
  const { t } = useI18n()
  const [lifting, setLifting] = useState<string | null>(null)
  const [note, setNote] = useState('')
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-semibold">{t('admin.reissueWalletsHeading')}</h4>
      <TableScroll label={t('admin.reissueWalletsTable')}>
        <table className="w-full text-xs">
          <thead className={tableHeadBand}><tr><th className="p-1">{t('admin.beatsColWallet')}</th><th className="p-1">{t('admin.reissueColState')}</th><th className="p-1">{t('admin.reissueColLinked')}</th><th className="p-1">{t('admin.reissueColHow')}</th><th className="p-1">{t('admin.reissueColLastSignIn')}</th><th className="p-1"><span className="sr-only">{t('admin.actionsSr')}</span></th></tr></thead>
          <tbody>
            {r.wallets.map((w) => (
              <tr key={w.wallet} className="border-t border-gray-800">
                <td className="p-1"><CopyWallet wallet={w.wallet} />{w.wallet === r.oldWallet && <span className="ml-1 text-amber-200">{t('admin.reissueOldTag')}</span>}{w.wallet === r.newWallet && <span className="ml-1 text-green-300">{t('admin.reissueNewTag')}</span>}</td>
                <td className="p-1">{w.blocked ? <Badge tone="danger">{t('admin.reissueBlocked')}</Badge> : w.linked ? t('admin.reissueLinked') : t('admin.reissueRemoved')}</td>
                <td className="p-1">{when(w.linkedAt)}</td>
                <td className="p-1">{linkedByLabel(w.linkedBy)}</td>
                <td className="p-1">{when(w.lastSignInAt)}</td>
                <td className="p-1 text-right">
                  {w.linked && w.wallet !== r.newWallet && (
                    <ConfirmAction prompt={UNLINK_WARNING} confirmLabel={t('admin.reissueUnlinkBlock')} disabled={a.busy} className={btn} onConfirm={() => a.unlink(r, w.wallet)}>{t('admin.reissueUnlinkBtn')}</ConfirmAction>
                  )}
                  {w.blocked && <button type="button" className={`${btn} ml-2`} onClick={() => { setLifting(w.wallet); setNote('') }}>{t('admin.reissueLiftBlock')}</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      {lifting && (
        <div className="space-y-2 rounded-md border border-gray-700 p-3">
          <p className="text-sm">{t('admin.reissueLiftPrompt', { wallet: lifting })}</p>
          <NoteBox id={`lift-${r.id}`} label={t('admin.reissueLiftWhy')} value={note} onChange={setNote} required />
          <div className="flex gap-2">
            <button type="button" className={primary} disabled={a.busy || !note.trim()} onClick={() => { a.liftBlock(lifting, note); setLifting(null) }}>{t('admin.reissueLiftBlock')}</button>
            <button type="button" className={btn} onClick={() => setLifting(null)}>{t('admin.back')}</button>
          </div>
        </div>
      )}
      {r.walletEvents.length > 0 && (
        <ul className="text-xs text-gray-300">
          {r.walletEvents.map((e, i) => <li key={i}>{when(e.at)} · {e.event} · {e.wallet}{e.note ? ` · ${e.note}` : ''}</li>)}
        </ul>
      )}
    </div>
  )
}

export function ReissueRequestCard({ r, a }: { r: AdminReissueRequest; a: ReissueActions }) {
  const { t } = useI18n()
  const [withdrawNote, setWithdrawNote] = useState('')
  const revoked = revocationNote(r)
  const landedAlert = r.audit.filter((x) => x.action === 'voided_file_landed')
  const clash = r.flags.includes('clash') || r.beats.some((b) => b.state === 'clash')
  return (
    <article className="space-y-3 rounded-lg border border-gray-800 p-4 text-sm">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold">{r.account ? `${r.account.displayName}${r.account.email ? ` · ${r.account.email}` : ''}` : t('admin.reissuePersonDeleted')}</h3>
          <p className="text-xs text-gray-400">{t('admin.reissueAskedMeta', { when: when(r.createdAt) })}{r.reviewer ? t('admin.reissueReviewedBy', { name: r.reviewer.displayName }) : ''}{r.filedVia ? ` · ${linkedByLabel(r.filedVia)}` : ''}</p>
        </div>
        <Badge tone={r.status === 'done' ? 'success' : r.status === 'rejected' || r.status === 'withdrawn' ? 'neutral' : 'info'}>{REISSUE_STATUS_LABELS[r.status]}</Badge>
      </header>

      {clash && <p role="alert" className="rounded-md border border-red-700 bg-red-900/40 px-3 py-2 text-red-200">{t('admin.reissueClashAlert', { flag: FLAG_LABELS.clash })}</p>}
      {landedAlert.map((x, i) => (
        <p key={i} role="alert" className="rounded-md border border-red-700 bg-red-900/40 px-3 py-2 text-red-200">
          {t('admin.reissueLandedAlert', { when: when(x.at), note: x.note ?? '' })}
        </p>
      ))}
      {r.flags.filter((f) => f !== 'clash').length > 0 && (
        <ul className="space-y-1">
          {r.flags.filter((f) => f !== 'clash').map((f) => <li key={f} className="rounded-md border border-amber-700 bg-amber-900/30 px-3 py-1 text-amber-200">{t('admin.reissueRedFlag', { flag: FLAG_LABELS[f] })}</li>)}
        </ul>
      )}

      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-gray-400">{t('admin.reissueOldWallet')}</dt><dd><CopyWallet wallet={r.oldWallet} /></dd>
        <dt className="text-gray-400">{t('admin.reissueNewWallet')}</dt><dd><CopyWallet wallet={r.newWallet} /></dd>
        <dt className="text-gray-400">{t('admin.reissueLostOrStolen')}</dt><dd>{lossLabel(r.loss)}</dd>
        <dt className="text-gray-400">{t('admin.reason')}</dt><dd className="whitespace-pre-wrap">{r.reason ?? t('admin.reissueDeletedVal')}</dd>
        {r.reviewNote && <><dt className="text-gray-400">{t('admin.reissueNote')}</dt><dd className="whitespace-pre-wrap">{r.reviewNote}</dd></>}
        <dt className="text-gray-400">{t('admin.reissueOtherSignIns')}</dt>
        <dd>{[r.otherSignIns.email && t('admin.reissueSignInEmail'), r.otherSignIns.password && t('admin.reissueSignInPassword'), r.otherSignIns.oauth && t('admin.reissueSignInOauth')].filter(Boolean).join(', ') || t('admin.reissueSignInNone')}</dd>
      </dl>
      {revoked && <p className="rounded-md border border-gray-700 bg-gray-950 px-3 py-2 text-gray-200">{revoked}</p>}

      <TableScroll label={t('admin.reissueBeatsTable')}>
        <table className="w-full text-xs">
          <thead className={tableHeadBand}><tr><th className="p-1">BEAT</th><th className="p-1">{t('admin.reissueColNetwork')}</th><th className="p-1">{t('admin.beatsColToken')}</th><th className="p-1">{t('admin.reissueColTradeable')}</th><th className="p-1">{t('admin.reissueColState')}</th><th className="p-1">{t('admin.reissueColCanMove')}</th></tr></thead>
          <tbody>
            {r.beats.map((b) => (
              <tr key={`${b.chain}-${b.tokenId}`} className="border-t border-gray-800">
                <td className="p-1">{b.name}</td>
                <td className="p-1">{chainLabel(b.chain)}</td>
                <td className="p-1 tabular-nums">{b.tokenId}</td>
                <td className="p-1">{b.tradeable ? t('admin.yes') : t('admin.no')}</td>
                <td className="p-1">{itemStateLabel(b.state)}{b.landed ? t('admin.reissueOnChainConfirming') : ''}{b.txUrl && <> · <a href={b.txUrl} target="_blank" rel="noreferrer" className="text-blue-300 underline underline-offset-2">Polygonscan</a></>}</td>
                <td className="p-1">{b.eligible ? t('admin.yes') : b.blockers.length ? b.blockers.map(blockerLabel).join('; ') : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>

      <Wallets r={r} a={a} />

      {r.history.length > 0 && (
        <div>
          <h4 className="text-sm font-semibold">{t('admin.reissueEarlierHeading')}</h4>
          <ul className="text-xs text-gray-300">
            {r.history.map((h) => <li key={h.id}>{when(h.createdAt)} · {REISSUE_STATUS_LABELS[h.status]} · {h.oldWallet} → {h.newWallet}{h.cancelledVia ? t('admin.reissueCancelledVia', { by: linkedByLabel(h.cancelledVia) }) : ''}</li>)}
          </ul>
        </div>
      )}

      {r.audit.length > 0 && (
        <details>
          <summary className="cursor-pointer text-xs text-gray-400">{t('admin.reissueHistorySummary', { count: r.audit.length })}</summary>
          <ul className="mt-1 text-xs text-gray-300">{r.audit.map((x, i) => <li key={i}>{when(x.at)} · {x.action}{x.note ? ` · ${x.note}` : ''}</li>)}</ul>
        </details>
      )}

      {r.status === 'pending' && <Review r={r} a={a} />}

      {(r.status === 'approved' || r.status === 'proposed') && (
        <div className="space-y-3 border-t border-gray-800 pt-3">
          <h4 className="text-sm font-semibold">{t('admin.reissueSendWithSafe')}</h4>
          {requestChains(r).map((c) => <SafeChain key={c} r={r} chain={c} a={a} />)}
          <div className="space-y-2">
            <NoteBox id={`withdraw-${r.id}`} label={t('admin.reissueNoteToPerson')} value={withdrawNote} onChange={setWithdrawNote} />
            <p className="text-xs text-amber-200">{WITHDRAW_WARNING}</p>
            <ConfirmAction prompt={t('admin.reissueWithdrawReqPrompt', { warn: WITHDRAW_WARNING })} confirmLabel={t('admin.reissueWithdrawReqBtn')} disabled={a.busy} className={btn}
              onConfirm={() => a.withdraw(r, withdrawNote.trim() ? { note: withdrawNote } : {})}>
              {t('admin.reissueWithdrawReqBtn')}
            </ConfirmAction>
            {r.status === 'approved' && !ownRequest(r, a) && (
              <ConfirmAction prompt={t('admin.reissueRejectApprovedPrompt')} confirmLabel={t('admin.reject')} disabled={a.busy || !withdrawNote.trim()} className={`${btn} ml-2`}
                onConfirm={() => a.reject(r, withdrawNote)}>
                {t('admin.reissueRejectUsesNote')}
              </ConfirmAction>
            )}
          </div>
        </div>
      )}
    </article>
  )
}
