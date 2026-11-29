'use client'
import { useEffect, useState } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { BEAT_CODE_CONSENT_VERSION, beatCodeConsentText } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { signinPath } from '@/lib/landing-route'
import { claimCodeMessage, TICKET_KEY } from '@/lib/beat-claim-code'

type Ticket = { ticket: string; beat: { name: string; description: string; imageUrl: string | null; walletRequired: boolean } }

const store = {
  get: (): Ticket | null => { try { return JSON.parse(sessionStorage.getItem(TICKET_KEY) || 'null') } catch { return null } },
  set: (t: Ticket) => { try { sessionStorage.setItem(TICKET_KEY, JSON.stringify(t)) } catch { /* private mode */ } },
  clear: () => { try { sessionStorage.removeItem(TICKET_KEY) } catch { /* private mode */ } },
}

/** virvi.io/claim (LIV-181): the door's code becomes a 15-minute ticket, kept here across sign-in, then a claim. */
export default function ClaimWithCode() {
  const code = useSearchParams().get('c')
  const router = useRouter()
  const api = useApi()
  const { user, loading } = useAuth()
  const [t, setT] = useState<Ticket | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [agreed, setAgreed] = useState(false)
  const [wallets, setWallets] = useState<string[] | null>(null)
  const [wallet, setWallet] = useState('')
  const [done, setDone] = useState<{ status: 'claimed' | 'waiting'; wallet: string | null } | null>(null)
  const [busy, setBusy] = useState(false)

  // A fresh code from the door: swap it for a ticket now, before signing in can make it expire
  useEffect(() => {
    if (!code) { setT(store.get()); return }
    api.openBeatClaimCode(code)
      .then((r) => { store.set(r); setT(r); router.replace('/claim/') })
      .catch((e: any) => { const kept = store.get(); if (kept) setT(kept); else setError(claimCodeMessage(e?.body?.error, e?.body?.message)) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code])

  const claim = async () => {
    if (!t) return
    setBusy(true)
    setError(null)
    try {
      const r = await api.claimBeatWithTicket(t.ticket, BEAT_CODE_CONSENT_VERSION, wallet || undefined)
      store.clear()
      setDone(r)
    } catch (e: any) {
      if (e?.body?.error === 'choose_wallet' && Array.isArray(e?.body?.wallets)) { setWallets(e.body.wallets); setWallet(e.body.wallets[0]) }
      else setError(claimCodeMessage(e?.body?.error, e?.body?.message))
    } finally {
      setBusy(false)
    }
  }

  const short = (w: string) => `${w.slice(0, 6)}…${w.slice(-4)}`
  return (
    <main className="mx-auto min-h-screen max-w-md bg-gray-950 px-4 py-10 text-gray-100">
      <h1 className="text-2xl font-semibold text-white">Claim your BEAT</h1>
      {!t && !error && <p className="mt-4 text-sm text-gray-400">Loading…</p>}
      {error && <p role="alert" className="mt-4 rounded-md border border-red-500/50 bg-red-950/40 px-4 py-3 text-sm text-red-200">{error}</p>}
      {t && !done && (
        <section className="mt-6 space-y-4">
          <div className="flex items-center gap-4">
            {t.beat.imageUrl && <img src={t.beat.imageUrl} alt="" className="h-20 w-20 rounded-lg object-cover" />}
            <div>
              <p className="text-lg font-semibold text-white">{t.beat.name}</p>
              {t.beat.description && <p className="text-sm text-gray-400">{t.beat.description}</p>}
            </div>
          </div>
          {!loading && !user ? (
            <div className="space-y-2">
              <p className="text-sm text-gray-300">Sign in with a wallet or a Virvi account to claim it. This page keeps your place for 15 minutes.</p>
              <button type="button" onClick={() => router.push(signinPath('/claim/'))} className="w-full rounded-md bg-blue-600 px-4 py-3 text-base font-medium text-white hover:bg-blue-500">Sign in to claim</button>
            </div>
          ) : user ? (
            <div className="space-y-4">
              <label className="flex items-start gap-3 text-sm text-gray-200">
                <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} className="mt-1 accent-blue-500" />
                <span>{beatCodeConsentText(t.beat.name)}</span>
              </label>
              {wallets && (
                <div>
                  <label htmlFor="claim-wallet" className="mb-1 block text-sm text-gray-300">Which wallet gets it?</label>
                  <select id="claim-wallet" value={wallet} onChange={(e) => setWallet(e.target.value)} className="w-full rounded-md border border-gray-700 bg-gray-900 px-3 py-2 text-sm text-white">
                    {wallets.map((w) => <option key={w} value={w}>{short(w)}</option>)}
                  </select>
                </div>
              )}
              <button type="button" disabled={!agreed || busy} onClick={claim} className="w-full rounded-md bg-blue-600 px-4 py-3 text-base font-medium text-white hover:bg-blue-500 disabled:opacity-50">
                {busy ? 'Claiming…' : 'Claim'}
              </button>
            </div>
          ) : null}
        </section>
      )}
      {done && (
        <section role="status" className="mt-6 rounded-xl border-2 border-emerald-500 bg-emerald-950 p-5 text-emerald-100">
          <p className="text-2xl font-bold">Claimed</p>
          <p className="mt-1 text-sm">{done.wallet
            ? `Your BEAT is on its way to ${short(done.wallet)}. It can take a few minutes to arrive.`
            : 'Your BEAT is saved. Link a wallet to your account in Settings and it will be sent there.'}</p>
        </section>
      )}
    </main>
  )
}
