'use client'

import { useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { useDialog } from '@/lib/use-dialog'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { PrimaryButton } from '@/components/ui'
import { PencilIcon, SparkleIcon, XSmallIcon } from '@/components/icons'

type EditOp = 'crop' | 'upscale' | 'remove_background' | 'variations' | 'ai_extend'
type CropPreset = 'screen' | 'billboard' | 'beat' | 'vertical' | 'og'

const OPS: EditOp[] = ['crop', 'upscale', 'remove_background', 'variations', 'ai_extend']
const CROP_PRESET_LIST: Array<{ id: CropPreset; labelKey: MessageKey; dims: string }> = [
  { id: 'screen', labelKey: 'aiMedia.preset.screen', dims: '1920×1080' },
  { id: 'billboard', labelKey: 'aiMedia.preset.billboard', dims: '1920×960' },
  { id: 'beat', labelKey: 'aiMedia.preset.beat', dims: '1024×1024' },
  { id: 'vertical', labelKey: 'aiMedia.preset.vertical', dims: '1080×1920' },
  { id: 'og', labelKey: 'aiMedia.editPreset.og', dims: '1200×630' },
]

function formatCents(cents: number, freeLabel: string): string {
  if (cents <= 0) return freeLabel
  return `$${(cents / 100).toFixed(2)}`
}

/**
 * Non-destructive Media Library Image Editor modal (LIV-187 Phase 2):
 * - Instant local edits (free): Resize / Aspect Ratio (smart crop or padded fit), 2x Upscale, Remove Background (PNG cutout)
 * - AI-powered edits (Studio credit): AI Variations & AI Extend / Outpaint
 */
export function MediaImageEditDialog({
  asset,
  onClose,
  onEdited,
}: {
  asset: { id: string; filename: string; publicUrl?: string | null }
  onClose: () => void
  onEdited: (newAsset: any) => void
}) {
  const { t } = useI18n()
  const api = useApi()

  const [op, setOp] = useState<EditOp>('crop')
  const [preset, setPreset] = useState<CropPreset>('screen')
  const [fit, setFit] = useState<'cover' | 'contain'>('cover')
  const [tolerance, setTolerance] = useState(32)
  const [prompt, setPrompt] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [aiCfg, setAiCfg] = useState<{ imageEnabled: boolean; imageCents: number; creditCents: number } | null>(null)

  const dialog = useDialog(true, onClose, !busy)

  useEffect(() => {
    let alive = true
    api.getAiMediaConfig()
      .then((d) => {
        if (!alive) return
        setAiCfg({
          imageEnabled: d.imageEnabled,
          imageCents: d.pricing.imageCents,
          creditCents: d.account.creditCents,
        })
      })
      .catch(() => {})
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const isAiOp = op === 'variations' || op === 'ai_extend'
  const costCents = isAiOp ? (aiCfg?.imageCents ?? 8) : 0
  const priceLabel = formatCents(costCents, t('aiMedia.priceFree'))
  const aiUnavailable = isAiOp && aiCfg !== null && !aiCfg.imageEnabled
  const lowCredits = isAiOp && aiCfg !== null && costCents > 0 && aiCfg.creditCents < costCents
  const canApply = !busy && !aiUnavailable && !lowCredits

  const handleApply = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!canApply) return
    setError(null)
    setBusy(true)
    try {
      const res = await api.editMediaImage(asset.id, {
        operation: op,
        preset: op === 'crop' || isAiOp ? preset : undefined,
        fit: op === 'crop' ? fit : undefined,
        tolerance: op === 'remove_background' ? tolerance : undefined,
        prompt: isAiOp && prompt.trim() ? prompt.trim() : undefined,
      })
      onEdited(res.asset)
      onClose()
    } catch (err: any) {
      setError(err?.body?.message || err?.message || t('aiMedia.editErr'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}
    >
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="media-image-edit-title"
        className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-gray-800 bg-gray-950 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4 border-b border-gray-800 px-5 py-4">
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-gray-800 text-accent">
              <PencilIcon size={16} />
            </span>
            <div className="min-w-0">
              <h2 id="media-image-edit-title" className="truncate text-base font-semibold text-white">
                {t('aiMedia.editTitle', { name: asset.filename })}
              </h2>
              <p className="mt-0.5 text-xs text-gray-400">{t('aiMedia.editSubtitle')}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label={t('aiMedia.editCloseAria')}
            className="rounded-md p-1.5 text-gray-400 hover:bg-white/[0.06] hover:text-white disabled:opacity-40"
          >
            <XSmallIcon size={16} />
          </button>
        </div>

        <form onSubmit={handleApply} className="space-y-4 p-5">
          {asset.publicUrl && (
            <div className="flex max-h-52 items-center justify-center overflow-hidden rounded-lg border border-gray-800 bg-gray-900 p-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={asset.publicUrl} alt={asset.filename} className="max-h-48 w-auto rounded object-contain" />
            </div>
          )}

          {/* Operation selector */}
          <div className="flex flex-wrap gap-1.5">
            {OPS.map((item) => {
              const active = op === item
              const ai = item === 'variations' || item === 'ai_extend'
              return (
                <button
                  key={item}
                  type="button"
                  onClick={() => { setOp(item); setError(null) }}
                  className={`inline-flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
                    active
                      ? 'border-accent bg-accent/15 text-white'
                      : 'border-gray-800 bg-gray-900 text-gray-300 hover:border-gray-700'
                  }`}
                >
                  {ai && <SparkleIcon size={12} />}
                  {t(`aiMedia.editOp.${item}` as MessageKey)}
                </button>
              )
            })}
          </div>

          {/* Operation-specific controls */}
          {(op === 'crop' || isAiOp) && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {CROP_PRESET_LIST.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setPreset(p.id)}
                    className={`rounded-lg border px-2.5 py-2 text-left text-xs ${
                      preset === p.id
                        ? 'border-accent bg-accent/15 text-white'
                        : 'border-gray-800 bg-gray-900 text-gray-300 hover:border-gray-700'
                    }`}
                  >
                    <span className="block font-medium">{t(p.labelKey)}</span>
                    <span className="mt-0.5 block font-mono text-[10px] text-gray-400">{p.dims}</span>
                  </button>
                ))}
              </div>

              {op === 'crop' && (
                <label className="block text-xs text-gray-300">
                  {t('aiMedia.editFitLabel')}
                  <select
                    value={fit}
                    onChange={(e) => setFit(e.target.value as 'cover' | 'contain')}
                    className="mt-1 w-full rounded-md border border-gray-800 bg-gray-900 px-2.5 py-1.5 text-xs text-white"
                  >
                    <option value="cover">{t('aiMedia.editFitCover')}</option>
                    <option value="contain">{t('aiMedia.editFitContain')}</option>
                  </select>
                </label>
              )}

              {isAiOp && (
                <label className="block text-xs text-gray-300">
                  {t('aiMedia.editAiPromptLabel')}
                  <input
                    type="text"
                    maxLength={500}
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder={t('aiMedia.editAiPromptPlaceholder')}
                    className="mt-1 w-full rounded-md border border-gray-800 bg-gray-900 px-3 py-1.5 text-sm text-white outline-none focus:border-accent"
                  />
                </label>
              )}
            </div>
          )}

          {op === 'upscale' && (
            <p className="rounded-lg border border-gray-800 bg-gray-900/70 p-3 text-xs text-gray-300">
              {t('aiMedia.editUpscaleHint')}
            </p>
          )}

          {op === 'remove_background' && (
            <div className="space-y-2 rounded-lg border border-gray-800 bg-gray-900/70 p-3">
              <p className="text-xs text-gray-300">{t('aiMedia.editBgHint')}</p>
              <label className="block text-xs text-gray-400">
                {t('aiMedia.editToleranceLabel', { value: tolerance })}
                <input
                  type="range"
                  min={10}
                  max={80}
                  value={tolerance}
                  onChange={(e) => setTolerance(Number(e.target.value))}
                  className="mt-1.5 w-full accent-accent"
                />
              </label>
            </div>
          )}

          {aiUnavailable && (
            <p role="alert" className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-3 text-xs text-amber-200">
              {t('aiMedia.providerUnavailableImage')}
            </p>
          )}
          {lowCredits && <p role="alert" className="text-xs text-amber-300">{t('aiMedia.lowCredits')}</p>}
          {error && <p role="alert" className="text-xs text-red-400">{error}</p>}

          <div className="flex items-center justify-between gap-3 border-t border-gray-800 pt-3">
            <span className="text-xs text-gray-400">{t('aiMedia.priceLine', { price: priceLabel })}</span>
            <PrimaryButton type="submit" disabled={!canApply}>
              {busy ? t('aiMedia.editApplying') : t('aiMedia.editApplyBtn', { price: priceLabel })}
            </PrimaryButton>
          </div>
        </form>
      </div>
    </div>
  )
}
