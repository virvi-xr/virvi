'use client'

import { useState } from 'react'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import {
  sendBrowserDistributeTx,
  shortAddr,
  type PreparedSplitUpdateResponse,
  type SplitContractDetail,
} from '@/lib/contracts'

interface EditRow {
  key: string
  rawInput: string
  address: string
  inputLabel: string
  resolvedSource: 'address' | 'dcl' | 'ens'
  percent: string
  resolving: boolean
  error: string | null
}

function parseBps(raw: string): number | null {
  const s = raw.trim().replace(/%$/, '').trim()
  if (!/^\d+(?:\.\d{1,2})?$/.test(s)) return null
  const [w, f = ''] = s.split('.')
  const bps = Number.parseInt(w, 10) * 100 + Number.parseInt(f.padEnd(2, '0'), 10)
  if (!Number.isSafeInteger(bps) || bps < 1 || bps >= 10_000) return null
  return bps
}

export function MutableSplitEditor({
  contract,
  onSynced,
}: {
  contract: SplitContractDetail
  onSynced: (updated: SplitContractDetail) => void
}) {
  const { t } = useI18n()
  const api = useApi()
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<EditRow[]>(() =>
    contract.recipients.map((r, i) => ({
      key: `${r.id}-${i}`,
      rawInput: r.inputLabel || r.address,
      address: r.address,
      inputLabel: r.inputLabel,
      resolvedSource: r.resolvedSource,
      percent: (r.percentBps / 100).toString(),
      resolving: false,
      error: null,
    })),
  )
  const [prepared, setPrepared] = useState<PreparedSplitUpdateResponse | null>(null)
  const [busy, setBusy] = useState<'prepare' | 'send' | 'sync' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const totalBps = rows.reduce((sum, r) => sum + (parseBps(r.percent) ?? 0), 0)
  const allValid = rows.length >= 2 && totalBps === 10_000 && rows.every((r) => Boolean(r.address) && parseBps(r.percent) !== null)

  async function resolveRow(key: string) {
    const row = rows.find((r) => r.key === key)
    if (!row || !row.rawInput.trim()) return
    setRows((prev) => prev.map((r) => (r.key === key ? { ...r, resolving: true, error: null } : r)))
    try {
      const res = await api.resolveContractRecipient(row.rawInput.trim())
      setRows((prev) =>
        prev.map((r) =>
          r.key === key
            ? {
                ...r,
                address: res.address,
                inputLabel: res.inputLabel,
                resolvedSource: res.resolvedSource,
                resolving: false,
                error: null,
              }
            : r,
        ),
      )
      setPrepared(null)
    } catch (err) {
      setRows((prev) =>
        prev.map((r) =>
          r.key === key
            ? { ...r, resolving: false, error: err instanceof Error ? err.message : t('contracts.mutResolveErr') }
            : r,
        ),
      )
    }
  }

  function buildPayload() {
    return rows.map((r) => ({
      address: r.address,
      percent: r.percent.trim().replace(/%$/, ''),
      inputLabel: r.inputLabel || r.rawInput.trim(),
      resolvedSource: r.resolvedSource,
    }))
  }

  async function handlePrepareAndSend(sendViaWallet: boolean) {
    setError(null)
    setNotice(null)
    setBusy(sendViaWallet ? 'send' : 'prepare')
    try {
      const prep = await api.prepareSplitUpdate(contract.id, buildPayload())
      setPrepared(prep)
      if (sendViaWallet) {
        const { txHash } = await sendBrowserDistributeTx({
          chain: prep.chain,
          contractAddress: prep.to,
          calldata: prep.calldata,
        })
        setNotice(t('contracts.mutTxSubmitted', { tx: shortAddr(txHash) }))
      } else {
        setNotice(t('contracts.mutCalldataPrepared'))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.mutPrepareErr'))
    } finally {
      setBusy(null)
    }
  }

  async function handleSync() {
    setError(null)
    setNotice(null)
    setBusy('sync')
    try {
      const { contract: synced } = await api.syncSplitUpdate(contract.id, buildPayload())
      setPrepared(null)
      setOpen(false)
      setNotice(t('contracts.mutSynced'))
      onSynced(synced)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('contracts.mutSyncErr'))
    } finally {
      setBusy(null)
    }
  }

  return (
    <section
      aria-labelledby="mutable-split-editor-heading"
      className="rounded-2xl border border-amber-800/70 bg-amber-950/20 p-6 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="mutable-split-editor-heading" className="text-base font-semibold text-amber-200">
            {t('contracts.mutTitle')}
          </h2>
          <p className="mt-0.5 text-xs text-amber-100/80">
            {t('contracts.mutControlledBy')}{' '}
            <code className="rounded bg-amber-950/80 px-1.5 py-0.5 font-mono text-[11px] text-amber-200">
              {contract.controllerInputLabel || contract.controllerAddress}
            </code>
            {t('contracts.mutControlledSuffix')} <code className="font-mono">updateSplit()</code>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="rounded-lg border border-amber-700 bg-amber-900/50 px-3.5 py-1.5 text-xs font-semibold text-amber-100 hover:bg-amber-900"
        >
          {open ? t('contracts.mutCloseEditor') : t('contracts.mutUpdateOnChain')}
        </button>
      </div>

      {error && (
        <p role="alert" className="rounded-lg border border-red-800 bg-red-950/60 px-3.5 py-2 text-xs text-red-200">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-lg border border-emerald-800 bg-emerald-950/60 px-3.5 py-2 text-xs text-emerald-200">
          {notice}
        </p>
      )}

      {open && (
        <div className="space-y-4 rounded-xl border border-amber-900/60 bg-gray-950/80 p-4">
          <div className="space-y-2.5">
            {rows.map((row, idx) => (
              <div key={row.key} className="grid gap-2 sm:grid-cols-[1fr,110px,auto] items-start text-xs">
                <div>
                  <input
                    type="text"
                    aria-label={t('contracts.mutRecAria', { n: String(idx + 1) })}
                    value={row.rawInput}
                    onChange={(e) =>
                      setRows((prev) =>
                        prev.map((r) =>
                          r.key === row.key
                            ? { ...r, rawInput: e.target.value, address: /^0x[0-9a-fA-F]{40}$/.test(e.target.value.trim()) ? e.target.value.trim() : '', error: null }
                            : r,
                        ),
                      )
                    }
                    onBlur={() => void resolveRow(row.key)}
                    placeholder={t('contracts.mutRecPlaceholder', { n: String(idx + 1) })}
                    className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-white placeholder-gray-500"
                  />
                  {row.address && (
                    <p className="mt-1 font-mono text-[10px] text-emerald-400">
                      {t('contracts.mutResolved', { addr: row.address })}
                    </p>
                  )}
                  {row.error && <p className="mt-1 text-[10px] text-red-300">{row.error}</p>}
                </div>
                <input
                  type="text"
                  value={row.percent}
                  onChange={(e) => {
                    setRows((prev) => prev.map((r) => (r.key === row.key ? { ...r, percent: e.target.value } : r)))
                    setPrepared(null)
                  }}
                  placeholder="%"
                  aria-label={t('contracts.mutPctAria', { n: String(idx + 1) })}
                  className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 font-mono text-white"
                />
                <button
                  type="button"
                  disabled={rows.length <= 2}
                  onClick={() => {
                    setRows((prev) => prev.filter((r) => r.key !== row.key))
                    setPrepared(null)
                  }}
                  className="rounded-lg border border-gray-800 bg-gray-900 px-2.5 py-2 text-gray-400 hover:text-red-300 disabled:opacity-40"
                >
                  {t('contracts.remove')}
                </button>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <button
              type="button"
              onClick={() =>
                setRows((prev) => [
                  ...prev,
                  {
                    key: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                    rawInput: '',
                    address: '',
                    inputLabel: '',
                    resolvedSource: 'address',
                    percent: '',
                    resolving: false,
                    error: null,
                  },
                ])
              }
              className="rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-gray-200 hover:bg-gray-800"
            >
              {t('contracts.mutAddRecipient')}
            </button>
            <span className={`font-mono font-semibold ${totalBps === 10_000 ? 'text-emerald-300' : 'text-amber-300'}`}>
              {t('contracts.mutTotal', { pct: (totalBps / 100).toFixed(2) })}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-gray-800">
            <button
              type="button"
              disabled={!allValid || busy !== null}
              onClick={() => void handlePrepareAndSend(true)}
              className="rounded-lg bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
            >
              {busy === 'send' ? t('contracts.mutSubmitting') : t('contracts.mutSignUpdate')}
            </button>
            <button
              type="button"
              disabled={!allValid || busy !== null}
              onClick={() => void handlePrepareAndSend(false)}
              className="rounded-lg border border-gray-700 bg-gray-900 px-3.5 py-2 text-xs font-medium text-gray-200 hover:bg-gray-800 disabled:opacity-50"
            >
              {busy === 'prepare' ? t('contracts.mutPreparing') : t('contracts.mutGetSafeCalldata')}
            </button>
            <button
              type="button"
              disabled={!allValid || busy !== null}
              onClick={() => void handleSync()}
              className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {busy === 'sync' ? t('contracts.mutVerifying') : t('contracts.mutVerifySync')}
            </button>
          </div>

          {prepared && (
            <div className="rounded-lg border border-gray-800 bg-gray-900/80 p-3 space-y-1.5 text-[11px] font-mono text-gray-300">
              <p className="font-sans text-xs font-semibold text-gray-200">{t('contracts.mutSafePayload')}</p>
              <p className="break-all">{t('contracts.mutTo', { addr: prepared.to })}</p>
              <p className="break-all">{t('contracts.mutNewSplitHash', { hash: prepared.splitHash })}</p>
              <p className="break-all">{t('contracts.mutData', { data: prepared.calldata })}</p>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
