'use client'

import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  ALLOWED_AGENT_DELEGATION_SCOPES,
  type AgentDelegateAlgorithm,
  type AgentDelegationScope,
} from '@virvixr/proof-verify'
import {
  createAgentDelegation,
  listAgentDelegations,
  revokeAgentDelegation,
  setAgentDelegationVisibility,
  type ManagedAgentDelegation,
  type ManagedProofIdentity,
} from '@/lib/proof'

interface Props {
  token: string
  identity: ManagedProofIdentity
  busy: boolean
  setBusy: (busy: boolean) => void
  onError: (msg: string | null) => void
  onNotice: (msg: string | null) => void
}

const SCOPE_LABELS: Record<AgentDelegationScope, string> = {
  'agent:statement': 'Sign attributed statements',
  'agent:scene-assist': 'Assist with scenes & worlds',
  'agent:event-announce': 'Post event announcements',
  'agent:content-draft': 'Draft & publish content',
}

export default function AgentDelegationsPanel({
  token,
  identity,
  busy,
  setBusy,
  onError,
  onNotice,
}: Props) {
  const [delegations, setDelegations] = useState<ManagedAgentDelegation[]>([])
  const [loading, setLoading] = useState(true)
  const [formOpen, setFormOpen] = useState(false)

  const [delegateLabel, setDelegateLabel] = useState('')
  const [scopes, setScopes] = useState<AgentDelegationScope[]>(['agent:statement'])
  const [audience, setAudience] = useState('virvi.io')
  const [ttlDays, setTtlDays] = useState('30')
  const [delegateAlgorithm, setDelegateAlgorithm] = useState<AgentDelegateAlgorithm>('Ed25519')
  const [byoPubKey, setByoPubKey] = useState('')
  const [showPublicly, setShowPublicly] = useState(false)
  const [pqPassphrase, setPqPassphrase] = useState('')

  const [lastBundle, setLastBundle] = useState<{
    filename: string
    content: string
    delegationId: string
  } | null>(null)

  const activePqCred = (identity.credentials ?? []).find(
    (c) => c.status === 'active' && c.kind === 'pq_mldsa',
  )
  const needsPqPassphrase = activePqCred && activePqCred.vaultKdf !== 'webauthn-prf-hkdf-sha384'

  const load = useCallback(async () => {
    try {
      const res = await listAgentDelegations(token, identity.id)
      setDelegations(res.delegations ?? [])
    } catch {
      // Non-blocking
    } finally {
      setLoading(false)
    }
  }, [token, identity.id])

  useEffect(() => {
    void load()
  }, [load])

  function toggleScope(scope: AgentDelegationScope) {
    setScopes((prev) =>
      prev.includes(scope)
        ? prev.length > 1
          ? prev.filter((s) => s !== scope)
          : prev
        : [...prev, scope],
    )
  }

  function downloadBundle(filename: string, content: string) {
    const blob = new Blob([content], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault()
    if (!delegateLabel.trim() || scopes.length === 0) return
    setBusy(true)
    onError(null)
    onNotice(null)
    try {
      const res = await createAgentDelegation({
        token,
        identity,
        delegateLabel: delegateLabel.trim(),
        scopes,
        audience: audience.trim() || '*',
        ttlDays: Number(ttlDays) || 30,
        delegateAlgorithm,
        existingDelegatePublicKey: byoPubKey.trim() || undefined,
        showPublicly,
        pqCredentialId: activePqCred?.id,
        pqPassphrase: pqPassphrase || undefined,
      })
      if (res.bundleJson) {
        const content = JSON.stringify(res.bundleJson, null, 2)
        const slug = delegateLabel.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32) || 'agent'
        const filename = `virvi-agent-${identity.handle}-${slug}.json`
        setLastBundle({ filename, content, delegationId: res.delegation.delegationId })
        downloadBundle(filename, content)
      }
      setDelegateLabel('')
      setByoPubKey('')
      setPqPassphrase('')
      setFormOpen(false)
      onNotice(
        `Authorized AI agent "${res.delegation.delegateLabel}"! It can sign scoped proofs on your behalf, clearly labeled as an AI Agent, and can never escalate to human passkey permissions.`,
      )
      await load()
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to authorize AI agent')
    } finally {
      setBusy(false)
    }
  }

  async function handleTogglePublic(d: ManagedAgentDelegation) {
    setBusy(true)
    onError(null)
    try {
      await setAgentDelegationVisibility(token, identity.id, d.delegationId, !d.showPublicly)
      await load()
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to update agent visibility')
    } finally {
      setBusy(false)
    }
  }

  async function handleRevoke(d: ManagedAgentDelegation) {
    setBusy(true)
    onError(null)
    onNotice(null)
    try {
      await revokeAgentDelegation(token, identity.id, d.delegationId)
      onNotice(`Revoked AI agent "${d.delegateLabel}" immediately.`)
      await load()
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to revoke AI agent')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="rounded-2xl border border-indigo-500/30 bg-indigo-950/15 p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-white">Delegated AI Agent Identities</h3>
            <span className="rounded-full border border-indigo-500/40 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-indigo-200">
              Human-Anchored
            </span>
          </div>
          <p className="mt-1 text-xs leading-relaxed text-gray-300">
            AI agents cannot mint standalone human identities on Virvi Proof. Instead, you can sign a scoped,
            expiring delegation grant (max 90 days, non-delegable) authorizing an AI agent to act on your behalf —
            clearly badged as an <strong>AI Agent</strong> and revocable in one click.
          </p>
        </div>
        <button
          type="button"
          disabled={busy || !activePqCred}
          onClick={() => setFormOpen((v) => !v)}
          className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
        >
          {formOpen ? 'Close' : 'Authorize AI Agent'}
        </button>
      </div>

      {!activePqCred && (
        <div className="rounded-lg border border-amber-500/35 bg-amber-950/20 px-3.5 py-2.5 text-xs text-amber-100">
          Enroll a <strong>Post-Quantum (ML-DSA)</strong> key on this identity above first — agent delegation grants
          are post-quantum signed so they stay verifiable offline long-term.
        </div>
      )}

      {lastBundle && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/25 p-3.5 space-y-2 text-xs text-emerald-100">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <strong>Agent Credential Bundle Ready ({lastBundle.delegationId})</strong>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => downloadBundle(lastBundle.filename, lastBundle.content)}
                className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500"
              >
                Download again
              </button>
              <button
                type="button"
                onClick={() => setLastBundle(null)}
                className="rounded bg-gray-800 px-2.5 py-1 text-[11px] text-gray-300 hover:bg-gray-700"
              >
                Dismiss
              </button>
            </div>
          </div>
          <p className="text-[11px] text-emerald-200/80">
            Virvi never stores the agent&apos;s private key. Give this bundle to your bot or MCP agent so it can sign{' '}
            <code>AgentDelegatedStatement</code> proofs.
          </p>
        </div>
      )}

      {formOpen && activePqCred && (
        <form onSubmit={handleCreate} className="rounded-xl border border-gray-800 bg-gray-950/75 p-4 space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={`agent-label-${identity.id}`} className="block text-xs text-gray-300">
                Agent name
              </label>
              <input
                id={`agent-label-${identity.id}`}
                type="text"
                required
                maxLength={80}
                value={delegateLabel}
                onChange={(e) => setDelegateLabel(e.target.value)}
                placeholder="e.g. Virvi Scene Bot"
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>
            <div>
              <label htmlFor={`agent-aud-${identity.id}`} className="block text-xs text-gray-300">
                Audience / platform
              </label>
              <input
                id={`agent-aud-${identity.id}`}
                type="text"
                maxLength={80}
                value={audience}
                onChange={(e) => setAudience(e.target.value)}
                placeholder="virvi.io, discord, or *"
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs text-white focus:border-indigo-500 focus:outline-none"
              />
            </div>
          </div>

          <fieldset className="space-y-1.5">
            <legend className="text-xs text-gray-300">Allowed scopes (credential &amp; recovery scopes are always forbidden)</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {ALLOWED_AGENT_DELEGATION_SCOPES.map((sc) => (
                <label
                  key={sc}
                  className="flex items-center gap-2 rounded-lg border border-gray-800 bg-gray-900/70 px-3 py-1.5 text-xs text-gray-200"
                >
                  <input
                    type="checkbox"
                    checked={scopes.includes(sc)}
                    onChange={() => toggleScope(sc)}
                    className="rounded border-gray-600 bg-gray-950"
                  />
                  <span>{SCOPE_LABELS[sc]}</span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={`agent-ttl-${identity.id}`} className="block text-xs text-gray-300">
                Grant duration (max 90 days)
              </label>
              <select
                id={`agent-ttl-${identity.id}`}
                value={ttlDays}
                onChange={(e) => setTtlDays(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs text-white"
              >
                <option value="7">7 days</option>
                <option value="30">30 days</option>
                <option value="60">60 days</option>
                <option value="90">90 days (maximum)</option>
              </select>
            </div>
            <div>
              <label htmlFor={`agent-alg-${identity.id}`} className="block text-xs text-gray-300">
                Agent key algorithm
              </label>
              <select
                id={`agent-alg-${identity.id}`}
                value={delegateAlgorithm}
                onChange={(e) => setDelegateAlgorithm(e.target.value as AgentDelegateAlgorithm)}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs text-white"
              >
                <option value="Ed25519">Ed25519 (compact, widely supported)</option>
                <option value="ML-DSA-65">ML-DSA-65 (Post-Quantum)</option>
                <option value="ML-DSA-87">ML-DSA-87 (CNSA 2.0 Post-Quantum)</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor={`agent-pubkey-${identity.id}`} className="block text-xs text-gray-400">
              Optional: bring your own agent public key (base64url) — leave blank to generate a fresh keypair locally
            </label>
            <input
              id={`agent-pubkey-${identity.id}`}
              type="text"
              value={byoPubKey}
              onChange={(e) => setByoPubKey(e.target.value)}
              placeholder="Leave blank to generate & download virvi-agent-bundle.json"
              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 font-mono text-xs text-white placeholder:text-gray-500"
            />
          </div>

          <label className="flex items-start gap-2 text-xs text-gray-300">
            <input
              type="checkbox"
              checked={showPublicly}
              onChange={(e) => setShowPublicly(e.target.checked)}
              className="mt-0.5 rounded border-gray-600 bg-gray-900"
            />
            <span>
              Show this authorized agent publicly on <code>/proof/{identity.handle}</code> (recommended for public
              community/scene bots; leave unchecked for private automation bots)
            </span>
          </label>

          {needsPqPassphrase && (
            <div>
              <label htmlFor={`agent-pq-pass-${identity.id}`} className="block text-xs text-gray-300">
                Post-Quantum vault passphrase (required to sign grant with {activePqCred.label})
              </label>
              <input
                id={`agent-pq-pass-${identity.id}`}
                type="password"
                required
                value={pqPassphrase}
                onChange={(e) => setPqPassphrase(e.target.value)}
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs text-white"
              />
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="rounded-lg border border-gray-700 bg-gray-900 px-3.5 py-1.5 text-xs text-gray-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || !delegateLabel.trim()}
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-40"
            >
              Sign &amp; Authorize Agent
            </button>
          </div>
        </form>
      )}

      {/* Existing Delegations List */}
      {loading ? (
        <p className="text-xs text-gray-500">Loading authorized agents…</p>
      ) : delegations.length === 0 ? (
        <p className="text-xs text-gray-400">No AI agents authorized for this identity yet.</p>
      ) : (
        <div className="space-y-2">
          {delegations.map((d) => {
            const expired = new Date(d.expiresAt).getTime() <= Date.now()
            const active = d.status === 'active' && !expired
            return (
              <div
                key={d.id}
                className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-white">{d.delegateLabel}</span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                        active
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                          : 'border-gray-700 bg-gray-800 text-gray-400'
                      }`}
                    >
                      {d.status === 'revoked' ? 'Revoked' : expired ? 'Expired' : 'Active'}
                    </span>
                    <span className="rounded border border-indigo-500/30 bg-indigo-950/40 px-1.5 py-0.5 font-mono text-[10px] text-indigo-200">
                      {d.delegateAlgorithm}
                    </span>
                    {d.showPublicly && active && (
                      <span className="rounded border border-blue-500/30 bg-blue-950/40 px-1.5 py-0.5 text-[10px] text-blue-200">
                        Public on profile
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-gray-400">
                    Scopes: {d.scopes.join(', ')} · Audience: <code>{d.audience}</code> · Expires{' '}
                    {new Date(d.expiresAt).toLocaleDateString()}
                  </p>
                </div>

                {active && (
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleTogglePublic(d)}
                      className="rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1 text-[11px] text-gray-300 hover:border-gray-500"
                    >
                      {d.showPublicly ? 'Hide from profile' : 'Show on profile'}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRevoke(d)}
                      className="rounded-lg border border-red-800 bg-red-950/40 px-2.5 py-1 text-[11px] font-semibold text-red-200 hover:bg-red-900/50"
                    >
                      Revoke
                    </button>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
