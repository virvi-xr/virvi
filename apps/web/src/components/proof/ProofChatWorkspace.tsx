'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import Link from 'next/link'
import { useAuth } from '@/lib/auth'
import {
  createLiveChallenge,
  hashFileSha256Hex,
  respondToLiveChallenge,
} from '@/lib/proof'
import {
  decryptThreadMessages,
  encryptAndSendChatMessage,
  fetchChatOverview,
  fetchPeerChatBundle,
  listChatConversations,
  listChatMessages,
  openChatConversation,
  respondChatConversation,
  searchChatDirectory,
  setupEncryptedChatDevice,
  subscribeToChatStream,
  unlockChatVaultOnThisBrowser,
  updateChatContactPolicy,
  uploadChatDeviceVault,
  type ChatConversationSummary,
  type ChatDirectoryEntry,
  type ChatOverviewIdentity,
  type DecryptedThreadMessage,
  type PeerChatBundleResponse,
  type ProofChatContactPolicy,
} from '@/lib/proof-chat-api'
import {
  wrapChatDeviceKeysWithPassphrase,
  type LocalChatDeviceKeys,
} from '@/lib/proof-chat-crypto'
import { loadLocalChatDeviceKeys } from '@/lib/proof-chat-storage'
import type { ChatAttachmentHash, PublicKeyManifestV1, VerificationResult, VirviProofArtifact } from '@virvixr/proof-verify'
import FloatingToast from '@/components/FloatingToast'
import VerificationReport from '@/components/proof/VerificationReport'
import { initialsOf } from '@/components/proof/ProfileBannerAvatar'
import { useDialog } from '@/lib/use-dialog'

