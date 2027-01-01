'use client'

import { useCallback, useEffect, useMemo, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react'
import Link from 'next/link'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { safeHttpUrl } from '@/lib/safe-url'
import {
  attestationLabel,
  bindingKindLabel,
  checkHandleAvailability,
  completeExternalBindingWithAutoStepUp,
  createIdentityWithWebAuthn,
  enableProofCredentialForLogin,
  enrollAdditionalCredential,
  enrollPqCredentialWithStepUp,
  eventLabel,
  fetchLinkedOAuthAccounts,
  generateQuickProof,
  hashFileSha256Hex,
  hashTextSha256Hex,
  listMyIdentities,
  partitionManagedBindings,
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
  type CredentialRevokeCategory,
  type LinkableAccountPasskey,
  type ManagedProofIdentity,
} from '@/lib/proof'
import type { AllowedPqAlgorithm, ProofSecurityLevel, VirviProofArtifact } from '@virvixr/proof-verify'
import ProfileBannerAvatar, { initialsOf } from '@/components/proof/ProfileBannerAvatar'
import SecurityPolicyPanel, { PendingRecoveryHoldBanner } from '@/components/proof/SecurityPolicyPanel'
import HardeningCoach from '@/components/proof/HardeningCoach'
import WelcomeDropCard from '@/components/proof/WelcomeDropCard'
import FloatingToast from '@/components/FloatingToast'
import { evaluateIdentityHardening, type IdentityTabId } from '@/lib/proof-hardening'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'
import {
  applyIdentityOrder,
  collapseAllIdentities,
  expandAllIdentities,
  identityCardPrefsKey,
  moveIdentity,
  readIdentityCardPrefs,
  reorderIdentity,
  setCollapsedState,
  toggleCollapsed,
  writeIdentityCardPrefs,
} from '@/lib/proof-card-layout'

export default function ProofManageWorkspace({ embedded = false }: { embedded?: boolean }) {
  const { t } = useI18n()
  const { user, token, loading: authLoading } = useAuth()
  const [identities, setIdentities] = useState<ManagedProofIdentity[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Card collapse/expand and custom ordering (persisted per user in localStorage)
  const prefsKey = identityCardPrefsKey(user?.id)
  const [cardOrder, setCardOrder] = useState<string[]>([])
  const [collapsedIds, setCollapsedIds] = useState<string[]>([])
  const [prefsLoadedKey, setPrefsLoadedKey] = useState<string | null>(null)
  const [dragArmedId, setDragArmedId] = useState<string | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dragOverId, setDragOverId] = useState<string | null>(null)
  const [activeTabs, setActiveTabs] = useState<Record<string, IdentityTabId>>({})
  const [createFormOpen, setCreateFormOpen] = useState(false)

  const setIdentityTab = useCallback((identityId: string, tab: IdentityTabId) => {
    setActiveTabs((prev) => ({ ...prev, [identityId]: tab }))
  }, [])

  useEffect(() => {
    const saved = readIdentityCardPrefs(user?.id)
    setCardOrder(saved.order)
    setCollapsedIds(saved.collapsed)
    setPrefsLoadedKey(prefsKey)
  }, [user?.id, prefsKey])

  useEffect(() => {
    if (prefsLoadedKey !== prefsKey) return
    writeIdentityCardPrefs(user?.id, { order: cardOrder, collapsed: collapsedIds })
  }, [user?.id, prefsKey, prefsLoadedKey, cardOrder, collapsedIds])

  const orderedIdentities = useMemo(
    () => applyIdentityOrder(identities, cardOrder),
    [identities, cardOrder],
  )
  const collapsedSet = useMemo(() => new Set(collapsedIds), [collapsedIds])
  const collapsedCount = useMemo(
    () => orderedIdentities.reduce((acc, item) => acc + (collapsedSet.has(item.id) ? 1 : 0), 0),
    [orderedIdentities, collapsedSet],
  )
  const anyCollapsed = collapsedCount > 0
  const anyExpanded = orderedIdentities.length > 0 && collapsedCount < orderedIdentities.length

  const handleToggleCollapse = useCallback((id: string) => {
    setCollapsedIds((prev) => toggleCollapsed(prev, id))
  }, [])

  const handleExpandCard = useCallback((id: string) => {
    setCollapsedIds((prev) => setCollapsedState(prev, id, false))
  }, [])

  const handleCollapseAll = useCallback(() => {
    setCollapsedIds(collapseAllIdentities(orderedIdentities.map((i) => i.id)))
  }, [orderedIdentities])

  const handleExpandAll = useCallback(() => {
    setCollapsedIds(expandAllIdentities())
  }, [])

  const handleMoveCard = useCallback(
    (id: string, delta: -1 | 1) => {
      setCardOrder(moveIdentity(orderedIdentities.map((i) => i.id), id, delta))
    },
    [orderedIdentities],
  )

  const handleCardDragStart = useCallback((e: DragEvent<HTMLElement>, id: string) => {
    setDraggingId(id)
    e.dataTransfer.effectAllowed = 'move'
    try {
      e.dataTransfer.setData('text/plain', id)
    } catch {
      // Ignore restricted drag dataTransfer environments
    }
  }, [])

  const handleCardDragOver = useCallback(
    (e: DragEvent<HTMLElement>, targetId: string) => {
      if (!draggingId || draggingId === targetId) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      if (dragOverId !== targetId) {
        setDragOverId(targetId)
      }
    },
    [draggingId, dragOverId],
  )

  const handleCardDrop = useCallback(
    (e: DragEvent<HTMLElement>, targetId: string) => {
      e.preventDefault()
      if (draggingId && draggingId !== targetId) {
        setCardOrder(reorderIdentity(orderedIdentities.map((i) => i.id), draggingId, targetId))
      }
      setDraggingId(null)
      setDragOverId(null)
      setDragArmedId(null)
    },
    [draggingId, orderedIdentities],
  )

  const handleCardDragEnd = useCallback(() => {
    setDraggingId(null)
    setDragOverId(null)
    setDragArmedId(null)
  }, [])

  useEffect(() => {
    if (!dragArmedId) return
    const clear = () => setDragArmedId(null)
    window.addEventListener('mouseup', clear)
    return () => window.removeEventListener('mouseup', clear)
  }, [dragArmedId])

  // Create identity form
  const [handle, setHandle] = useState('')
  const [handleStatus, setHandleStatus] = useState<{ checking: boolean; available?: boolean; reason?: string | null }>({
    checking: false,
  })
  const [displayName, setDisplayName] = useState('')
  const [bio, setBio] = useState('')
  const [credentialLabel, setCredentialLabel] = useState(() => t('identity.pmDefaultCredLabel'))
  const [createAuthPref, setCreateAuthPref] = useState<AuthenticatorPreference>('any')
  const [createPasskeyChoice, setCreatePasskeyChoice] = useState<string>('auto')
  const [createEnableForLogin, setCreateEnableForLogin] = useState(true)
  const [creating, setCreating] = useState(false)
  const [accountPasskeys, setAccountPasskeys] = useState<LinkableAccountPasskey[]>([])

  // Per-identity action state
  const [busyId, setBusyId] = useState<string | null>(null)
  const [newKeyLabels, setNewKeyLabels] = useState<Record<string, string>>({})
  const [newKeyPrefs, setNewKeyPrefs] = useState<Record<string, string>>({})
  const [newKeyEnableLogin, setNewKeyEnableLogin] = useState<Record<string, boolean>>({})
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editDisplayName, setEditDisplayName] = useState('')
  const [editBio, setEditBio] = useState('')
  const [editAvatarUrl, setEditAvatarUrl] = useState('')
  const [editBannerUrl, setEditBannerUrl] = useState('')
  const [uploadingMedia, setUploadingMedia] = useState<'avatar' | 'banner' | null>(null)
  const [revokeTarget, setRevokeTarget] = useState<{
    identityId: string
    credentialId: string
    label: string
    linkedLoginPasskeyId: string | null
  } | null>(null)
  const [revokeCategory, setRevokeCategory] = useState<CredentialRevokeCategory>('device_upgrade')
  const [revokeReason, setRevokeReason] = useState('')
  const [revokeArchive, setRevokeArchive] = useState(false)
  const [revokeAlsoLoginPasskey, setRevokeAlsoLoginPasskey] = useState(false)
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
      setAccountPasskeys(data.accountPasskeys ?? [])
    } catch (err) {
      setError(err instanceof Error ? err.message : t('identity.pmLoadErr'))
    } finally {
      setLoading(false)
    }
  }, [token, t])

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

  const linkableAccountPasskeys = useMemo(
    () => accountPasskeys.filter((p) => !p.alreadyInProof),
    [accountPasskeys],
  )

  const effectiveCreateChoice =
    createPasskeyChoice === 'auto'
      ? linkableAccountPasskeys[0]
        ? `existing:${linkableAccountPasskeys[0].id}`
        : 'new'
      : createPasskeyChoice.startsWith('existing:') &&
          !linkableAccountPasskeys.some((p) => `existing:${p.id}` === createPasskeyChoice)
        ? linkableAccountPasskeys[0]
          ? `existing:${linkableAccountPasskeys[0].id}`
          : 'new'
        : createPasskeyChoice

  async function handleCreateIdentity(e: FormEvent) {
    e.preventDefault()
    if (!token) return
    setCreating(true)
    setError(null)
    setNotice(null)
    try {
      const usingExistingId = effectiveCreateChoice.startsWith('existing:')
        ? effectiveCreateChoice.slice('existing:'.length)
        : undefined
      const selectedExisting = usingExistingId
        ? linkableAccountPasskeys.find((p) => p.id === usingExistingId)
        : undefined
      const created = await createIdentityWithWebAuthn(token, {
        handle: handle.trim(),
        displayName: displayName.trim(),
        bio: bio.trim(),
        credentialLabel:
          credentialLabel.trim() || selectedExisting?.label || t('identity.pmDefaultCredLabel'),
        authenticatorPreference: createAuthPref,
        ...(usingExistingId ? { existingPasskeyId: usingExistingId } : { enableForLogin: createEnableForLogin }),
      })
      setHandle('')
      setDisplayName('')
      setBio('')
      setCredentialLabel(t('identity.pmDefaultCredLabel'))
      setCreatePasskeyChoice('auto')
      setNotice(
        usingExistingId
          ? `${t('identity.pmCreated', { handle: created.identity.handle })} Your existing Virvi login passkey now signs both account login and Virvi Proof.`
          : created.alsoEnabledForLogin
            ? `${t('identity.pmCreated', { handle: created.identity.handle })} This passkey also signs you in to Virvi.`
            : t('identity.pmCreated', { handle: created.identity.handle }),
      )
      setCollapsedIds((prev) => setCollapsedState(prev, created.identity.id, false))
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('identity.pmCreateErr'))
    } finally {
      setCreating(false)
    }
  }

  async function handleEnrollKey(identityId: string) {
    if (!token) return
    const rawChoice = newKeyPrefs[identityId] ?? 'security_key'
    const usingExistingId = rawChoice.startsWith('existing:') ? rawChoice.slice('existing:'.length) : undefined
    const selectedExisting = usingExistingId
      ? linkableAccountPasskeys.find((p) => p.id === usingExistingId)
      : undefined
    const pref: AuthenticatorPreference =
      rawChoice === 'platform' || rawChoice === 'any' || rawChoice === 'security_key'
        ? rawChoice
        : 'security_key'
    const defaultLabel =
      selectedExisting?.label ||
      (pref === 'security_key' ? t('identity.pmDefaultHwLabel') : t('identity.pmDefaultExtraLabel'))
    const label = (newKeyLabels[identityId] || '').trim() || defaultLabel
    const enableForLogin = newKeyEnableLogin[identityId] !== false
    setBusyId(identityId)
    setError(null)
    setNotice(null)
    try {
      const res = await enrollAdditionalCredential(token, identityId, label, pref, {
        ...(usingExistingId ? { existingPasskeyId: usingExistingId } : { enableForLogin }),
      })
      setNewKeyLabels((prev) => ({ ...prev, [identityId]: '' }))
      if (usingExistingId) {
        setNewKeyPrefs((prev) => ({ ...prev, [identityId]: 'security_key' }))
      }
      setNotice(
        usingExistingId
          ? `${t('identity.pmEnrolled', { label })} (shared with your Virvi login passkey — no duplicate created)`
          : res.alsoEnabledForLogin
            ? `${t('identity.pmEnrolled', { label })} (also enabled for Virvi sign-in)`
            : t('identity.pmEnrolled', { label }),
      )
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('identity.pmEnrollErr'))
    } finally {
      setBusyId(null)
    }
  }

  async function handleEnableCredForLogin(identityId: string, credentialId: string, label: string) {
    if (!token) return
    setBusyId(identityId)
    setError(null)
    setNotice(null)
    try {
      const res = await enableProofCredentialForLogin(token, identityId, credentialId)
      setNotice(
        res.alreadyEnabled
          ? `${label} is already enabled for Virvi sign-in.`
          : `${label} is now also enabled for Virvi account sign-in — you can use the same passkey for both.`,
      )
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not enable passkey for Virvi sign-in.')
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
      const res = await revokeCredentialWithStepUp(
        token,
        revokeTarget.identityId,
        revokeTarget.credentialId,
        revokeReason.trim() ||
          (revokeCategory === 'device_upgrade'
            ? 'Routine device upgrade'
            : revokeCategory === 'device_lost'
              ? 'Device lost'
              : revokeCategory === 'compromised'
                ? 'Key or device compromised'
                : t('identity.secKitRevokeReason')),
        revokeArchive,
        revokeCategory,
        Boolean(revokeTarget.linkedLoginPasskeyId && revokeAlsoLoginPasskey),
      )
      const baseNotice = revokeArchive
        ? t('identity.pmRevokeArchivedNotice', { label: revokeTarget.label })
        : t('identity.pmRevokedNotice', { label: revokeTarget.label })
      const loginSuffix = res.loginPasskeyRevoked
        ? ' Also removed from Virvi account sign-in.'
        : res.loginPasskeyRevokeSkippedReason === 'last_sign_in_method'
          ? ' Kept enabled for Virvi sign-in because it is your only remaining sign-in method — add another sign-in method in Settings first to remove it.'
          : ''
      setNotice(`${baseNotice}${loginSuffix}`)
      setRevokeTarget(null)
      setRevokeCategory('device_upgrade')
      setRevokeReason('')
      setRevokeArchive(false)
      setRevokeAlsoLoginPasskey(false)
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('identity.pmRevokeErr'))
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
          ? t('identity.pmArchivedNotice', { label })
          : t('identity.pmRestoredNotice', { label }),
      )
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('identity.pmArchiveErr'))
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
      setNotice(t('identity.pmProfileSaved'))
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('identity.pmProfileErr'))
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
    const kindLabel = kind === 'avatar' ? t('identity.pmMediaAvatar') : t('identity.pmMediaBanner')
    try {
      const uploaded = await uploadIdentityMedia(token, identityId, kind, file)
      if (kind === 'avatar') setEditAvatarUrl(uploaded.url)
      else setEditBannerUrl(uploaded.url)
      setNotice(
        t('identity.pmUploadedMedia', {
          kind: kindLabel,
          width: String(uploaded.width),
          height: String(uploaded.height),
        }),
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : t('identity.pmUploadMediaErr', { kind: kindLabel }))
    } finally {
      setUploadingMedia(null)
    }
  }

  async function handleEnrollPqKey(identityId: string) {
    if (!token) return
    const algorithm = pqAlg[identityId] ?? 'ML-DSA-65'
    const label = (pqLabel[identityId] ?? '').trim() || t('identity.pmPqDefaultLabel', { alg: algorithm })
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
          ? t('identity.pmPqUnlockPasskey')
          : t('identity.pmPqUnlockPassphrase')
      setNotice(t('identity.pmPqEnrolled', { label, method: unlockMethod }))
      await refresh()
    } catch (err) {
      const msg = err instanceof Error ? err.message : t('identity.pmPqEnrollErr')
      if (wrapMode === 'prf' && /PRF/i.test(msg)) {
        setPqWrapMode((prev) => ({ ...prev, [identityId]: 'passphrase' }))
        setError(t('identity.pmPqPrfFallback'))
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
          ? issued.securityLevel === 'hybrid_pq'
            ? t('identity.pmQpSignedV2Hybrid')
            : t('identity.pmQpSignedV2Pq')
          : t('identity.pmQpSignedV1'),
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : t('identity.pmQpErr'))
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
          ? t('identity.pmDiscordLinkedUser', { user: discordUser })
          : t('identity.pmDiscordLinked'),
      )
    } else if (discordErr) {
      setError(
        discordErr === 'already_linked'
          ? t('identity.pmDiscordAlreadyLinked')
          : t('identity.pmDiscordLinkErr', { err: discordErr }),
      )
    }
    if (linked || discordErr) {
      params.delete('discord_linked')
      params.delete('discord_user')
      params.delete('discord_error')
      const qs = params.toString()
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`)
    }
  }, [t])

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
      setError(err instanceof Error ? err.message : t('identity.pmDiscordOAuthErr'))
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
      setNotice(t('identity.pmBindStarted', { kind: bindingKindLabel(started.kind) }))
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('identity.pmBindStartErr'))
    } finally {
      setBusyId(null)
    }
  }

  async function handleSignSiweInWallet() {
    if (!pendingBind || pendingBind.kind !== 'ethereum') return
    const eth = (window as unknown as { ethereum?: { request: (a: { method: string; params?: unknown[] }) => Promise<unknown> } }).ethereum
    if (!eth) {
      setError(t('identity.pmNoEthWallet'))
      return
    }
    try {
      const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as string[]
      const msg = String(pendingBind.instructions.siweMessage || '')
      const sig = (await eth.request({ method: 'personal_sign', params: [msg, accounts[0]] })) as string
      setBindProofInput(sig)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('identity.pmWalletCancelled'))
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
          ? t('identity.pmBindDisputed', { label: res.binding.displayLabel })
          : t('identity.pmBindVerified', { label: res.binding.displayLabel }),
      )
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('identity.pmBindVerifyErr'))
    } finally {
      setBusyId(null)
    }
  }

  async function handleLinkExistingXPost(e: FormEvent, identityId: string) {
    e.preventDefault()
    if (!token) return
    const url = (existingXUrl[identityId] ?? '').trim()
    if (!url) {
      setError(t('identity.pmExistingXEmpty'))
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
          ? t('identity.pmBindDisputed', { label: res.binding.displayLabel })
          : t('identity.pmExistingXVerified', { label: res.binding.displayLabel }),
      )
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('identity.pmExistingXErr'))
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
      await revokeBindingWithStepUp(token, identityId, bindingId, t('identity.pmUnboundReason'))
      setNotice(t('identity.pmUnboundNotice', { label }))
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('identity.pmUnbindErr'))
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
          ? t('identity.pmBindArchived', { label })
          : t('identity.pmBindRestored', { label }),
      )
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('identity.pmBindArchiveErr'))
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
        compromiseNote.trim() || t('identity.pmCompromiseFallback'),
        compromiseReissueId.trim() || undefined,
      )
      setNotice(t('identity.pmCompromisePublished', { label: compromiseTarget.label }))
      setCompromiseTarget(null)
      setCompromiseNote('')
      setCompromiseReissueId('')
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : t('identity.pmCompromiseErr'))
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
              <a href="/proof/" className="hover:text-white">
                {t('identity.pmBackProof')}
              </a>
              <a href="/trust/" className="hover:text-white">
                {t('identity.pmLinkTrust')}
              </a>
            </div>
            <a href="/settings/" className="text-sm text-gray-400 hover:text-white">
              {t('identity.pmLinkSettings')}
            </a>
          </div>

          <header className="mt-6">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-3xl font-bold tracking-tight text-white">{t('identity.pmHeaderTitle')}</h1>
              <span className="rounded-full border border-emerald-700/80 bg-emerald-950/70 px-3 py-0.5 text-xs font-semibold text-emerald-300">
                {t('identity.pmFreeBadge')}
              </span>
            </div>
            <p className="mt-2 max-w-2xl text-sm leading-relaxed text-gray-400">
              {t('identity.pmHeaderDesc')}
            </p>
          </header>
        </>
      )}

        {authLoading && (
          <div className="mt-8 rounded-xl border border-gray-800 bg-gray-900/50 p-6 text-sm text-gray-400">
            {t('identity.pmCheckingSession')}
          </div>
        )}

        {!authLoading && (!user || !token || user.trial) && (
          <div className="mt-8 rounded-xl border border-gray-800 bg-gray-900/70 p-6">
            <h2 className="text-lg font-semibold text-white">{t('identity.pmSignInTitle')}</h2>
            <p className="mt-2 text-sm text-gray-400">
              {t('identity.pmSignInDesc')}
            </p>
            <Link
              href="/signin/?next=/proof/manage/"
              className="mt-4 inline-block rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500"
            >
              {t('identity.pmSignInCta')}
            </Link>
          </div>
        )}

        {!authLoading && user && token && !user.trial && (
          <>
            <WelcomeDropCard refreshSignal={identities.reduce((acc, i) => acc + (i.bindings?.length ?? 0), identities.length)} />
            <FloatingToast
              error={error}
              notice={notice}
              onDismissError={() => setError(null)}
              onDismissNotice={() => setNotice(null)}
            />

            {/* Existing Identities */}
            <section className="mt-8 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-semibold text-white">
                  {t('identity.pmYourIdentities')} {loading ? '…' : `(${identities.length})`}
                </h2>
                {orderedIdentities.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Link
                      href="/proof/chat/"
                      className="rounded-lg border border-emerald-700/80 bg-emerald-950/40 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-900/50"
                    >
                      Encrypted Chat
                    </Link>
                    <button
                      type="button"
                      onClick={() => setCreateFormOpen((v) => !v)}
                      className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
                    >
                      {createFormOpen ? 'Hide New Identity' : '+ New Identity'}
                    </button>
                    {anyCollapsed && (
                      <button
                        type="button"
                        onClick={handleExpandAll}
                        className="rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-600 hover:bg-gray-800 hover:text-white"
                      >
                        {t('identity.pmExpandAll')}
                      </button>
                    )}
                    {anyExpanded && (
                      <button
                        type="button"
                        onClick={handleCollapseAll}
                        className="rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-600 hover:bg-gray-800 hover:text-white"
                      >
                        {t('identity.pmCollapseAll')}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {orderedIdentities.length > 1 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="text-gray-500">Jump to:</span>
                  {orderedIdentities.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        handleExpandCard(item.id)
                        document.getElementById(`identity-card-${item.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
                      }}
                      className="rounded-full border border-gray-800 bg-gray-900/70 px-2.5 py-1 font-mono text-[11px] text-gray-300 hover:border-blue-500/60 hover:text-white"
                    >
                      @{item.handle}
                    </button>
                  ))}
                </div>
              )}

              {!loading && identities.length === 0 && (
                <div className="rounded-xl border border-gray-800 bg-gray-900/40 p-6 text-sm text-gray-400">
                  {t('identity.pmNoIdentities')}
                </div>
              )}

              {orderedIdentities.map((ident, idx) => {
                const activeCreds = ident.credentials.filter((c) => c.status === 'active')
                const revokedCreds = ident.credentials.filter((c) => c.status !== 'active')
                const archivedCredCount = revokedCreds.filter((c) => Boolean(c.archivedAt)).length
                const activeBindingCount = (ident.bindings ?? []).filter((b) => b.status === 'active').length
                const activeTab: IdentityTabId = activeTabs[ident.id] ?? 'overview'
                const hardening = evaluateIdentityHardening(ident)
                const isBusy = busyId === ident.id
                const isCollapsed = collapsedSet.has(ident.id)
                const canReorder = orderedIdentities.length > 1
                const isDragging = draggingId === ident.id
                const isDropTarget = dragOverId === ident.id && draggingId !== ident.id

                const dragHandle = canReorder ? (
                  <span
                    onMouseDown={() => setDragArmedId(ident.id)}
                    onMouseUp={() => setDragArmedId(null)}
                    title={t('identity.pmDragReorderHint')}
                    aria-hidden="true"
                    className="inline-flex cursor-grab select-none items-center rounded px-1 py-1 text-gray-400 hover:bg-gray-800/80 hover:text-gray-200 active:cursor-grabbing"
                  >
                    <svg className="h-4 w-4" viewBox="0 0 16 16" fill="currentColor">
                      <circle cx="5.5" cy="3.5" r="1.25" />
                      <circle cx="10.5" cy="3.5" r="1.25" />
                      <circle cx="5.5" cy="8" r="1.25" />
                      <circle cx="10.5" cy="8" r="1.25" />
                      <circle cx="5.5" cy="12.5" r="1.25" />
                      <circle cx="10.5" cy="12.5" r="1.25" />
                    </svg>
                  </span>
                ) : null

                const reorderButtons = canReorder ? (
                  <div className="inline-flex items-center overflow-hidden rounded-lg border border-gray-700/80 bg-gray-950/80">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => handleMoveCard(ident.id, -1)}
                      aria-label={t('identity.pmMoveUpAria', { name: ident.displayName })}
                      title={t('identity.pmMoveUpAria', { name: ident.displayName })}
                      className="px-2 py-1 text-xs font-medium text-gray-300 hover:bg-gray-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      disabled={idx === orderedIdentities.length - 1}
                      onClick={() => handleMoveCard(ident.id, 1)}
                      aria-label={t('identity.pmMoveDownAria', { name: ident.displayName })}
                      title={t('identity.pmMoveDownAria', { name: ident.displayName })}
                      className="border-l border-gray-700/80 px-2 py-1 text-xs font-medium text-gray-300 hover:bg-gray-800 hover:text-white disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      ↓
                    </button>
                  </div>
                ) : null

                return (
                  <article
                    id={`identity-card-${ident.id}`}
                    key={ident.id}
                    draggable={dragArmedId === ident.id}
                    onDragStart={(e) => handleCardDragStart(e, ident.id)}
                    onDragOver={(e) => handleCardDragOver(e, ident.id)}
                    onDragLeave={(e) => {
                      if (dragOverId === ident.id && !e.currentTarget.contains(e.relatedTarget as Node | null)) {
                        setDragOverId(null)
                      }
                    }}
                    onDrop={(e) => handleCardDrop(e, ident.id)}
                    onDragEnd={handleCardDragEnd}
                    className={`overflow-hidden rounded-2xl border bg-gray-900/70 transition-all ${
                      isDropTarget
                        ? 'border-blue-500 ring-2 ring-blue-500/60'
                        : 'border-gray-800'
                    } ${isDragging ? 'opacity-60' : ''}`}
                  >
                    {isCollapsed ? (
                      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
                        <div className="flex min-w-0 flex-1 items-center gap-3">
                          {dragHandle}
                          <button
                            type="button"
                            onClick={() => handleToggleCollapse(ident.id)}
                            aria-expanded={false}
                            aria-controls={`identity-card-body-${ident.id}`}
                            className="flex min-w-0 flex-1 items-center gap-3 text-left group"
                          >
                            <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-gray-700 bg-gradient-to-br from-blue-600 to-indigo-700 text-xs font-bold text-white">
                              {ident.avatarUrl ? (
                                <img
                                  src={ident.avatarUrl}
                                  alt={t('identity.avatarAlt', { name: ident.displayName })}
                                  className="h-full w-full object-cover"
                                />
                              ) : (
                                <span aria-hidden="true">{initialsOf(ident.displayName, ident.handle)}</span>
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="truncate text-base font-semibold text-white group-hover:text-blue-200">
                                  {ident.displayName}
                                </h3>
                                <span className="rounded-full border border-gray-700 bg-gray-800 px-2 py-0.5 font-mono text-[11px] text-gray-300">
                                  @{ident.handle}
                                </span>
                                <span className="rounded-full border border-emerald-800 bg-emerald-950 px-2 py-0.5 text-[11px] text-emerald-300">
                                  {ident.chainIntegrity.valid ? t('identity.pmChainOk') : t('identity.pmChainWarn')}
                                </span>
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-gray-400">
                                <span className="font-mono text-blue-300">{ident.shortGenesisFingerprint}</span>
                                <span>
                                  {activeCreds.length === 1
                                    ? t('identity.pmSummaryKeySingle')
                                    : t('identity.pmSummaryKeys', { count: String(activeCreds.length) })}
                                </span>
                                {activeBindingCount > 0 && (
                                  <span>
                                    {activeBindingCount === 1
                                      ? t('identity.pmSummaryBindingSingle')
                                      : t('identity.pmSummaryBindings', { count: String(activeBindingCount) })}
                                  </span>
                                )}
                              </div>
                            </div>
                          </button>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              handleExpandCard(ident.id)
                              setQuickOpenId(ident.id)
                              setQuickRecipient('')
                              setQuickPlatform('')
                              setQuickDescription('')
                              setQuickCreateShortLink(false)
                            }}
                            className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
                          >
                            {t('identity.pmGenerateQuickProof')}
                          </button>
                          {reorderButtons}
                          <button
                            type="button"
                            onClick={() => handleToggleCollapse(ident.id)}
                            aria-expanded={false}
                            aria-controls={`identity-card-body-${ident.id}`}
                            aria-label={t('identity.pmExpandCardAria', { name: ident.displayName })}
                            className="inline-flex items-center gap-1 rounded-lg border border-gray-700 bg-gray-800 px-2.5 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 hover:text-white"
                          >
                            <span>{t('identity.pmExpandCard')}</span>
                            <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                              <path d="M4 6l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
                            </svg>
                          </button>
                        </div>
                      </div>
                    ) : (
                    <>
                    <div className="relative">
                      <ProfileBannerAvatar
                        displayName={ident.displayName}
                        handle={ident.handle}
                        avatarUrl={ident.avatarUrl}
                        bannerUrl={ident.bannerUrl}
                        compact
                      />
                      <div className="absolute right-3 top-3 z-20 flex items-center gap-1.5 rounded-xl border border-gray-700/80 bg-gray-950/80 p-1 backdrop-blur-sm">
                        {dragHandle}
                        {reorderButtons}
                        <button
                          type="button"
                          onClick={() => handleToggleCollapse(ident.id)}
                          aria-expanded={true}
                          aria-controls={`identity-card-body-${ident.id}`}
                          aria-label={t('identity.pmCollapseCardAria', { name: ident.displayName })}
                          className="inline-flex items-center gap-1 rounded-lg border border-gray-700/80 bg-gray-900/90 px-2.5 py-1 text-xs font-medium text-gray-200 hover:bg-gray-800 hover:text-white"
                        >
                          <span>{t('identity.pmCollapseCard')}</span>
                          <svg className="h-3.5 w-3.5" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                            <path d="M4 10l4-4 4 4" strokeLinecap="round" strokeLinejoin="round" />
                          </svg>
                        </button>
                      </div>
                    </div>
                    <div id={`identity-card-body-${ident.id}`} className="px-6 pb-6 pt-3">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-xl font-bold text-white">{ident.displayName}</h3>
                          <span className="rounded-full border border-gray-700 bg-gray-800 px-2.5 py-0.5 font-mono text-xs text-gray-300">
                            @{ident.handle}
                          </span>
                          <span className="rounded-full border border-emerald-800 bg-emerald-950 px-2 py-0.5 text-[11px] text-emerald-300">
                            {ident.chainIntegrity.valid ? t('identity.pmChainOk') : t('identity.pmChainWarn')}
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
                          {quickOpenId === ident.id ? t('identity.pmCloseQuickProof') : t('identity.pmGenerateQuickProof')}
                        </button>
                        <Link
                          href={`/proof/${encodeURIComponent(ident.handle)}/`}
                          className="rounded-lg border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-gray-700"
                        >
                          {t('identity.pmViewPublicProfile')}
                        </Link>
                        <a
                          href={publicManifestDownloadUrl(ident.handle)}
                          className="rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 text-xs font-medium text-gray-300 hover:bg-gray-800"
                        >
                          {t('identity.pmManifestJson')}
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
                          {editingId === ident.id ? t('identity.pmCancelEdit') : t('identity.pmEditProfile')}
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
                          <h4 className="text-sm font-semibold text-white">{t('identity.pmQpTitle')}</h4>
                          <p className="mt-1 text-xs text-amber-300">
                            {t('identity.pmQpReplayWarn')}
                          </p>
                        </div>
                        {hasPq && (
                          <div className="rounded-lg border border-purple-800/70 bg-purple-950/30 p-3 space-y-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <label htmlFor={`qp-mode-${ident.id}`} className="text-xs font-semibold text-purple-200">
                                {t('identity.pmQpSigProtection')}
                              </label>
                              <span className="rounded-full border border-purple-700 bg-purple-900/50 px-2 py-0.5 text-[10px] font-semibold text-purple-200">
                                {primaryPq.vaultKdf === 'webauthn-prf-hkdf-sha384'
                                  ? t('identity.pmQpOneTapReady')
                                  : t('identity.pmQpPassphraseLocked')}
                              </span>
                            </div>
                            <select
                              id={`qp-mode-${ident.id}`}
                              value={effectiveQuickMode}
                              onChange={(e) => setQuickSigningMode(e.target.value as 'v2_hybrid' | 'v2_pq' | 'v1')}
                              className="w-full rounded-lg border border-purple-800/80 bg-gray-950 px-3 py-1.5 text-xs text-white"
                            >
                              <option value="v2_hybrid">
                                {t('identity.pmQpModeHybrid', { alg: primaryPq.algorithm })}
                              </option>
                              {primaryPq.vaultKdf !== 'webauthn-prf-hkdf-sha384' && (
                                <option value="v2_pq">
                                  {t('identity.pmQpModePq', { alg: primaryPq.algorithm })}
                                </option>
                              )}
                              {!policyRequiresPq && (
                                <option value="v1">{t('identity.pmQpModeV1')}</option>
                              )}
                            </select>
                            {needsPqPassphrase && (
                              <div>
                                <label htmlFor={`qp-pq-pass-${ident.id}`} className="block text-[11px] text-purple-200">
                                  {t('identity.pmQpPassphraseLabel', { label: primaryPq.label })}
                                </label>
                                <input
                                  id={`qp-pq-pass-${ident.id}`}
                                  type="password"
                                  value={quickPqPassphrase}
                                  onChange={(e) => setQuickPqPassphrase(e.target.value)}
                                  placeholder={t('identity.pmQpPassphrasePlaceholder')}
                                  className="mt-1 w-full rounded-lg border border-purple-800/80 bg-gray-950 px-3 py-1.5 text-xs text-white"
                                />
                              </div>
                            )}
                          </div>
                        )}
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div>
                            <label htmlFor={`qp-recipient-${ident.id}`} className="block text-xs text-gray-300">
                              {t('identity.pmQpRecipient')}
                            </label>
                            <input
                              id={`qp-recipient-${ident.id}`}
                              type="text"
                              maxLength={160}
                              value={quickRecipient}
                              onChange={(e) => setQuickRecipient(e.target.value)}
                              placeholder={t('identity.pmQpRecipientPlaceholder')}
                              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white"
                            />
                          </div>
                          <div>
                            <label htmlFor={`qp-platform-${ident.id}`} className="block text-xs text-gray-300">
                              {t('identity.pmQpPlatform')}
                            </label>
                            <input
                              id={`qp-platform-${ident.id}`}
                              type="text"
                              maxLength={64}
                              value={quickPlatform}
                              onChange={(e) => setQuickPlatform(e.target.value)}
                              placeholder={t('identity.pmQpPlatformPlaceholder')}
                              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white"
                            />
                          </div>
                        </div>
                        <div>
                          <label htmlFor={`qp-desc-${ident.id}`} className="block text-xs text-gray-300">
                            {t('identity.pmQpDesc')}
                          </label>
                          <input
                            id={`qp-desc-${ident.id}`}
                            type="text"
                            maxLength={240}
                            value={quickDescription}
                            onChange={(e) => setQuickDescription(e.target.value)}
                            placeholder={t('identity.pmQpDescPlaceholder')}
                            className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white"
                          />
                        </div>
                        <div className="rounded-lg border border-gray-800 bg-gray-900/60 p-3 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-medium text-gray-200">
                              {t('identity.pmQpContentTitle')}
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
                                {t('identity.pmQpClearHash')}
                              </button>
                            )}
                          </div>
                          <div className="grid gap-2 sm:grid-cols-2">
                            <div>
                              <label htmlFor={`qp-file-${ident.id}`} className="block text-[11px] text-gray-400">
                                {t('identity.pmQpFileLabel')}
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
                                {t('identity.pmQpStmtLabel')}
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
                                placeholder={t('identity.pmQpStmtPlaceholder')}
                                className="mt-1 w-full rounded border border-gray-700 bg-gray-950 px-2.5 py-1 text-xs text-white"
                              />
                            </div>
                          </div>
                          {quickContent && (
                            <div className="rounded border border-emerald-800/70 bg-emerald-950/30 px-2.5 py-2 font-mono text-[11px] text-emerald-200 break-all">
                              <div>
                                {quickContent.name} ({t('identity.pmQpBytes', { bytes: quickContent.bytes.toLocaleString(), type: quickContent.type })})
                              </div>
                              <div className="mt-0.5 text-emerald-300">SHA-256: {quickContent.sha256}</div>
                            </div>
                          )}
                          <p className="text-[11px] leading-relaxed text-gray-400">
                            {t('identity.pmQpContentDisclaimer')}
                          </p>
                        </div>
                        <label className="flex items-center gap-2 text-xs text-gray-300">
                          <input
                            type="checkbox"
                            checked={quickCreateShortLink}
                            onChange={(e) => setQuickCreateShortLink(e.target.checked)}
                            className="rounded border-gray-600"
                          />
                          {t('identity.pmQpShortLink')}
                        </label>
                        <button
                          type="submit"
                          disabled={isBusy}
                          className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                        >
                          {isBusy
                            ? effectiveQuickMode === 'v2_hybrid'
                              ? t('identity.pmQpSigningDevice')
                              : effectiveQuickMode === 'v2_pq'
                                ? t('identity.pmQpSigningPq')
                                : t('identity.pmQpSigningDevice')
                            : effectiveQuickMode === 'v2_hybrid' || effectiveQuickMode === 'v2_pq'
                              ? t('identity.pmQpSignPq')
                              : t('identity.pmQpSignQuick')}
                        </button>
                      </form>
                      )
                    })()}

                    {quickOutput && quickOutput.identityId === ident.id && (
                      <div className="mt-4 space-y-3 rounded-xl border border-emerald-800/80 bg-emerald-950/20 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-emerald-300">
                            {quickOutput.securityLevel === 'hybrid_pq' || quickOutput.securityLevel === 'pq_only'
                              ? t('identity.pmQpReadyPq', {
                                  time: new Date(quickOutput.proof.expiresAt * 1000).toLocaleTimeString(),
                                })
                              : t('identity.pmQpReadyStd', {
                                  time: new Date(quickOutput.proof.expiresAt * 1000).toLocaleTimeString(),
                                })}
                          </span>
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => copyQuickValue('json', JSON.stringify(quickOutput.proof, null, 2))}
                              className="rounded bg-gray-800 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-gray-700"
                            >
                              {copiedQuick === 'json' ? t('identity.pmCopiedJson') : t('identity.pmCopyJson')}
                            </button>
                            <button
                              type="button"
                              onClick={() => downloadProofFile(quickOutput.proof)}
                              className="rounded bg-gray-800 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-gray-700"
                            >
                              {t('identity.pmDownloadProof')}
                            </button>
                            <button
                              type="button"
                              onClick={() => copyQuickValue('frag', quickOutput.fragmentUrl)}
                              className="rounded bg-blue-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-600"
                            >
                              {copiedQuick === 'frag' ? t('identity.pmCopiedFrag') : t('identity.pmCopySelfContained')}
                            </button>
                            {quickOutput.shareUrl && (
                              <button
                                type="button"
                                onClick={() => copyQuickValue('short', quickOutput.shareUrl!)}
                                className="rounded bg-emerald-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-600"
                              >
                                {copiedQuick === 'short' ? t('identity.pmCopiedShort') : t('identity.pmCopyShort')}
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
                          {t('identity.pmEditProfileDesc')}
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
                                {t('identity.pmAvatarLabel')}
                              </label>
                              <div className="flex items-center gap-2">
                                <label className="cursor-pointer rounded border border-blue-700 bg-blue-950/60 px-2 py-0.5 text-[11px] font-medium text-blue-200 hover:bg-blue-900/60">
                                  {uploadingMedia === 'avatar' ? t('identity.pmUploading') : t('identity.pmUploadImage')}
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
                                    {t('identity.pmRemove')}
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
                              placeholder={t('identity.pmAvatarPlaceholder')}
                              className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white placeholder-gray-500"
                            />
                          </div>

                          <div className="space-y-1.5">
                            <div className="flex items-center justify-between gap-2">
                              <label htmlFor={`edit-banner-${ident.id}`} className="text-xs font-medium text-gray-300">
                                {t('identity.pmBannerLabel')}
                              </label>
                              <div className="flex items-center gap-2">
                                <label className="cursor-pointer rounded border border-blue-700 bg-blue-950/60 px-2 py-0.5 text-[11px] font-medium text-blue-200 hover:bg-blue-900/60">
                                  {uploadingMedia === 'banner' ? t('identity.pmUploading') : t('identity.pmUploadImage')}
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
                                    {t('identity.pmRemove')}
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
                              placeholder={t('identity.pmBannerPlaceholder')}
                              className="w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white placeholder-gray-500"
                            />
                          </div>
                        </div>

                        <div>
                          <label htmlFor={`edit-name-${ident.id}`} className="block text-xs font-medium text-gray-300">
                            {t('identity.pmDisplayName')}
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
                            {t('identity.pmBiography')}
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
                          {isBusy ? t('identity.pmVerifyingKey') : t('identity.pmVerifySaveProfile')}
                        </button>
                      </form>
                    )}

                    {/* Always-Pinned Emergency Recovery Hold Alert (never hidden inside a tab) */}
                    {token && (
                      <div className="mt-4">
                        <PendingRecoveryHoldBanner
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

                    {/* Continuous 5-Stage Hardening Coach */}
                    <div className="mt-5">
                      <HardeningCoach
                        identity={ident}
                        onNavigateTab={(tab) => setIdentityTab(ident.id, tab)}
                      />
                    </div>

                    {/* 5 Focused Workspace Tabs (WAI-ARIA roving tabindex) */}
                    <div
                      role="tablist"
                      aria-label={`Manage @${ident.handle}`}
                      onKeyDown={rovingKeys}
                      className="mt-5 flex flex-wrap gap-1.5 border-b border-gray-800 pb-3"
                    >
                      {(
                        [
                          { id: 'overview' as const, label: 'Overview & Prove', badge: null },
                          {
                            id: 'accounts' as const,
                            label: 'Accounts',
                            badge: String(hardening.activeAccountCount),
                            tone: hardening.activeAccountCount > 0 ? 'emerald' : 'amber',
                          },
                          {
                            id: 'devices' as const,
                            label: 'Devices & Keys',
                            badge:
                              hardening.activePqCount > 0
                                ? `${hardening.activeDeviceCount} · PQ`
                                : String(hardening.activeDeviceCount),
                            tone: hardening.activePqCount > 0 ? 'indigo' : 'neutral',
                          },
                          {
                            id: 'recovery' as const,
                            label: 'Recovery & Backup',
                            badge: hardening.activeRecoveryCount > 0 ? '✓' : 'Needs backup',
                            tone: hardening.activeRecoveryCount > 0 ? 'emerald' : 'amber',
                          },
                          {
                            id: 'safety' as const,
                            label: 'Safety & AI Agents',
                            badge: null,
                            tone: 'neutral',
                          },
                        ] as const
                      ).map((tab, tabIdx) => {
                        const selected = activeTab === tab.id
                        return (
                          <button
                            key={tab.id}
                            id={`tab-${ident.id}-${tab.id}`}
                            role="tab"
                            type="button"
                            aria-selected={selected}
                            aria-controls={`panel-${ident.id}-${tab.id}`}
                            tabIndex={rovingTabIndex(selected, tabIdx, true)}
                            onClick={() => setIdentityTab(ident.id, tab.id)}
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
                              selected
                                ? 'border-blue-500/70 bg-blue-600/20 text-white'
                                : 'border-gray-800 bg-gray-950/60 text-gray-400 hover:border-gray-700 hover:text-gray-200'
                            }`}
                          >
                            <span>{tab.label}</span>
                            {tab.badge && (
                              <span
                                className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                                  tab.tone === 'emerald'
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : tab.tone === 'amber'
                                      ? 'bg-amber-500/20 text-amber-200'
                                      : tab.tone === 'indigo'
                                        ? 'bg-indigo-500/20 text-indigo-200'
                                        : 'bg-gray-800 text-gray-300'
                                }`}
                              >
                                {tab.badge}
                              </span>
                            )}
                          </button>
                        )
                      })}
                    </div>

                    {/* TAB 1: Overview & Prove (Daily Actions + At-a-Glance Posture) */}
                    {activeTab === 'overview' && (
                      <div
                        id={`panel-${ident.id}-overview`}
                        role="tabpanel"
                        aria-labelledby={`tab-${ident.id}-overview`}
                        className="mt-5 space-y-5"
                      >
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div className="rounded-xl border border-blue-900/60 bg-blue-950/20 p-4 flex flex-col justify-between gap-3">
                            <div>
                              <h4 className="text-sm font-semibold text-white">Generate a Quick Proof</h4>
                              <p className="mt-1 text-xs leading-relaxed text-gray-300">
                                Sign a reusable cryptographic statement or file hash with your passkey (and ML-DSA
                                post-quantum key when enabled).
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={() => setQuickOpenId((prev) => (prev === ident.id ? null : ident.id))}
                              className="self-start rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
                            >
                              {quickOpenId === ident.id ? 'Hide Quick Proof Form' : 'Open Quick Proof Form'}
                            </button>
                          </div>
                          <div className="rounded-xl border border-emerald-900/60 bg-emerald-950/20 p-4 flex flex-col justify-between gap-3">
                            <div>
                              <h4 className="text-sm font-semibold text-white">Share Public Identity &amp; Verify</h4>
                              <p className="mt-1 text-xs leading-relaxed text-gray-300">
                                Share your public proof page so anyone can verify your linked accounts, issue a live
                                challenge, or check proofs offline.
                              </p>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <a
                                href={`/proof/${encodeURIComponent(ident.handle)}/`}
                                className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                              >
                                View @{ident.handle} ↗
                              </a>
                              <a
                                href="/proof/verify/"
                                className="rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs font-medium text-gray-200 hover:border-gray-500"
                              >
                                Open Verifier
                              </a>
                            </div>
                          </div>
                        </div>

                        {/* 4 Clickable Posture Summary Tiles */}
                        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                          <button
                            type="button"
                            onClick={() => setIdentityTab(ident.id, 'accounts')}
                            className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5 text-left hover:border-blue-500/50 transition-colors"
                          >
                            <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                              Linked Accounts
                            </p>
                            <p className="mt-1 text-lg font-bold text-white">{hardening.activeAccountCount}</p>
                            <p className="mt-0.5 text-[11px] text-gray-400">
                              {hardening.activeAccountCount > 0
                                ? 'Wallet, social & domain proofs'
                                : 'Link your first account →'}
                            </p>
                          </button>
                          <button
                            type="button"
                            onClick={() => setIdentityTab(ident.id, 'devices')}
                            className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5 text-left hover:border-blue-500/50 transition-colors"
                          >
                            <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                              Signing Devices
                            </p>
                            <p className="mt-1 text-lg font-bold text-white">
                              {hardening.activeDeviceCount}{' '}
                              <span className="text-xs font-normal text-indigo-300">
                                {hardening.activePqCount > 0 ? '· Post-Quantum ✓' : '· PQ optional'}
                              </span>
                            </p>
                            <p className="mt-0.5 text-[11px] text-gray-400">
                              {hardening.independentFactorCount} independent{' '}
                              {hardening.independentFactorCount === 1 ? 'factor' : 'factors'}
                            </p>
                          </button>
                          <button
                            type="button"
                            onClick={() => setIdentityTab(ident.id, 'recovery')}
                            className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5 text-left hover:border-blue-500/50 transition-colors"
                          >
                            <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                              Device-Loss Backup
                            </p>
                            <p
                              className={`mt-1 text-lg font-bold ${
                                hardening.activeRecoveryCount > 0 ? 'text-emerald-300' : 'text-amber-300'
                              }`}
                            >
                              {hardening.activeRecoveryCount > 0 ? 'Protected ✓' : 'Needs Backup'}
                            </p>
                            <p className="mt-0.5 text-[11px] text-gray-400">
                              24-word phrase &amp; Trusted Guardians
                            </p>
                          </button>
                          <button
                            type="button"
                            onClick={() => setIdentityTab(ident.id, 'safety')}
                            className="rounded-xl border border-gray-800 bg-gray-950/70 p-3.5 text-left hover:border-blue-500/50 transition-colors"
                          >
                            <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                              Safety &amp; AI Agents
                            </p>
                            <p className="mt-1 text-lg font-bold text-white">Configure</p>
                            <p className="mt-0.5 text-[11px] text-gray-400">
                              Duress Alarm, AI delegation &amp; logs
                            </p>
                          </button>
                        </div>
                      </div>
                    )}

                    {/* TAB 3: Devices & Keys (Enrolled Credentials + Post-Quantum) */}
                    {activeTab === 'devices' && (
                    <div
                      id={`panel-${ident.id}-devices`}
                      role="tabpanel"
                      aria-labelledby={`tab-${ident.id}-devices`}
                      className="mt-5"
                    >
                      <h4 className="text-sm font-semibold text-white">
                        {t('identity.pmCredsTitle', {
                          active: String(activeCreds.length),
                          revoked:
                            revokedCreds.length > 0
                              ? t('identity.pmCredsRevokedPart', { count: String(revokedCreds.length) })
                              : '',
                          archived:
                            archivedCredCount > 0
                              ? t('identity.pmCredsArchivedPart', { count: String(archivedCredCount) })
                              : '',
                        })}
                      </h4>
                      <p className="mt-1 text-xs text-gray-400">
                        {t('identity.pmCredsDesc')}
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
                                    {t('identity.pmGenesisBadge')}
                                  </span>
                                )}
                                {isPq ? (
                                  <>
                                    <span
                                      title={t('identity.pmQuantumSafeTooltip')}
                                      className="rounded border border-purple-700 bg-purple-950 px-2 py-0.5 text-[10px] font-semibold text-purple-200"
                                    >
                                      {t('identity.pmQuantumSafeBadge')}
                                    </span>
                                    <span className="rounded bg-gray-800 px-2 py-0.5 text-[10px] text-gray-300">
                                      {c.vaultKdf === 'webauthn-prf-hkdf-sha384'
                                        ? t('identity.pmPasskeyLocked')
                                        : c.vaultKdf === 'pbkdf2-sha384'
                                          ? t('identity.pmQpPassphraseLocked')
                                          : t('identity.pmBrowserOnly')}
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
                                {!isPq && c.linkedLoginPasskeyId && (
                                  <span
                                    title="This passkey works for both Virvi account sign-in and Virvi Proof signing"
                                    className="rounded border border-emerald-800 bg-emerald-950/70 px-2 py-0.5 text-[10px] text-emerald-300"
                                  >
                                    Sign-In + Proof
                                  </span>
                                )}
                              </div>
                              <p className="mt-1 font-mono text-[11px] text-gray-400">
                                {c.shortKeyFingerprint} · {isPq ? t('identity.pmPqEncryptedNote') : attestationLabel(c.attestationType)}
                              </p>
                            </div>
                            <div className="flex flex-wrap items-center gap-2">
                              {!isPq && !c.linkedLoginPasskeyId && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  title="Allow this Virvi Proof passkey to also sign in to your Virvi account so you don't need separate passkeys"
                                  onClick={() => void handleEnableCredForLogin(ident.id, c.id, c.label)}
                                  className="rounded-lg border border-emerald-800/80 bg-emerald-950/40 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-900/50 disabled:opacity-40"
                                >
                                  Enable for Sign-In
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={isBusy || isLastWebAuthn}
                                title={
                                  isLastWebAuthn
                                    ? t('identity.pmRevokeLastTitle')
                                    : t('identity.pmRevokeTitle')
                                }
                                onClick={() => {
                                  setRevokeTarget({
                                    identityId: ident.id,
                                    credentialId: c.id,
                                    label: c.label,
                                    linkedLoginPasskeyId: c.linkedLoginPasskeyId ?? null,
                                  })
                                  setRevokeCategory('device_upgrade')
                                  setRevokeReason('')
                                  setRevokeArchive(false)
                                  setRevokeAlsoLoginPasskey(false)
                                }}
                                className="rounded-lg border border-red-900/70 bg-red-950/40 px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-red-900/50 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                {isLastWebAuthn ? t('identity.pmLastActiveKey') : t('identity.pmRevoke')}
                              </button>
                            </div>
                          </div>
                          )
                        })}
                      </div>

                      {revokedCreds.length > 0 && (
                        <details className="mt-3 rounded-xl border border-gray-800/80 bg-gray-950/40">
                          <summary className="cursor-pointer select-none px-4 py-2.5 text-xs font-medium text-gray-300 hover:text-white">
                            {t('identity.pmRevokedDetails', {
                              count: String(revokedCreds.length),
                              hidden:
                                archivedCredCount > 0
                                  ? t('identity.pmRevokedHiddenPart', { count: String(archivedCredCount) })
                                  : '',
                            })}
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
                                        {t('identity.pmGenesisBadge')}
                                      </span>
                                    )}
                                    <span className="rounded bg-gray-800 px-2 py-0.5 text-[10px] text-gray-300">
                                      {storageClassLabel(c.storageClass)}
                                    </span>
                                    <span className="rounded bg-gray-800 px-2 py-0.5 font-mono text-[10px] text-gray-300">
                                      {c.algorithm}
                                    </span>
                                    <span className="rounded bg-red-950 px-2 py-0.5 text-[10px] text-red-300 border border-red-900">
                                      {t('identity.pmRevokedBadge')}
                                    </span>
                                    {c.archivedAt && (
                                      <span className="rounded bg-gray-800 px-2 py-0.5 text-[10px] text-gray-400 border border-gray-700">
                                        {t('identity.pmArchivedBadge')}
                                      </span>
                                    )}
                                  </div>
                                  <p className="mt-1 font-mono text-[11px] text-gray-400">
                                    {c.shortKeyFingerprint} · {attestationLabel(c.attestationType)}
                                    {c.revokedAt
                                      ? t('identity.pmRevokedDate', { date: new Date(c.revokedAt).toLocaleDateString() })
                                      : ''}
                                  </p>
                                  {c.revokeReason && (
                                    <p className="mt-0.5 text-[11px] text-gray-400">
                                      {t('identity.pmReasonLine', { reason: c.revokeReason })}
                                    </p>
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
                                  {c.archivedAt ? t('identity.pmShowOnProfile') : t('identity.pmArchive')}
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
                            {t('identity.pmRevokeConfirm1')} <strong>{revokeTarget.label}</strong>{' '}
                            {t('identity.pmRevokeConfirm2')}{' '}
                            <strong>{t('identity.pmRevokeConfirm3')}</strong> {t('identity.pmRevokeConfirm4')}
                          </p>
                          <div>
                            <label htmlFor={`revoke-cat-${ident.id}`} className="block text-xs text-gray-300">
                              Why are you retiring or revoking this device?
                            </label>
                            <select
                              id={`revoke-cat-${ident.id}`}
                              value={revokeCategory}
                              onChange={(e) => {
                                const next = e.target.value as CredentialRevokeCategory
                                setRevokeCategory(next)
                                if (revokeTarget.linkedLoginPasskeyId && (next === 'device_lost' || next === 'compromised')) {
                                  setRevokeAlsoLoginPasskey(true)
                                }
                              }}
                              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white"
                            >
                              <option value="device_upgrade">Routine device upgrade (shows calm Retired badge; continuity stays intact)</option>
                              <option value="device_lost">Lost device</option>
                              <option value="compromised">Compromised key / device</option>
                              <option value="other">Other</option>
                            </select>
                          </div>
                          <div>
                            <label htmlFor={`revoke-reason-${ident.id}`} className="block text-xs text-gray-300">
                              {t('identity.pmRevokeReasonLabel')}
                            </label>
                            <input
                              id={`revoke-reason-${ident.id}`}
                              type="text"
                              maxLength={240}
                              value={revokeReason}
                              onChange={(e) => setRevokeReason(e.target.value)}
                              placeholder={t('identity.pmRevokeReasonPlaceholder')}
                              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white"
                            />
                          </div>
                          {revokeTarget.linkedLoginPasskeyId && (
                            <label className="flex items-start gap-2 rounded-lg border border-amber-900/60 bg-amber-950/30 p-2.5 text-xs text-amber-100">
                              <input
                                type="checkbox"
                                checked={revokeAlsoLoginPasskey}
                                onChange={(e) => setRevokeAlsoLoginPasskey(e.target.checked)}
                                className="mt-0.5 rounded border-amber-700 bg-gray-900"
                              />
                              <span>
                                <strong>Also remove from Virvi account sign-in</strong> — recommended if this device was
                                lost, stolen, or retired (skipped automatically if it is your only sign-in method).
                              </span>
                            </label>
                          )}
                          <label className="flex items-start gap-2 text-xs text-gray-300">
                            <input
                              type="checkbox"
                              checked={revokeArchive}
                              onChange={(e) => setRevokeArchive(e.target.checked)}
                              className="mt-0.5 rounded border-gray-600 bg-gray-900"
                            />
                            <span>
                              {t('identity.pmRevokeArchiveLabel')}
                            </span>
                          </label>
                          <div className="flex gap-2">
                            <button
                              type="submit"
                              disabled={isBusy}
                              className="rounded-lg bg-red-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-red-500 disabled:opacity-50"
                            >
                              {isBusy ? t('identity.pmVerifying') : t('identity.pmConfirmRevokeBtn')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setRevokeTarget(null)}
                              className="rounded-lg bg-gray-800 px-3.5 py-1.5 text-xs text-gray-300 hover:bg-gray-700"
                            >
                              {t('identity.vcCancel')}
                            </button>
                          </div>
                        </form>
                      )}

                      {/* Upgrading to a New Device Guide */}
                      <div className="mt-4 rounded-xl border border-blue-900/60 bg-blue-950/20 px-4 py-3 text-xs text-blue-100/90">
                        <strong className="text-blue-200">Upgrading or replacing a phone/laptop?</strong>{' '}
                        Upgrading devices never makes you look like an impersonator: (1) enroll your new device below
                        first, then (2) click Revoke on your old device and pick <strong>Routine device upgrade</strong>.
                        Past proofs remain valid and your continuity stays unbroken.
                      </div>

                      {/* Add Another Credential */}
                      <div className="mt-4 grid gap-2 sm:grid-cols-[260px_1fr_auto] sm:items-end">
                        <div>
                          <label
                            htmlFor={`new-key-type-${ident.id}`}
                            className="block text-xs font-medium text-gray-300"
                          >
                            {t('identity.pmAuthTypeLabel')}
                          </label>
                          <select
                            id={`new-key-type-${ident.id}`}
                            value={newKeyPrefs[ident.id] ?? 'security_key'}
                            onChange={(e) =>
                              setNewKeyPrefs((prev) => ({
                                ...prev,
                                [ident.id]: e.target.value,
                              }))
                            }
                            className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white"
                          >
                            {linkableAccountPasskeys.length > 0 && (
                              <optgroup label="Reuse existing Virvi login passkey">
                                {linkableAccountPasskeys.map((pk) => (
                                  <option key={pk.id} value={`existing:${pk.id}`}>
                                    Virvi login passkey: {pk.label} ({pk.backedUp ? 'Synced' : 'Device-bound'})
                                  </option>
                                ))}
                              </optgroup>
                            )}
                            <optgroup label="Register a new passkey or hardware key">
                              <option value="security_key">{t('identity.pmAuthSecurityKey')}</option>
                              <option value="platform">{t('identity.pmAuthPlatform')}</option>
                              <option value="any">{t('identity.pmAuthAny')}</option>
                            </optgroup>
                          </select>
                        </div>
                        <div>
                          <label
                            htmlFor={`new-key-label-${ident.id}`}
                            className="block text-xs font-medium text-gray-300"
                          >
                            {t('identity.pmKeyLabel')}
                          </label>
                          <input
                            id={`new-key-label-${ident.id}`}
                            type="text"
                            maxLength={80}
                            value={newKeyLabels[ident.id] ?? ''}
                            onChange={(e) =>
                              setNewKeyLabels((prev) => ({ ...prev, [ident.id]: e.target.value }))
                            }
                            placeholder={t('identity.pmKeyLabelPlaceholder')}
                            className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white placeholder-gray-500"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleEnrollKey(ident.id)}
                          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                        >
                          {isBusy ? t('identity.pmConfirmDevice') : t('identity.pmAddKey')}
                        </button>
                      </div>
                      {!(newKeyPrefs[ident.id] ?? 'security_key').startsWith('existing:') && (
                        <label className="mt-2 flex items-center gap-2 text-xs text-gray-300">
                          <input
                            type="checkbox"
                            checked={newKeyEnableLogin[ident.id] !== false}
                            onChange={(e) =>
                              setNewKeyEnableLogin((prev) => ({ ...prev, [ident.id]: e.target.checked }))
                            }
                            className="rounded border-gray-600 bg-gray-900"
                          />
                          <span>Also allow this passkey to sign in to my Virvi account (avoids duplicate passkeys)</span>
                        </label>
                      )}
                      <p className="mt-1.5 text-[11px] text-gray-500">
                        {t('identity.pmHwTip1')} <strong>{t('identity.pmHwTip2')}</strong>{' '}
                        {t('identity.pmHwTip3')}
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
                                  {t('identity.pmPqTitle')}
                                </h5>
                                <span className="rounded-full border border-purple-800 bg-purple-950/80 px-2 py-0.5 text-[10px] font-medium text-purple-200">
                                  {hasActivePq ? t('identity.pmPqActive') : t('identity.pmPqOptional')}
                                </span>
                              </div>
                              <span className="rounded-full border border-purple-800/80 bg-purple-950/60 px-2.5 py-0.5 text-[10px] font-medium text-purple-200">
                                {t('identity.pmPqPrivateBadge')}
                              </span>
                            </div>

                            <p className="mt-1.5 text-xs leading-relaxed text-gray-300">
                              {hasActivePq
                                ? t('identity.pmPqDescActive')
                                : t('identity.pmPqDescInactive')}
                            </p>

                            {!hasActivePq && (
                              <ol className="mt-2.5 space-y-1 text-xs text-gray-300 list-decimal list-inside">
                                <li>{t('identity.pmPqStep1')}</li>
                                <li>{t('identity.pmPqStep2')}</li>
                                <li>{t('identity.pmPqStep3')}</li>
                              </ol>
                            )}

                            {wrapMode === 'passphrase' && (
                              <div className="mt-3">
                                <label htmlFor={`pq-pass-${ident.id}`} className="block text-xs font-medium text-purple-200">
                                  {t('identity.pmPqChoosePassphrase')}
                                </label>
                                <input
                                  id={`pq-pass-${ident.id}`}
                                  type="password"
                                  value={pqPassphrase[ident.id] ?? ''}
                                  onChange={(e) => setPqPassphrase((prev) => ({ ...prev, [ident.id]: e.target.value }))}
                                  placeholder={t('identity.pmPqPassPlaceholder')}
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
                                  ? t('identity.pmConfirmDevice')
                                  : hasActivePq
                                    ? t('identity.pmPqAddAnother')
                                    : t('identity.pmPqTurnOn')}
                              </button>
                              <button
                                type="button"
                                aria-expanded={advOpen}
                                onClick={() =>
                                  setPqAdvancedOpen((prev) => ({ ...prev, [ident.id]: !prev[ident.id] }))
                                }
                                className="text-xs font-medium text-purple-300 hover:text-purple-200 underline-offset-2 hover:underline"
                              >
                                {advOpen ? t('identity.pmPqHideAdvanced') : t('identity.pmPqShowAdvanced')}
                              </button>
                            </div>

                            {advOpen && (
                              <div className="mt-3.5 space-y-3 border-t border-purple-900/60 pt-3">
                                <div className="grid gap-2.5 sm:grid-cols-3">
                                  <div>
                                    <label htmlFor={`pq-wrap-${ident.id}`} className="block text-[11px] font-medium text-gray-300">
                                      {t('identity.pmPqHowUnlock')}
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
                                      <option value="prf">{t('identity.pmPqOptPrf')}</option>
                                      <option value="passphrase">{t('identity.pmPqOptPassphrase')}</option>
                                    </select>
                                  </div>
                                  <div>
                                    <label htmlFor={`pq-alg-${ident.id}`} className="block text-[11px] font-medium text-gray-300">
                                      {t('identity.pmPqStrength')}
                                    </label>
                                    <select
                                      id={`pq-alg-${ident.id}`}
                                      value={pqAlg[ident.id] ?? 'ML-DSA-65'}
                                      onChange={(e) =>
                                        setPqAlg((prev) => ({ ...prev, [ident.id]: e.target.value as AllowedPqAlgorithm }))
                                      }
                                      className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-2.5 py-2 text-xs text-white"
                                    >
                                      <option value="ML-DSA-65">{t('identity.pmPqOpt65')}</option>
                                      <option value="ML-DSA-87">{t('identity.pmPqOpt87')}</option>
                                    </select>
                                  </div>
                                  <div>
                                    <label htmlFor={`pq-label-${ident.id}`} className="block text-[11px] font-medium text-gray-300">
                                      {t('identity.pmPqNameOptional')}
                                    </label>
                                    <input
                                      id={`pq-label-${ident.id}`}
                                      type="text"
                                      maxLength={80}
                                      value={pqLabel[ident.id] ?? ''}
                                      onChange={(e) => setPqLabel((prev) => ({ ...prev, [ident.id]: e.target.value }))}
                                      placeholder={t('identity.pmPqNamePlaceholder')}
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
                                  {t('identity.pmPqServerBackup')}
                                </label>

                                <p className="text-[11px] leading-relaxed text-gray-400">
                                  <strong>{t('identity.pmPqTechLabel')}</strong> {t('identity.pmPqTechBody')}
                                </p>
                              </div>
                            )}
                          </div>
                        )
                      })()}
                    </div>
                    )}

                    {/* TAB 2: Accounts (External Account Bindings & Compromised Wallet Protection) */}
                    {activeTab === 'accounts' && (
                    <div
                      id={`panel-${ident.id}-accounts`}
                      role="tabpanel"
                      aria-labelledby={`tab-${ident.id}-accounts`}
                      className="mt-5"
                    >
                      {(() => {
                        const { visible: visibleBindings, archived: archivedBindings } = partitionManagedBindings(ident.bindings)
                        const renderBindingRow = (b: (typeof visibleBindings)[number]) => (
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
                                    {t('identity.pmGenesisAnchored')}
                                  </span>
                                )}
                                {b.status === 'revoked' && b.archivedAt && (
                                  <span className="rounded bg-gray-800 px-2 py-0.5 text-[10px] text-gray-400 border border-gray-700">
                                    {t('identity.pmArchivedBadge')}
                                  </span>
                                )}
                              </div>
                              {b.disputeReason && (
                                <p className={`mt-1 ${b.status === 'revoked' ? 'text-gray-400' : 'text-amber-300'}`}>
                                  {b.disputeReason}
                                </p>
                              )}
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
                                  {t('identity.pmUnbind')}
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
                                  {t('identity.pmReportCompromised')}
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
                                  {b.archivedAt ? t('identity.pmShowOnProfile') : t('identity.pmArchive')}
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
                                  {t('identity.pmReportCompromised')}
                                </button>
                              </div>
                            )}
                          </div>
                        )

                        return (
                          <>
                            <h4 className="text-sm font-semibold text-white">
                              {t('identity.pmBindingsTitle', { count: String(visibleBindings.length) })}
                            </h4>
                            <p className="mt-1 text-xs text-gray-400">
                              {t('identity.pmBindingsDesc')}
                            </p>

                            {visibleBindings.length > 0 && (
                              <div className="mt-3 space-y-2">
                                {visibleBindings.map(renderBindingRow)}
                              </div>
                            )}

                            {archivedBindings.length > 0 && (
                              <details className="mt-3 rounded-xl border border-gray-800/80 bg-gray-950/40">
                                <summary className="cursor-pointer select-none px-3 py-2 text-xs font-medium text-gray-400 hover:text-gray-200">
                                  {t('identity.pmArchivedBindingsSummary', { count: String(archivedBindings.length) })}
                                </summary>
                                <div className="space-y-2 border-t border-gray-800/80 p-3">
                                  {archivedBindings.map(renderBindingRow)}
                                </div>
                              </details>
                            )}
                          </>
                        )
                      })()}

                      {compromiseTarget && compromiseTarget.identityId === ident.id && (
                        <form
                          onSubmit={handleConfirmCompromise}
                          className="mt-3 space-y-3 rounded-xl border border-red-800 bg-red-950/30 p-4 text-xs"
                        >
                          <p className="text-red-200">
                            {t('identity.pmCompromiseDesc1')} <strong>{t('identity.pmCompromiseDesc2')}</strong>{' '}
                            {t('identity.pmCompromiseDesc3')}{' '}
                            <code className="font-mono">{compromiseTarget.label}</code>
                            {t('identity.pmCompromiseDesc4')} <code>disputed</code> {t('identity.pmCompromiseDesc5')}
                          </p>
                          <div>
                            <label htmlFor={`comp-note-${ident.id}`} className="block text-gray-300">
                              {t('identity.pmIncidentNoteLabel')}
                            </label>
                            <input
                              id={`comp-note-${ident.id}`}
                              type="text"
                              maxLength={500}
                              value={compromiseNote}
                              onChange={(e) => setCompromiseNote(e.target.value)}
                              placeholder={t('identity.pmIncidentNotePlaceholder')}
                              className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-900 px-3 py-2 text-xs text-white"
                            />
                          </div>
                          {compromiseTarget.kind === 'ethereum' && (
                            <div>
                              <label htmlFor={`comp-reissue-${ident.id}`} className="block text-gray-300">
                                {t('identity.pmReissueIdLabel')}
                              </label>
                              <input
                                id={`comp-reissue-${ident.id}`}
                                type="text"
                                value={compromiseReissueId}
                                onChange={(e) => setCompromiseReissueId(e.target.value)}
                                placeholder={t('identity.pmReissueIdPlaceholder')}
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
                              {isBusy ? t('identity.pmVerifyingKey') : t('identity.pmVerifyPublishCompromised')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setCompromiseTarget(null)}
                              className="rounded-lg bg-gray-800 px-3.5 py-1.5 text-gray-300 hover:bg-gray-700"
                            >
                              {t('identity.vcCancel')}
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
                            {t('identity.pmAccountType')}
                          </label>
                          <select
                            id={`bind-kind-${ident.id}`}
                            value={bindKind[ident.id] ?? 'ethereum'}
                            onChange={(e) =>
                              setBindKind((prev) => ({ ...prev, [ident.id]: e.target.value as BindingKind }))
                            }
                            className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white"
                          >
                            <option value="ethereum">{t('identity.pmBindOptEth')}</option>
                            <option value="dns">{t('identity.pmBindOptDns')}</option>
                            <option value="website">{t('identity.pmBindOptWebsite')}</option>
                            <option value="github">{t('identity.pmBindOptGithub')}</option>
                            <option value="discord">{t('identity.pmBindOptDiscord')}</option>
                            <option value="x">{t('identity.pmBindOptX')}</option>
                          </select>
                        </div>
                        <div>
                          <label htmlFor={`bind-target-${ident.id}`} className="block text-xs text-gray-300">
                            {t('identity.pmBindTargetLabel')}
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
                                    ? t('identity.pmBindTargetDiscordPlaceholder')
                                    : t('identity.pmBindTargetUserPlaceholder')
                            }
                            className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-xs text-white placeholder-gray-500"
                          />
                        </div>
                        <button
                          type="submit"
                          disabled={isBusy || ((bindKind[ident.id] ?? 'ethereum') === 'discord' && !linkedDiscord)}
                          className="rounded-lg border border-blue-700 bg-blue-950/60 px-3.5 py-2 text-xs font-semibold text-blue-200 hover:bg-blue-900/60 disabled:opacity-50"
                        >
                          {t('identity.pmStartBindingBtn')}
                        </button>
                      </form>

                      {(bindKind[ident.id] ?? 'ethereum') === 'discord' && (
                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-900/70 bg-indigo-950/30 px-3.5 py-2.5 text-xs">
                          {linkedDiscord ? (
                            <p className="text-emerald-200">
                              {t('identity.pmDiscordConnected1')}{' '}
                              <strong className="font-mono">
                                {linkedDiscord.username ? `@${linkedDiscord.username}` : linkedDiscord.id}
                              </strong>
                              {t('identity.pmDiscordConnected2')}{' '}
                              <strong>{t('identity.pmDiscordConnected3')}</strong>{' '}
                              {t('identity.pmDiscordConnected4')}
                            </p>
                          ) : (
                            <>
                              <p className="text-indigo-200">
                                {t('identity.pmDiscordNeedOAuth')}
                              </p>
                              {discordOAuthEnabled && (
                                <button
                                  type="button"
                                  disabled={linkingDiscord}
                                  onClick={handleLinkDiscordOAuth}
                                  className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
                                >
                                  {linkingDiscord ? t('identity.pmDiscordRedirecting') : t('identity.pmDiscordLinkCta')}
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
                            {t('identity.pmPendingTitle')}
                          </p>
                          <p className="text-[11px] text-gray-300">
                            {t('identity.pmPendingDesc')}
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
                                      {t('identity.pmPendingExpires', { date: new Date(pb.expiresAt).toLocaleDateString() })}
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
                                    {t('identity.pmResumeLink')}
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
                            ? t('identity.pmExistingXHide')
                            : t('identity.pmExistingXShow')}
                        </button>
                        {existingXOpen[ident.id] && (
                          <form
                            onSubmit={(e) => handleLinkExistingXPost(e, ident.id)}
                            className="mt-2 space-y-2.5 rounded-xl border border-gray-800 bg-gray-950/80 p-3.5 text-xs"
                          >
                            <p className="text-gray-300">
                              {t('identity.pmExistingXDesc1')}{' '}
                              <code className="text-blue-300">@{ident.handle}</code> {t('identity.pmExistingXDesc2')}
                            </p>
                            <div>
                              <label htmlFor={`existing-x-url-${ident.id}`} className="block text-gray-300">
                                {t('identity.pmExistingXLabel')}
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
                              {isBusy ? t('identity.pmExistingXVerifying') : t('identity.pmExistingXSubmit')}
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
                            {t('identity.pmCompleteBindTitle', { kind: bindingKindLabel(pendingBind.kind) })}{' '}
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
                                {t('identity.pmSignSiweBtn')}
                              </button>
                              <div>
                                <label htmlFor={`bind-sig-${ident.id}`} className="block text-gray-300">
                                  {t('identity.pmEthSigLabel')}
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
                                    {t('identity.pmXTemplateTitle')}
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
                                          {t('identity.pmOpenPreFilledX')}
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
                                        ? t('identity.pmCopiedPostText')
                                        : t('identity.pmCopyPostText')}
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
                                      ? t('identity.pmCopiedToken')
                                      : t('identity.pmCopyToken')}
                                  </button>
                                </div>
                              )}
                              <div>
                                <label htmlFor={`bind-url-${ident.id}`} className="block text-gray-300">
                                  {pendingBind.kind === 'github' ? t('identity.pmGistUrlLabel') : t('identity.pmXUrlLabel')}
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
                              {isBusy ? t('identity.pmVerifying') : t('identity.pmCompleteBindingBtn')}
                            </button>
                            <button
                              type="button"
                              onClick={() => setPendingBind(null)}
                              className="rounded-lg bg-gray-800 px-3 py-1.5 text-gray-300 hover:bg-gray-700"
                            >
                              {t('identity.vcCancel')}
                            </button>
                          </div>
                        </form>
                      )}
                    </div>
                    )}

                    {/* TAB 4: Recovery & Backup (3-Layer Safety Net, 24-Word Phrase, Guardians & Hold Policy) */}
                    {activeTab === 'recovery' && token && (
                      <div
                        id={`panel-${ident.id}-recovery`}
                        role="tabpanel"
                        aria-labelledby={`tab-${ident.id}-recovery`}
                        className="mt-5"
                      >
                        <SecurityPolicyPanel
                          token={token}
                          identity={ident}
                          busy={isBusy}
                          setBusy={(val) => setBusyId(val ? ident.id : null)}
                          onError={setError}
                          onNotice={setNotice}
                          onReload={refresh}
                          mode="recovery"
                          onJumpToDevices={() => setIdentityTab(ident.id, 'devices')}
                        />
                      </div>
                    )}

                    {/* TAB 5: Safety & AI Agents (Duress Alarm, Delegated Agents, Incident Notice & Continuity Log) */}
                    {activeTab === 'safety' && token && (
                      <div
                        id={`panel-${ident.id}-safety`}
                        role="tabpanel"
                        aria-labelledby={`tab-${ident.id}-safety`}
                        className="mt-5 space-y-5"
                      >
                        <SecurityPolicyPanel
                          token={token}
                          identity={ident}
                          busy={isBusy}
                          setBusy={(val) => setBusyId(val ? ident.id : null)}
                          onError={setError}
                          onNotice={setNotice}
                          onReload={refresh}
                          mode="safety"
                        />

                        <details className="rounded-2xl border border-gray-800 bg-gray-900/60 p-5">
                          <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-gray-300 hover:text-white">
                            {t('identity.pmRecentEvents', { count: String(ident.continuityLog.length) })}
                          </summary>
                          <ul className="mt-3 space-y-1.5 text-xs text-gray-400">
                            {ident.continuityLog.slice(-15).reverse().map((ev) => (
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
                        </details>
                      </div>
                    )}
                    </div>
                    </>
                    )}
                  </article>
                )
              })}
            </section>

            {/* Create New Identity Form (always shown for 0 identities; toggled by '+ New Identity' once created) */}
            {(identities.length === 0 || createFormOpen) && (
            <section className="mt-10 rounded-2xl border border-gray-800 bg-gray-900/60 p-6">
              <h2 className="text-lg font-semibold text-white">{t('identity.pmCreateTitle')}</h2>
              <p className="mt-1 text-sm text-gray-400">
                {t('identity.pmCreateDesc')}
              </p>

              <form onSubmit={handleCreateIdentity} className="mt-5 space-y-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="create-handle" className="block text-xs font-medium text-gray-300">
                      {t('identity.pmHandleLabel')}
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
                          ? t('identity.pmHandleChecking')
                          : handleStatus.available
                            ? t('identity.pmHandleAvailable', { handle: handle.trim().toLowerCase() })
                            : handleStatus.reason || t('identity.pmHandleUnavailable')}
                      </p>
                    )}
                  </div>
                  <div>
                    <label htmlFor="create-display-name" className="block text-xs font-medium text-gray-300">
                      {t('identity.pmDisplayName')}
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
                    {t('identity.pmOptionalBio')}
                  </label>
                  <textarea
                    id="create-bio"
                    rows={2}
                    maxLength={500}
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                    placeholder={t('identity.pmBioPlaceholder')}
                    className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white placeholder-gray-500"
                  />
                </div>

                {linkableAccountPasskeys.length > 0 && (
                  <div className="rounded-xl border border-emerald-900/60 bg-emerald-950/20 p-3.5 space-y-2">
                    <label htmlFor="create-passkey-source" className="block text-xs font-medium text-emerald-200">
                      Passkey to use for Virvi Proof
                    </label>
                    <select
                      id="create-passkey-source"
                      value={effectiveCreateChoice}
                      onChange={(e) => setCreatePasskeyChoice(e.target.value)}
                      className="w-full rounded-lg border border-emerald-800/70 bg-gray-950 px-3 py-2 text-sm text-white"
                    >
                      {linkableAccountPasskeys.map((pk) => (
                        <option key={pk.id} value={`existing:${pk.id}`}>
                          Use my Virvi login passkey: {pk.label} ({pk.backedUp ? 'Synced' : 'Device-bound'}) — Recommended
                        </option>
                      ))}
                      <option value="new">Create a separate new passkey or hardware security key…</option>
                    </select>
                    <p className="text-[11px] text-emerald-200/80">
                      {effectiveCreateChoice.startsWith('existing:')
                        ? 'One biometric tap links your existing Virvi login passkey to Virvi Proof — no duplicate passkey saved on your device.'
                        : 'Creating a new passkey is best when enrolling a dedicated hardware security key like a YubiKey.'}
                    </p>
                  </div>
                )}

                <div className="grid gap-4 sm:grid-cols-2">
                  {!effectiveCreateChoice.startsWith('existing:') && (
                    <div>
                      <label htmlFor="create-cred-type" className="block text-xs font-medium text-gray-300">
                        {t('identity.pmGenesisTypeLabel')}
                      </label>
                      <select
                        id="create-cred-type"
                        value={createAuthPref}
                        onChange={(e) => setCreateAuthPref(e.target.value as AuthenticatorPreference)}
                        className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white"
                      >
                        <option value="any">{t('identity.pmGenesisOptAny')}</option>
                        <option value="security_key">{t('identity.pmGenesisOptHw')}</option>
                        <option value="platform">{t('identity.pmGenesisOptPlatform')}</option>
                      </select>
                    </div>
                  )}
                  <div className={effectiveCreateChoice.startsWith('existing:') ? 'sm:col-span-2' : ''}>
                    <label htmlFor="create-cred-label" className="block text-xs font-medium text-gray-300">
                      {t('identity.pmInitialKeyLabel')}
                    </label>
                    <input
                      id="create-cred-label"
                      type="text"
                      maxLength={80}
                      value={credentialLabel}
                      onChange={(e) => setCredentialLabel(e.target.value)}
                      placeholder={t('identity.pmInitialKeyPlaceholder')}
                      className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white placeholder-gray-500"
                    />
                  </div>
                </div>

                {!effectiveCreateChoice.startsWith('existing:') && (
                  <label className="flex items-center gap-2 text-xs text-gray-300">
                    <input
                      type="checkbox"
                      checked={createEnableForLogin}
                      onChange={(e) => setCreateEnableForLogin(e.target.checked)}
                      className="rounded border-gray-600 bg-gray-900"
                    />
                    <span>
                      Also allow this passkey to sign in to my Virvi account (one passkey for both login and Virvi Proof)
                    </span>
                  </label>
                )}

                <button
                  type="submit"
                  disabled={creating || handleStatus.available === false}
                  className="rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
                >
                  {creating ? t('identity.pmCreatingBtn') : t('identity.pmCreateSubmitBtn')}
                </button>
              </form>
            </section>
            )}
          </>
        )}
    </div>
  )
}
