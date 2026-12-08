'use client'

import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react'
import Link from 'next/link'
import { useAuth } from '@/lib/auth'
import { safeHttpUrl } from '@/lib/safe-url'
import {
  attestationLabel,
  bindingKindLabel,
  checkHandleAvailability,
  completeExternalBindingWithAutoStepUp,
  createIdentityWithWebAuthn,
  enrollAdditionalCredential,
  enrollPqCredentialWithStepUp,
  eventLabel,
  fetchLinkedOAuthAccounts,
  generateQuickProof,
  hashFileSha256Hex,
  hashTextSha256Hex,
  listMyIdentities,
  publicManifestDownloadUrl,
  reportCompromisedBindingWithStepUp,
  revokeBindingWithStepUp,
  revokeCredentialWithStepUp,
  setBindingArchived,
  setCredentialArchived,
  startDiscordOAuthLink,
  startExternalBindingWithStepUp,
  storageClassLabel,
  updateIdentityProfileWithStepUp,
  uploadIdentityMedia,
  type AuthenticatorPreference,
  type BindingKind,
  type ManagedProofIdentity,
} from '@/lib/proof'
import type { AllowedPqAlgorithm, ProofSecurityLevel, VirviProofArtifact } from '@virvixr/proof-verify'
import ProfileBannerAvatar from '@/components/proof/ProfileBannerAvatar'
import SecurityPolicyPanel from '@/components/proof/SecurityPolicyPanel'

