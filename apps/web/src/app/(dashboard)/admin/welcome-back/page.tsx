'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '@/lib/auth'
import { useApi } from '@/lib/api'
import { ConfirmDialog, PageHeader, PrimaryButton, Skeleton, TableScroll, Tabs } from '@/components/ui'
import {
  parseBulkWelcomeBackInput,
  WELCOME_BACK_DETAILS,
  welcomeBackCsv,
  type AdminWelcomeBackInvite,
  type AdminWelcomeBackList,
  type WelcomeBackCardFormat,
  type WelcomeBackCardStyle,
  type WelcomeBackInviteKind,
} from '@/lib/welcome-back'
import { loadImageFromSvg, renderWelcomeBackCard } from '@/lib/welcome-back-card'

type AddTab = 'single' | 'bulk'
type FilterTab = 'all' | 'active' | 'redeemed' | 'summit' | 'travel' | 'revoked'

function slugifyFile(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'invite'
}

function KpiCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-xl border border-gray-800 bg-gray-900/90 p-4">
      <div className="text-xs font-medium uppercase tracking-wide text-gray-400">{label}</div>
      <div className="mt-1 text-2xl font-bold text-white">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-gray-500">{hint}</div>}
    </div>
  )
}

export default function AdminWelcomeBackPage() {
  const { user } = useAuth()
  const api = useApi()

  const [data, setData] = useState<AdminWelcomeBackList | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Add form state
  const [addTab, setAddTab] = useState<AddTab>('single')
  const [recipientName, setRecipientName] = useState('')
  const [recipientOrg, setRecipientOrg] = useState('')
  const [recipientEmail, setRecipientEmail] = useState('')
  const [personalNote, setPersonalNote] = useState('')
  const [customCode, setCustomCode] = useState('')
  const [defaultStyle, setDefaultStyle] = useState<WelcomeBackCardStyle>('vip_pass')
  const [inviteKind, setInviteKind] = useState<WelcomeBackInviteKind>('welcome_back')
  const [travelUsd, setTravelUsd] = useState(500)
  const [durationMonths, setDurationMonths] = useState(24)
  const [creating, setCreating] = useState(false)

  // Bulk paste / CSV state
  const [bulkText, setBulkText] = useState('')
  const bulkParsed = useMemo(() => parseBulkWelcomeBackInput(bulkText), [bulkText])

  // Card Studio state
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [previewStyle, setPreviewStyle] = useState<WelcomeBackCardStyle>('vip_pass')
  const [previewFormat, setPreviewFormat] = useState<WelcomeBackCardFormat>('landscape')
  const [editNote, setEditNote] = useState('')
  const [editOrg, setEditOrg] = useState('')
  const [savingEdit, setSavingEdit] = useState(false)
  const [batchDownloading, setBatchDownloading] = useState(false)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const qrCacheRef = useRef<Map<string, HTMLImageElement>>(new Map())

  // Filter / search / confirm delete state
  const [filter, setFilter] = useState<FilterTab>('all')
  const [search, setSearch] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<AdminWelcomeBackInvite | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await api.getAdminWelcomeBackInvites()
      setData(res)
      setError(null)
      setSelectedId((prev) => {
        if (prev && res.invites.some((i) => i.id === prev)) return prev
        return res.invites[0]?.id ?? null
      })
    } catch (e: any) {
      setError(e?.message ?? 'Could not load invites')
    }
  }, [api])

  useEffect(() => {
    if (user?.role !== 'admin') return
    load()
  }, [user?.role, load])

  const selectedInvite = useMemo(
    () => data?.invites.find((i) => i.id === selectedId) ?? null,
    [data, selectedId],
  )

  useEffect(() => {
    if (!selectedInvite) return
    setPreviewStyle(selectedInvite.cardStyle)
    setEditNote(selectedInvite.personalNote ?? '')
    setEditOrg(selectedInvite.recipientOrg ?? '')
  }, [selectedInvite?.id])

  const getQrImage = useCallback(
    async (inviteId: string): Promise<HTMLImageElement | null> => {
      const cached = qrCacheRef.current.get(inviteId)
      if (cached) return cached
      try {
        const svg = await api.getAdminWelcomeBackQrSvg(inviteId)
        const img = await loadImageFromSvg(svg)
        qrCacheRef.current.set(inviteId, img)
        return img
      } catch {
        return null
      }
    },
    [api],
  )

  // Live canvas preview render
  useEffect(() => {
    if (!selectedInvite || !canvasRef.current) return
    let cancelled = false
    const canvas = canvasRef.current
    const previewInput = {
      ...selectedInvite,
      recipientOrg: editOrg.trim() || null,
      personalNote: editNote.trim() || null,
    }
    // Render immediately (even before QR finishes loading), then re-render with crisp QR
    renderWelcomeBackCard(canvas, previewInput, {
      style: previewStyle,
      format: previewFormat,
      qrImage: qrCacheRef.current.get(selectedInvite.id) ?? null,
    })
    getQrImage(selectedInvite.id).then((img) => {
      if (cancelled || !img || !canvasRef.current) return
      renderWelcomeBackCard(canvasRef.current, previewInput, {
        style: previewStyle,
        format: previewFormat,
        qrImage: img,
      })
    })
    return () => {
      cancelled = true
    }
  }, [selectedInvite, previewStyle, previewFormat, editNote, editOrg, getQrImage])

  const downloadPngFor = useCallback(
    async (invite: AdminWelcomeBackInvite, style: WelcomeBackCardStyle, format: WelcomeBackCardFormat, overrideNote?: string | null, overrideOrg?: string | null) => {
      const qrImage = await getQrImage(invite.id)
      const offscreen = document.createElement('canvas')
      renderWelcomeBackCard(
        offscreen,
        {
          ...invite,
          personalNote: overrideNote !== undefined ? overrideNote : invite.personalNote,
          recipientOrg: overrideOrg !== undefined ? overrideOrg : invite.recipientOrg,
        },
        { style, format, qrImage },
      )
      const blob = await new Promise<Blob | null>((resolve) => offscreen.toBlob(resolve, 'image/png'))
      if (!blob) return
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${invite.inviteKind === 'vip_invite' ? 'virvi-vip' : 'virvi-welcome-back'}-${slugifyFile(invite.recipientName)}-${style}-${format}.png`
      a.click()
      URL.revokeObjectURL(url)
    },
    [getQrImage],
  )

  const handleCreateSingle = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!recipientName.trim()) return
    setCreating(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.createAdminWelcomeBackInvite({
        recipientName: recipientName.trim(),
        recipientOrg: recipientOrg.trim() || undefined,
        recipientEmail: recipientEmail.trim() || undefined,
        personalNote: personalNote.trim() || undefined,
        code: customCode.trim() || undefined,
        cardStyle: defaultStyle,
        inviteKind,
        travelReimbursementUsd: travelUsd,
        durationMonths,
        summitVip: true,
      })
      setRecipientName('')
      setRecipientOrg('')
      setRecipientEmail('')
      setPersonalNote('')
      setCustomCode('')
      await load()
      setSelectedId(res.invite.id)
      setNotice(`Created invite ${res.invite.code} for ${res.invite.recipientName}.`)
    } catch (e: any) {
      setError(e?.message ?? 'Could not create invite')
    } finally {
      setCreating(false)
    }
  }

  const handleBulkCreate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!bulkParsed.length) return
    setCreating(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api.bulkCreateAdminWelcomeBackInvites({
        items: bulkParsed,
        defaults: {
          cardStyle: defaultStyle,
          travelReimbursementUsd: travelUsd,
          durationMonths,
          summitVip: true,
        },
      })
      setBulkText('')
      await load()
      if (res.created[0]?.id) setSelectedId(res.created[0].id)
      setNotice(
        `Created ${res.created.length} personalized ${res.created.length === 1 ? 'invite' : 'invites'}` +
          (res.errors.length ? ` (${res.errors.length} skipped)` : '.'),
      )
    } catch (e: any) {
      setError(e?.message ?? 'Bulk import failed')
    } finally {
      setCreating(false)
    }
  }

  const handleCsvFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    file.text().then((txt) => setBulkText(txt)).catch(() => {})
    e.target.value = ''
  }

  const handleSaveSelectedEdits = async () => {
    if (!selectedInvite) return
    setSavingEdit(true)
    setError(null)
    try {
      await api.updateAdminWelcomeBackInvite(selectedInvite.id, {
        recipientOrg: editOrg.trim() || null,
        personalNote: editNote.trim() || null,
        cardStyle: previewStyle,
      })
      await load()
      setNotice(`Saved changes for ${selectedInvite.recipientName}.`)
    } catch (e: any) {
      setError(e?.message ?? 'Could not save changes')
    } finally {
      setSavingEdit(false)
    }
  }

  const handleToggleRevoke = async (inv: AdminWelcomeBackInvite) => {
    setBusyId(inv.id)
    setError(null)
    try {
      await api.updateAdminWelcomeBackInvite(inv.id, { revoked: !inv.revokedAt })
      await load()
    } catch (e: any) {
      setError(e?.message ?? 'Could not update invite')
    } finally {
      setBusyId(null)
    }
  }

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return
    setBusyId(deleteTarget.id)
    try {
      await api.deleteAdminWelcomeBackInvite(deleteTarget.id)
      setDeleteTarget(null)
      await load()
    } catch (e: any) {
      setError(e?.message ?? 'Could not delete invite')
    } finally {
      setBusyId(null)
    }
  }

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text)
      setNotice(`Copied ${label} to clipboard.`)
    } catch {
      setError('Could not copy to clipboard.')
    }
  }

  const dmMessageFor = (inv: AdminWelcomeBackInvite) => {
    const travelBit = inv.travelReimbursementUsd > 0 ? ` and $${inv.travelReimbursementUsd} travel reimbursement` : ''
    if (inv.inviteKind === 'vip_invite') {
      return `Hey ${inv.recipientName} — I'd love to personally invite you to Virvi! I put together a VIP founder invitation for you: ${inv.durationMonths} months of Virvi ${inv.tierLabel} free, plus a confirmed VIP seat${travelBit} for the Virvi Launch Summit in Melbourne, FL (${WELCOME_BACK_DETAILS.summitDates}).\n\nYour personal link: ${inv.redeemUrl}\nCode: ${inv.code}\n\n— ${WELCOME_BACK_DETAILS.founderName} (${WELCOME_BACK_DETAILS.founderAlias})`
    }
    return `Hey ${inv.recipientName} — I owe you a real apology for disappearing in 2025. I rebuilt everything open-source as Virvi, and I put together a personal invitation for you: ${inv.durationMonths} months of Virvi ${inv.tierLabel} free, plus a VIP seat${travelBit} for the Virvi Launch Summit in Melbourne, FL (${WELCOME_BACK_DETAILS.summitDates}).\n\nYour personal link: ${inv.redeemUrl}\nCode: ${inv.code}\n\n— ${WELCOME_BACK_DETAILS.founderName} (${WELCOME_BACK_DETAILS.founderAlias})`
  }

  const handleBatchDownloadActive = async () => {
    if (!data) return
    const activeInvites = data.invites.filter((i) => i.status === 'active')
    if (!activeInvites.length) return
    setBatchDownloading(true)
    setNotice(null)
    try {
      for (const inv of activeInvites) {
        await downloadPngFor(inv, previewStyle, previewFormat)
        await new Promise((r) => setTimeout(r, 180))
      }
      setNotice(`Downloaded ${activeInvites.length} PNG cards (${previewStyle} · ${previewFormat}).`)
    } finally {
      setBatchDownloading(false)
    }
  }

  const exportCsv = () => {
    if (!data) return
    const url = URL.createObjectURL(new Blob([welcomeBackCsv(data.invites)], { type: 'text/csv;charset=utf-8' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `virvi-welcome-back-invites-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const filteredInvites = useMemo(() => {
    if (!data) return []
    const q = search.trim().toLowerCase()
    return data.invites.filter((inv) => {
      if (filter === 'active' && inv.status !== 'active') return false
      if (filter === 'redeemed' && inv.status !== 'redeemed') return false
      if (filter === 'summit' && inv.summitRsvpStatus !== 'in_person' && inv.summitRsvpStatus !== 'online') return false
      if (filter === 'travel' && !inv.travelReimbursementRequested) return false
      if (filter === 'revoked' && inv.status !== 'revoked') return false
      if (!q) return true
      return (
        inv.recipientName.toLowerCase().includes(q) ||
        (inv.recipientOrg ?? '').toLowerCase().includes(q) ||
        inv.code.toLowerCase().includes(q) ||
        (inv.recipientEmail ?? '').toLowerCase().includes(q) ||
        (inv.redeemedByEmail ?? '').toLowerCase().includes(q)
      )
    })
  }, [data, filter, search])

  if (user?.role !== 'admin') return <p className="text-gray-400">Admin access required.</p>

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      <PageHeader
        crumbs={['System', { label: 'Admin', href: '/admin' }, 'Welcome Back']}
        title="Welcome Back — Former VLM Client Invites"
        count={data ? String(data.totals.total) : undefined}
        subtitle="Create personalized 2-year Scale codes + Virvi Summit VIP ($500 travel) cards and download high-res PNGs with scannable QR codes."
        actions={
          <div className="flex flex-wrap gap-2">
            {data?.totals.active ? (
              <button
                type="button"
                disabled={batchDownloading}
                onClick={handleBatchDownloadActive}
                className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm font-medium text-amber-200 hover:bg-amber-500/20 disabled:opacity-50"
              >
                {batchDownloading ? 'Generating PNGs…' : `Download All Active PNGs (${data.totals.active})`}
              </button>
            ) : null}
            {data?.invites.length ? <PrimaryButton onClick={exportCsv}>Export CSV</PrimaryButton> : null}
          </div>
        }
      />

      {error && <p role="alert" className="rounded-lg border border-red-900 bg-red-950/40 px-4 py-2.5 text-sm text-red-200">{error}</p>}
      {notice && <p className="rounded-lg border border-emerald-800 bg-emerald-950/35 px-4 py-2.5 text-sm text-emerald-200">{notice}</p>}

      {/* Summary KPI Strip */}
      {data && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <KpiCard label="Total Invites" value={String(data.totals.total)} hint={`${data.totals.active} pending`} />
          <KpiCard label="Redeemed" value={String(data.totals.redeemed)} hint="2-yr Scale active" />
          <KpiCard label="Summit In-Person" value={String(data.totals.summitInPerson)} hint={`${data.totals.summitInPersonPeople} people confirmed`} />
          <KpiCard label="Summit Online" value={String(data.totals.summitOnline)} />
          <KpiCard
            label="Travel Requests"
            value={String(data.totals.travelRequested)}
            hint={`$${data.totals.travelCommittedUsd.toLocaleString()} committed`}
          />
        </div>
      )}

      {/* Top Grid: Create/Bulk Import + Live Card Generator */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left: Add Single or Bulk */}
        <section className="lg:col-span-5 rounded-xl border border-gray-800 bg-gray-900/90 p-5 space-y-4">
          <Tabs
            label="Create invite mode"
            value={addTab}
            onChange={setAddTab}
            items={[
              { id: 'single', label: 'Single Recipient' },
              { id: 'bulk', label: 'Bulk Paste / CSV' },
            ]}
          />

          <div>
            <label htmlFor="wb-invite-kind" className="mb-1 block text-xs font-medium text-gray-400">
              Invitation Version
            </label>
            <select
              id="wb-invite-kind"
              value={inviteKind}
              onChange={(e) => {
                const next = e.target.value as WelcomeBackInviteKind
                setInviteKind(next)
                if (next === 'vip_invite' && travelUsd === 500) setTravelUsd(0)
                if (next === 'welcome_back' && travelUsd === 0) setTravelUsd(500)
              }}
              className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white"
            >
              <option value="welcome_back">Former VLM Client (/welcome-back · apology + WB code)</option>
              <option value="vip_invite">VIP Guest — Non-VLM (/vip · founder invite + VIP code)</option>
            </select>
          </div>

          {addTab === 'single' ? (
            <form onSubmit={handleCreateSingle} className="space-y-3">
              <div>
                <label htmlFor="wb-add-name" className="mb-1 block text-xs font-medium text-gray-400">Recipient Name *</label>
                <input
                  id="wb-add-name"
                  type="text"
                  required
                  value={recipientName}
                  onChange={(e) => setRecipientName(e.target.value)}
                  placeholder="Alex Rivera"
                  className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white"
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="wb-add-org" className="mb-1 block text-xs font-medium text-gray-400">Company / Handle</label>
                  <input
                    id="wb-add-org"
                    type="text"
                    value={recipientOrg}
                    onChange={(e) => setRecipientOrg(e.target.value)}
                    placeholder="Neon Studios"
                    className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white"
                  />
                </div>
                <div>
                  <label htmlFor="wb-add-email" className="mb-1 block text-xs font-medium text-gray-400">Email (optional)</label>
                  <input
                    id="wb-add-email"
                    type="email"
                    value={recipientEmail}
                    onChange={(e) => setRecipientEmail(e.target.value)}
                    placeholder="alex@studio.com"
                    className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="wb-add-note" className="mb-1 block text-xs font-medium text-gray-400">
                  Personal Note (optional — printed on card &amp; page)
                </label>
                <textarea
                  id="wb-add-note"
                  rows={3}
                  maxLength={600}
                  value={personalNote}
                  onChange={(e) => setPersonalNote(e.target.value)}
                  placeholder="Leave blank to use the default 2025 apology note, or write something personal for this client."
                  className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white"
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <label htmlFor="wb-add-style" className="mb-1 block text-xs font-medium text-gray-400">Card Style</label>
                  <select
                    id="wb-add-style"
                    value={defaultStyle}
                    onChange={(e) => setDefaultStyle(e.target.value as WelcomeBackCardStyle)}
                    className="w-full rounded-lg border border-gray-700 bg-gray-950 px-2.5 py-2 text-sm text-white"
                  >
                    <option value="vip_pass">VIP Pass</option>
                    <option value="note_card">Note Card</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="wb-add-months" className="mb-1 block text-xs font-medium text-gray-400">Months</label>
                  <input
                    id="wb-add-months"
                    type="number"
                    min={1}
                    max={120}
                    value={durationMonths}
                    onChange={(e) => setDurationMonths(Number(e.target.value) || 24)}
                    className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white"
                  />
                </div>
                <div>
                  <label htmlFor="wb-add-travel" className="mb-1 block text-xs font-medium text-gray-400">Travel ($)</label>
                  <input
                    id="wb-add-travel"
                    type="number"
                    min={0}
                    max={10000}
                    step={50}
                    value={travelUsd}
                    onChange={(e) => setTravelUsd(Number(e.target.value) || 0)}
                    className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white"
                  />
                </div>
              </div>
              <div>
                <label htmlFor="wb-add-code" className="mb-1 block text-xs font-medium text-gray-400">Custom Code (optional)</label>
                <input
                  id="wb-add-code"
                  type="text"
                  value={customCode}
                  onChange={(e) => setCustomCode(e.target.value.toUpperCase())}
                  placeholder="Auto-generated e.g. WB-ALEX-7K9P"
                  className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-sm text-white"
                />
              </div>
              <PrimaryButton type="submit" disabled={creating} className="w-full">
                {creating ? 'Creating…' : 'Create Personalized Invite'}
              </PrimaryButton>
            </form>
          ) : (
            <form onSubmit={handleBulkCreate} className="space-y-3">
              <div className="flex items-center justify-between text-xs text-gray-400">
                <label htmlFor="wb-bulk-text">One per line: <code className="text-gray-200">Name, Org, Personal Note, Email</code></label>
                <label className="cursor-pointer text-violet-300 underline hover:text-violet-200">
                  Load CSV
                  <input type="file" accept=".csv,.txt" onChange={handleCsvFile} className="hidden" />
                </label>
              </div>
              <textarea
                id="wb-bulk-text"
                rows={7}
                value={bulkText}
                onChange={(e) => setBulkText(e.target.value)}
                placeholder={'Alex Rivera, Neon Studios, Thanks for sticking with us in 2024!, alex@neon.io\nJordan Lee, MetaGallery\nSam Carter'}
                className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 font-mono text-xs text-white"
              />
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label htmlFor="wb-bulk-style" className="mb-1 block text-xs font-medium text-gray-400">Default Card Style</label>
                  <select
                    id="wb-bulk-style"
                    value={defaultStyle}
                    onChange={(e) => setDefaultStyle(e.target.value as WelcomeBackCardStyle)}
                    className="w-full rounded-lg border border-gray-700 bg-gray-950 px-2.5 py-2 text-sm text-white"
                  >
                    <option value="vip_pass">VIP Invitation Pass</option>
                    <option value="note_card">Personal Note Card</option>
                  </select>
                </div>
                <div>
                  <label htmlFor="wb-bulk-travel" className="mb-1 block text-xs font-medium text-gray-400">Travel Reimbursement ($)</label>
                  <input
                    id="wb-bulk-travel"
                    type="number"
                    min={0}
                    max={10000}
                    step={50}
                    value={travelUsd}
                    onChange={(e) => setTravelUsd(Number(e.target.value) || 0)}
                    className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-white"
                  />
                </div>
              </div>
              <PrimaryButton type="submit" disabled={creating || bulkParsed.length === 0} className="w-full">
                {creating
                  ? 'Creating batch…'
                  : bulkParsed.length
                    ? `Create ${bulkParsed.length} Personalized ${bulkParsed.length === 1 ? 'Invite' : 'Invites'}`
                    : 'Paste at least one name'}
              </PrimaryButton>
            </form>
          )}
        </section>

        {/* Right: Interactive Personalized Card Studio */}
        <section className="lg:col-span-7 rounded-xl border border-gray-800 bg-gray-900/90 p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-white">
                {selectedInvite ? `Card Preview — ${selectedInvite.recipientName}` : 'Personalized Card Studio'}
              </h2>
              <p className="text-xs text-gray-400">
                High-res PNG with scannable QR code straight to their personal <code>/welcome-back?code=…</code> link.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <div className="inline-flex rounded-lg border border-gray-700 bg-gray-950 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setPreviewStyle('vip_pass')}
                  className={`rounded-md px-2.5 py-1 ${previewStyle === 'vip_pass' ? 'bg-violet-600 text-white' : 'text-gray-400 hover:text-white'}`}
                >
                  VIP Pass
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewStyle('note_card')}
                  className={`rounded-md px-2.5 py-1 ${previewStyle === 'note_card' ? 'bg-amber-500 text-gray-950 font-semibold' : 'text-gray-400 hover:text-white'}`}
                >
                  Note Card
                </button>
              </div>
              <div className="inline-flex rounded-lg border border-gray-700 bg-gray-950 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setPreviewFormat('landscape')}
                  className={`rounded-md px-2.5 py-1 ${previewFormat === 'landscape' ? 'bg-gray-700 text-white' : 'text-gray-400 hover:text-white'}`}
                >
                  16:9 DM
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewFormat('square')}
                  className={`rounded-md px-2.5 py-1 ${previewFormat === 'square' ? 'bg-gray-700 text-white' : 'text-gray-400 hover:text-white'}`}
                >
                  1:1 Square
                </button>
              </div>
            </div>
          </div>

          {selectedInvite ? (
            <>
              <div className="flex justify-center rounded-xl border border-gray-800 bg-gray-950 p-3">
                <canvas
                  ref={canvasRef}
                  className={`rounded-lg shadow-lg ${previewFormat === 'square' ? 'max-h-[420px] w-auto' : 'w-full h-auto'}`}
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <PrimaryButton
                  onClick={() =>
                    downloadPngFor(selectedInvite, previewStyle, previewFormat, editNote.trim() || null, editOrg.trim() || null)
                  }
                >
                  Download PNG
                </PrimaryButton>
                <button
                  type="button"
                  onClick={() => copyText(selectedInvite.redeemUrl, 'personal link')}
                  className="rounded-md border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-gray-200 hover:border-gray-500"
                >
                  Copy Redeem Link
                </button>
                <button
                  type="button"
                  onClick={() => copyText(dmMessageFor(selectedInvite), 'DM message')}
                  className="rounded-md border border-gray-700 bg-gray-950 px-3 py-2 text-sm text-gray-200 hover:border-gray-500"
                >
                  Copy DM Text
                </button>
              </div>

              {/* Inline quick-edit for the selected card */}
              <div className="grid gap-3 border-t border-gray-800 pt-3 sm:grid-cols-3">
                <div>
                  <label htmlFor="wb-edit-org" className="mb-1 block text-xs text-gray-400">Company / Handle</label>
                  <input
                    id="wb-edit-org"
                    type="text"
                    value={editOrg}
                    onChange={(e) => setEditOrg(e.target.value)}
                    placeholder="Optional"
                    className="w-full rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 text-sm text-white"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label htmlFor="wb-edit-note" className="mb-1 block text-xs text-gray-400">Personal Note (live preview)</label>
                  <div className="flex gap-2">
                    <input
                      id="wb-edit-note"
                      type="text"
                      value={editNote}
                      onChange={(e) => setEditNote(e.target.value)}
                      placeholder="Custom personal note for this card & page…"
                      className="flex-1 rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 text-sm text-white"
                    />
                    <button
                      type="button"
                      disabled={savingEdit}
                      onClick={handleSaveSelectedEdits}
                      className="rounded-lg border border-violet-500/50 bg-violet-600/20 px-3 py-1.5 text-xs font-semibold text-violet-200 hover:bg-violet-600/35 disabled:opacity-50"
                    >
                      {savingEdit ? 'Saving…' : 'Save'}
                    </button>
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="flex h-64 items-center justify-center rounded-xl border border-dashed border-gray-800 text-sm text-gray-500">
              Create your first recipient on the left to preview &amp; download their personalized card.
            </div>
          )}
        </section>
      </div>

      {/* Invites Tracking Table */}
      <section className="rounded-xl border border-gray-800 bg-gray-900/90 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs
            label="Filter invites"
            value={filter}
            onChange={setFilter}
            items={[
              { id: 'all', label: 'All', count: data?.totals.total ?? 0 },
              { id: 'active', label: 'Pending', count: data?.totals.active ?? 0 },
              { id: 'redeemed', label: 'Redeemed', count: data?.totals.redeemed ?? 0 },
              { id: 'summit', label: 'Summit RSVP', count: (data?.totals.summitInPerson ?? 0) + (data?.totals.summitOnline ?? 0) },
              { id: 'travel', label: '$500 Travel', count: data?.totals.travelRequested ?? 0 },
              { id: 'revoked', label: 'Revoked', count: data?.totals.revoked ?? 0 },
            ]}
          />
          <input
            type="search"
            aria-label="Search invites by name, org, or code"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, org, code…"
            className="w-60 rounded-lg border border-gray-700 bg-gray-950 px-3 py-1.5 text-sm text-white"
          />
        </div>

        {!data ? (
          <Skeleton rows={4} className="h-12" />
        ) : filteredInvites.length === 0 ? (
          <p className="py-8 text-center text-sm text-gray-500">No invites match this filter.</p>
        ) : (
          <TableScroll label="Welcome Back invites">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-gray-800 text-xs uppercase text-gray-400">
                <tr>
                  <th className="py-2.5 pr-4">Recipient</th>
                  <th className="py-2.5 pr-4">Code</th>
                  <th className="py-2.5 pr-4">Status</th>
                  <th className="py-2.5 pr-4">Summit VIP</th>
                  <th className="py-2.5 pr-4">Travel</th>
                  <th className="py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-800/70">
                {filteredInvites.map((inv) => {
                  const isSelected = inv.id === selectedId
                  return (
                    <tr
                      key={inv.id}
                      onClick={() => setSelectedId(inv.id)}
                      className={`cursor-pointer transition ${isSelected ? 'bg-violet-950/25' : 'hover:bg-gray-800/40'}`}
                    >
                      <td className="py-3 pr-4">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-white">{inv.recipientName}</span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              inv.inviteKind === 'vip_invite'
                                ? 'bg-cyan-500/15 text-cyan-300'
                                : 'bg-amber-500/15 text-amber-300'
                            }`}
                          >
                            {inv.inviteKind === 'vip_invite' ? 'VIP' : 'VLM'}
                          </span>
                        </div>
                        <div className="text-xs text-gray-400">
                          {[inv.recipientOrg, inv.rsvpContactEmail ?? inv.redeemedByEmail ?? inv.recipientEmail]
                            .filter(Boolean)
                            .join(' · ') || '—'}
                        </div>
                      </td>
                      <td className="py-3 pr-4 font-mono text-xs text-amber-300">{inv.code}</td>
                      <td className="py-3 pr-4">
                        <span
                          className={`inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium ${
                            inv.status === 'redeemed'
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : inv.status === 'revoked'
                                ? 'bg-red-500/15 text-red-300'
                                : 'bg-violet-500/15 text-violet-200'
                          }`}
                        >
                          {inv.status}
                        </span>
                      </td>
                      <td className="py-3 pr-4 text-xs text-gray-300">
                        {inv.summitRsvpStatus === 'in_person'
                          ? `In person (${inv.summitPartySize ?? 1})`
                          : inv.summitRsvpStatus === 'online'
                            ? 'Online'
                            : inv.summitRsvpStatus === 'declined'
                              ? 'Declined'
                              : '—'}
                      </td>
                      <td className="py-3 pr-4 text-xs">
                        {inv.travelReimbursementRequested ? (
                          <span className="rounded-full bg-amber-500/15 px-2 py-0.5 font-medium text-amber-300">
                            Requested (${inv.travelReimbursementUsd})
                          </span>
                        ) : (
                          <span className="text-gray-500">—</span>
                        )}
                      </td>
                      <td className="py-3 text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => downloadPngFor(inv, inv.cardStyle, previewFormat)}
                            className="rounded border border-gray-700 bg-gray-950 px-2 py-1 text-xs text-gray-200 hover:border-gray-500"
                          >
                            PNG
                          </button>
                          <button
                            type="button"
                            onClick={() => copyText(inv.redeemUrl, `link for ${inv.recipientName}`)}
                            className="rounded border border-gray-700 bg-gray-950 px-2 py-1 text-xs text-gray-200 hover:border-gray-500"
                          >
                            Link
                          </button>
                          {inv.status !== 'redeemed' && (
                            <button
                              type="button"
                              disabled={busyId === inv.id}
                              onClick={() => handleToggleRevoke(inv)}
                              className="rounded border border-gray-700 bg-gray-950 px-2 py-1 text-xs text-gray-300 hover:border-gray-500"
                            >
                              {inv.revokedAt ? 'Restore' : 'Revoke'}
                            </button>
                          )}
                          {inv.status !== 'redeemed' && (
                            <button
                              type="button"
                              disabled={busyId === inv.id}
                              onClick={() => setDeleteTarget(inv)}
                              className="rounded border border-red-900/70 bg-red-950/30 px-2 py-1 text-xs text-red-300 hover:border-red-700"
                            >
                              Delete
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </TableScroll>
        )}
      </section>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        title="Delete invite?"
        message={
          deleteTarget
            ? `Permanently delete ${deleteTarget.recipientName}’s unredeemed invite (${deleteTarget.code})?`
            : ''
        }
        confirmLabel="Delete invite"
        danger
        onConfirm={handleConfirmDelete}
        onClose={() => setDeleteTarget(null)}
      />
    </div>
  )
}