function downloadProofJson(proof: VirviProofArtifact, filename: string) {
  const blob = new Blob([JSON.stringify(proof, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export default function ProofChatWorkspace() {
  const { user, token, loading: authLoading } = useAuth()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [identities, setIdentities] = useState<ChatOverviewIdentity[]>([])
  const [activeIdentityId, setActiveIdentityId] = useState<string>('')
  const [localKeys, setLocalKeys] = useState<LocalChatDeviceKeys | null>(null)
  const [myManifest, setMyManifest] = useState<PublicKeyManifestV1 | null>(null)
  const [streamConnected, setStreamConnected] = useState(false)

  // Setup / unlock state
  const [setupDeviceLabel, setSetupDeviceLabel] = useState('This Browser')
  const [setupBackupPassphrase, setSetupBackupPassphrase] = useState('')
  const [unlockPassphrase, setUnlockPassphrase] = useState('')
  const [settingUp, setSettingUp] = useState(false)

  // Conversations & directory
  const [inboxTab, setInboxTab] = useState<'inbox' | 'requests'>('inbox')
  const [conversations, setConversations] = useState<ChatConversationSummary[]>([])
  const [selectedConvId, setSelectedConvId] = useState<string>('')
  const [peerBundleInfo, setPeerBundleInfo] = useState<PeerChatBundleResponse | null>(null)
  const [messages, setMessages] = useState<DecryptedThreadMessage[]>([])
  const [loadingThread, setLoadingThread] = useState(false)

  // New chat modal
  const [newChatOpen, setNewChatOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<ChatDirectoryEntry[]>([])
  const [searching, setSearching] = useState(false)

  // Settings / backup vault modal
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [vaultPassphrase, setVaultPassphrase] = useState('')
  const [savingSettings, setSavingSettings] = useState(false)

  // Composer
  const [draft, setDraft] = useState('')
  const [signNextWithProof, setSignNextWithProof] = useState(false)
  const [attachments, setAttachments] = useState<ChatAttachmentHash[]>([])
  const [sending, setSending] = useState(false)
  const [challenging, setChallenging] = useState(false)
  const [answeringChallengeCode, setAnsweringChallengeCode] = useState<string | null>(null)

  // Proof inspector modal
  const [inspectingProof, setInspectingProof] = useState<{
    artifact: VirviProofArtifact
    verification: VerificationResult | null
    peerHandle: string
  } | null>(null)

  const deepLinkHandledRef = useRef(false)
  const messagesEndRef = useRef<HTMLDivElement | null>(null)
  const newChatDialogRef = useDialog(newChatOpen, () => setNewChatOpen(false))
  const settingsDialogRef = useDialog(settingsOpen, () => setSettingsOpen(false))
  const proofInspectorDialogRef = useDialog(Boolean(inspectingProof), () => setInspectingProof(null))

  const activeIdentity = useMemo(
    () => identities.find((i) => i.id === activeIdentityId) ?? identities[0] ?? null,
    [identities, activeIdentityId],
  )

  const selectedConv = useMemo(
    () => conversations.find((c) => c.id === selectedConvId) ?? null,
    [conversations, selectedConvId],
  )

  const acceptedConvs = useMemo(
    () => conversations.filter((c) => c.status === 'accepted' || (c.status === 'pending' && c.initiatedByMe)),
    [conversations],
  )
  const requestConvs = useMemo(
    () => conversations.filter((c) => c.isIncomingRequest),
    [conversations],
  )

  const refreshOverview = useCallback(async () => {
    if (!token) return
    setLoading(true)
    try {
      const data = await fetchChatOverview(token)
      setIdentities(data.identities)
      if (data.identities.length > 0) {
        setActiveIdentityId((prev) => (prev && data.identities.some((i) => i.id === prev) ? prev : data.identities[0].id))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load Virvi Proof Encrypted Chat')
    } finally {
      setLoading(false)
    }
  }, [token])

  useEffect(() => {
    if (!authLoading && token && user && !user.trial) {
      void refreshOverview()
    } else if (!authLoading) {
      setLoading(false)
    }
  }, [authLoading, token, user, refreshOverview])

  // Load local IndexedDB keys & own manifest whenever active identity changes
  useEffect(() => {
    if (!activeIdentity || !token) {
      setLocalKeys(null)
      return
    }
    let cancelled = false
    loadLocalChatDeviceKeys(activeIdentity.id)
      .then((keys) => {
        if (!cancelled) setLocalKeys(keys)
      })
      .catch(() => {
        if (!cancelled) setLocalKeys(null)
      })
    fetchPeerChatBundle(token, activeIdentity.handle, { peek: true })
      .then((res) => {
        if (!cancelled) setMyManifest(res.manifest)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [activeIdentity, token])

  const refreshConversations = useCallback(async () => {
    if (!token || !activeIdentity) return
    try {
      const res = await listChatConversations(token, activeIdentity.id)
      setConversations(res.conversations)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load conversations')
    }
  }, [token, activeIdentity])

  useEffect(() => {
    if (activeIdentity && localKeys) {
      void refreshConversations()
    }
  }, [activeIdentity, localKeys, refreshConversations])

  // Handle `?with=<handle>` deep-link from `/proof/@handle` profiles
  useEffect(() => {
    if (deepLinkHandledRef.current || !token || !activeIdentity || !localKeys) return
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const targetHandle = params.get('with')?.trim().replace(/^@/, '')
    if (!targetHandle) return
    deepLinkHandledRef.current = true
    if (targetHandle.toLowerCase() === activeIdentity.handle.toLowerCase()) return
    void (async () => {
      try {
        const res = await openChatConversation(token, activeIdentity.id, targetHandle)
        await refreshConversations()
        setSelectedConvId(res.conversation.id)
        setInboxTab('inbox')
      } catch (err) {
        setError(err instanceof Error ? err.message : `Could not open chat with @${targetHandle}`)
      }
    })()
  }, [token, activeIdentity, localKeys, refreshConversations])

  // Load selected conversation's peer bundle + decrypt messages
  const loadSelectedThread = useCallback(async () => {
    if (!token || !activeIdentity || !selectedConv?.peer || !localKeys) {
      setMessages([])
      setPeerBundleInfo(null)
      return
    }
    setLoadingThread(true)
    try {
      const [bundleRes, msgRes] = await Promise.all([
        fetchPeerChatBundle(token, selectedConv.peer.handle, { peek: true }),
        listChatMessages(token, activeIdentity.id, selectedConv.id),
      ])
      setPeerBundleInfo(bundleRes)
      const decrypted = await decryptThreadMessages({
        myIdentityId: activeIdentity.id,
        conversationId: selectedConv.id,
        peerIdentityUrn: selectedConv.peer.urn,
        peerManifest: bundleRes.manifest,
        myManifest,
        serverMessages: msgRes.messages,
      })
      setMessages(decrypted)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load encrypted thread')
    } finally {
      setLoadingThread(false)
    }
  }, [token, activeIdentity, selectedConv, localKeys, myManifest])

  useEffect(() => {
    void loadSelectedThread()
  }, [loadSelectedThread])

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [messages.length])

  // Real-time authenticated SSE stream
  useEffect(() => {
    if (!token || !activeIdentity || !localKeys) return
    return subscribeToChatStream({
      token,
      identityId: activeIdentity.id,
      onStatus: setStreamConnected,
      onEvent: (ev) => {
        if (ev.type === 'conversation_updated' || ev.type === 'message_created') {
          void refreshConversations()
        }
        if (ev.type === 'message_created' && ev.conversationId === selectedConvId) {
          void loadSelectedThread()
        }
      },
    })
  }, [token, activeIdentity, localKeys, selectedConvId, refreshConversations, loadSelectedThread])

  // Directory search debounce
  useEffect(() => {
    if (!newChatOpen || !token) return
    const q = searchQuery.trim()
    if (q.length < 2) {
      setSearchResults([])
      return
    }
    const timer = setTimeout(() => {
      setSearching(true)
      searchChatDirectory(token, q, activeIdentity?.id)
        .then((res) => setSearchResults(res.results))
        .catch(() => setSearchResults([]))
        .finally(() => setSearching(false))
    }, 220)
    return () => clearTimeout(timer)
  }, [searchQuery, newChatOpen, token, activeIdentity?.id])

  async function handleEnableChat(e: FormEvent) {
    e.preventDefault()
    if (!token || !activeIdentity) return
    setSettingUp(true)
    setError(null)
    setNotice(null)
    try {
      const res = await setupEncryptedChatDevice({
        token,
        identity: activeIdentity,
        deviceLabel: setupDeviceLabel.trim() || 'This Browser',
        backupPassphrase: setupBackupPassphrase.trim() || undefined,
      })
      setLocalKeys(res.localKeys)
      setSetupBackupPassphrase('')
      setNotice(
        res.hasVault
          ? 'Hybrid Post-Quantum E2EE chat enabled with an encrypted key backup vault!'
          : 'Hybrid Post-Quantum E2EE chat enabled on this browser!',
      )
      await refreshOverview()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to initialize encrypted chat')
    } finally {
      setSettingUp(false)
    }
  }

  async function handleUnlockVault(e: FormEvent) {
    e.preventDefault()
    if (!activeIdentity) return
    const vaultDev = activeIdentity.devices.find((d) => d.hasEncryptedKeyVault && d.encryptedKeyVault)
    if (!vaultDev?.encryptedKeyVault) return
    setSettingUp(true)
    setError(null)
    setNotice(null)
    try {
      const keys = await unlockChatVaultOnThisBrowser({
        identityId: activeIdentity.id,
        vault: vaultDev.encryptedKeyVault,
        passphrase: unlockPassphrase,
      })
      setLocalKeys(keys)
      setUnlockPassphrase('')
      setNotice(`Unlocked encrypted chat keys for "${keys.deviceLabel}" on this browser.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Incorrect backup passphrase or corrupted vault')
    } finally {
      setSettingUp(false)
    }
  }

  async function handleStartChatWith(handle: string) {
    if (!token || !activeIdentity) return
    setError(null)
    try {
      const res = await openChatConversation(token, activeIdentity.id, handle)
      setNewChatOpen(false)
      setSearchQuery('')
      setSearchResults([])
      await refreshConversations()
      setSelectedConvId(res.conversation.id)
      setInboxTab('inbox')
      if (res.conversation.status === 'pending') {
        setNotice(`Message request opened with @${handle}. You can send up to 3 intro messages while waiting for approval.`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : `Could not start chat with @${handle}`)
    }
  }

  async function handleRespondRequest(action: 'accept' | 'decline' | 'block' | 'unblock') {
    if (!token || !activeIdentity || !selectedConv) return
    setError(null)
    try {
      await respondChatConversation(token, activeIdentity.id, selectedConv.id, action)
      await refreshConversations()
      if (action === 'accept') {
        setInboxTab('inbox')
        setNotice('Message request accepted — end-to-end encrypted chat is active.')
      } else if (action === 'decline') {
        setSelectedConvId('')
        setNotice('Message request declined.')
      } else if (action === 'block') {
        setNotice('Conversation blocked.')
      } else {
        setNotice('Conversation unblocked.')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update conversation')
    }
  }

  async function handleAttachFileHash(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    try {
      const sha256 = await hashFileSha256Hex(file)
      setAttachments((prev) => [
        ...prev.slice(0, 4),
        { name: file.name, sha256, bytes: file.size, type: file.type || undefined },
      ])
      setNotice(`Computed local SHA-256 fingerprint for "${file.name}" (file stays on your device).`)
    } catch {
      setError('Failed to hash selected file')
    }
  }

  async function handleSendMessage(e: FormEvent) {
    e.preventDefault()
    if (!token || !activeIdentity || !selectedConv?.peer) return
    const text = draft.trim()
    if (!text && attachments.length === 0) return
    setSending(true)
    setError(null)
    try {
      const msg = await encryptAndSendChatMessage({
        token,
        myIdentity: activeIdentity,
        conversationId: selectedConv.id,
        peerHandle: selectedConv.peer.handle,
        peerIdentityUrn: selectedConv.peer.urn,
        kind: 'message',
        body: text || `Shared ${attachments.length} verified file hash(es)`,
        attachmentHashes: attachments,
        signWithVirviProof: signNextWithProof,
      })
      setDraft('')
      setAttachments([])
      setSignNextWithProof(false)
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]))
      if (msg.proofStatus?.valid) {
        setNotice('Sent encrypted message with an offline-verifiable Virvi Proof signature.')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send encrypted message')
    } finally {
      setSending(false)
    }
  }

  async function handleRequestInThreadLiveProof() {
    if (!token || !activeIdentity || !selectedConv?.peer) return
    setChallenging(true)
    setError(null)
    try {
      const challenge = await createLiveChallenge({
        target: selectedConv.peer.handle,
        recipient: `@${activeIdentity.handle}`,
        platform: 'Virvi Proof Chat',
        description: `Live identity check inside encrypted chat with @${activeIdentity.handle}`,
        ttlSeconds: 600,
      })
      const msg = await encryptAndSendChatMessage({
        token,
        myIdentity: activeIdentity,
        conversationId: selectedConv.id,
        peerHandle: selectedConv.peer.handle,
        peerIdentityUrn: selectedConv.peer.urn,
        kind: 'proof_challenge',
        body: `Live Virvi Proof check requested for @${selectedConv.peer.handle}`,
        liveChallenge: {
          challengeCode: challenge.challengeCode,
          prompt: `Confirm live presence in encrypted chat with @${activeIdentity.handle}`,
          requirePostQuantum: Boolean(challenge.requirePostQuantum),
          expiresAt: challenge.expiresAt,
        },
      })
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]))
      setNotice(`Sent a live Virvi Proof challenge to @${selectedConv.peer.handle}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create live Proof challenge')
    } finally {
      setChallenging(false)
    }
  }

  async function handleAnswerInThreadChallenge(challengeCode: string) {
    if (!token || !activeIdentity || !selectedConv?.peer) return
    setAnsweringChallengeCode(challengeCode)
    setError(null)
    try {
      const fulfilled = await respondToLiveChallenge(token, challengeCode, {
        identityId: activeIdentity.id,
      })
      const msg = await encryptAndSendChatMessage({
        token,
        myIdentity: activeIdentity,
        conversationId: selectedConv.id,
        peerHandle: selectedConv.peer.handle,
        peerIdentityUrn: selectedConv.peer.urn,
        kind: 'proof_response',
        body: `Completed live Virvi Proof challenge (${challengeCode})`,
        existingProofArtifact: fulfilled.proof,
        inReplyToChallengeCode: challengeCode,
      })
      setMessages((prev) => (prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]))
      setNotice('Live Virvi Proof signed and sent inside encrypted chat!')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to complete live Virvi Proof challenge')
    } finally {
      setAnsweringChallengeCode(null)
    }
  }

  async function handleSavePolicy(policy: ProofChatContactPolicy) {
    if (!token || !activeIdentity) return
    setSavingSettings(true)
    setError(null)
    try {
      await updateChatContactPolicy(token, activeIdentity.id, policy)
      await refreshOverview()
      setNotice(`Chat privacy updated to "${policy.replace('_', ' ')}".`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update chat privacy')
    } finally {
      setSavingSettings(false)
    }
  }

  async function handleSaveBackupVault(e: FormEvent) {
    e.preventDefault()
    if (!token || !activeIdentity || !localKeys) return
    setSavingSettings(true)
    setError(null)
    try {
      const vault = await wrapChatDeviceKeysWithPassphrase({
        keys: localKeys,
        passphrase: vaultPassphrase,
      })
      await uploadChatDeviceVault(token, activeIdentity.id, localKeys.deviceId, vault)
      setVaultPassphrase('')
      await refreshOverview()
      setNotice('Zero-knowledge encrypted chat backup vault saved! You can now unlock this chat on another browser.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save encrypted backup vault')
    } finally {
      setSavingSettings(false)
    }
  }

  if (authLoading || loading) {
    return (
      <div className="mx-auto max-w-6xl px-4 py-12 text-sm text-gray-400">
        Loading Virvi Proof Encrypted Chat…
      </div>
    )
  }

  if (!user || !token || user.trial) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-14">
        <div className="rounded-2xl border border-gray-800 bg-gray-900/70 p-8">
          <p className="text-xs font-semibold uppercase tracking-widest text-emerald-400">
            Virvi Proof · Post-Quantum E2EE
          </p>
          <h1 className="mt-2 text-2xl font-bold text-white">End-to-End Encrypted Chat</h1>
          <p className="mt-2 text-sm text-gray-400">
            Sign in with your Virvi account to send X25519 + ML-KEM-768 encrypted messages anchored to
            verified Virvi Proof identities, with inline cryptographic Proof signatures wherever you need them.
          </p>
          <Link
            href="/signin/?next=/proof/chat/"
            className="mt-5 inline-block rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-500"
          >
            Sign in to continue
          </Link>
        </div>
      </div>
    )
  }

  if (!activeIdentity) {
    return (
      <div className="mx-auto max-w-2xl px-4 py-14">
        <div className="rounded-2xl border border-gray-800 bg-gray-900/70 p-8">
          <p className="text-xs font-semibold uppercase tracking-widest text-emerald-400">
            Virvi Proof · Encrypted Chat
          </p>
          <h1 className="mt-2 text-2xl font-bold text-white">Create a Virvi Proof Identity First</h1>
          <p className="mt-2 text-sm text-gray-400">
            Encrypted Chat anchors your encryption keys directly to your Virvi Proof Genesis key so
            people always know they’re really talking to you — with zero mystery safety numbers.
          </p>
          <Link
            href="/proof/manage/"
            className="mt-5 inline-block rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-500"
          >
            Set up Virvi Proof
          </Link>
        </div>
      </div>
    )
  }

  const savedVaultDevice = activeIdentity.devices.find((d) => d.hasEncryptedKeyVault && d.encryptedKeyVault)

  return (
    <div className="mx-auto max-w-7xl px-4 py-6 sm:px-6">
      <FloatingToast
        error={error}
        notice={notice}
        onDismissError={() => setError(null)}
        onDismissNotice={() => setNotice(null)}
      />

      {/* Top Navigation Header */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2 text-xs text-gray-400">
            <Link href="/proof/manage/" className="hover:text-white">
              ← Virvi Proof Workspace
            </Link>
            <span>·</span>
            <span className="inline-flex items-center gap-1.5 text-emerald-300">
              <span className={`h-2 w-2 rounded-full ${streamConnected ? 'bg-emerald-400' : 'bg-gray-600'}`} />
              Hybrid PQ E2EE (X25519 + ML-KEM-768)
            </span>
          </div>
          <h1 className="mt-1 text-2xl font-bold text-white">Encrypted Chat</h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {identities.length > 1 && (
            <select
              aria-label="Active Virvi Proof identity"
              value={activeIdentity.id}
              onChange={(e) => {
                setActiveIdentityId(e.target.value)
                setSelectedConvId('')
              }}
              className="rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs font-medium text-white"
            >
              {identities.map((i) => (
                <option key={i.id} value={i.id}>
                  @{i.handle}
                </option>
              ))}
            </select>
          )}
          {localKeys && (
            <>
              <button
                type="button"
                onClick={() => setNewChatOpen(true)}
                className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
              >
                + New Chat
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className="rounded-lg border border-gray-700 bg-gray-900 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-800"
              >
                Privacy & Backup
              </button>
            </>
          )}
        </div>
      </div>

      {/* Zero-Knowledge Setup / Unlock Screen */}
      {!localKeys ? (
        <div className="grid gap-6 lg:grid-cols-2">
          {savedVaultDevice && (
            <form
              onSubmit={handleUnlockVault}
              className="rounded-2xl border border-emerald-800/70 bg-emerald-950/20 p-6 space-y-4"
            >
              <div>
                <span className="rounded bg-emerald-900/60 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
                  Existing Encrypted Backup Found
                </span>
                <h2 className="mt-2 text-lg font-semibold text-white">Unlock Chat on This Browser</h2>
                <p className="mt-1 text-xs leading-relaxed text-gray-300">
                  You already have an encrypted chat key vault saved for <strong>@{activeIdentity.handle}</strong> (
                  {savedVaultDevice.label}). Enter your backup passphrase to decrypt your keys locally — Virvi never
                  sees your passphrase or private keys.
                </p>
              </div>
              <div>
                <label htmlFor="unlock-vault-pw" className="block text-xs font-medium text-gray-300">
                  Backup Passphrase
                </label>
                <input
                  id="unlock-vault-pw"
                  type="password"
                  required
                  value={unlockPassphrase}
                  onChange={(e) => setUnlockPassphrase(e.target.value)}
                  placeholder="Enter your chat backup passphrase"
                  className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white"
                />
              </div>
              <button
                type="submit"
                disabled={settingUp}
                className="w-full rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {settingUp ? 'Unlocking locally…' : 'Unlock Encrypted Chat'}
              </button>
            </form>
          )}

          <form
            onSubmit={handleEnableChat}
            className="rounded-2xl border border-gray-800 bg-gray-900/70 p-6 space-y-4"
          >
            <div>
              <span className="rounded bg-blue-950 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-blue-300">
                Hybrid Post-Quantum E2EE
              </span>
              <h2 className="mt-2 text-lg font-semibold text-white">
                {savedVaultDevice ? 'Or Register This Browser as a New Device' : `Enable Encrypted Chat for @${activeIdentity.handle}`}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-gray-400">
                Generates X25519 + NIST FIPS 203 ML-KEM-768 encryption keys locally in your browser and signs the
                public prekey bundle with one Virvi Proof passkey tap so peers can verify your keys cryptographically.
              </p>
            </div>
            <div>
              <label htmlFor="chat-device-label" className="block text-xs font-medium text-gray-300">
                Device Name
              </label>
              <input
                id="chat-device-label"
                type="text"
                required
                maxLength={80}
                value={setupDeviceLabel}
                onChange={(e) => setSetupDeviceLabel(e.target.value)}
                placeholder="e.g., MacBook Safari, Work Laptop"
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label htmlFor="chat-backup-pw" className="block text-xs font-medium text-gray-300">
                Optional Zero-Knowledge Backup Passphrase (min 10 chars)
              </label>
              <input
                id="chat-backup-pw"
                type="password"
                minLength={10}
                value={setupBackupPassphrase}
                onChange={(e) => setSetupBackupPassphrase(e.target.value)}
                placeholder="Leave blank for strictly device-local keys"
                className="mt-1 w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white"
              />
              <p className="mt-1 text-[11px] text-gray-500">
                Encrypted client-side with AES-256-GCM (PBKDF2-SHA-384, 310k iterations) before upload so you can
                unlock chat on another browser.
              </p>
            </div>
            <button
              type="submit"
              disabled={settingUp}
              className="w-full rounded-lg bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {settingUp ? 'Confirm with your Virvi Proof passkey…' : 'Authorize & Enable Encrypted Chat'}
            </button>
          </form>
        </div>
      ) : (
        /* Main Split Chat Workspace */
        <div className="grid min-h-[620px] overflow-hidden rounded-2xl border border-gray-800 bg-gray-900/60 lg:grid-cols-[310px_1fr]">
          {/* Left Sidebar: Inbox & Requests */}
          <aside className="flex flex-col border-b border-gray-800 bg-gray-950/50 lg:border-b-0 lg:border-r">
            <div className="flex border-b border-gray-800 p-2 gap-1">
              <button
                type="button"
                onClick={() => setInboxTab('inbox')}
                className={`flex-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  inboxTab === 'inbox' ? 'bg-gray-800 text-white' : 'text-gray-400 hover:text-white'
                }`}
              >
                Inbox ({acceptedConvs.length})
              </button>
              <button
                type="button"
                onClick={() => setInboxTab('requests')}
                className={`flex-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  inboxTab === 'requests' ? 'bg-gray-800 text-white' : 'text-gray-400 hover:text-white'
                }`}
              >
                Requests
                {requestConvs.length > 0 && (
                  <span className="ml-1.5 rounded-full bg-amber-500/20 px-1.5 py-0.5 text-[10px] text-amber-300">
                    {requestConvs.length}
                  </span>
                )}
              </button>
            </div>

            <div className="flex-1 overflow-y-auto divide-y divide-gray-800/70">
              {(inboxTab === 'inbox' ? acceptedConvs : requestConvs).length === 0 ? (
                <div className="p-6 text-center text-xs text-gray-500">
                  {inboxTab === 'inbox' ? (
                    <>
                      <p>No encrypted conversations yet.</p>
                      <button
                        type="button"
                        onClick={() => setNewChatOpen(true)}
                        className="mt-3 rounded-lg bg-blue-600/20 px-3 py-1.5 text-xs font-medium text-blue-300 hover:bg-blue-600/30"
                      >
                        Start your first encrypted chat
                      </button>
                    </>
                  ) : (
                    <p>No pending message requests.</p>
                  )}
                </div>
              ) : (
                (inboxTab === 'inbox' ? acceptedConvs : requestConvs).map((conv) => {
                  const isSelected = conv.id === selectedConvId
                  return (
                    <button
                      key={conv.id}
                      type="button"
                      onClick={() => setSelectedConvId(conv.id)}
                      className={`w-full px-4 py-3 text-left transition ${
                        isSelected ? 'bg-blue-950/40' : 'hover:bg-gray-900/70'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-sm font-semibold text-white">
                          {conv.peer?.displayName ?? 'Unknown'}
                        </span>
                        {conv.status === 'pending' && (
                          <span className="shrink-0 rounded bg-amber-950/80 px-1.5 py-0.5 text-[10px] text-amber-300">
                            {conv.isIncomingRequest ? 'Request' : 'Pending'}
                          </span>
                        )}
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-gray-400">
                        <span className="truncate font-mono">@{conv.peer?.handle ?? 'unknown'}</span>
                        {conv.proofSignedCount > 0 && (
                          <span className="shrink-0 text-emerald-400">✓ {conv.proofSignedCount} signed</span>
                        )}
                      </div>
                    </button>
                  )
                })
              )}
            </div>

            <div className="border-t border-gray-800 px-4 py-2.5 text-[11px] text-gray-500">
              Signed in as <strong className="text-gray-300">@{activeIdentity.handle}</strong> ·{' '}
              <span className="font-mono">{activeIdentity.shortGenesisFingerprint}</span>
            </div>
          </aside>

          {/* Right Pane: Active Thread */}
          <section className="flex flex-col">
            {!selectedConv || !selectedConv.peer ? (
              <div className="flex flex-1 flex-col items-center justify-center p-10 text-center">
                <div className="rounded-full border border-emerald-800/60 bg-emerald-950/30 px-3 py-1 text-xs font-medium text-emerald-300">
                  Zero-Knowledge · X25519 + ML-KEM-768 Double Ratchet
                </div>
                <h2 className="mt-4 text-lg font-semibold text-white">Select or start a verified conversation</h2>
                <p className="mt-1.5 max-w-md text-xs leading-relaxed text-gray-400">
                  Ordinary messages stay private and deniable with zero biometric friction. Whenever a message
                  matters — a wallet address, contract approval, or file hash — toggle{' '}
                  <strong className="text-emerald-300">Sign with Virvi Proof</strong> to attach an
                  offline-verifiable cryptographic signature inline.
                </p>
              </div>
            ) : (
              <>
                {/* Peer Header */}
                <header className="flex flex-wrap items-center justify-between gap-3 border-b border-gray-800 bg-gray-950/40 px-5 py-3.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-full border border-gray-700 bg-gradient-to-br from-blue-600 to-indigo-700 text-xs font-bold text-white">
                      {selectedConv.peer.avatarUrl ? (
                        <img
                          src={selectedConv.peer.avatarUrl}
                          alt={selectedConv.peer.displayName}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <span aria-hidden="true">
                          {initialsOf(selectedConv.peer.displayName, selectedConv.peer.handle)}
                        </span>
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link
                          href={`/proof/${encodeURIComponent(selectedConv.peer.handle)}/`}
                          className="truncate text-sm font-semibold text-white hover:underline"
                        >
                          {selectedConv.peer.displayName}
                        </Link>
                        <span className="font-mono text-xs text-gray-400">@{selectedConv.peer.handle}</span>
                        <span className="rounded border border-emerald-800/80 bg-emerald-950/60 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                          PQ-E2EE Verified
                        </span>
                      </div>
                      <p className="mt-0.5 truncate font-mono text-[11px] text-gray-500">
                        Genesis: {selectedConv.peer.shortGenesisFingerprint}
                        {peerBundleInfo?.peer.verifiedBindings.length
                          ? ` · ${peerBundleInfo.peer.verifiedBindings
                              .slice(0, 2)
                              .map((b) => b.displayLabel)
                              .join(' · ')}`
                          : ''}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={challenging || selectedConv.status === 'blocked'}
                      onClick={() => void handleRequestInThreadLiveProof()}
                      className="rounded-lg border border-emerald-800 bg-emerald-950/40 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-900/50 disabled:opacity-40"
                    >
                      {challenging ? 'Requesting…' : 'Request Live Proof'}
                    </button>
                    {selectedConv.status === 'blocked' && selectedConv.blockedByMe ? (
                      <button
                        type="button"
                        onClick={() => void handleRespondRequest('unblock')}
                        className="rounded-lg border border-gray-700 bg-gray-800 px-2.5 py-1.5 text-xs text-gray-200 hover:bg-gray-700"
                      >
                        Unblock
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleRespondRequest('block')}
                        className="rounded-lg border border-red-900/60 bg-red-950/30 px-2.5 py-1.5 text-xs text-red-300 hover:bg-red-900/40"
                      >
                        Block
                      </button>
                    )}
                  </div>
                </header>

                {/* Device Lifecycle / Security Notice */}
                {peerBundleInfo?.recentCredentialNotice && (
                  <div
                    className={`border-b px-5 py-2.5 text-xs ${
                      peerBundleInfo.recentCredentialNotice.category === 'device_upgrade'
                        ? 'border-blue-900/60 bg-blue-950/20 text-blue-200'
                        : 'border-amber-800/80 bg-amber-950/40 text-amber-100'
                    }`}
                  >
                    {peerBundleInfo.recentCredentialNotice.category === 'device_upgrade' ? (
                      <span>
                        <strong>Device update:</strong> @{selectedConv.peer.handle} recently retired an old device (
                        {peerBundleInfo.recentCredentialNotice.label}) via routine upgrade — Genesis continuity intact.
                      </span>
                    ) : (
                      <span>
                        <strong>Security notice:</strong> @{selectedConv.peer.handle} recently revoked a key (
                        {peerBundleInfo.recentCredentialNotice.category.replace('_', ' ')}). Consider clicking{' '}
                        <strong>Request Live Proof</strong> before sharing sensitive info.
                      </span>
                    )}
                  </div>
                )}

                {/* Incoming Message Request Banner */}
                {selectedConv.isIncomingRequest && (
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-900/60 bg-amber-950/30 px-5 py-3 text-xs text-amber-100">
                    <p>
                      <strong>@{selectedConv.peer.handle}</strong> wants to start an encrypted chat with you.
                    </p>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleRespondRequest('accept')}
                        className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
                      >
                        Accept
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRespondRequest('decline')}
                        className="rounded-lg bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:bg-gray-700"
                      >
                        Decline
                      </button>
                    </div>
                  </div>
                )}

                {/* Message List */}
                <div className="flex-1 space-y-3 overflow-y-auto px-5 py-4 max-h-[460px]">
                  {loadingThread && messages.length === 0 ? (
                    <p className="text-center text-xs text-gray-500">Decrypting messages locally…</p>
                  ) : messages.length === 0 ? (
                    <p className="py-8 text-center text-xs text-gray-500">
                      End-to-end encrypted thread ready. Messages are encrypted with X25519 + ML-KEM-768 before
                      leaving your browser.
                    </p>
                  ) : (
                    messages.map((m) => {
                      const mine = m.senderIdentityId === activeIdentity.id
                      const pt = m.plaintext
                      const hasProof = Boolean(pt?.proofArtifact)
                      const proofValid = m.proofStatus?.valid === true
                      const isChallenge = pt?.kind === 'proof_challenge' && pt.liveChallenge

                      return (
                        <div key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                          <div
                            className={`max-w-[82%] rounded-2xl px-4 py-2.5 text-sm ${
                              hasProof
                                ? proofValid
                                  ? 'border border-emerald-700/80 bg-emerald-950/35 text-white'
                                  : 'border border-red-700/80 bg-red-950/40 text-red-100'
                                : isChallenge
                                  ? 'border border-indigo-700/80 bg-indigo-950/35 text-indigo-50'
                                  : mine
                                    ? 'bg-blue-600/85 text-white'
                                    : 'border border-gray-800 bg-gray-900 text-gray-100'
                            }`}
                          >
                            {m.decryptionError ? (
                              <p className="text-xs italic text-amber-300">🔒 {m.decryptionError}</p>
                            ) : (
                              <>
                                {hasProof && (
                                  <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-1.5 text-[11px]">
                                    <span
                                      className={`font-semibold ${proofValid ? 'text-emerald-300' : 'text-red-300'}`}
                                    >
                                      {proofValid
                                        ? `✓ Verified Virvi Proof${
                                            m.proofStatus?.securityLevel === 'hybrid_pq'
                                              ? ' · Hybrid PQ'
                                              : m.proofStatus?.securityLevel === 'pq_only'
                                                ? ' · ML-DSA PQ'
                                                : ' · WebAuthn UV'
                                          }`
                                        : `✕ Proof Verification Failed: ${m.proofStatus?.error ?? 'Invalid signature'}`}
                                    </span>
                                    {pt?.proofArtifact && (
                                      <div className="flex items-center gap-2">
                                        {m.proofStatus?.verification && (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setInspectingProof({
                                                artifact: pt.proofArtifact!,
                                                verification: m.proofStatus?.verification ?? null,
                                                peerHandle: mine ? activeIdentity.handle : selectedConv.peer!.handle,
                                              })
                                            }
                                            className="underline decoration-emerald-400/60 hover:text-white"
                                          >
                                            Inspect
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          onClick={() =>
                                            downloadProofJson(
                                              pt.proofArtifact!,
                                              `virvi-chat-proof-${m.id.slice(0, 8)}.virviproof.json`,
                                            )
                                          }
                                          className="underline decoration-white/40 hover:text-white"
                                        >
                                          Export
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                )}

                                <p className="whitespace-pre-wrap break-words leading-relaxed">{pt?.body}</p>

                                {pt?.attachmentHashes && pt.attachmentHashes.length > 0 && (
                                  <div className="mt-2 space-y-1">
                                    {pt.attachmentHashes.map((att, idx) => (
                                      <div
                                        key={`${att.sha256}-${idx}`}
                                        className="rounded-lg border border-white/10 bg-black/30 px-2.5 py-1.5 text-[11px]"
                                      >
                                        <div className="font-medium text-gray-100">
                                          📎 {att.name} ({Math.max(1, Math.round(att.bytes / 1024))} KB)
                                        </div>
                                        <div className="truncate font-mono text-[10px] text-gray-400">
                                          SHA-256: {att.sha256}
                                        </div>
                                      </div>
                                    ))}
                                  </div>
                                )}

                                {isChallenge && pt.liveChallenge && (
                                  <div className="mt-2 rounded-lg border border-indigo-700/60 bg-black/30 p-2.5 text-xs">
                                    <p className="font-mono text-[11px] text-indigo-300">
                                      Challenge: {pt.liveChallenge.challengeCode}
                                    </p>
                                    {!mine && (
                                      <button
                                        type="button"
                                        disabled={answeringChallengeCode === pt.liveChallenge.challengeCode}
                                        onClick={() => void handleAnswerInThreadChallenge(pt.liveChallenge!.challengeCode)}
                                        className="mt-2 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                                      >
                                        {answeringChallengeCode === pt.liveChallenge.challengeCode
                                          ? 'Confirming passkey…'
                                          : 'Complete Live Proof with Passkey'}
                                      </button>
                                    )}
                                  </div>
                                )}
                              </>
                            )}
                            <p className="mt-1 text-right text-[10px] opacity-65">
                              {new Date(m.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </p>
                          </div>
                        </div>
                      )
                    })
                  )}
                  <div ref={messagesEndRef} />
                </div>

                {/* Composer */}
                <form onSubmit={handleSendMessage} className="border-t border-gray-800 bg-gray-950/60 p-3.5 space-y-2.5">
                  {attachments.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {attachments.map((att, idx) => (
                        <span
                          key={`${att.sha256}-${idx}`}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-700 bg-gray-900 px-2.5 py-1 text-[11px] text-gray-200"
                        >
                          📎 {att.name}
                          <button
                            type="button"
                            onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
                            className="text-gray-400 hover:text-white"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSignNextWithProof((v) => !v)}
                        className={`rounded-full border px-3 py-1 text-xs font-semibold transition ${
                          signNextWithProof
                            ? 'border-emerald-500 bg-emerald-600/25 text-emerald-200'
                            : 'border-gray-700 bg-gray-900 text-gray-300 hover:border-gray-600'
                        }`}
                      >
                        {signNextWithProof ? '✓ Signing with Virvi Proof' : 'Sign with Virvi Proof'}
                      </button>
                      <label className="cursor-pointer rounded-full border border-gray-700 bg-gray-900 px-3 py-1 text-xs text-gray-300 hover:border-gray-600">
                        + File Hash
                        <input type="file" className="hidden" onChange={handleAttachFileHash} />
                      </label>
                    </div>
                    <span className="text-[11px] text-gray-500">
                      {signNextWithProof
                        ? 'Will prompt Face ID / Touch ID / Security Key to sign this exact message'
                        : 'Deniable Double Ratchet E2EE (no passkey prompt)'}
                    </span>
                  </div>

                  <div className="flex gap-2">
                    <input
                      type="text"
                      aria-label={`Encrypted message to @${selectedConv.peer.handle}`}
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      disabled={sending || selectedConv.status === 'blocked' || selectedConv.status === 'declined'}
                      placeholder={
                        selectedConv.status === 'blocked'
                          ? 'Conversation is blocked'
                          : `Message @${selectedConv.peer.handle} (end-to-end encrypted)…`
                      }
                      className="flex-1 rounded-xl border border-gray-700 bg-gray-900 px-3.5 py-2.5 text-sm text-white placeholder-gray-500 outline-none focus:border-blue-500"
                    />
                    <button
                      type="submit"
                      disabled={
                        sending ||
                        (!draft.trim() && attachments.length === 0) ||
                        selectedConv.status === 'blocked' ||
                        selectedConv.status === 'declined'
                      }
                      className={`rounded-xl px-5 py-2.5 text-sm font-semibold text-white disabled:opacity-40 ${
                        signNextWithProof ? 'bg-emerald-600 hover:bg-emerald-500' : 'bg-blue-600 hover:bg-blue-500'
                      }`}
                    >
                      {sending ? (signNextWithProof ? 'Signing…' : 'Sending…') : signNextWithProof ? 'Sign & Send' : 'Send'}
                    </button>
                  </div>
                </form>
              </>
            )}
          </section>
        </div>
      )}

      {/* New Chat Directory Modal */}
      {newChatOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div
            ref={newChatDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="New Verified Encrypted Chat"
            className="w-full max-w-md rounded-2xl border border-gray-800 bg-gray-900 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">New Verified Encrypted Chat</h2>
              <button type="button" onClick={() => setNewChatOpen(false)} className="text-sm text-gray-400 hover:text-white">
                Close
              </button>
            </div>
            <input
              type="text"
              aria-label="Search Virvi Proof handle, display name, or identity URN"
              autoFocus
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search @handle, display name, or identity URN…"
              className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white"
            />
            <div className="max-h-72 space-y-2 overflow-y-auto">
              {searching && <p className="text-xs text-gray-400">Searching Virvi Proof directory…</p>}
              {!searching && searchQuery.trim().length >= 2 && searchResults.length === 0 && (
                <p className="text-xs text-gray-500">No matching Virvi Proof identities found.</p>
              )}
              {searchResults.map((entry) => (
                <div
                  key={entry.id}
                  className="flex items-center justify-between gap-3 rounded-xl border border-gray-800 bg-gray-950/70 p-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium text-white">{entry.displayName}</span>
                      <span className="font-mono text-xs text-gray-400">@{entry.handle}</span>
                    </div>
                    <p className="mt-0.5 font-mono text-[10px] text-gray-500">
                      {entry.shortGenesisFingerprint} · {entry.hasChatDevice ? 'E2EE ready' : 'Not on chat yet'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleStartChatWith(entry.handle)}
                    className="shrink-0 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-500"
                  >
                    Chat
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Privacy & Backup Vault Modal */}
      {settingsOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div
            ref={settingsDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Encrypted Chat Privacy & Backup"
            className="w-full max-w-lg rounded-2xl border border-gray-800 bg-gray-900 p-6 space-y-5"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">Encrypted Chat Privacy & Backup</h2>
              <button type="button" onClick={() => setSettingsOpen(false)} className="text-sm text-gray-400 hover:text-white">
                Close
              </button>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-semibold text-gray-200">Who can start an encrypted chat with @{activeIdentity.handle}?</p>
              {(
                [
                  ['requests', 'Message Requests (Recommended)', 'Anyone with a Virvi Proof identity can send up to 3 intro messages; you accept or decline.'],
                  ['anyone', 'Open Inbox', 'Any verified Virvi Proof identity can message you directly.'],
                  ['attested_only', 'Verified / Attested Contacts Only', 'Only people with an active Virvi Proof peer attestation with you can start a chat.'],
                ] as const
              ).map(([policy, title, desc]) => (
                <label
                  key={policy}
                  className={`flex cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-xs ${
                    activeIdentity.contactPolicy === policy
                      ? 'border-blue-500 bg-blue-950/30 text-white'
                      : 'border-gray-800 bg-gray-950/60 text-gray-300'
                  }`}
                >
                  <input
                    type="radio"
                    name="contact-policy"
                    checked={activeIdentity.contactPolicy === policy}
                    disabled={savingSettings}
                    onChange={() => void handleSavePolicy(policy)}
                    className="mt-0.5"
                  />
                  <span>
                    <strong className="block">{title}</strong>
                    <span className="text-gray-400">{desc}</span>
                  </span>
                </label>
              ))}
            </div>

            {localKeys && (
              <form onSubmit={handleSaveBackupVault} className="space-y-2.5 border-t border-gray-800 pt-4">
                <p className="text-xs font-semibold text-gray-200">Zero-Knowledge Encrypted Key Backup</p>
                <p className="text-[11px] text-gray-400">
                  Save an AES-256-GCM encrypted backup of this browser’s X25519 + ML-KEM-768 keys so you can unlock
                  chat on another browser. Virvi never sees your passphrase.
                </p>
                <div className="flex gap-2">
                  <input
                    type="password"
                    aria-label="New encrypted backup vault passphrase"
                    required
                    minLength={10}
                    value={vaultPassphrase}
                    onChange={(e) => setVaultPassphrase(e.target.value)}
                    placeholder="New backup passphrase (min 10 chars)"
                    className="flex-1 rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-xs text-white"
                  />
                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="rounded-lg bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    Save Vault
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Proof Verification Report Inspector Modal */}
      {inspectingProof && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div
            ref={proofInspectorDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label={`Message Virvi Proof Verification for @${inspectingProof.peerHandle}`}
            className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-gray-800 bg-gray-950 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">
                Message Virvi Proof Verification (@{inspectingProof.peerHandle})
              </h2>
              <button
                type="button"
                onClick={() => setInspectingProof(null)}
                className="rounded-lg bg-gray-800 px-3 py-1 text-xs text-gray-200 hover:bg-gray-700"
              >
                Close
              </button>
            </div>
            {inspectingProof.verification && (
              <VerificationReport result={inspectingProof.verification} registryFreshness="live" />
            )}
          </div>
        </div>
      )}
    </div>
  )
}
