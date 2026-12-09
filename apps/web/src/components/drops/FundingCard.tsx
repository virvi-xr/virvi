'use client'
import { useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { shortWallet } from '@/lib/studio-people'
import { dropsError, formatPol, fundingLines, polIsZero, sendableWei, type HostGiveaway } from '@/lib/drops'
import { SelectField } from '@/components/ui'

/** Who pays the gas, how far the POL goes, and sending the host's own POL back to one of their verified wallets. */
export function FundingCard({ giveaway: g, disabled, onSent }: { giveaway: HostGiveaway; disabled: boolean; onSent: () => void }) {
  const { t } = useI18n()
  const api = useApi()
  const [wallets, setWallets] = useState<string[] | null>(null)
  const [to, setTo] = useState('')
  const [sending, setSending] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    api.getGiveawaySendBackWallets(g.id)
      .then((d) => { setWallets(d.wallets); setTo((t) => t || d.wallets[0] || '') })
      .catch(() => setWallets([]))
  }, [api, g.id])

  const { lines, warning } = fundingLines(g.funding)
  // What would actually go out: the host's share less the transfer's gas (the server refuses nothing_to_send otherwise)
  const sendable = sendableWei(g.funding)
  const nothing = polIsZero(sendable) || g.funding.held

  const sendBack = async () => {
    if (!to) return
    setSending(true)
    setMessage(null)
    try {
      const r = await api.sendBackGiveaway(g.id, to)
      setMessage({ ok: true, text: t('rewards.sendingPolTo', { amount: formatPol(r.valueWei), wallet: r.toWallet }) })
      onSent()
    } catch (err) {
      setMessage({ ok: false, text: dropsError(err) })
    }
    setSending(false)
  }

  return (
    <section className="rounded-lg border border-gray-800 bg-gray-900 p-4">
      <h2 className="mb-2 text-lg font-semibold">{t('rewards.fundingTitle')}</h2>
      <p className="mb-2 text-sm text-gray-400">{t('rewards.balanceLabel')} <span className="font-mono text-gray-200">{formatPol(g.funding.balanceWei)} POL</span></p>
      {lines.map((l) => <p key={l} className="text-sm text-gray-200">{l}</p>)}
      {warning && <p role="alert" className="mt-2 rounded-md bg-yellow-400/10 px-3 py-2 text-sm text-yellow-300">{warning}</p>}

      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-gray-800 pt-4">
        {wallets && wallets.length === 0 ? (
          <p className="text-sm text-gray-500">{t('rewards.linkWalletSendPol')}</p>
        ) : (
          <>
            <SelectField label={t('rewards.sendToLabel')} value={to} onChange={setTo} className="w-56">
              {(wallets ?? []).map((w) => <option key={w} value={w}>{shortWallet(w)}</option>)}
            </SelectField>
            <button type="button" onClick={sendBack} disabled={nothing || !to || sending || disabled}
              className="rounded-md bg-gray-800 px-4 py-2 text-sm hover:bg-gray-700 disabled:opacity-50">
              {sending ? t('studioTools.sending') : t('rewards.sendBackPol', { amount: formatPol(sendable) })}
            </button>
          </>
        )}
        {message && <p role={message.ok ? 'status' : 'alert'} className={`w-full text-sm ${message.ok ? 'text-green-400' : 'text-red-400'}`}>{message.text}</p>}
      </div>
    </section>
  )
}
