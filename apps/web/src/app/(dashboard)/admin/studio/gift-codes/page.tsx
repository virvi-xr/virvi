'use client'

import { useEffect, useState } from 'react'
import { useAuth } from '@/lib/auth'
import { useApi } from '@/lib/api'
import { Badge, ConfirmAction, PageHeader, PrimaryButton, Skeleton, type Tone, TableScroll } from '@/components/ui'
import { giftCodeStatus, type AdminGiftCode } from '@/lib/studio'
import { useI18n } from '@/lib/i18n/context'

const dateFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' })
const dayFmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' })
const STATUS_TONE: Record<ReturnType<typeof giftCodeStatus>, Tone> = { Active: 'success', Off: 'warning', Expired: 'warning', 'Used up': 'warning' }
const inputClass = 'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-white outline-none focus:border-blue-400'

/**
 * Admin: make Design Studio gift codes (prompts and free finalizes), see who redeemed each, and turn one off. The full
 * code shows once, when it's made; the list keeps only its last four characters.
 */
export default function AdminGiftCodesPage() {
  const { user } = useAuth()
  const api = useApi()
  const { t } = useI18n()
  const [codes, setCodes] = useState<AdminGiftCode[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [made, setMade] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [prompts, setPrompts] = useState('20')
  const [finalizes, setFinalizes] = useState('0')
  const [maxUses, setMaxUses] = useState('1')
  const [expires, setExpires] = useState('')
  const [note, setNote] = useState('')

  // load isn't memoized (it is a new function each render), so the effect keys on the role, not on load itself
  const load = async () => {
    try {
      setCodes((await api.listGiftCodes()).codes)
    } catch (e) {
      setError((e as Error)?.message ?? t('admin.somethingWrong'))
    }
  }

  useEffect(() => {
    if (user?.role === 'admin') load()
  }, [user?.role]) // eslint-disable-line react-hooks/exhaustive-deps

  if (user?.role !== 'admin') return <p className="text-gray-400">{t('admin.accessRequired')}</p>

  const p = Number(prompts)
  const f = Number(finalizes)
  const m = Number(maxUses)
  const valid = Number.isInteger(p) && p >= 0 && Number.isInteger(f) && f >= 0 && p + f > 0 && Number.isInteger(m) && m >= 1

  const create = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!valid) return
    setBusy(true)
    setError(null)
    try {
      const r = await api.createGiftCode({
        prompts: p, finalizes: f, maxUses: m,
        expiresAt: expires ? `${expires}T23:59:59.999Z` : null,
        note: note.trim() || null,
      })
      setMade(r.code)
      setCopied(false)
      setNote('')
      await load()
    } catch (err) {
      setError((err as { status?: number }).status === 400 ? t('adminStudio.gcBadInput') : (err as Error)?.message ?? t('admin.somethingWrong'))
    } finally {
      setBusy(false)
    }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(made ?? '')
      setCopied(true)
    } catch {
      setError(t('adminStudio.gcCopyErr'))
    }
  }

  const turnOff = async (id: string) => {
    setBusy(true)
    setError(null)
    try {
      await api.disableGiftCode(id)
      await load()
    } catch (err) {
      setError((err as Error)?.message ?? t('admin.somethingWrong'))
    } finally {
      setBusy(false)
    }
  }

  const now = new Date()

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader
        crumbs={[t('admin.crumbSystem'), { label: t('admin.crumbAdmin'), href: '/admin' }, { label: t('adminStudio.crumbStudio'), href: '/admin/studio' }, t('admin.linkGiftCodes')]}
        title={t('admin.linkGiftCodes')}
        subtitle={t('adminStudio.gcSubtitle')}
      />
      {error && <p className="mb-4 text-sm text-red-400" role="alert">{error}</p>}

      <form onSubmit={create} className="mb-8 rounded-lg border border-gray-800 bg-gray-900 p-4">
        <h2 className="mb-3 text-lg font-semibold">{t('adminStudio.gcMakeHeading')}</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block text-sm text-gray-400">{t('adminStudio.gcPrompts')}
            <input type="number" min={0} step={1} value={prompts} onChange={(e) => setPrompts(e.target.value)} className={`mt-1 ${inputClass}`} />
          </label>
          <label className="block text-sm text-gray-400">{t('adminStudio.gcFreeFinalizes')}
            <input type="number" min={0} step={1} value={finalizes} onChange={(e) => setFinalizes(e.target.value)} className={`mt-1 ${inputClass}`} />
          </label>
          <label className="block text-sm text-gray-400">{t('adminStudio.gcUses')}
            <input type="number" min={1} step={1} value={maxUses} onChange={(e) => setMaxUses(e.target.value)} className={`mt-1 ${inputClass}`} />
          </label>
          <label className="block text-sm text-gray-400">{t('adminStudio.gcExpiresOpt')}
            <input type="date" value={expires} onChange={(e) => setExpires(e.target.value)} className={`mt-1 ${inputClass}`} />
          </label>
          <label className="block text-sm text-gray-400 sm:col-span-2">{t('adminStudio.gcNoteOpt')}
            <input type="text" value={note} maxLength={200} placeholder={t('adminStudio.gcNotePlaceholder')} onChange={(e) => setNote(e.target.value)} className={`mt-1 ${inputClass}`} />
          </label>
        </div>
        <div className="mt-4">
          <PrimaryButton type="submit" disabled={busy || !valid}>{busy ? t('adminStudio.gcWorking') : t('adminStudio.gcMakeBtn')}</PrimaryButton>
        </div>
        {made && (
          <div className="mt-4 rounded-md border border-emerald-500/40 p-3" role="status">
            <p className="text-sm text-emerald-200">{t('adminStudio.gcOneTimeNote')}</p>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <code className="select-all break-all rounded bg-gray-950 px-3 py-2 font-mono text-lg">{made}</code>
              <button type="button" onClick={copy} className="rounded-md bg-gray-800 px-3 py-1.5 text-sm hover:bg-gray-700">{copied ? t('adminAdv.copied') : t('adminStudio.gcCopy')}</button>
            </div>
          </div>
        )}
      </form>

      <section aria-labelledby="codes-title">
        <h2 id="codes-title" className="mb-3 text-lg font-semibold">{t('adminStudio.gcCodesHeading')}</h2>
        {!codes ? <Skeleton rows={2} className="h-12" /> : codes.length === 0 ? (
          <p className="text-gray-400">{t('adminStudio.gcEmpty')}</p>
        ) : (
          <TableScroll label={t('admin.linkGiftCodes')} className="rounded-lg border border-gray-800">
            <table className="w-full text-left text-sm">
              <thead className="bg-gray-900 text-xs text-gray-500">
                <tr>
                  {[t('adminWb.colCode'), t('admin.reissueNote'), t('adminStudio.gcPrompts'), t('adminStudio.gcColFinalizes'), t('adminStudio.gcUses'), t('adminStudio.gcColExpires'), t('admin.status'), t('adminStudio.gcColRedeemedBy'), ''].map((h, idx) => <th key={idx} className="px-3 py-2 font-medium">{h}</th>)}
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800">
                {codes.map((c) => {
                  const status = giftCodeStatus(c, now)
                  return (
                    <tr key={c.id} className="align-top">
                      <td className="px-3 py-2 font-mono">…{c.hint}</td>
                      <td className="px-3 py-2 text-gray-300">{c.note ?? '—'}</td>
                      <td className="px-3 py-2">{c.prompts}</td>
                      <td className="px-3 py-2">{c.finalizes}</td>
                      <td className="px-3 py-2">{c.uses} / {c.maxUses}</td>
                      <td className="px-3 py-2">{c.expiresAt ? dayFmt.format(new Date(c.expiresAt)) : t('adminStudio.gcNever')}</td>
                      <td className="px-3 py-2"><Badge tone={STATUS_TONE[status]}>{status}</Badge></td>
                      <td className="px-3 py-2 text-gray-300">
                        {c.redemptions.length === 0 ? '—' : (
                          <ul className="space-y-1">
                            {c.redemptions.map((r, i) => (
                              <li key={i}>{r.name || r.email || t('adminStudio.gcUnknown')}{r.name && r.email ? ` (${r.email})` : ''} <span className="text-xs text-gray-500">{dateFmt.format(new Date(r.at))}</span></li>
                            ))}
                          </ul>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {!c.disabledAt && (
                          <ConfirmAction prompt={t('adminStudio.gcTurnOffPrompt')} confirmLabel={t('adminStudio.gcTurnOff')}
                            onConfirm={() => turnOff(c.id)} disabled={busy}
                            className="rounded-md bg-gray-800 px-3 py-1.5 text-sm hover:bg-gray-700">
                            {t('adminStudio.gcTurnOff')}
                          </ConfirmAction>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </TableScroll>
        )}
      </section>
    </div>
  )
}