export default function ProofManageWorkspace({ embedded = false }: { embedded?: boolean }) {
  const { user, token, loading: authLoading } = useAuth()
  const [identities, setIdentities] = useState<ManagedProofIdentity[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Create identity form
  const [handle, setHandle] = useState('')
  const [handleStatus, setHandleStatus] = useState<{ checking: boolean; available?: boolean; reason?: string | null }>({
    checking: false,
  })
  const [displayName, setDisplayName] = useState('')
  const [bio, setBio] = useState('')
  const [credentialLabel, setCredentialLabel] = useState('Primary Passkey')
  const [createAuthPref, setCreateAuthPref] = useState<AuthenticatorPreference>('any')
  const [creating, setCreating] = useState(false)

  // Per-identity action state
  const [busyId, setBusyId] = useState<string | null>(null)
  const [newKeyLabels, setNewKeyLabels] = useState<Record<string, string>>({})
  const [newKeyPrefs, setNewKeyPrefs] = useState<Record<string, AuthenticatorPreference>>({})
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDisplayName, setEditDisplayName] = useState('')
  const [editBio, setEditBio] = useState('')
  const [editAvatarUrl, setEditAvatarUrl] = useState('')
  const [editBannerUrl, setEditBannerUrl] = useState('')
  const [uploadingMedia, setUploadingMedia] = useState<'avatar' | 'banner' | null>(null)
  const [revokeTarget, setRevokeTarget] = useState<{ identityId: string; credentialId: string; label: string } | null>(null)
  const [revokeReason, setRevokeReason] = useState('')
  const [revokeArchive, setRevokeArchive] = useState(false)
  const [quickOpenId, setQuickOpenId] = useState<string | null>(null)
  const [quickRecipient, setQuickRecipient] = useState('')
  const [quickPlatform, setQuickPlatform] = useState('')
  const [quickDescription, setQuickDescription] = useState('')
  const [quickCreateShortLink, setQuickCreateShortLink] = useState(false)
  const [quickSigningMode, setQuickSigningMode] = useState<'v2_hybrid' | 'v2_pq' | 'v1'>('v2_hybrid')
  const [quickPqPassphrase, setQuickPqPassphrase] = useState('')
  const [quickContent, setQuickContent] = useState<{
    sha256: string
    name: string
    type: string
    bytes: number
  } | null>(null)
  const [quickStatement, setQuickStatement] = useState('')
  const [quickOutput, setQuickOutput] = useState<{
    identityId: string
    proof: VirviProofArtifact
    securityLevel?: ProofSecurityLevel | null
    fragmentUrl: string
    shareUrl: string | null
    replayNotice: string
  } | null>(null)
  const [copiedQuick, setCopiedQuick] = useState<string | null>(null)

  // Post-quantum (FIPS 204 ML-DSA) enrollment state (Virvi Proof v2)
  const [pqAlg, setPqAlg] = useState<Record<string, AllowedPqAlgorithm>>({})
  const [pqLabel, setPqLabel] = useState<Record<string, string>>({})
  const [pqWrapMode, setPqWrapMode] = useState<Record<string, 'prf' | 'passphrase'>>({})
  const [pqPassphrase, setPqPassphrase] = useState<Record<string, string>>({})
  const [pqStoreOnServer, setPqStoreOnServer] = useState<Record<string, boolean>>({})
  const [pqAdvancedOpen, setPqAdvancedOpen] = useState<Record<string, boolean>>({})

  // External bindings state (LIV-271)
  const [bindKind, setBindKind] = useState<Record<string, BindingKind>>({})
  const [bindTarget, setBindTarget] = useState<Record<string, string>>({})
  const [pendingBind, setPendingBind] = useState<{
    identityId: string
    stepUpToken?: string
    ceremonyId: string
    kind: BindingKind
    displayLabel: string
    expiresAt?: string
    instructions: Record<string, unknown>
  } | null>(null)
  const [bindProofInput, setBindProofInput] = useState('')
  const [existingXOpen, setExistingXOpen] = useState<Record<string, boolean>>({})
  const [existingXUrl, setExistingXUrl] = useState<Record<string, string>>({})
  const [linkedDiscord, setLinkedDiscord] = useState<{ id: string; username: string | null } | null>(null)
  const [discordOAuthEnabled, setDiscordOAuthEnabled] = useState(false)
  const [linkingDiscord, setLinkingDiscord] = useState(false)
  const [compromiseTarget, setCompromiseTarget] = useState<{
    identityId: string
    bindingId: string
    label: string
    kind: BindingKind
  } | null>(null)
  const [compromiseNote, setCompromiseNote] = useState('')
  const [compromiseReissueId, setCompromiseReissueId] = useState('')

  const refresh = useCallback(async () => {
    if (!token) return
    setLoading(true)
    setError(null)
    try {
      const data = await listMyIdentities(token)
      setIdentities(data.identities)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Virvi Proof identities')
    } finally {
      setLoading(false)
    }
  }, [token])

  useEffect(() => {
    if (!authLoading && token && user && !user.trial) {
      void refresh()
    }
  }, [authLoading, token, user, refresh])

  useEffect(() => {
    const clean = handle.trim()
    if (!clean) {
      setHandleStatus({ checking: false })
      return
    }
    const timer = setTimeout(() => {
      setHandleStatus({ checking: true })
      checkHandleAvailability(clean)
        .then((res) => setHandleStatus({ checking: false, available: res.available, reason: res.reason }))
        .catch(() => setHandleStatus({ checking: false }))
    }, 250)
    return () => clearTimeout(timer)
  }, [handle])

  async function handleCreateIdentity(e: FormEvent) {
    e.preventDefault()
    if (!token) return
    setCreating(true)
    setError(null)
    setNotice(null)
    try {
      const created = await createIdentityWithWebAuthn(token, {
        handle: handle.trim(),
        displayName: displayName.trim(),
        bio: bio.trim(),
        credentialLabel: credentialLabel.trim() || 'Primary Passkey',
        authenticatorPreference: createAuthPref,
      })
      setHandle('')
      setDisplayName('')
      setBio('')
      setCredentialLabel('Primary Passkey')
      setNotice(`Identity @${created.identity.handle} created with genesis signing key.`)
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create identity')
    } finally {
      setCreating(false)
    }
  }

  async function handleEnrollKey(identityId: string) {
    if (!token) return
    const pref = newKeyPrefs[identityId] ?? 'security_key'
    const defaultLabel = pref === 'security_key' ? 'Hardware Security Key (YubiKey)' : 'Additional Passkey'
    const label = (newKeyLabels[identityId] || '').trim() || defaultLabel
    setBusyId(identityId)
    setError(null)
    setNotice(null)
    try {
      await enrollAdditionalCredential(token, identityId, label, pref)
      setNewKeyLabels((prev) => ({ ...prev, [identityId]: '' }))
      setNotice(`Enrolled "${label}" after fresh WebAuthn verification and recorded it in the SHA-384 continuity log.`)
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to enroll credential')
    } finally {
      setBusyId(null)
    }
  }

  async function handleConfirmRevoke(e: FormEvent) {
    e.preventDefault()
    if (!token || !revokeTarget) return
    setBusyId(revokeTarget.identityId)
    setError(null)
    setNotice(null)
    try {
      await revokeCredentialWithStepUp(
        token,
        revokeTarget.identityId,
        revokeTarget.credentialId,
        revokeReason.trim() || 'Revoked by identity controller',
        revokeArchive,
      )
      setNotice(
        revokeArchive
          ? `Revoked and archived "${revokeTarget.label}" (hidden from public profile cards; preserved in manifest.json and the SHA-384 continuity log).`
          : `Revoked "${revokeTarget.label}" and appended a signed revocation event to the continuity log.`,
      )
      setRevokeTarget(null)
      setRevokeReason('')
      setRevokeArchive(false)
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke credential')
    } finally {
      setBusyId(null)
    }
  }

  async function handleToggleCredentialArchive(
    identityId: string,
    credentialId: string,
    label: string,
    archived: boolean,
  ) {
    if (!token) return
    setBusyId(identityId)
    setError(null)
    setNotice(null)
    try {
      await setCredentialArchived(token, identityId, credentialId, archived)
      setNotice(
        archived
          ? `Archived "${label}" from your public profile cards (still preserved in manifest.json and the SHA-384 continuity log).`
          : `Restored "${label}" to your public profile's Revoked Credentials section.`,
      )
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update credential archive state')
    } finally {
      setBusyId(null)
    }
  }

  async function handleSaveProfile(e: FormEvent, identityId: string) {
    e.preventDefault()
    if (!token) return
    setBusyId(identityId)
    setError(null)
    setNotice(null)
    try {
      await updateIdentityProfileWithStepUp(token, identityId, {
        displayName: editDisplayName.trim(),
        bio: editBio.trim(),
        avatarUrl: editAvatarUrl.trim() || null,
        bannerUrl: editBannerUrl.trim() || null,
      })
      setEditingId(null)
      setNotice('Profile, avatar, and banner updated after fresh WebAuthn user verification.')
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update profile')
    } finally {
      setBusyId(null)
    }
  }

  async function handleMediaUpload(
    identityId: string,
    kind: 'avatar' | 'banner',
    e: ChangeEvent<HTMLInputElement>,
  ) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !token) return
    setUploadingMedia(kind)
    setError(null)
    try {
      const uploaded = await uploadIdentityMedia(token, identityId, kind, file)
      if (kind === 'avatar') setEditAvatarUrl(uploaded.url)
      else setEditBannerUrl(uploaded.url)
      setNotice(
        `Uploaded ${kind} (${uploaded.width}×${uploaded.height} WebP, EXIF metadata stripped). Click "Verify Key & Save Profile" below to publish it.`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : `Unable to upload ${kind}`)
    } finally {
      setUploadingMedia(null)
    }
  }

  async function handleEnrollPqKey(identityId: string) {
    if (!token) return
    const algorithm = pqAlg[identityId] ?? 'ML-DSA-65'
    const label = (pqLabel[identityId] ?? '').trim() || `Quantum-Safe Key (${algorithm})`
    const wrapMode = pqWrapMode[identityId] ?? 'prf'
    const passphrase = pqPassphrase[identityId] ?? ''
    const storeVaultOnServer = pqStoreOnServer[identityId] ?? true
    setBusyId(identityId)
    setError(null)
    setNotice(null)
    try {
      const res = await enrollPqCredentialWithStepUp(token, identityId, {
        algorithm,
        label,
        wrapMode,
        passphrase: passphrase || undefined,
        storeVaultOnServer,
      })
      setPqLabel((prev) => ({ ...prev, [identityId]: '' }))
      setPqPassphrase((prev) => ({ ...prev, [identityId]: '' }))
      const unlockMethod =
        res.usedKdf === 'webauthn-prf-hkdf-sha384'
          ? 'your passkey (1-tap unlock)'
          : 'your passphrase'
      setNotice(
        `Quantum-safe protection is on! "${label}" is locked with ${unlockMethod} — Virvi can never read your private key, and future proofs will automatically be quantum-safe.`,
      )
      await refresh()
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to turn on quantum-safe protection'
      if (wrapMode === 'prf' && /PRF/i.test(msg)) {
        setPqWrapMode((prev) => ({ ...prev, [identityId]: 'passphrase' }))
        setError(
          "Your browser or passkey doesn't support 1-tap unlock for quantum-safe keys yet. Choose a passphrase below instead, then click the button again.",
        )
      } else {
        setError(msg)
      }
    } finally {
      setBusyId(null)
    }
  }

  async function handleGenerateQuickProof(e: FormEvent, ident: ManagedProofIdentity) {
    e.preventDefault()
    if (!token) return
    const identityId = ident.id
    const activePqCreds = ident.credentials.filter((c) => c.status === 'active' && c.kind === 'pq_mldsa')
    const hasPq = activePqCreds.length > 0
    const effectiveMode =
      !hasPq ? 'v1' : ident.policy?.requirePostQuantumProofs && quickSigningMode === 'v1' ? 'v2_hybrid' : quickSigningMode
    setBusyId(identityId)
    setError(null)
    setNotice(null)
    try {
      const issued = await generateQuickProof(token, {
        identityId,
        purpose: quickContent ? 'content-authenticity' : undefined,
        recipient: quickRecipient.trim() || undefined,
        platform: quickPlatform.trim() || undefined,
        description: quickDescription.trim() || undefined,
        ...(quickContent
          ? {
              contentSha256: quickContent.sha256,
              contentName: quickContent.name || undefined,
              contentType: quickContent.type || undefined,
              contentBytes: quickContent.bytes,
            }
          : {}),
        ttlSeconds: 300,
        createShortLink: quickCreateShortLink,
        ...(effectiveMode === 'v2_hybrid'
          ? { version: 2 as const, signatureType: 'hybrid' as const, pqPassphrase: quickPqPassphrase || undefined }
          : effectiveMode === 'v2_pq'
            ? { version: 2 as const, signatureType: 'pq' as const, pqPassphrase: quickPqPassphrase || undefined }
            : { version: 1 as const }),
      })
      setQuickOutput({
        identityId,
        proof: issued.proof,
        securityLevel: issued.securityLevel,
        fragmentUrl: issued.fragmentUrl,
        shareUrl: issued.shareUrl,
        replayNotice: issued.replayNotice,
      })
      setQuickPqPassphrase('')
      setNotice(
        issued.proof.version === 2
          ? `Signed Virvi Proof v2 (${issued.securityLevel === 'hybrid_pq' ? 'Hybrid WebAuthn + FIPS 204 ML-DSA' : 'Post-Quantum FIPS 204 ML-DSA'}) — valid 5 minutes.`
          : 'Signed Quick Proof v1 (valid 5 minutes) with fresh WebAuthn user verification.',
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate Quick Proof')
    } finally {
      setBusyId(null)
    }
  }

  function copyQuickValue(key: string, text: string) {
    if (typeof navigator === 'undefined' || !navigator.clipboard) return
    navigator.clipboard.writeText(text).then(() => {
      setCopiedQuick(key)
      setTimeout(() => setCopiedQuick((prev) => (prev === key ? null : prev)), 2000)
    }).catch(() => {})
  }

  function downloadProofFile(proof: VirviProofArtifact) {
    const blob = new Blob([JSON.stringify(proof, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `virvi-proof-${proof.handle || proof.proofId}.virviproof.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  useEffect(() => {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const linked = params.get('discord_linked')
    const discordUser = params.get('discord_user')
    const discordErr = params.get('discord_error')
    if (linked === '1') {
      setNotice(
        discordUser
          ? `Discord (@${discordUser}) is now linked to your Virvi account! Choose "Discord (Linked OAuth)" below and click Step-Up & Start Binding to attach it to your Virvi Proof identity.`
          : 'Discord is now linked to your Virvi account! Choose "Discord (Linked OAuth)" below and click Step-Up & Start Binding.',
      )
    } else if (discordErr) {
      setError(
        discordErr === 'already_linked'
          ? 'That Discord account is already linked to a different Virvi account.'
          : `Unable to link Discord (${discordErr}). Please try again.`,
      )
    }
    if (linked || discordErr) {
      params.delete('discord_linked')
      params.delete('discord_user')
      params.delete('discord_error')
      const qs = params.toString()
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`)
    }
  }, [])

  useEffect(() => {
    if (!token) return
    fetchLinkedOAuthAccounts(token)
      .then((res) => {
        setLinkedDiscord(res.discord)
        setDiscordOAuthEnabled(res.providers.discord)
      })
      .catch(() => {})
  }, [token])

  async function handleLinkDiscordOAuth() {
    if (!token) return
    setLinkingDiscord(true)
    setError(null)
    try {
      const url = await startDiscordOAuthLink(token, '/proof/manage/')
      window.location.href = url
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start Discord OAuth link')
      setLinkingDiscord(false)
    }
  }

  async function handleStartBinding(e: FormEvent, identityId: string) {
    e.preventDefault()
    if (!token) return
    const kind = bindKind[identityId] ?? 'ethereum'
    const target = (bindTarget[identityId] ?? '').trim()
    setBusyId(identityId)
    setError(null)
    setNotice(null)
    try {
      const started = await startExternalBindingWithStepUp(token, identityId, kind, target)
      setPendingBind({
        identityId,
        stepUpToken: started.stepUpToken,
        ceremonyId: started.ceremonyId,
        kind: started.kind,
        displayLabel: started.displayLabel,
        expiresAt: started.expiresAt,
        instructions: started.instructions,
      })
      setBindProofInput('')
      setNotice(`WebAuthn verified! Complete the ${bindingKindLabel(started.kind)} proof step below.`)
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start external binding')
    } finally {
      setBusyId(null)
    }
  }

  async function handleSignSiweInWallet() {
    if (!pendingBind || pendingBind.kind !== 'ethereum') return
    const eth = (window as unknown as { ethereum?: { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> } }).ethereum
    if (!eth) {
      setError('No browser Ethereum wallet detected — sign the SIWE message externally and paste the 0x signature below.')
      return
    }
    try {
      const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as string[]
      const msg = String(pendingBind.instructions.siweMessage || '')
      const sig = (await eth.request({ method: 'personal_sign', params: [msg, accounts[0]] })) as string
      setBindProofInput(sig)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Wallet signing cancelled')
    }
  }

  async function handleCompleteBinding(e: FormEvent) {
    e.preventDefault()
    if (!token || !pendingBind) return
    setBusyId(pendingBind.identityId)
    setError(null)
    setNotice(null)
    try {
      const res = await completeExternalBindingWithAutoStepUp(token, pendingBind.identityId, {
        ceremonyId: pendingBind.ceremonyId,
        stepUpToken: pendingBind.stepUpToken,
        ...(pendingBind.kind === 'ethereum'
          ? { signature: bindProofInput.trim(), message: String(pendingBind.instructions.siweMessage || '') }
          : {}),
        ...(pendingBind.kind === 'github' || pendingBind.kind === 'x'
          ? { proofUrl: bindProofInput.trim() }
          : {}),
      })
      setPendingBind(null)
      setBindProofInput('')
      setNotice(
        res.disputed
          ? `Recorded DISPUTED binding for ${res.binding.displayLabel}: another established identity already claims or reported this account compromised.`
          : `Verified and bound ${res.binding.displayLabel} to your Virvi Proof identity.`,
      )
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify external account binding')
    } finally {
      setBusyId(null)
    }
  }

  async function handleLinkExistingXPost(e: FormEvent, identityId: string) {
    e.preventDefault()
    if (!token) return
    const url = (existingXUrl[identityId] ?? '').trim()
    if (!url) {
      setError('Paste the URL of the public X post containing your Virvi Proof verification token.')
      return
    }
    setBusyId(identityId)
    setError(null)
    setNotice(null)
    try {
      const res = await completeExternalBindingWithAutoStepUp(token, identityId, {
        proofUrl: url,
      })
      setExistingXUrl((prev) => ({ ...prev, [identityId]: '' }))
      setExistingXOpen((prev) => ({ ...prev, [identityId]: false }))
      setPendingBind((prev) => (prev?.identityId === identityId && prev.kind === 'x' ? null : prev))
      setNotice(
        res.disputed
          ? `Recorded DISPUTED binding for ${res.binding.displayLabel}: another established identity already claims or reported this account compromised.`
          : `Verified and bound ${res.binding.displayLabel} from your existing X post.`,
      )
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify existing X post')
    } finally {
      setBusyId(null)
    }
  }

  async function handleRevokeBinding(identityId: string, bindingId: string, label: string) {
    if (!token) return
    setBusyId(identityId)
    setError(null)
    setNotice(null)
    try {
      await revokeBindingWithStepUp(token, identityId, bindingId, 'Unbound by identity controller')
      setNotice(`Unbound ${label} after fresh WebAuthn verification (historical record preserved). You can archive it to hide it from your public profile cards.`)
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to revoke binding')
    } finally {
      setBusyId(null)
    }
  }

  async function handleToggleBindingArchive(
    identityId: string,
    bindingId: string,
    label: string,
    archived: boolean,
  ) {
    if (!token) return
    setBusyId(identityId)
    setError(null)
    setNotice(null)
    try {
      await setBindingArchived(token, identityId, bindingId, archived)
      setNotice(
        archived
          ? `Archived ${label} from your public profile cards (still preserved in manifest.json and the SHA-384 continuity log).`
          : `Restored ${label} to your public profile's External Account Bindings list.`,
      )
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update binding archive state')
    } finally {
      setBusyId(null)
    }
  }

  async function handleConfirmCompromise(e: FormEvent) {
    e.preventDefault()
    if (!token || !compromiseTarget) return
    setBusyId(compromiseTarget.identityId)
    setError(null)
    setNotice(null)
    try {
      await reportCompromisedBindingWithStepUp(
        token,
        compromiseTarget.identityId,
        compromiseTarget.bindingId,
        compromiseNote.trim() || 'Controller reported wallet/account compromised',
        compromiseReissueId.trim() || undefined,
      )
      setNotice(`Published signed Compromised Account Report for ${compromiseTarget.label}.`)
      setCompromiseTarget(null)
      setCompromiseNote('')
      setCompromiseReissueId('')
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to publish compromised report')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className={embedded ? 'max-w-5xl' : 'mx-auto max-w-4xl'}>
      {!embedded && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-4 text-sm text-gray-400">
              <Link href="/proof/" className="hover:text-white">
                ← Virvi Proof
              </Link>
              <Link href="/trust/" className="hover:text-white">
                Virvi Trust
              </Link>
            </div>
            <Link href="/settings/" className="text-sm text-gray-400 hover:text-white">
              Virvi Account Settings
            </Link>
          </div>

          <header className="mt-6">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-3xl font-bold tracking-tight text-white">Manage Virvi Proof Identities</h1>
              <span className="rounded-full border border-emerald-700/80 bg-emerald-950/70 px-3 py-0.5 text-xs font-semibold text-emerald-300">
                Free for everyone
              </span>
            </div>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-gray-400">
              Virvi Proof is free for everyone — no subscription, wallet, or paid plan required. Create pseudonymous or
              public identities backed by passkeys or FIDO2 security keys. Your Virvi session lets you view this
              dashboard, while every sensitive action requires fresh biometric or PIN verification from an enrolled
              signing key.
            </p>
          </header>
        </>
      )}

        {authLoading && (
          <div className="mt-8 rounded-xl border border-gray-800 bg-gray-900/50 p-6 text-sm text-gray-400">
            Checking session…
          </div>
        )}

        {!authLoading && (!user || !token || user.trial) && (
          <div className="mt-8 rounded-xl border border-gray-800 bg-gray-900/70 p-6">
            <h2 className="text-lg font-semibold text-white">Sign in to manage identities</h2>
            <p className="mt-2 text-sm text-gray-400">
              Anyone can view public profiles and download key manifests without an account. Sign in to a Virvi account
              to register or manage your own Virvi Proof identities.
            </p>
            <Link
              href="/signin/?next=/proof/manage/"
              className="mt-4 inline-block rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500"
            >
              Sign in to Virvi
            </Link>
          </div>
        )}

        {!authLoading && user && token && !user.trial && (
          <>
            {error && (
              <div
                role="alert"
                className="mt-6 rounded-xl border border-red-800 bg-red-950/60 p-4 text-sm text-red-200"
              >
                {error}
              </div>
            )}
            {notice && (
              <div
                role="status"
                className="mt-6 rounded-xl border border-emerald-800 bg-emerald-950/50 p-4 text-sm text-emerald-200"
              >
                {notice}
              </div>
            )}

            {/* Existing Identities */}
            <section className="mt-8 space-y-6">
              <h2 className="text-lg font-semibold text-white">
                Your Identities {loading ? '…' : `(${identities.length})`}
              </h2>

              {!loading && identities.length === 0 && (
                <div className="rounded-xl border border-gray-800 bg-gray-900/40 p-6 text-sm text-gray-400">
                  You have not created a Virvi Proof identity yet. Use the form below to register your first persistent
                  identity with Face ID, Touch ID, Windows Hello, an Android passkey, or a hardware security key.
                </div>
              )}

              {identities.map((ident) => {
                const activeCreds = ident.credentials.filter((c) => c.status === 'active')
                const revokedCreds = ident.credentials.filter((c) => c.status !== 'active')
                const archivedCredCount = revokedCreds.filter((c) => Boolean(c.archivedAt)).length
                const isBusy = busyId === ident.id
                return (
                  <article
                    key={ident.id}
                    className="overflow-hidden rounded-2xl border border-gray-800 bg-gray-900/70"
                  >
                    <ProfileBannerAvatar
                      displayName={ident.displayName}
                      handle={ident.handle}
                      avatarUrl={ident.avatarUrl}
                      bannerUrl={ident.bannerUrl}
                      compact
                    />
                    <div className="px-6 pb-6 pt-3">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-xl font-bold text-white">{ident.displayName}</h3>
                          <span className="rounded-full border border-gray-700 bg-gray-800 px-2.5 py-0.5 font-mono text-xs text-gray-300">
                            @{ident.handle}
                          </span>
                          <span className="rounded-full border border-emerald-800 bg-emerald-950 px-2 py-0.5 text-[11px] text-emerald-300">
                            {ident.chainIntegrity.valid ? 'SHA-384 Chain OK' : 'Chain Warning'}
                          </span>
                        </div>
                        {ident.bio && <p className="mt-2 text-sm text-gray-300">{ident.bio}</p>}
                        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs text-gray-400">
                          <span>{ident.urn}</span>
                          <span className="text-blue-300">{ident.shortGenesisFingerprint}</span>
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (quickOpenId === ident.id) {
                              setQuickOpenId(null)
                            } else {
                              setQuickOpenId(ident.id)
                              setQuickRecipient('')
                              setQuickPlatform('')
                              setQuickDescription('')
                              setQuickCreateShortLink(false)
                            }
                          }}
                          className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
                        >
                          {quickOpenId === ident.id ? 'Close Quick Proof' : 'Generate Quick Proof'}
                        </button>
                        <Link
                          href={`/proof/${encodeURIComponent(ident.handle)}/`}
                          className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-gray-700"
                        >
                          View Public Profile
                        </Link>
                        <a
                          href={publicManifestDownloadUrl(ident.handle)}
                          className="rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 text-xs font-medium text-gray-300 hover:bg-gray-800"
                        >
                          Manifest JSON
                        </a>
                        <button
                          type="button"
                          onClick={() => {
                            if (editingId === ident.id) {
                              setEditingId(null)
                            } else {
                              setEditingId(ident.id)
                              setEditDisplayName(ident.displayName)
                              setEditBio(ident.bio)
                              setEditAvatarUrl(ident.avatarUrl ?? '')
                              setEditBannerUrl(ident.bannerUrl ?? '')
                            }
                          }}
                          className="rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 text-xs font-medium text-gray-300 hover:bg-gray-800"
                        >
                          {editingId === ident.id ? 'Cancel Edit' : 'Edit Profile'}
                        </button>
                      </div>
                    </div>

                    {quickOpenId === ident.id && (() => {
                      const activePqCreds = activeCreds.filter((c) => c.kind === 'pq_mldsa')
                      const primaryPq = activePqCreds[activePqCreds.length - 1]
                      const hasPq = activePqCreds.length > 0
                      const policyRequiresPq = Boolean(ident.policy?.requirePostQuantumProofs)
                      const effectiveQuickMode =
                        !hasPq ? 'v1' : policyRequiresPq && quickSigningMode === 'v1' ? 'v2_hybrid' : quickSigningMode
                      const needsPqPassphrase =
                        hasPq && effectiveQuickMode !== 'v1' && primaryPq?.vaultKdf !== 'webauthn-prf-hkdf-sha384'
                      return (
                      <form
                        onSubmit={(e) => handleGenerateQuickProof(e, ident)}
                        className="mt-4 space-y-3 rounded-xl border border-blue-900/70 bg-blue-950/20 p-4"
                      >
                        <div>
                          <h4 className="text-sm font-semibold text-white">Generate Quick Proof (5-minute validity)</h4>
                          <p className="mt-1 text-xs text-amber-300">
                            Heads up: Quick Proofs are replayable by anyone holding the artifact during its 5-minute
                            window. For live conversation confirmation, use a Live Challenge Proof.
                          </p>
                        </div>
                        {hasPq && (
                          <div className="rounded-lg border border-purple-800/70 bg-purple-950/30 p-3 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <label htmlFor={`qp-mode-${ident.id}`} className="text-xs font-semibold text-purple-200">
                                Signature Protection
                              </label>
                              <span className="rounded-full border border-purple-700 bg-purple-900/50 px-2 py-0.5 text-[10px] font-semibold text-purple-200">
                                {primaryPq.vaultKdf === 'webauthn-prf-hkdf-sha384'
                                  ? '1-Tap Quantum-Safe Ready'
                                  : 'Passphrase-Locked'}
                              </span>
                            </div>
                            <select
                              id={`qp-mode-${ident.id}`}
                              value={effectiveQuickMode}
                              onChange={(e) => setQuickSigningMode(e.target.value as 'v2_hybrid' | 'v2_pq' | 'v1')}
                              className="w-full rounded-lg border border-purple-800/80 bg-gray-950 px-3 py-1.5 text-xs text-white"
                            >
                              <option value="v2_hybrid">
                                Quantum-Safe + Passkey — Recommended (v2 · {primaryPq.algorithm})
                              </option>
                              {primaryPq.vaultKdf !== 'webauthn-prf-hkdf-sha384' && (
                                <option value="v2_pq">
                                  Quantum-Safe Key Only (v2 · {primaryPq.algorithm})
                                </option>
                              )}
                              {!policyRequiresPq && (
                                <option value="v1">Standard Passkey Only (Older v1 format)</option>
                              )}
                            </select>
                            {needsPqPassphrase && (
                              <div>
                                <label htmlFor={`qp-pq-pass-${ident.id}`} className="block text-[11px] text-purple-200">
                                  Quantum-Safe Passphrase (unlocks &ldquo;{primaryPq.label}&rdquo; on this device)
                                </label>
                                <input
                                  id={`qp-pq-pass-${ident.id}`}
                                  type="password"
                                  value={quickPqPassphrase}
                                  onChange={(e) => setQuickPqPassphrase(e.target.value)}
                                  placeholder="Enter your quantum-safe passphrase"
                                  className="mt-1 w-full rounded-lg border border-purple-800/80 bg-gray-950 px-3 py-1.5 text-xs text-white"
                                />
                              </div>
                            )}
                          </div>
                        )}
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div>
                            <label htmlFor={`qp-recipient-${ident.id}`} className="block text-xs text-gray-300">
                              Optional Recipient
                            </label>
                            <input
                              id={`qp-recipient-${ident.id}`}
                              type="text"
                              maxLength={160}
                              value={quickRecipient}
                              onChange={(e) => setQuickRecipient(e.target.value)}
                              placeholder="e.g. @alice on Discord"
                              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white"
                            />
                          </div>
                          <div>
                            <label htmlFor={`qp-platform-${ident.id}`} className="block text-xs text-gray-300">
                              Optional Platform
                            </label>
                            <input
                              id={`qp-platform-${ident.id}`}
                              type="text"
                              maxLength={64}
                              value={quickPlatform}
                              onChange={(e) => setQuickPlatform(e.target.value)}
                              placeholder="e.g. decentraland, discord, email"
                              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white"
                            />
                          </div>
                        </div>
                        <div>
                          <label htmlFor={`qp-desc-${ident.id}`} className="block text-xs text-gray-300">
                            Optional Context Note (cryptographically bound to signature)
                          </label>
                          <input
                            id={`qp-desc-${ident.id}`}
                            type="text"
                            maxLength={240}
                            value={quickDescription}
                            onChange={(e) => setQuickDescription(e.target.value)}
                            placeholder="e.g. Confirming my identity for event partnership"
                            className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white"
                          />
                        </div>
                        <div className="rounded-lg border border-gray-800 bg-gray-900/60 p-3 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-medium text-gray-200">
                              Optional Content Authenticity Hash (SHA-256, computed locally in your browser)
                            </span>
                            {quickContent && (
                              <button
                                type="button"
                                onClick={() => {
                                  setQuickContent(null)
                                  setQuickStatement('')
                                }}
                                className="text-[11px] text-gray-400 underline hover:text-white"
                              >
                                Clear attached hash
                              </button>
                            )}
                          </div>
                          <div className="grid gap-2 sm:grid-cols-2">
                            <div>
                              <label htmlFor={`qp-file-${ident.id}`} className="block text-[11px] text-gray-400">
                                Hash any local file (GLB, image, audio, PDF, release — never uploaded)
                              </label>
                              <input
                                id={`qp-file-${ident.id}`}
                                type="file"
                                onChange={async (e) => {
                                  const file = e.target.files?.[0]
                                  if (!file) return
                                  const sha256 = await hashFileSha256Hex(file)
                                  setQuickStatement('')
                                  setQuickContent({
                                    sha256,
                                    name: file.name.slice(0, 160),
                                    type: file.type || 'application/octet-stream',
                                    bytes: file.size,
                                  })
                                }}
                                className="mt-1 block w-full text-[11px] text-gray-300 file:mr-2 file:rounded file:border-0 file:bg-gray-800 file:px-2.5 file:py-1 file:text-[11px] file:text-white hover:file:bg-gray-700"
                              />
                            </div>
                            <div>
                              <label htmlFor={`qp-stmt-${ident.id}`} className="block text-[11px] text-gray-400">
                                Or hash an exact text statement (UTF-8)
                              </label>
                              <input
                                id={`qp-stmt-${ident.id}`}
                                type="text"
                                value={quickStatement}
                                onChange={async (e) => {
                                  const val = e.target.value
                                  setQuickStatement(val)
                                  if (!val) {
                                    setQuickContent(null)
                                    return
                                  }
                                  const sha256 = await hashTextSha256Hex(val)
                                  setQuickContent({
                                    sha256,
                                    name: 'statement.txt',
                                    type: 'text/plain; charset=utf-8',
                                    bytes: new TextEncoder().encode(val).byteLength,
                                  })
                                }}
                                placeholder="Paste exact announcement or statement…"
                                className="mt-1 w-full rounded border border-gray-700 bg-gray-950 px-2.5 py-1 text-xs text-white"
                              />
                            </div>
                          </div>
                          {quickContent && (
                            <div className="rounded border border-emerald-800/70 bg-emerald-950/30 px-2.5 py-2 font-mono text-[11px] text-emerald-200 break-all">
                              <div>
                                {quickContent.name} ({quickContent.bytes.toLocaleString()} bytes · {quickContent.type})
                              </div>
                              <div className="mt-0.5 text-emerald-300">SHA-256: {quickContent.sha256}</div>
                            </div>
                          )}
                          <p className="text-[11px] leading-relaxed text-gray-400">
                            Content signing proves an authorized credential of your identity signed this exact SHA-256
                            hash. It does not prove human vs. AI authorship or independently establish copyright.
                          </p>
                        </div>
                        <label className="flex items-center gap-2 text-xs text-gray-300">
                          <input
                            type="checkbox"
                            checked={quickCreateShortLink}
                            onChange={(e) => setQuickCreateShortLink(e.target.checked)}
                            className="rounded border-gray-600"
                          />
                          Also create an opt-in short verification link (reference only; self-contained #proof= link is always included)
                        </label>
                        <button
                          type="submit"
                          disabled={isBusy}
                          className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                        >
                          {isBusy
                            ? effectiveQuickMode === 'v2_hybrid'
                              ? 'Confirm on your device to sign…'
                              : effectiveQuickMode === 'v2_pq'
                                ? 'Signing Quantum-Safe Proof…'
                                : 'Confirm on your device to sign…'
                            : effectiveQuickMode === 'v2_hybrid'
                              ? 'Sign Quantum-Safe Proof'
                              : effectiveQuickMode === 'v2_pq'
                                ? 'Sign Quantum-Safe Proof'
                                : 'Sign Quick Proof'}
                        </button>
                      </form>
                      )
                    })()}

                    {quickOutput && quickOutput.identityId === ident.id && (
                      <div className="mt-4 space-y-3 rounded-xl border border-emerald-800/80 bg-emerald-950/20 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-emerald-300">
                            {quickOutput.securityLevel === 'hybrid_pq' || quickOutput.securityLevel === 'pq_only'
                              ? 'Quantum-Safe Virvi Proof'
                              : 'Virvi Proof'}{' '}
                            Ready (expires{' '}
                            {new Date(quickOutput.proof.expiresAt * 1000).toLocaleTimeString()})
                          </span>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => copyQuickValue('json', JSON.stringify(quickOutput.proof, null, 2))}
                              className="rounded bg-gray-800 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-gray-700"
                            >
                              {copiedQuick === 'json' ? 'Copied JSON' : 'Copy JSON'}
                            </button>
                            <button
                              type="button"
                              onClick={() => downloadProofFile(quickOutput.proof)}
                              className="rounded bg-gray-800 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-gray-700"
                            >
                              Download .virviproof.json
                            </button>
                            <button
                              type="button"
                              onClick={() => copyQuickValue('frag', quickOutput.fragmentUrl)}
                              className="rounded bg-blue-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-600"
                            >
                              {copiedQuick === 'frag' ? 'Copied #proof= Link' : 'Copy Self-Contained Link'}
                            </button>
                            {quickOutput.shareUrl && (
                              <button
                                type="button"
                                onClick={() => copyQuickValue('short', quickOutput.shareUrl!)}
                                className="rounded bg-emerald-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-600"
                              >
                                {copiedQuick === 'short' ? 'Copied Short Link' : 'Copy Short Link'}
                              </button>
                            )}
                          </div>
                        </div>
                        <p className="text-[11px] text-amber-200">{quickOutput.replayNotice}</p>
                        <pre className="max-h-48 overflow-auto rounded-lg border border-gray-800 bg-gray-950 p-3 font-mono text-[11px] text-gray-300">
                          {JSON.stringify(quickOutput.proof, null, 2)}
                        </pre>
                      </div>
                    )}

                    {editingId === ident.id && (
                      <form
                        onSubmit={(e) => handleSaveProfile(e, ident.id)}
                        className="mt-4 space-y-4 rounded-xl border border-gray-800 bg-gray-950/70 p-4"
                      >
                        <p className="text-xs text-gray-400">
                          Customize your profile banner, circular avatar, display name, and biography. Uploaded images
                          are automatically resized to WebP with all EXIF/GPS metadata stripped. Saving requires fresh
                          biometric/PIN verification from an enrolled signing key.
                        </p>

                        {/* Live Banner + Avatar Circle Preview */}
                        <div className="overflow-hidden rounded-xl border border-gray-800 bg-gray-900/60 pb-3">
                          <ProfileBannerAvatar
                            displayName={editDisplayName || ident.displayName}
                            handle={ident.handle}
                            avatarUrl={editAvatarUrl || null}
                            bannerUrl={editBannerUrl || null}
                            compact
                          />
                        </div>

                        <div className="grid gap-3 sm:grid-cols-2">
                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <label htmlFor={`edit-avatar-${ident.id}`} className="text-xs font-medium text-gray-300">
                                Avatar Circle (400×400)
                              </label>
                              <div className="flex items-center gap-2">
                                <label className="cursor-pointer rounded border border-blue-700 bg-blue-950/60 px-2 py-0.5 text-[11px] font-medium text-blue-200 hover:bg-blue-900/60">
                                  {uploadingMedia === 'avatar' ? 'Uploading…' : 'Upload Image'}
                                  <input
                                    type="file"
                                    accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
                                    disabled={uploadingMedia !== null}
                                    onChange={(e) => handleMediaUpload(ident.id, 'avatar', e)}
                                    className="hidden"
                                  />
                                </label>
                                {editAvatarUrl && (
                                  <button
                                    type="button"
                                    onClick={() => setEditAvatarUrl('')}
                                    className="text-[11px] text-gray-400 hover:text-red-300"
                                  >
                                    Remove
                                  </button>
                                )}
                              </div>
                            </div>
                            <input
                              id={`edit-avatar-${ident.id}`}
                              type="url"
                              maxLength={1024}
                              value={editAvatarUrl}
                              onChange={(e) => setEditAvatarUrl(e.target.value)}
                              placeholder="https://... or upload an image"
                              className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white placeholder-gray-500"
                            />
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <label htmlFor={`edit-banner-${ident.id}`} className="text-xs font-medium text-gray-300">
                                Profile Banner (1500×500)
                              </label>
                              <div className="flex items-center gap-2">
                                <label className="cursor-pointer rounded border border-blue-700 bg-blue-950/60 px-2 py-0.5 text-[11px] font-medium text-blue-200 hover:bg-blue-900/60">
                                  {uploadingMedia === 'banner' ? 'Uploading…' : 'Upload Image'}
                                  <input
                                    type="file"
                                    accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
                                    disabled={uploadingMedia !== null}
                                    onChange={(e) => handleMediaUpload(ident.id, 'banner', e)}
                                    className="hidden"
                                  />
                                </label>
                                {editBannerUrl && (
                                  <button
                                    type="button"
                                    onClick={() => setEditBannerUrl('')}
                                    className="text-[11px] text-gray-400 hover:text-red-300"
                                  >
                                    Remove
                                  </button>
                                )}
                              </div>
                            </div>
                            <input
                              id={`edit-banner-${ident.id}`}
                              type="url"
                              maxLength={1024}
                              value={editBannerUrl}
                              onChange={(e) => setEditBannerUrl(e.target.value)}
                              placeholder="https://... or upload a banner"
                              className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white placeholder-gray-500"
                            />
                          </div>
                        </div>

                        <div>
                          <label htmlFor={`edit-name-${ident.id}`} className="block text-xs font-medium text-gray-300">
                            Display Name
                          </label>
                          <input
                            id={`edit-name-${ident.id}`}
                            type="text"
                            required
                            maxLength={80}
                            value={editDisplayName}
                            onChange={(e) => setEditDisplayName(e.target.value)}
                            className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-sm text-white"
                          />
                        </div>
                        <div>
                          <label htmlFor={`edit-bio-${ident.id}`} className="block text-xs font-medium text-gray-300">
                            Biography
                          </label>
                          <textarea
                            id={`edit-bio-${ident.id}`}
                            rows={2}
                            maxLength={500}
                            value={editBio}
                            onChange={(e) => setEditBio(e.target.value)}
                            className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-sm text-white"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={isBusy || uploadingMedia !== null}
                          className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                        >
                          {isBusy ? 'Verifying with key…' : 'Verify Key & Save Profile'}
                        </button>
                      </form>
                    )}

                    {/* Enrolled Credentials */}
                    <div className="mt-6">
                      <h4 className="text-sm font-semibold text-white">
                        Signing Credentials ({activeCreds.length} active
                        {revokedCreds.length > 0 ? ` · ${revokedCreds.length} revoked` : ''}
                        {archivedCredCount > 0 ? ` · ${archivedCredCount} archived` : ''})
                      </h4>
                      <p className="mt-1 text-xs text-gray-400">
                        Enroll a second independent key (e.g. a hardware security key or separate device-bound key)
                        before rotating or revoking. Two devices sharing one synced passkey are not independent factors.
                        Revoked keys can be archived to hide them from your public profile cards while remaining in
                        manifest.json and the SHA-384 continuity log.
                      </p>

                      <div className="mt-3 space-y-2">
                        {activeCreds.map((c) => {
                          const isPq = c.kind === 'pq_mldsa'
                          const activeWebAuthnCount = activeCreds.filter((x) => x.kind === 'webauthn').length
                          const isLastWebAuthn = !isPq && activeWebAuthnCount <= 1
                          return (
                          <div
                            key={c.id}
                            className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3.5 ${
                              isPq
                                ? 'border-purple-800/70 bg-purple-950/20'
                                : 'border-gray-800 bg-gray-950/60'
                            }`}
                          >
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-medium text-white">{c.label}</span>
                                {c.isGenesis && (
                                  <span className="rounded bg-blue-950 px-2 py-0.5 text-[10px] text-blue-300 border border-blue-800">
                                    Genesis
                                  </span>
                                )}
                                {isPq ? (
                                  <>
                                    <span
                                      title="Protected with NIST FIPS 204 ML-DSA post-quantum cryptography"
                                      className="rounded border border-purple-700 bg-purple-950 px-2 py-0.5 text-[10px] font-semibold text-purple-200"
                                    >
                                      Quantum-Safe
                                    </span>
                                    <span className="rounded bg-gray-800 px-2 py-0.5 text-[10px] text-gray-300">
                                      {c.vaultKdf === 'webauthn-prf-hkdf-sha384'
                                        ? 'Passkey-Locked'
                                        : c.vaultKdf === 'pbkdf2-sha384'
                                          ? 'Passphrase-Locked'
                                          : 'This Browser Only'}
                                    </span>
                                  </>
                                ) : (
                                  <span className="rounded bg-gray-800 px-2 py-0.5 text-[10px] text-gray-300">
                                    {storageClassLabel(c.storageClass)}
                                  </span>
                                )}
                                <span className="rounded bg-gray-800 px-2 py-0.5 font-mono text-[10px] text-gray-300">
                                  {c.algorithm}
                                </span>
                              </div>
                              <p className="mt-1 font-mono text-[11px] text-gray-400">
                                {c.shortKeyFingerprint} · {isPq ? 'Quantum-safe key (stored encrypted)' : attestationLabel(c.attestationType)}
                              </p>
                            </div>
                            <button
                              type="button"
                              disabled={isBusy || isLastWebAuthn}
                              title={
                                isLastWebAuthn
                                  ? 'Enroll another active WebAuthn credential before revoking the last one'
                                  : 'Revoke this signing credential'
                              }
                              onClick={() => {
                                setRevokeTarget({ identityId: ident.id, credentialId: c.id, label: c.label })
                                setRevokeReason('')
                                setRevokeArchive(false)
                              }}
                              className="rounded-lg border border-red-900/70 bg-red-950/40 px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-900/50 disabled:cursor-not-allowed disabled:opacity-40"
                            >
                              {isLastWebAuthn ? 'Last Active Key' : 'Revoke'}
                            </button>
                          </div>
                          )
                        })}
                      </div>

                      {revokedCreds.length > 0 && (
                        <details className="mt-3 rounded-xl border border-gray-800/80 bg-gray-950/40">
                          <summary className="cursor-pointer select-none px-4 py-2.5 text-xs font-medium text-gray-300 hover:text-white">
                            Revoked &amp; Archived Keys ({revokedCreds.length}
                            {archivedCredCount > 0 ? ` · ${archivedCredCount} hidden from public profile` : ''})
                          </summary>
                          <div className="space-y-2 border-t border-gray-800/80 p-3">
                            {revokedCreds.map((c) => (
                              <div
                                key={c.id}
                                className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-800/80 bg-gray-950/70 p-3"
                              >
                                <div>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <span className="text-sm font-medium text-gray-400 line-through">
                                      {c.label}
                                    </span>
                                    {c.isGenesis && (
                                      <span className="rounded bg-blue-950 px-2 py-0.5 text-[10px] text-blue-300 border border-blue-800">
                                        Genesis
                                      </span>
                                    )}
                                    <span className="rounded bg-gray-800 px-2 py-0.5 text-[10px] text-gray-300">
                                      {storageClassLabel(c.storageClass)}
                                    </span>
                                    <span className="rounded bg-gray-800 px-2 py-0.5 font-mono text-[10px] text-gray-300">
                                      {c.algorithm}
                                    </span>
                                    <span className="rounded bg-red-950 px-2 py-0.5 text-[10px] text-red-300 border border-red-900">
                                      Revoked
                                    </span>
                                    {c.archivedAt && (
                                      <span className="rounded bg-gray-800 px-2 py-0.5 text-[10px] text-gray-400 border border-gray-700">
                                        Archived (Hidden on Profile)
                                      </span>
                                    )}
                                  </div>
                                  <p className="mt-1 font-mono text-[11px] text-gray-400">
                                    {c.shortKeyFingerprint} · {attestationLabel(c.attestationType)}
                                    {c.revokedAt ? ` · Revoked ${new Date(c.revokedAt).toLocaleDateString()}` : ''}
                                  </p>
                                  {c.revokeReason && (
                                    <p className="mt-0.5 text-[11px] text-gray-400">Reason: {c.revokeReason}</p>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() =>
                                    handleToggleCredentialArchive(ident.id, c.id, c.label, !c.archivedAt)
                                  }
                                  className="rounded-lg border border-gray-700 bg-gray-800/80 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                                >
                                  {c.archivedAt ? 'Show on Profile' : 'Archive'}
                                </button>
                              </div>
                            ))}
                          </div>
                        </details>
                      )}

                      {revokeTarget && revokeTarget.identityId === ident.id && (
                        <form
                          onSubmit={handleConfirmRevoke}
                          className="mt-3 space-y-3 rounded-xl border border-red-900/80 bg-red-950/30 p-4"
                        >
                          <p className="text-xs text-red-200">
                            Revoking <strong>{revokeTarget.label}</strong> is permanent and recorded in your public
                            continuity log. To prevent accidental lockout, you must authorize this revocation using{' '}
                            <strong>one of your OTHER active signing credentials</strong> (not the key being revoked).
                          </p>
                          <div>
                            <label htmlFor={`revoke-reason-${ident.id}`} className="block text-xs text-gray-300">
                              Revocation Reason (publicly logged)
                            </label>
                            <input
                              id={`revoke-reason-${ident.id}`}
                              type="text"
                              maxLength={240}
                              value={revokeReason}
                              onChange={(e) => setRevokeReason(e.target.value)}
                              placeholder="e.g. Lost device, routine rotation, compromised key"
                              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white"
                            />
                          </div>
                          <label className="flex items-start gap-2 text-xs text-gray-300">
                            <input
                              type="checkbox"
                              checked={revokeArchive}
                              onChange={(e) => setRevokeArchive(e.target.checked)}
                              className="mt-0.5 rounded border-gray-600 bg-gray-900"
                            />
                            <span>
                              Archive from public profile cards (recommended for routine rotations or replaced passkeys —
                              leave unchecked if you want visitors to see this revoked device publicly; preserved in
                              manifest.json and the SHA-384 continuity log either way)
                            </span>
                          </label>
                          <div className="flex gap-2">
                            <button
                              type="submit"
                              disabled={isBusy}
                              className="rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                            >
                              {isBusy ? 'Verifying…' : 'Verify Key & Permanently Revoke'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setRevokeTarget(null)}
                              className="rounded-lg bg-gray-800 px-3.5 py-1.5 text-xs text-gray-300 hover:bg-gray-700"
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      )}

                      {/* Add Another Credential */}
                      <div className="mt-4 grid gap-2 sm:grid-cols-[220px_1fr_auto] sm:items-end">
                        <div>
                          <label
                            htmlFor={`new-key-type-${ident.id}`}
                            className="block text-xs font-medium text-gray-300"
                          >
                            Authenticator Type
                          </label>
                          <select
                            id={`new-key-type-${ident.id}`}
                            value={newKeyPrefs[ident.id] ?? 'security_key'}
                            onChange={(e) =>
                              setNewKeyPrefs((prev) => ({
                                ...prev,
                                [ident.id]: e.target.value as AuthenticatorPreference,
                              }))
                            }
                            className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white"
                          >
                            <option value="security_key">Hardware Security Key (YubiKey / USB / NFC)</option>
                            <option value="platform">This Device (Touch ID / Face ID / Hello)</option>
                            <option value="any">Any Passkey / Password Manager</option>
                          </select>
                        </div>
                        <div>
                          <label
                            htmlFor={`new-key-label-${ident.id}`}
                            className="block text-xs font-medium text-gray-300"
                          >
                            Key Label
                          </label>
                          <input
                            id={`new-key-label-${ident.id}`}
                            type="text"
                            maxLength={80}
                            value={newKeyLabels[ident.id] ?? ''}
                            onChange={(e) =>
                              setNewKeyLabels((prev) => ({ ...prev, [ident.id]: e.target.value }))
                            }
                            placeholder="e.g. YubiKey 5C Nano, Work Laptop Touch ID"
                            className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white placeholder-gray-500"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleEnrollKey(ident.id)}
                          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                        >
                          {isBusy ? 'Confirm on your device…' : 'Add Key'}
                        </button>
                      </div>
                      <p className="mt-1.5 text-[11px] text-gray-500">
                        Tip: Selecting <strong>Hardware Security Key</strong> tells your browser to target plugged-in
                        USB/NFC keys (like YubiKey) directly instead of password manager extensions, and Virvi assigns a
                        separate slot so existing passkeys are never overwritten.
                      </p>

                      {/* Quantum-Safe Protection (Optional Upgrade — FIPS 204 ML-DSA · Virvi Proof v2) */}
                      {(() => {
                        const hasActivePq = activeCreds.some((c) => c.kind === 'pq_mldsa')
                        const wrapMode = pqWrapMode[ident.id] ?? 'prf'
                        const advOpen = !!pqAdvancedOpen[ident.id]
                        return (
                          <div className="mt-5 rounded-xl border border-purple-900/70 bg-purple-950/20 p-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <h5 className="text-sm font-semibold text-white">
                                  Quantum-Safe Protection
                                </h5>
                                <span className="rounded-full border border-purple-800 bg-purple-950/80 px-2 py-0.5 text-[10px] font-medium text-purple-200">
                                  {hasActivePq ? 'Active' : 'Optional · Recommended'}
                                </span>
                              </div>
                              <span className="rounded-full border border-purple-800/80 bg-purple-950/60 px-2.5 py-0.5 text-[10px] font-medium text-purple-200">
                                Private · Only You Can Unlock
                              </span>
                            </div>

                            <p className="mt-1.5 text-xs leading-relaxed text-gray-300">
                              {hasActivePq
                                ? 'Your identity is already protected with a quantum-safe key. Every proof you sign is automatically future-proof against quantum computers. You can add an extra backup key below if you want.'
                                : 'Add future-proof protection so nobody — even with a future quantum computer — can forge your Virvi Proof. You only set this up once.'}
                            </p>

                            {!hasActivePq && (
                              <ol className="mt-2.5 space-y-1 text-xs text-gray-300 list-decimal list-inside">
                                <li>Click the button below and confirm with Face ID, Touch ID, or your security key.</li>
                                <li>Your browser creates a private quantum-safe key and locks it so Virvi can never read it.</li>
                                <li>From then on, signing any proof is automatically quantum-safe — still just one tap.</li>
                              </ol>
                            )}

                            {wrapMode === 'passphrase' && (
                              <div className="mt-3">
                                <label htmlFor={`pq-pass-${ident.id}`} className="block text-xs font-medium text-purple-200">
                                  Choose a passphrase to lock your quantum-safe key (min 8 characters — never sent to Virvi)
                                </label>
                                <input
                                  id={`pq-pass-${ident.id}`}
                                  type="password"
                                  value={pqPassphrase[ident.id] ?? ''}
                                  onChange={(e) => setPqPassphrase((prev) => ({ ...prev, [ident.id]: e.target.value }))}
                                  placeholder="Enter a strong passphrase you'll remember"
                                  className="mt-1 w-full rounded-lg border border-purple-800/80 bg-gray-950 px-3 py-2 text-xs text-white placeholder-gray-500"
                                />
                              </div>
                            )}

                            <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleEnrollPqKey(ident.id)}
                                className="rounded-lg bg-purple-600 px-4 py-2 text-xs font-semibold text-white hover:bg-purple-500 disabled:opacity-50"
                              >
                                {isBusy
                                  ? 'Confirm on your device…'
                                  : hasActivePq
                                    ? 'Add Another Quantum-Safe Key'
                                    : 'Turn On Quantum-Safe Protection'}
                              </button>
                              <button
                                type="button"
                                aria-expanded={advOpen}
                                onClick={() =>
                                  setPqAdvancedOpen((prev) => ({ ...prev, [ident.id]: !prev[ident.id] }))
                                }
                                className="text-xs font-medium text-purple-300 hover:text-purple-200 underline-offset-2 hover:underline"
                              >
                                {advOpen ? 'Hide advanced options' : 'Advanced options & technical details'}
                              </button>
                            </div>

                            {advOpen && (
                              <div className="mt-3.5 space-y-3 border-t border-purple-900/60 pt-3">
                                <div className="grid gap-2.5 sm:grid-cols-3">
                                  <div>
                                    <label htmlFor={`pq-wrap-${ident.id}`} className="block text-[11px] font-medium text-gray-300">
                                      How to unlock it
                                    </label>
                                    <select
                                      id={`pq-wrap-${ident.id}`}
                                      value={wrapMode}
                                      onChange={(e) =>
                                        setPqWrapMode((prev) => ({
                                          ...prev,
                                          [ident.id]: e.target.value as 'prf' | 'passphrase',
                                        }))
                                      }
                                      className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-2.5 py-2 text-xs text-white"
                                    >
                                      <option value="prf">With my passkey (1-tap · Recommended)</option>
                                      <option value="passphrase">With a passphrase (for older browsers)</option>
                                    </select>
                                  </div>
                                  <div>
                                    <label htmlFor={`pq-alg-${ident.id}`} className="block text-[11px] font-medium text-gray-300">
                                      Protection strength
                                    </label>
                                    <select
                                      id={`pq-alg-${ident.id}`}
                                      value={pqAlg[ident.id] ?? 'ML-DSA-65'}
                                      onChange={(e) =>
                                        setPqAlg((prev) => ({ ...prev, [ident.id]: e.target.value as AllowedPqAlgorithm }))
                                      }
                                      className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-2.5 py-2 text-xs text-white"
                                    >
                                      <option value="ML-DSA-65">Standard · ML-DSA-65 (Recommended)</option>
                                      <option value="ML-DSA-87">Maximum · ML-DSA-87 (CNSA 2.0)</option>
                                    </select>
                                  </div>
                                  <div>
                                    <label htmlFor={`pq-label-${ident.id}`} className="block text-[11px] font-medium text-gray-300">
                                      Key name (optional)
                                    </label>
                                    <input
                                      id={`pq-label-${ident.id}`}
                                      type="text"
                                      maxLength={80}
                                      value={pqLabel[ident.id] ?? ''}
                                      onChange={(e) => setPqLabel((prev) => ({ ...prev, [ident.id]: e.target.value }))}
                                      placeholder="e.g. My Laptop Quantum Key"
                                      className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-2.5 py-2 text-xs text-white placeholder-gray-500"
                                    />
                                  </div>
                                </div>

                                <label className="flex items-center gap-2 text-xs text-gray-300">
                                  <input
                                    type="checkbox"
                                    checked={pqStoreOnServer[ident.id] ?? true}
                                    onChange={(e) =>
                                      setPqStoreOnServer((prev) => ({ ...prev, [ident.id]: e.target.checked }))
                                    }
                                    className="rounded border-gray-600"
                                  />
                                  Save an encrypted backup on Virvi so you can sign from other devices (uncheck to keep on this browser only)
                                </label>

                                <p className="text-[11px] leading-relaxed text-gray-400">
                                  <strong>Technical details:</strong> Virvi Proof v2 pairs your passkey with a NIST FIPS 204
                                  ML-DSA-65 (Level 3) or ML-DSA-87 (CNSA 2.0 Level 5) key. Your 32-byte seed is generated and
                                  encrypted locally via WebAuthn PRF or PBKDF2-SHA-384 + AES-256-GCM and wiped from memory
                                  immediately after signing — Virvi only ever sees your public key and optional encrypted backup.
                                </p>
                              </div>
                            )}
                          </div>
                        )
                      })()}
                    </div>

                    {/* External Account Bindings & Compromised Wallet Protection (LIV-271) */}
                    <div className="mt-6 border-t border-gray-800 pt-5">
                      <h4 className="text-sm font-semibold text-white">
                        External Account Bindings ({ident.bindings?.length ?? 0})
                      </h4>
                      <p className="mt-1 text-xs text-gray-400">
                        Bind an Ethereum wallet (SIWE), domain (DNS TXT or .well-known JSON — anchors your Genesis
                        Fingerprint out-of-band), GitHub, Discord, or X. External accounts can never hijack or authorize
                        your Virvi Proof identity.
                      </p>

                      {(ident.bindings?.length ?? 0) > 0 && (
                        <div className="mt-3 space-y-2">
                          {ident.bindings!.map((b) => (
                            <div
                              key={b.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gray-800 bg-gray-950/60 p-3 text-xs"
                            >
                              <div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <span className="font-semibold text-white">{bindingKindLabel(b.kind)}</span>
                                  <span className="font-mono text-blue-300 break-all">{b.displayLabel}</span>
                                  <span
                                    className={`rounded px-2 py-0.5 text-[10px] font-semibold uppercase ${
                                      b.status === 'active'
                                        ? 'bg-emerald-950 text-emerald-300 border border-emerald-800'
                                        : b.status === 'compromised'
                                          ? 'bg-red-950 text-red-300 border border-red-800'
                                          : b.status === 'disputed'
                                            ? 'bg-amber-950 text-amber-300 border border-amber-800'
                                            : 'bg-gray-800 text-gray-400'
                                    }`}
                                  >
                                    {b.status}
                                  </span>
                                  {b.anchorsGenesisFingerprint && (
                                    <span className="rounded bg-blue-950 px-2 py-0.5 text-[10px] text-blue-300 border border-blue-800">
                                      Genesis Anchored
                                    </span>
                                  )}
                                  {b.status === 'revoked' && b.archivedAt && (
                                    <span className="rounded bg-gray-800 px-2 py-0.5 text-[10px] text-gray-400 border border-gray-700">
                                      Archived (Hidden on Profile)
                                    </span>
                                  )}
                                </div>
                                {b.disputeReason && <p className="mt-1 text-amber-300">{b.disputeReason}</p>}
                                {b.status === 'compromised' && b.compromiseNote && (
                                  <p className="mt-1 text-red-300">{b.compromiseNote}</p>
                                )}
                              </div>
                              {(b.status === 'active' || b.status === 'disputed') && (
                                <div className="flex gap-2">
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => handleRevokeBinding(ident.id, b.id, b.displayLabel)}
                                    className="rounded border border-gray-700 bg-gray-800 px-2.5 py-1 text-[11px] text-gray-200 hover:bg-gray-700"
                                  >
                                    Unbind
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => {
                                      setCompromiseTarget({
                                        identityId: ident.id,
                                        bindingId: b.id,
                                        label: b.displayLabel,
                                        kind: b.kind,
                                      })
                                      setCompromiseNote('')
                                      setCompromiseReissueId('')
                                    }}
                                    className="rounded border border-red-800 bg-red-950/60 px-2.5 py-1 text-[11px] font-medium text-red-200 hover:bg-red-900/60"
                                  >
                                    Report Compromised
                                  </button>
                                </div>
                              )}
                              {b.status === 'revoked' && (
                                <div className="flex gap-2">
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() =>
                                      handleToggleBindingArchive(ident.id, b.id, b.displayLabel, !b.archivedAt)
                                    }
                                    className="rounded border border-gray-700 bg-gray-800 px-2.5 py-1 text-[11px] text-gray-200 hover:bg-gray-700 disabled:opacity-50"
                                  >
                                    {b.archivedAt ? 'Show on Profile' : 'Archive'}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={isBusy}
                                    onClick={() => {
                                      setCompromiseTarget({
                                        identityId: ident.id,
                                        bindingId: b.id,
                                        label: b.displayLabel,
                                        kind: b.kind,
                                      })
                                      setCompromiseNote('')
                                      setCompromiseReissueId('')
                                    }}
                                    className="rounded border border-red-800 bg-red-950/60 px-2.5 py-1 text-[11px] font-medium text-red-200 hover:bg-red-900/60"
                                  >
                                    Report Compromised
                                  </button>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      {compromiseTarget && compromiseTarget.identityId === ident.id && (
                        <form
                          onSubmit={handleConfirmCompromise}
                          className="mt-3 space-y-3 rounded-xl border border-red-800 bg-red-950/30 p-4 text-xs"
                        >
                          <p className="text-red-200">
                            Publish a signed <strong>Compromised Account Report</strong> for{' '}
                            <code className="font-mono">{compromiseTarget.label}</code>. Historical association is
                            preserved, a security incident notice is added to your continuity log, and any future
                            claim by another identity enters a visible <code>disputed</code> state.
                          </p>
                          <div>
                            <label htmlFor={`comp-note-${ident.id}`} className="block text-gray-300">
                              Incident Note (publicly visible)
                            </label>
                            <input
                              id={`comp-note-${ident.id}`}
                              type="text"
                              maxLength={500}
                              value={compromiseNote}
                              onChange={(e) => setCompromiseNote(e.target.value)}
                              placeholder="e.g. Wallet private key compromised on Dec 3; do not trust signatures from this address"
                              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white"
                            />
                          </div>
                          {compromiseTarget.kind === 'ethereum' && (
                            <div>
                              <label htmlFor={`comp-reissue-${ident.id}`} className="block text-gray-300">
                                Optional BEAT Reissue Request ID (attaches this signed report as admin evidence)
                              </label>
                              <input
                                id={`comp-reissue-${ident.id}`}
                                type="text"
                                value={compromiseReissueId}
                                onChange={(e) => setCompromiseReissueId(e.target.value)}
                                placeholder="Optional UUID of your open BEAT reissue request"
                                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 font-mono text-xs text-white"
                              />
                            </div>
                          )}
                          <div className="flex gap-2">
                            <button
                              type="submit"
                              disabled={isBusy}
                              className="rounded-lg bg-red-600 px-3.5 py-1.5 font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                            >
                              {isBusy ? 'Verifying key…' : 'Verify Key & Publish Compromised Report'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setCompromiseTarget(null)}
                              className="rounded-lg bg-gray-800 px-3.5 py-1.5 text-gray-300 hover:bg-gray-700"
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      )}

                      <form
                        onSubmit={(e) => handleStartBinding(e, ident.id)}
                        className="mt-3 grid gap-2 sm:grid-cols-[180px_1fr_auto] sm:items-end"
                      >
                        <div>
                          <label htmlFor={`bind-kind-${ident.id}`} className="block text-xs text-gray-300">
                            Account Type
                          </label>
                          <select
                            id={`bind-kind-${ident.id}`}
                            value={bindKind[ident.id] ?? 'ethereum'}
                            onChange={(e) =>
                              setBindKind((prev) => ({ ...prev, [ident.id]: e.target.value as BindingKind }))
                            }
                            className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white"
                          >
                            <option value="ethereum">Ethereum Wallet (SIWE)</option>
                            <option value="dns">Domain DNS TXT</option>
                            <option value="website">Website .well-known</option>
                            <option value="github">GitHub (Public Gist)</option>
                            <option value="discord">Discord (Linked OAuth)</option>
                            <option value="x">X / Twitter Post</option>
                          </select>
                        </div>
                        <div>
                          <label htmlFor={`bind-target-${ident.id}`} className="block text-xs text-gray-300">
                            Address, Domain, or Username
                          </label>
                          <input
                            id={`bind-target-${ident.id}`}
                            type="text"
                            value={bindTarget[ident.id] ?? ''}
                            onChange={(e) => setBindTarget((prev) => ({ ...prev, [ident.id]: e.target.value }))}
                            placeholder={
                              (bindKind[ident.id] ?? 'ethereum') === 'ethereum'
                                ? '0x...'
                                : (bindKind[ident.id] ?? 'ethereum') === 'dns' ||
                                    (bindKind[ident.id] ?? 'ethereum') === 'website'
                                  ? 'example.com'
                                  : (bindKind[ident.id] ?? 'ethereum') === 'discord'
                                    ? '(Uses your linked Discord OAuth)'
                                    : 'username'
                            }
                            className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-xs text-white placeholder-gray-500"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={isBusy || ((bindKind[ident.id] ?? 'ethereum') === 'discord' && !linkedDiscord)}
                          className="rounded-lg border border-blue-700 bg-blue-950/60 px-3.5 py-2 text-xs font-semibold text-blue-200 hover:bg-blue-900/60 disabled:opacity-50"
                        >
                          Step-Up &amp; Start Binding
                        </button>
                      </form>

                      {(bindKind[ident.id] ?? 'ethereum') === 'discord' && (
                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-900/70 bg-indigo-950/30 px-3.5 py-2.5 text-xs">
                          {linkedDiscord ? (
                            <p className="text-emerald-200">
                              ✓ Discord linked to your Virvi account as{' '}
                              <strong className="font-mono">
                                {linkedDiscord.username ? `@${linkedDiscord.username}` : linkedDiscord.id}
                              </strong>
                              . Click <strong>Step-Up &amp; Start Binding</strong> above to bind it to this Virvi Proof identity.
                            </p>
                          ) : (
                            <>
                              <p className="text-indigo-200">
                                Connect your Discord account via OAuth first so Virvi can verify ownership, then you&apos;ll return right here to bind it.
                              </p>
                              {discordOAuthEnabled && (
                                <button
                                  type="button"
                                  disabled={linkingDiscord}
                                  onClick={handleLinkDiscordOAuth}
                                  className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                                >
                                  {linkingDiscord ? 'Redirecting to Discord…' : 'Link Discord Account via OAuth →'}
                                </button>
                              )}
                            </>
                          )}
                        </div>
                      )}

                      {/* Saved Pending Verifications (resumable across reloads / sign-ins for 7 days) */}
                      {(ident.pendingBindings ?? []).filter(
                        (pb) => !(pendingBind && pendingBind.ceremonyId === pb.ceremonyId),
                      ).length > 0 && (
                        <div className="mt-3 space-y-2 rounded-xl border border-amber-900/60 bg-amber-950/20 p-3.5 text-xs">
                          <p className="font-semibold text-amber-200">
                            Saved Pending Verifications (no new post or token needed)
                          </p>
                          <p className="text-[11px] text-gray-300">
                            Pick up where you left off after posting on X, creating a GitHub Gist, or publishing a DNS/website record.
                          </p>
                          <div className="space-y-2">
                            {(ident.pendingBindings ?? [])
                              .filter((pb) => !(pendingBind && pendingBind.ceremonyId === pb.ceremonyId))
                              .map((pb) => (
                                <div
                                  key={pb.ceremonyId}
                                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-800/60 bg-gray-950/80 px-3 py-2"
                                >
                                  <div>
                                    <span className="font-semibold text-white">{bindingKindLabel(pb.kind)}</span>{' '}
                                    <span className="font-mono text-blue-300">{pb.displayLabel}</span>
                                    <span className="ml-2 text-[11px] text-gray-400">
                                      Expires {new Date(pb.expiresAt).toLocaleDateString()}
                                    </span>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setPendingBind({
                                        identityId: ident.id,
                                        ceremonyId: pb.ceremonyId,
                                        kind: pb.kind,
                                        displayLabel: pb.displayLabel,
                                        expiresAt: pb.expiresAt,
                                        instructions: pb.instructions,
                                      })
                                      setBindProofInput('')
                                    }}
                                    className="rounded-lg bg-blue-600 px-3 py-1 text-[11px] font-semibold text-white hover:bg-blue-500"
                                  >
                                    Resume &amp; Enter Link
                                  </button>
                                </div>
                              ))}
                          </div>
                        </div>
                      )}

                      {/* Direct Existing X Post Linker (matches any uncompleted X verification token from the last 30 days) */}
                      <div className="mt-2.5">
                        <button
                          type="button"
                          onClick={() =>
                            setExistingXOpen((prev) => ({ ...prev, [ident.id]: !prev[ident.id] }))
                          }
                          className="text-xs font-medium text-blue-300 underline underline-offset-2 hover:text-white"
                        >
                          {existingXOpen[ident.id]
                            ? 'Hide existing X post form'
                            : 'Already posted your Virvi Proof tweet on X? Paste the link directly →'}
                        </button>
                        {existingXOpen[ident.id] && (
                          <form
                            onSubmit={(e) => handleLinkExistingXPost(e, ident.id)}
                            className="mt-2 space-y-2.5 rounded-xl border border-gray-800 bg-gray-950/80 p-3.5 text-xs"
                          >
                            <p className="text-gray-300">
                              If you already posted a tweet containing a Virvi Proof token generated for{' '}
                              <code className="text-blue-300">@{ident.handle}</code> within the last 30 days, paste its
                              URL below — no need to generate a new token or post again.
                            </p>
                            <div>
                              <label htmlFor={`existing-x-url-${ident.id}`} className="block text-gray-300">
                                Existing Public X Post URL
                              </label>
                              <input
                                id={`existing-x-url-${ident.id}`}
                                type="url"
                                required
                                value={existingXUrl[ident.id] ?? ''}
                                onChange={(e) =>
                                  setExistingXUrl((prev) => ({ ...prev, [ident.id]: e.target.value }))
                                }
                                placeholder="https://x.com/yourhandle/status/..."
                                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 font-mono text-xs text-white placeholder-gray-500"
                              />
                            </div>
                            <button
                              type="submit"
                              disabled={isBusy}
                              className="rounded-lg bg-blue-600 px-3.5 py-1.5 font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                            >
                              {isBusy ? 'Verifying X Post…' : 'Verify & Link Existing X Post'}
                            </button>
                          </form>
                        )}
                      </div>

                      {pendingBind && pendingBind.identityId === ident.id && (
                        <form
                          onSubmit={handleCompleteBinding}
                          className="mt-3 space-y-3 rounded-xl border border-blue-800 bg-blue-950/20 p-4 text-xs"
                        >
                          <p className="font-semibold text-blue-200">
                            Complete {bindingKindLabel(pendingBind.kind)} verification for{' '}
                            <code>{pendingBind.displayLabel}</code>
                          </p>
                          <p className="text-gray-300">{String(pendingBind.instructions.note || '')}</p>

                          {pendingBind.kind === 'ethereum' && (
                            <>
                              <pre className="overflow-x-auto rounded-lg border border-gray-800 bg-gray-950 p-3 font-mono text-[11px] text-gray-300">
                                {String(pendingBind.instructions.siweMessage || '')}
                              </pre>
                              <button
                                type="button"
                                onClick={handleSignSiweInWallet}
                                className="rounded bg-gray-800 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-700"
                              >
                                Sign SIWE Message with Browser Wallet
                              </button>
                              <div>
                                <label htmlFor={`bind-sig-${ident.id}`} className="block text-gray-300">
                                  Ethereum Signature (0x…)
                                </label>
                                <input
                                  id={`bind-sig-${ident.id}`}
                                  type="text"
                                  required
                                  value={bindProofInput}
                                  onChange={(e) => setBindProofInput(e.target.value)}
                                  placeholder="0x..."
                                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-xs text-white"
                                />
                              </div>
                            </>
                          )}

                          {pendingBind.kind === 'dns' && (
                            <pre className="overflow-x-auto rounded-lg border border-gray-800 bg-gray-950 p-3 font-mono text-[11px] text-blue-300">
                              {`Host: ${String(pendingBind.instructions.host || '')}\nType: TXT\nValue: ${String(pendingBind.instructions.value || '')}`}
                            </pre>
                          )}

                          {pendingBind.kind === 'website' && (
                            <pre className="overflow-x-auto rounded-lg border border-gray-800 bg-gray-950 p-3 font-mono text-[11px] text-blue-300">
                              {`URL: ${String(pendingBind.instructions.url || '')}\n\n${JSON.stringify(pendingBind.instructions.json, null, 2)}`}
                            </pre>
                          )}

                          {(pendingBind.kind === 'github' || pendingBind.kind === 'x') && (
                            <>
                              {pendingBind.kind === 'x' && typeof pendingBind.instructions.postTemplate === 'string' ? (
                                <div className="space-y-2">
                                  <p className="text-[11px] font-medium uppercase tracking-wide text-gray-400">
                                    Ready-to-Post X Template
                                  </p>
                                  <pre className="whitespace-pre-wrap break-words rounded-lg border border-gray-800 bg-gray-950 p-3 font-sans text-xs leading-relaxed text-blue-200">
                                    {pendingBind.instructions.postTemplate}
                                  </pre>
                                  <div className="flex flex-wrap gap-2">
                                    {(() => {
                                      const intentHref = typeof pendingBind.instructions.intentUrl === 'string'
                                        ? safeHttpUrl(pendingBind.instructions.intentUrl)
                                        : null
                                      return intentHref ? (
                                        <a
                                          href={intentHref}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-gray-950 hover:bg-gray-200"
                                        >
                                          Open Pre-Filled Post on X →
                                        </a>
                                      ) : null
                                    })()}
                                    <button
                                      type="button"
                                      onClick={() =>
                                        copyQuickValue(
                                          `x-template-${pendingBind.ceremonyId}`,
                                          String(pendingBind.instructions.postTemplate || ''),
                                        )
                                      }
                                      className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700"
                                    >
                                      {copiedQuick === `x-template-${pendingBind.ceremonyId}`
                                        ? 'Copied Post Text'
                                        : 'Copy Post Text'}
                                    </button>
                                  </div>
                                </div>
                              ) : (
                                <div className="space-y-2">
                                  <pre className="overflow-x-auto rounded-lg border border-gray-800 bg-gray-950 p-3 font-mono text-[11px] text-blue-300">
                                    {String(pendingBind.instructions.token || '')}
                                  </pre>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      copyQuickValue(
                                        `bind-token-${pendingBind.ceremonyId}`,
                                        String(pendingBind.instructions.token || ''),
                                      )
                                    }
                                    className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700"
                                  >
                                    {copiedQuick === `bind-token-${pendingBind.ceremonyId}`
                                      ? 'Copied Token'
                                      : 'Copy Verification Token'}
                                  </button>
                                </div>
                              )}
                              <div>
                                <label htmlFor={`bind-url-${ident.id}`} className="block text-gray-300">
                                  {pendingBind.kind === 'github' ? 'Public GitHub Gist URL' : 'Public X Post URL'}
                                </label>
                                <input
                                  id={`bind-url-${ident.id}`}
                                  type="url"
                                  required
                                  value={bindProofInput}
                                  onChange={(e) => setBindProofInput(e.target.value)}
                                  placeholder={
                                    pendingBind.kind === 'github'
                                      ? 'https://gist.github.com/username/...'
                                      : 'https://x.com/username/status/...'
                                  }
                                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-xs text-white"
                                />
                              </div>
                            </>
                          )}

                          <div className="flex gap-2">
                            <button
                              type="submit"
                              disabled={isBusy}
                              className="rounded-lg bg-blue-600 px-4 py-1.5 font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                            >
                              {isBusy ? 'Verifying…' : 'Verify & Complete Binding'}
                            </button>
                            <button
                              type="button"
                              onClick={() => setPendingBind(null)}
                              className="rounded-lg bg-gray-800 px-3 py-1.5 text-gray-300 hover:bg-gray-700"
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      )}
                    </div>

                    {/* Security Policy, Offline Recovery Kit, Incident Notice & Portability Export (LIV-272) */}
                    {token && (
                      <div className="mt-6 border-t border-gray-800 pt-5">
                        <SecurityPolicyPanel
                          token={token}
                          identity={ident}
                          busy={isBusy}
                          setBusy={(val) => setBusyId(val ? ident.id : null)}
                          onError={setError}
                          onNotice={setNotice}
                          onReload={refresh}
                        />
                      </div>
                    )}

                    {/* Recent Continuity Events */}
                    <div className="mt-6 border-t border-gray-800 pt-4">
                      <h4 className="text-xs font-semibold uppercase tracking-wide text-gray-400">
                        Recent Continuity Events ({ident.continuityLog.length})
                      </h4>
                      <ul className="mt-2 space-y-1 text-xs text-gray-400">
                        {ident.continuityLog.slice(-5).reverse().map((ev) => (
                          <li key={ev.id} className="flex flex-wrap justify-between gap-2">
                            <span>
                              #{ev.seq} · {eventLabel(ev.eventType)}
                            </span>
                            <span className="font-mono text-[11px] text-gray-500">
                              {new Date(ev.occurredAt).toLocaleString()}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    </div>
                  </article>
                )
              })}
            </section>

            {/* Create New Identity Form */}
            <section className="mt-10 rounded-2xl border border-gray-800 bg-gray-900/60 p-6">
              <h2 className="text-lg font-semibold text-white">Create a New Virvi Proof Identity</h2>
              <p className="mt-1 text-sm text-gray-400">
                Pseudonymous identities are supported — legal names are never required. Your browser will prompt you to
                create a passkey or tap a hardware security key with biometric/PIN verification.
              </p>

              <form onSubmit={handleCreateIdentity} className="mt-5 space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="create-handle" className="block text-xs font-medium text-gray-300">
                      Unique Handle (ASCII lowercase, 3–32 chars)
                    </label>
                    <input
                      id="create-handle"
                      type="text"
                      required
                      minLength={3}
                      maxLength={32}
                      value={handle}
                      onChange={(e) => setHandle(e.target.value)}
                      placeholder="unknower"
                      className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-sm text-white placeholder-gray-500"
                    />
                    {handle.trim() && (
                      <p
                        className={`mt-1 text-xs ${
                          handleStatus.checking
                            ? 'text-gray-400'
                            : handleStatus.available
                              ? 'text-emerald-400'
                              : 'text-red-400'
                        }`}
                      >
                        {handleStatus.checking
                          ? 'Checking availability…'
                          : handleStatus.available
                            ? `Available → virvi.io/proof/${handle.trim().toLowerCase()}`
                            : handleStatus.reason || 'Unavailable'}
                      </p>
                    )}
                  </div>
                  <div>
                    <label htmlFor="create-display-name" className="block text-xs font-medium text-gray-300">
                      Display Name
                    </label>
                    <input
                      id="create-display-name"
                      type="text"
                      required
                      maxLength={80}
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="Unknower"
                      className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white placeholder-gray-500"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="create-bio" className="block text-xs font-medium text-gray-300">
                    Optional Biography
                  </label>
                  <textarea
                    id="create-bio"
                    rows={2}
                    maxLength={500}
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                    placeholder="Builder, creator, or organization context (publicly visible)."
                    className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white placeholder-gray-500"
                  />
                </div>

                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="create-cred-type" className="block text-xs font-medium text-gray-300">
                      Genesis Authenticator Type
                    </label>
                    <select
                      id="create-cred-type"
                      value={createAuthPref}
                      onChange={(e) => setCreateAuthPref(e.target.value as AuthenticatorPreference)}
                      className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white"
                    >
                      <option value="any">Any Passkey / Security Key (Default)</option>
                      <option value="security_key">Hardware Security Key (YubiKey / USB / NFC)</option>
                      <option value="platform">This Device (Touch ID / Face ID / Windows Hello)</option>
                    </select>
                  </div>
                  <div>
                    <label htmlFor="create-cred-label" className="block text-xs font-medium text-gray-300">
                      Initial Signing Key Label
                    </label>
                    <input
                      id="create-cred-label"
                      type="text"
                      maxLength={80}
                      value={credentialLabel}
                      onChange={(e) => setCredentialLabel(e.target.value)}
                      placeholder="MacBook Touch ID / iPhone Face ID / YubiKey 5C"
                      className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white placeholder-gray-500"
                    />
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={creating || handleStatus.available === false}
                  className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {creating ? 'Registering passkey / security key…' : 'Create Identity & Enroll Genesis Key'}
                </button>
              </form>
            </section>
          </>
        )}
    </div>
  )
}
