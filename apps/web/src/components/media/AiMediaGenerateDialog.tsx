'use client'

import { useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { useDialog } from '@/lib/use-dialog'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { Badge, PrimaryButton } from '@/components/ui'
import { CheckIcon, SparkleIcon, XSmallIcon } from '@/components/icons'

export type AiMediaPresetId = 'screen' | 'billboard' | 'beat' | 'vertical' | 'texture'

interface AiProviderOption {
  id: string
  label: string
  model: string
}

interface AiConfig {
  imageEnabled: boolean
  videoEnabled: boolean
  imageProvider: string | null
  imageModel: string | null
  videoProvider: string | null
  videoModel: string | null
  imageProviders?: AiProviderOption[]
  videoProviders?: AiProviderOption[]
  presets: Array<{ id: AiMediaPresetId; aspectRatio: string; width: number; height: number; supportsVideo: boolean }>
  pricing: { imageCents: number; videoCents: number; maxVariants: number; trialVideoAllowed: boolean }
  account: { trial: boolean; isAdmin: boolean; creditCents: number; used: number; limit: number; remaining: number }
}

interface Candidate {
  id: string
  contentType: string
  width: number
  height: number
  sizeBytes: number
  dataUrl: string
}

interface ReferenceOption {
  id: string
  filename: string
  publicUrl?: string | null
}

const STYLES = ['neon_club', 'gallery', 'festival', 'minimal', 'pixel', 'cinematic'] as const

const STARTERS: Array<{ labelKey: MessageKey; preset: AiMediaPresetId; prompt: string }> = [
  {
    labelKey: 'aiMedia.starterScreen',
    preset: 'screen',
    prompt: 'Atmospheric neon music venue stage backdrop with glowing cyan and magenta light beams, dark moody depth, high contrast',
  },
  {
    labelKey: 'aiMedia.starterBillboard',
    preset: 'billboard',
    prompt: 'Futuristic cyber-plaza wide panoramic artwork with abstract holographic waves and warm gold accents, clean focal point',
  },
  {
    labelKey: 'aiMedia.starterBeat',
    preset: 'beat',
    prompt: 'Collectible metallic holographic emblem badge floating over a dark obsidian background, crisp geometric silhouette',
  },
  {
    labelKey: 'aiMedia.starterTexture',
    preset: 'texture',
    prompt: 'Seamless iridescent brushed anodized metal and geometric carbon weave surface texture, flat even studio lighting',
  },
]

function formatCents(cents: number, freeLabel: string): string {
  if (cents <= 0) return freeLabel
  return `$${(cents / 100).toFixed(2)}`
}

/**
 * Reusable AI Image & Short Video Generation modal (LIV-187):
 * - Used from Media Library ("Generate with AI"), Studio Creator ("Generate AI background"),
 *   and Design Studio ("Generate AI texture / ref").
 * - Always displays exact price, credit balance, and daily/trial remaining cap BEFORE generating.
 * - Shows preview option grid and saves selected option(s) to R2 with full AI provenance metadata.
 */
export function AiMediaGenerateDialog({
  onClose,
  onSaved,
  defaultPreset = 'screen',
  allowVideo = true,
  initialPrompt = '',
  referenceImages = [],
  saveLabelMode = 'library',
}: {
  onClose: () => void
  onSaved: (assets: any[], meta: { prompt: string; model: string; candidates: Candidate[] }) => void | Promise<void>
  defaultPreset?: AiMediaPresetId
  allowVideo?: boolean
  initialPrompt?: string
  referenceImages?: ReferenceOption[]
  saveLabelMode?: 'library' | 'use'
}) {
  const { t } = useI18n()
  const api = useApi()

  const [cfg, setCfg] = useState<AiConfig | null>(null)
  const [loadingCfg, setLoadingCfg] = useState(true)
  const [kind, setKind] = useState<'image' | 'video'>('image')
  const [preset, setPreset] = useState<AiMediaPresetId>(defaultPreset)
  const [prompt, setPrompt] = useState(initialPrompt)
  const [style, setStyle] = useState('')
  const [referenceAssetId, setReferenceAssetId] = useState('')
  const [count, setCount] = useState(2)
  const [providerByKind, setProviderByKind] = useState<{ image: string; video: string }>({ image: '', video: '' })
  const [generating, setGenerating] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [generation, setGeneration] = useState<{
    id: string
    kind: 'image' | 'video'
    prompt: string
    model: string
    candidates: Candidate[]
  } | null>(null)
  const [selectedIds, setSelectedIds] = useState<string[]>([])

  useEffect(() => {
    let alive = true
    api.getAiMediaConfig()
      .then((data) => {
        if (!alive) return
        setCfg(data)
        if (data.pricing.maxVariants < 2) setCount(1)
        setLoadingCfg(false)
      })
      .catch((err: any) => {
        if (!alive) return
        setError(err?.body?.message || err?.message || t('aiMedia.errLoad'))
        setLoadingCfg(false)
      })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const dialog = useDialog(true, onClose, !generating && !saving)

  const effectiveCount = kind === 'video' ? 1 : Math.min(count, cfg?.pricing.maxVariants ?? 4)
  const unitCents = kind === 'video' ? (cfg?.pricing.videoCents ?? 45) : (cfg?.pricing.imageCents ?? 8)
  const totalCents = unitCents * effectiveCount
  const priceLabel = formatCents(totalCents, t('aiMedia.priceFree'))
  const availableProviders = kind === 'video' ? (cfg?.videoProviders ?? []) : (cfg?.imageProviders ?? [])
  const selectedProviderId = providerByKind[kind] || availableProviders[0]?.id || ''
  const selectedProvider = availableProviders.find((p) => p.id === selectedProviderId) ?? availableProviders[0] ?? null
  const providerReady = kind === 'video' ? Boolean(cfg?.videoEnabled) : Boolean(cfg?.imageEnabled)
  const activeModel = selectedProvider?.model ?? (kind === 'video' ? cfg?.videoModel : cfg?.imageModel)
  const insufficientCredits = Boolean(cfg && totalCents > 0 && cfg.account.creditCents < totalCents)
  const capExhausted = Boolean(cfg && cfg.account.remaining <= 0)
  const canGenerate = Boolean(
    !loadingCfg &&
    !generating &&
    providerReady &&
    !insufficientCredits &&
    !capExhausted &&
    prompt.trim().length >= 3,
  )

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canGenerate) return
    setError(null)
    setGenerating(true)
    try {
      const res = await api.generateAiMedia({
        kind,
        prompt: prompt.trim(),
        preset,
        style: style || undefined,
        count: effectiveCount,
        provider: selectedProvider?.id || undefined,
        referenceAssetId: referenceAssetId || undefined,
      })
      setGeneration({
        id: res.generation.id,
        kind: res.generation.kind,
        prompt: res.generation.prompt,
        model: res.generation.model,
        candidates: res.candidates,
      })
      setSelectedIds(res.candidates[0] ? [res.candidates[0].id] : [])
      setCfg((prev) =>
        prev
          ? {
              ...prev,
              account: {
                ...prev.account,
                creditCents: res.creditCents,
                used: prev.account.used + 1,
                remaining: Math.max(0, prev.account.remaining - 1),
              },
            }
          : prev,
      )
    } catch (err: any) {
      setError(err?.body?.message || err?.message || t('aiMedia.errGenerate'))
    } finally {
      setGenerating(false)
    }
  }

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const handleSave = async () => {
    if (!generation || selectedIds.length === 0 || saving) return
    setError(null)
    setSaving(true)
    try {
      const res = await api.saveAiMediaCandidates(generation.id, selectedIds)
      const chosenCandidates = generation.candidates.filter((c) => selectedIds.includes(c.id))
      await onSaved(res.assets ?? [], {
        prompt: generation.prompt,
        model: generation.model,
        candidates: chosenCandidates,
      })
      onClose()
    } catch (err: any) {
      setError(err?.body?.message || err?.message || t('aiMedia.errSave'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !generating && !saving) onClose() }}
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-media-dialog-title"
        className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-gray-800 bg-gray-950 shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-gray-800 px-5 py-4">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-accent/15 text-accent">
              <SparkleIcon size={18} />
            </span>
            <div>
              <h2 id="ai-media-dialog-title" className="text-base font-semibold text-white">{t('aiMedia.dialogTitle')}</h2>
              <p className="mt-0.5 text-xs text-gray-400">{t('aiMedia.dialogSubtitle')}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('aiMedia.closeAria')}
            className="rounded-md p-1.5 text-gray-400 hover:bg-white/[0.06] hover:text-white"
          >
            <XSmallIcon size={16} />
          </button>
        </div>

        <div className="space-y-5 p-5">
          {/* Mode selector */}
          {allowVideo && (
            <div className="inline-flex rounded-lg border border-gray-800 bg-gray-900 p-1">
              <button
                type="button"
                onClick={() => { setKind('image'); setGeneration(null); setError(null) }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  kind === 'image' ? 'bg-accent text-accent-ink' : 'text-gray-300 hover:text-white'
                }`}
              >
                {t('aiMedia.modeImage')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setKind('video')
                  setGeneration(null)
                  setError(null)
                  if (preset === 'beat' || preset === 'texture') setPreset('screen')
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  kind === 'video' ? 'bg-accent text-accent-ink' : 'text-gray-300 hover:text-white'
                }`}
              >
                {t('aiMedia.modeVideo')}
              </button>
            </div>
          )}

          {/* Provider availability notice */}
          {!loadingCfg && !providerReady && (
            <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-3.5 text-xs text-amber-200">
              {kind === 'video' ? t('aiMedia.providerUnavailableVideo') : t('aiMedia.providerUnavailableImage')}
            </div>
          )}

          {/* Prompt + options form */}
          <form onSubmit={handleGenerate} className="space-y-4">
            <div>
              <label className="block text-xs font-medium text-gray-300">
                {t('aiMedia.promptLabel')}
                <textarea
                  rows={3}
                  maxLength={1000}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder={t('aiMedia.promptPlaceholder')}
                  className="mt-1.5 w-full rounded-lg border border-gray-800 bg-gray-900 px-3 py-2 text-sm text-white outline-none focus:border-accent"
                />
              </label>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-gray-500">{t('aiMedia.starterLabel')}</span>
                {STARTERS.map((s) => (
                  <button
                    key={s.labelKey}
                    type="button"
                    onClick={() => {
                      setPrompt(s.prompt)
                      if (kind === 'image' || s.preset === 'screen' || s.preset === 'billboard') {
                        setPreset(s.preset)
                      }
                    }}
                    className="rounded-full border border-gray-800 bg-gray-900 px-2.5 py-0.5 text-[11px] text-gray-300 hover:border-gray-600 hover:text-white"
                  >
                    {t(s.labelKey)}
                  </button>
                ))}
              </div>
            </div>

            {/* Aspect ratio & size presets */}
            <div>
              <p className="mb-1.5 text-xs font-medium text-gray-300">{t('aiMedia.presetLabel')}</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {(cfg?.presets ?? [
                  { id: 'screen', aspectRatio: '16:9', width: 1536, height: 1024, supportsVideo: true },
                  { id: 'billboard', aspectRatio: '16:9', width: 1536, height: 1024, supportsVideo: true },
                  { id: 'beat', aspectRatio: '1:1', width: 1024, height: 1024, supportsVideo: false },
                  { id: 'vertical', aspectRatio: '9:16', width: 1024, height: 1536, supportsVideo: true },
                  { id: 'texture', aspectRatio: '1:1', width: 1024, height: 1024, supportsVideo: false },
                ]).map((p) => {
                  const disabled = kind === 'video' && !p.supportsVideo
                  const active = preset === p.id
                  return (
                    <button
                      key={p.id}
                      type="button"
                      disabled={disabled}
                      onClick={() => setPreset(p.id)}
                      className={`rounded-lg border px-2.5 py-2 text-left text-xs transition-colors disabled:opacity-40 ${
                        active
                          ? 'border-accent bg-accent/15 text-white'
                          : 'border-gray-800 bg-gray-900 text-gray-300 hover:border-gray-700'
                      }`}
                    >
                      <span className="block font-medium">{t(`aiMedia.preset.${p.id}` as MessageKey)}</span>
                      <span className="mt-0.5 block font-mono text-[10px] text-gray-400">
                        {p.width}×{p.height}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>

            {/* Style, Reference image, Variant count & Provider selector */}
            <div className={`grid grid-cols-1 gap-3 ${availableProviders.length > 1 ? 'sm:grid-cols-2 lg:grid-cols-4' : 'sm:grid-cols-3'}`}>
              {availableProviders.length > 1 && (
                <label className="block text-xs text-gray-300">
                  {t('aiMedia.providerLabel')}
                  <select
                    value={selectedProviderId}
                    onChange={(e) => setProviderByKind((prev) => ({ ...prev, [kind]: e.target.value }))}
                    className="mt-1 w-full rounded-md border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-xs text-white"
                  >
                    {availableProviders.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.label} ({p.model})
                      </option>
                    ))}
                  </select>
                </label>
              )}

              <label className="block text-xs text-gray-300">
                {t('aiMedia.styleLabel')}
                <select
                  value={style}
                  onChange={(e) => setStyle(e.target.value)}
                  className="mt-1 w-full rounded-md border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="">{t('aiMedia.styleNone')}</option>
                  {STYLES.map((st) => (
                    <option key={st} value={st}>{t(`aiMedia.style.${st}` as MessageKey)}</option>
                  ))}
                </select>
              </label>

              <label className="block text-xs text-gray-300">
                {t('aiMedia.refLabel')}
                <select
                  value={referenceAssetId}
                  onChange={(e) => setReferenceAssetId(e.target.value)}
                  className="mt-1 w-full rounded-md border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="">{t('aiMedia.refNone')}</option>
                  {referenceImages.map((img) => (
                    <option key={img.id} value={img.id}>{img.filename}</option>
                  ))}
                </select>
              </label>

              {kind === 'image' && (
                <label className="block text-xs text-gray-300">
                  {t('aiMedia.variantsLabel')}
                  <select
                    value={effectiveCount}
                    onChange={(e) => setCount(Number(e.target.value))}
                    disabled={(cfg?.pricing.maxVariants ?? 4) <= 1}
                    className="mt-1 w-full rounded-md border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-xs text-white disabled:opacity-50"
                  >
                    {[1, 2, 3, 4]
                      .filter((n) => n <= (cfg?.pricing.maxVariants ?? 4))
                      .map((n) => (
                        <option key={n} value={n}>
                          {n === 1 ? t('aiMedia.variantsOne') : t('aiMedia.variantsMany', { count: n })}
                        </option>
                      ))}
                  </select>
                </label>
              )}
            </div>

            {/* Price preview & quota bar (always visible before generating) */}
            {cfg && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gray-800 bg-gray-900/80 px-3.5 py-2.5 text-xs">
                <div className="space-y-0.5">
                  <p className="font-medium text-white">
                    {t('aiMedia.priceLine', { price: priceLabel })}
                    {!cfg.account.trial && (
                      <span className="ml-2 font-normal text-gray-400">
                        · {t('aiMedia.creditBalance', { balance: formatCents(cfg.account.creditCents, '$0.00') })}
                      </span>
                    )}
                  </p>
                  <p className="text-[11px] text-gray-400">
                    {cfg.account.trial
                      ? t('aiMedia.trialRemaining', { remaining: cfg.account.remaining, limit: cfg.account.limit })
                      : t('aiMedia.dailyRemaining', { remaining: cfg.account.remaining, limit: cfg.account.limit })}
                  </p>
                  {activeModel && (
                    <p className="text-[11px] text-gray-500">{t('aiMedia.modelCaption', { model: activeModel })}</p>
                  )}
                </div>
                <PrimaryButton type="submit" disabled={!canGenerate}>
                  <SparkleIcon size={15} /> {generating ? t('aiMedia.generating') : t('aiMedia.generateBtn', { price: priceLabel })}
                </PrimaryButton>
              </div>
            )}

            {insufficientCredits && (
              <p role="alert" className="text-xs text-amber-300">{t('aiMedia.lowCredits')}</p>
            )}
            {error && <p role="alert" className="text-xs text-red-400">{error}</p>}
          </form>

          {/* Generated preview candidates */}
          {generation && generation.candidates.length > 0 && (
            <div className="space-y-3 border-t border-gray-800 pt-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-300">
                  {t('aiMedia.resultsHeading', { count: generation.candidates.length })}
                </h3>
                <Badge tone="violet">{t('aiMedia.provenanceLine', { model: generation.model })}</Badge>
              </div>

              <div className={`grid gap-3 ${generation.candidates.length > 1 ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'}`}>
                {generation.candidates.map((c, idx) => {
                  const chosen = selectedIds.includes(c.id)
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => toggleSelect(c.id)}
                      className={`group relative overflow-hidden rounded-lg border text-left transition-colors ${
                        chosen ? 'border-accent ring-2 ring-accent/40' : 'border-gray-800 hover:border-gray-600'
                      }`}
                    >
                      {c.contentType.startsWith('video/') ? (
                        <video src={c.dataUrl} controls loop muted playsInline className="max-h-72 w-full bg-black object-contain" />
                      ) : (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={c.dataUrl} alt={generation.prompt} className="max-h-72 w-full bg-gray-900 object-contain" />
                      )}
                      <div className="flex items-center justify-between bg-gray-900 px-3 py-2 text-xs">
                        <span className="font-medium text-gray-200">{t('aiMedia.optionLabel', { num: idx + 1 })}</span>
                        <span className={`inline-flex h-5 w-5 items-center justify-center rounded-full border ${
                          chosen ? 'border-accent bg-accent text-accent-ink' : 'border-gray-600 text-transparent'
                        }`}>
                          <CheckIcon size={12} />
                        </span>
                      </div>
                    </button>
                  )
                })}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <PrimaryButton onClick={handleSave} disabled={selectedIds.length === 0 || saving}>
                  {saving
                    ? t('aiMedia.saving')
                    : saveLabelMode === 'use'
                      ? t('aiMedia.saveAndUse', { count: selectedIds.length })
                      : t('aiMedia.saveSelected', { count: selectedIds.length })}
                </PrimaryButton>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
