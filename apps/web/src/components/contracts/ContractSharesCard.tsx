'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { useApi } from '@/lib/api'
import {
  shortAddr,
  type ContractShareLinkView,
  type ContractShareRecommendation,
  type ContractSharesResponse,
} from '@/lib/contracts'

export function ContractSharesCard({
  contractId,
  canManage,
  initialShareLink,
  onShareLinkChange,
}: {
  contractId: string
  canManage: boolean
  initialShareLink?: ContractShareLinkView
  onShareLinkChange?: (next: ContractShareLinkView) => void
}) {
  const api = useApi()
  const [data, setData] = useState<ContractSharesResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [identifier, setIdentifier] = useState('')
  const [role, setRole] = useState<'distributor' | 'viewer'>('distributor')
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [shareLink, setShareLink] = useState<ContractShareLinkView>(
    initialShareLink ?? { enabled: false, token: null, role: null, enabledAt: null },
  )
  const [copiedLink, setCopiedLink] = useState(false)

  useEffect(() => {
    if (initialShareLink) setShareLink(initialShareLink)
  }, [initialShareLink])

  const loadShares = useCallback(async () => {
    try {
      setError(null)
      const res = await api.listContractShares(contractId)
      setData(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load shared collaborators.')
    } finally {
      setLoading(false)
    }
  }, [api, contractId])

  useEffect(() => {
    void loadShares()
  }, [loadShares])

  async function handleShareByIdentifier(e: FormEvent) {
    e.preventDefault()
    if (!identifier.trim()) return
    setBusyKey('manual')
    setError(null)
    setNotice(null)
    try {
      const { share } = await api.addContractShare(contractId, {
        identifier: identifier.trim(),
        role,
      })
      setNotice(
        `Shared contract access with ${share.displayName}${share.proofHandle ? ` (@${share.proofHandle})` : ''} as ${share.role === 'distributor' ? 'View & Distribute' : 'View Only'}.`,
      )
      setIdentifier('')
      await loadShares()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to share contract with that user.')
    } finally {
      setBusyKey(null)
    }
  }

  async function handleQuickShareRecommendation(
    rec: ContractShareRecommendation,
    shareRole: 'distributor' | 'viewer' = 'distributor',
  ) {
    setBusyKey(`rec:${rec.userId}`)
    setError(null)
    setNotice(null)
    try {
      await api.addContractShare(contractId, {
        userId: rec.userId,
        role: shareRole,
        matchedWallet: rec.matchedWallet,
      })
      setNotice(
        `Granted ${shareRole === 'distributor' ? 'View & Distribute' : 'View Only'} access to ${rec.displayName}${rec.proofHandle ? ` (@${rec.proofHandle})` : ''}.`,
      )
      await loadShares()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to grant access.')
    } finally {
      setBusyKey(null)
    }
  }

  async function handleUpdateRole(targetUserId: string, nextRole: 'distributor' | 'viewer') {
    setBusyKey(`role:${targetUserId}`)
    setError(null)
    setNotice(null)
    try {
      await api.addContractShare(contractId, { userId: targetUserId, role: nextRole })
      setNotice(`Updated collaborator permission to ${nextRole === 'distributor' ? 'View & Distribute' : 'View Only'}.`)
      await loadShares()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update collaborator role.')
    } finally {
      setBusyKey(null)
    }
  }

  async function handleRevoke(targetUserId: string, displayName: string) {
    setBusyKey(`del:${targetUserId}`)
    setError(null)
    setNotice(null)
    try {
      await api.removeContractShare(contractId, targetUserId)
      setNotice(`Removed shared access for ${displayName}.`)
      await loadShares()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to remove collaborator.')
    } finally {
      setBusyKey(null)
    }
  }

  async function handleEnableOrUpdateShareLink(nextRole: 'viewer' | 'distributor', rotate = false) {
    setBusyKey('share-link')
    setError(null)
    setNotice(null)
    try {
      const res = await api.enableContractShareLink(contractId, { role: nextRole, rotate })
      setShareLink(res.shareLink)
      onShareLinkChange?.(res.shareLink)
      setNotice(
        rotate
          ? 'Rotated public share link — the previous URL no longer works.'
          : `Public share link is active (${nextRole === 'distributor' ? 'View & Distribute' : 'View Only'}).`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update public share link.')
    } finally {
      setBusyKey(null)
    }
  }

  async function handleRevokeShareLink() {
    setBusyKey('share-link')
    setError(null)
    setNotice(null)
    try {
      await api.revokeContractShareLink(contractId)
      const cleared: ContractShareLinkView = { enabled: false, token: null, role: null, enabledAt: null }
      setShareLink(cleared)
      onShareLinkChange?.(cleared)
      setNotice('Revoked public share link.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke public share link.')
    } finally {
      setBusyKey(null)
    }
  }

  const publicShareUrl =
    shareLink.enabled && shareLink.token
      ? `${typeof window !== 'undefined' ? window.location.origin : 'https://virvi.io'}/contracts/share?t=${shareLink.token}`
      : null

  async function copyPublicShareUrl() {
    if (!publicShareUrl) return
    try {
      await navigator.clipboard.writeText(publicShareUrl)
      setCopiedLink(true)
      setTimeout(() => setCopiedLink(false), 1800)
    } catch {
      // ignore clipboard errors
    }
  }

  const shares = data?.shares ?? []
  const pendingRecommendations = (data?.recommendations ?? []).filter((r) => !r.alreadyShared)

  return (
    <section
      aria-labelledby="contract-shares-heading"
      className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6 space-y-5"
    >
      <div>
        <h2 id="contract-shares-heading" className="text-lg font-semibold text-white">
          Collaborators &amp; Shared Access ({shares.length})
        </h2>
        <p className="mt-0.5 text-xs text-gray-400">
          {canManage
            ? 'Share this contract’s details, live balances, and distribution controls with teammates or co-creators. People whose beneficiary wallets match a Virvi account are recommended automatically.'
            : 'People who have been granted shared access to view or distribute this contract.'}
        </p>
      </div>

      {error && (
        <p role="alert" className="rounded-lg border border-red-800 bg-red-950/50 px-3.5 py-2 text-xs text-red-200">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-lg border border-emerald-800 bg-emerald-950/50 px-3.5 py-2 text-xs text-emerald-200">
          {notice}
        </p>
      )}

      {/* Revocable Public Share Link (Owner Only) */}
      {canManage && (
        <div className="rounded-xl border border-indigo-900/70 bg-indigo-950/20 p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-indigo-300">
                Revocable Public Share Link
              </p>
              <p className="mt-0.5 text-[11px] text-gray-300">
                Send a read-only or distribute-enabled link in Discord or email to sponsors, accountants, or collaborators who haven&apos;t signed up on Virvi yet. Rotate or revoke anytime.
              </p>
            </div>
            {!shareLink.enabled ? (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyKey === 'share-link'}
                  onClick={() => handleEnableOrUpdateShareLink('viewer')}
                  className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                >
                  {busyKey === 'share-link' ? 'Creating…' : 'Create View-Only Link'}
                </button>
                <button
                  type="button"
                  disabled={busyKey === 'share-link'}
                  onClick={() => handleEnableOrUpdateShareLink('distributor')}
                  className="rounded-lg border border-indigo-700 bg-indigo-950/70 px-3 py-1.5 text-xs font-semibold text-indigo-200 hover:bg-indigo-900/60 disabled:opacity-50"
                >
                  Create View &amp; Distribute Link
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={busyKey === 'share-link'}
                  onClick={() =>
                    handleEnableOrUpdateShareLink(shareLink.role === 'distributor' ? 'viewer' : 'distributor', false)
                  }
                  className="rounded-lg border border-gray-700 bg-gray-800 px-2.5 py-1 text-[11px] text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                >
                  {shareLink.role === 'distributor' ? 'Switch to View Only' : 'Allow Distribute'}
                </button>
                <button
                  type="button"
                  disabled={busyKey === 'share-link'}
                  onClick={() => handleEnableOrUpdateShareLink(shareLink.role ?? 'viewer', true)}
                  className="rounded-lg border border-gray-700 bg-gray-800 px-2.5 py-1 text-[11px] text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                >
                  Rotate URL
                </button>
                <button
                  type="button"
                  disabled={busyKey === 'share-link'}
                  onClick={handleRevokeShareLink}
                  className="rounded-lg border border-red-900/70 bg-red-950/40 px-2.5 py-1 text-[11px] text-red-200 hover:bg-red-950 disabled:opacity-50"
                >
                  Revoke Link
                </button>
              </div>
            )}
          </div>
          {publicShareUrl && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-indigo-900/60 bg-gray-950/80 px-3 py-2">
              <span className="rounded-full border border-indigo-800 bg-indigo-950/80 px-2 py-0.5 text-[10px] font-semibold text-indigo-200">
                {shareLink.role === 'distributor' ? 'View & Distribute' : 'View Only'}
              </span>
              <code className="min-w-0 flex-1 truncate text-[11px] text-gray-200">{publicShareUrl}</code>
              <button
                type="button"
                onClick={copyPublicShareUrl}
                className="rounded-md bg-indigo-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-indigo-500"
              >
                {copiedLink ? 'Copied!' : 'Copy Link'}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Recommended Collaborators Matched From Beneficiary Wallets */}
      {canManage && pendingRecommendations.length > 0 && (
        <div className="rounded-xl border border-cyan-900/70 bg-cyan-950/20 p-4 space-y-3">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-cyan-300">
              Recommended from Beneficiary Wallets
            </p>
            <p className="mt-0.5 text-[11px] text-gray-300">
              These Virvi members own wallets listed in this contract. Share access in one click so they can track balances and trigger distributions.
            </p>
          </div>
          <div className="space-y-2">
            {pendingRecommendations.map((rec) => {
              const isBusy = busyKey === `rec:${rec.userId}`
              return (
                <div
                  key={rec.userId}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-cyan-900/60 bg-gray-950/70 px-3.5 py-2.5 text-xs"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-white">{rec.displayName}</span>
                      {rec.proofHandle && (
                        <span className="rounded bg-cyan-950/80 px-1.5 py-0.5 font-mono text-[11px] text-cyan-300">
                          @{rec.proofHandle}
                        </span>
                      )}
                      {rec.isPaybackRecipient && (
                        <span className="rounded border border-amber-700/70 bg-amber-950/50 px-1.5 py-0.5 text-[10px] text-amber-200">
                          Pay-Back Recipient
                        </span>
                      )}
                      {rec.sharePercentDisplay && (
                        <span className="font-mono text-[11px] text-gray-300">{rec.sharePercentDisplay}% share</span>
                      )}
                    </div>
                    <p className="mt-0.5 font-mono text-[11px] text-gray-400">
                      Matched wallet: {shortAddr(rec.matchedWallet)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleQuickShareRecommendation(rec, 'distributor')}
                      className="rounded-lg bg-cyan-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-cyan-500 disabled:opacity-50"
                    >
                      {isBusy ? 'Sharing…' : 'Share (View & Distribute)'}
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => handleQuickShareRecommendation(rec, 'viewer')}
                      className="rounded-lg border border-gray-700 bg-gray-800 px-2.5 py-1.5 text-xs text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                    >
                      View Only
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Manual Share Form (Owner Only) */}
      {canManage && (
        <form onSubmit={handleShareByIdentifier} className="grid gap-3 sm:grid-cols-[1fr,180px,auto] items-end text-xs">
          <div>
            <label htmlFor="contract-share-identifier" className="block text-gray-300">
              Share with a Virvi user (@handle, 0x wallet, or email)
            </label>
            <input
              id="contract-share-identifier"
              type="text"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              placeholder="@creator, 0x…, or collaborator@example.com"
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white placeholder-gray-500"
            />
          </div>
          <div>
            <label htmlFor="contract-share-role" className="block text-gray-300">
              Access Level
            </label>
            <select
              id="contract-share-role"
              value={role}
              onChange={(e) => setRole(e.target.value as 'distributor' | 'viewer')}
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-white"
            >
              <option value="distributor">View &amp; Distribute</option>
              <option value="viewer">View Only</option>
            </select>
          </div>
          <button
            type="submit"
            disabled={busyKey === 'manual' || !identifier.trim()}
            className="rounded-lg bg-blue-600 px-4 py-2 font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
          >
            {busyKey === 'manual' ? 'Sharing…' : 'Share Access'}
          </button>
        </form>
      )}

      {/* Current Collaborators List */}
      {loading ? (
        <p className="text-xs text-gray-400">Loading collaborators…</p>
      ) : shares.length === 0 ? (
        <p className="rounded-xl border border-gray-800 bg-gray-950/40 px-4 py-3 text-xs text-gray-400">
          No extra collaborators have been added yet. Listed recipients with linked wallets can always view deployed contracts automatically.
        </p>
      ) : (
        <div className="divide-y divide-gray-800 rounded-xl border border-gray-800 bg-gray-950/60">
          {shares.map((s) => (
            <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-white">{s.displayName}</span>
                  {s.proofHandle && <span className="font-mono text-cyan-300">@{s.proofHandle}</span>}
                  <span
                    className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                      s.role === 'distributor'
                        ? 'border-emerald-800 bg-emerald-950/60 text-emerald-300'
                        : 'border-gray-700 bg-gray-800 text-gray-300'
                    }`}
                  >
                    {s.role === 'distributor' ? 'View & Distribute' : 'View Only'}
                  </span>
                </div>
                {s.matchedWallet && (
                  <p className="mt-0.5 font-mono text-[11px] text-gray-400">
                    Beneficiary wallet: {shortAddr(s.matchedWallet)}
                  </p>
                )}
              </div>
              {canManage && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyKey === `role:${s.userId}`}
                    onClick={() => handleUpdateRole(s.userId, s.role === 'distributor' ? 'viewer' : 'distributor')}
                    className="rounded-lg border border-gray-700 bg-gray-800 px-2.5 py-1 text-[11px] text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                  >
                    {s.role === 'distributor' ? 'Switch to View Only' : 'Allow Distribute'}
                  </button>
                  <button
                    type="button"
                    disabled={busyKey === `del:${s.userId}`}
                    onClick={() => handleRevoke(s.userId, s.displayName)}
                    className="rounded-lg border border-gray-800 bg-gray-950 px-2.5 py-1 text-[11px] text-gray-400 hover:border-red-800 hover:text-red-300 disabled:opacity-50"
                  >
                    Revoke
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
