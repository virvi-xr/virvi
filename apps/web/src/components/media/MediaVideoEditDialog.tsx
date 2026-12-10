'use client'

import { useState } from 'react'
import { useApi, type VideoEditOperation } from '@/lib/api'
import { useDialog } from '@/lib/use-dialog'
import { useI18n } from '@/lib/i18n/context'
import { PrimaryButton } from '@/components/ui'
import { SparkleIcon, XSmallIcon } from '@/components/icons'

const INPUT =
  'w-full rounded-md border border-gray-800 bg-gray-950 px-3 py-1.5 text-sm text-white outline-none focus:border-blue-400'

function uid(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `op-${Math.random().toString(36).slice(2, 10)}`
}

export function MediaVideoEditDialog({
  asset,
  logoImages,
  onClose,
  onCompleted,
}: {
  asset: { id: string; filename: string; publicUrl?: string | null; metadata?: { duration?: number } | null }
  logoImages: Array<{ id: string; filename: string }>
  onClose: () => void
  onCompleted: (result: { asset: any; mode: 'new' | 'replace'; syncedScenes: number }) => void
}) {
  const { t } = useI18n()
  const api = useApi()

  const defaultDur = typeof asset.metadata?.duration === 'number' && asset.metadata.duration > 0 ? Math.round(asset.metadata.duration * 10) / 10 : 15
  const [prompt, setPrompt] = useState('')
  const [planning, setPlanning] = useState(false)
  const [rendering, setRendering] = useState(false)
  const [operations, setOperations] = useState<VideoEditOperation[]>([])
  const [planSummary, setPlanSummary] = useState<string | null>(null)
  const [sourceDur, setSourceDur] = useState<number>(defaultDur)
  const [saveMode, setSaveMode] = useState<'new' | 'replace'>('new')
  const [addKind, setAddKind] = useState<VideoEditOperation['kind']>('trim')
  const [error, setError] = useState<string | null>(null)

  const dialog = useDialog(true, onClose, !rendering)

  const runPlan = async (text: string) => {
    const clean = text.trim()
    if (!clean || planning) return
    setError(null)
    setPlanning(true)
    try {
      const res = await api.planVideoEdit(asset.id, {
        prompt: clean,
        defaultLogoAssetId: logoImages[0]?.id ?? null,
      })
      setOperations(res.plan.operations)
      setPlanSummary(res.plan.summary)
      setSourceDur(res.plan.sourceMeta.durationSec)
    } catch (err: any) {
      setError(err?.message || t('videoEdit.err'))
    } finally {
      setPlanning(false)
    }
  }

  const handleQuickChip = (text: string) => {
    setPrompt(text)
    void runPlan(text)
  }

  const updateOp = (id: string, next: VideoEditOperation) => {
    setOperations((prev) => prev.map((o) => (o.id === id ? next : o)))
  }

  const removeOp = (id: string) => {
    setOperations((prev) => prev.filter((o) => o.id !== id))
  }

  const addManualStep = () => {
    const id = uid()
    switch (addKind) {
      case 'trim':
        setOperations((prev) => [...prev, { id, kind: 'trim', startSec: 0, endSec: Math.min(sourceDur, 15) }])
        break
      case 'aspect':
        setOperations((prev) => [...prev, { id, kind: 'aspect', preset: '9:16', fit: 'crop' }])
        break
      case 'caption':
        setOperations((prev) => [...prev, { id, kind: 'caption', text: 'Live Tonight', position: 'bottom' }])
        break
      case 'logo':
        if (logoImages[0]) {
          setOperations((prev) => [...prev, { id, kind: 'logo', logoAssetId: logoImages[0].id, corner: 'top_right', scalePct: 16 }])
        }
        break
      case 'mute':
        setOperations((prev) => [...prev, { id, kind: 'mute', enabled: true }])
        break
      case 'speed':
        setOperations((prev) => [...prev, { id, kind: 'speed', factor: 1.25 }])
        break
      case 'fade':
        setOperations((prev) => [...prev, { id, kind: 'fade', inSec: 0.5, outSec: 0.5 }])
        break
    }
  }

  const handleRender = async (e: React.FormEvent) => {
    e.preventDefault()
    if (operations.length === 0 || rendering) return
    setError(null)
    setRendering(true)
    try {
      const res = await api.renderVideoEdit(asset.id, {
        operations,
        mode: saveMode,
        prompt: prompt.trim() || undefined,
      })
      onCompleted({ asset: res.asset, mode: res.mode, syncedScenes: res.syncedScenes })
      onClose()
    } catch (err: any) {
      setError(err?.message || t('videoEdit.err'))
    } finally {
      setRendering(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4" onClick={rendering ? undefined : onClose}>
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="video-edit-title"
        onClick={(e) => e.stopPropagation()}
        className="relative max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-gray-800 bg-gray-900 p-6 space-y-5"
      >
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="video-edit-title" className="flex items-center gap-2 text-lg font-bold text-white">
              <SparkleIcon size={18} className="text-accent" /> {t('videoEdit.title')}
            </h2>
            <p className="mt-0.5 text-xs text-gray-400">
              {asset.filename} · {t('videoEdit.subtitle')}
            </p>
          </div>
          <button
            type="button"
            disabled={rendering}
            onClick={onClose}
            aria-label={t('common.close')}
            className="rounded-md p-1 text-gray-400 hover:bg-gray-800 hover:text-white disabled:opacity-40"
          >
            <XSmallIcon size={18} />
          </button>
        </div>

        {/* Source Preview */}
        {asset.publicUrl && (
          <div className="overflow-hidden rounded-lg border border-gray-800 bg-black">
            <video src={asset.publicUrl} controls preload="metadata" className="max-h-52 w-full object-contain" />
          </div>
        )}

        {/* Natural-language prompt planner */}
        <div className="space-y-2.5">
          <label htmlFor="ve-prompt" className="block text-xs font-medium text-gray-300">
            {t('videoEdit.promptLabel')}
          </label>
          <div className="flex gap-2">
            <input
              id="ve-prompt"
              type="text"
              maxLength={1000}
              placeholder={t('videoEdit.promptPlaceholder')}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  void runPlan(prompt)
                }
              }}
              className={INPUT}
            />
            <button
              type="button"
              disabled={planning || !prompt.trim()}
              onClick={() => void runPlan(prompt)}
              className="shrink-0 rounded-md bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-500 disabled:opacity-50"
            >
              {planning ? t('videoEdit.planning') : t('videoEdit.planBtn')}
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {[
              [t('videoEdit.quickTeaser'), 'Cut to the first 15 seconds, make a 9:16 vertical teaser, and add fade'],
              [t('videoEdit.quickLobby'), 'Crop to 16:9, mute audio, and add fade for lobby loop'],
              [t('videoEdit.quickCaption'), 'Add caption "Live Tonight" at the bottom'],
              [t('videoEdit.quickSpeed'), 'Speed up 1.5x and add fade'],
            ].map(([label, text]) => (
              <button
                key={label}
                type="button"
                onClick={() => handleQuickChip(text)}
                className="rounded-full border border-gray-800 bg-gray-950 px-2.5 py-1 text-[11px] text-gray-300 hover:border-gray-600 hover:text-white"
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Editable Operations List */}
        <form onSubmit={handleRender} className="space-y-4">
          <div className="space-y-2.5 rounded-lg border border-gray-800 bg-gray-950/60 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-white">{t('videoEdit.stepsHeading')}</h3>
                {planSummary && <p className="text-[11px] text-blue-300">{planSummary}</p>}
              </div>
              <div className="flex items-center gap-1.5">
                <select
                  aria-label={t('videoEdit.addStep')}
                  value={addKind}
                  onChange={(e) => setAddKind(e.target.value as VideoEditOperation['kind'])}
                  className="rounded-md border border-gray-800 bg-gray-900 px-2 py-1 text-xs text-gray-200"
                >
                  <option value="trim">{t('videoEdit.step.trim')}</option>
                  <option value="aspect">{t('videoEdit.step.aspect')}</option>
                  <option value="caption">{t('videoEdit.step.caption')}</option>
                  {logoImages.length > 0 && <option value="logo">{t('videoEdit.step.logo')}</option>}
                  <option value="mute">{t('videoEdit.step.mute')}</option>
                  <option value="speed">{t('videoEdit.step.speed')}</option>
                  <option value="fade">{t('videoEdit.step.fade')}</option>
                </select>
                <button
                  type="button"
                  onClick={addManualStep}
                  className="rounded-md border border-gray-700 px-2.5 py-1 text-xs text-gray-200 hover:bg-gray-800"
                >
                  {t('videoEdit.addStep')}
                </button>
              </div>
            </div>

            {operations.length === 0 ? (
              <p className="text-xs text-gray-400">{t('videoEdit.stepsEmpty')}</p>
            ) : (
              <ul className="space-y-2.5">
                {operations.map((op) => (
                  <li key={op.id} className="rounded-md border border-gray-800 bg-gray-900 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-white">{t(`videoEdit.step.${op.kind}` as any)}</span>
                      <button
                        type="button"
                        onClick={() => removeOp(op.id)}
                        className="text-xs text-red-400 hover:text-red-300"
                      >
                        {t('common.remove')}
                      </button>
                    </div>

                    {op.kind === 'trim' && (
                      <div className="grid grid-cols-2 gap-2">
                        <label className="text-[11px] text-gray-400">
                          {t('videoEdit.startSec')}
                          <input
                            type="number"
                            min={0}
                            step="0.5"
                            value={op.startSec}
                            onChange={(e) => updateOp(op.id, { ...op, startSec: Math.max(0, Number(e.target.value)) })}
                            className={`mt-1 ${INPUT}`}
                          />
                        </label>
                        <label className="text-[11px] text-gray-400">
                          {t('videoEdit.endSec')}
                          <input
                            type="number"
                            min={0.5}
                            step="0.5"
                            value={op.endSec}
                            onChange={(e) => updateOp(op.id, { ...op, endSec: Math.max(0.5, Number(e.target.value)) })}
                            className={`mt-1 ${INPUT}`}
                          />
                        </label>
                      </div>
                    )}

                    {op.kind === 'aspect' && (
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          aria-label={t('videoEdit.aspectLabel')}
                          value={op.preset}
                          onChange={(e) => updateOp(op.id, { ...op, preset: e.target.value as any })}
                          className={INPUT}
                        >
                          <option value="16:9">16:9 (1280×720)</option>
                          <option value="9:16">9:16 (720×1280)</option>
                          <option value="1:1">1:1 (720×720)</option>
                          <option value="2:1">2:1 (1280×640)</option>
                        </select>
                        <select
                          aria-label={t('videoEdit.fitCrop')}
                          value={op.fit}
                          onChange={(e) => updateOp(op.id, { ...op, fit: e.target.value as 'crop' | 'pad' })}
                          className={INPUT}
                        >
                          <option value="crop">{t('videoEdit.fitCrop')}</option>
                          <option value="pad">{t('videoEdit.fitPad')}</option>
                        </select>
                      </div>
                    )}

                    {op.kind === 'caption' && (
                      <div className="grid gap-2 sm:grid-cols-[1fr_130px]">
                        <input
                          type="text"
                          maxLength={140}
                          aria-label={t('videoEdit.captionText')}
                          value={op.text}
                          onChange={(e) => updateOp(op.id, { ...op, text: e.target.value })}
                          className={INPUT}
                        />
                        <select
                          aria-label={t('videoEdit.captionPos')}
                          value={op.position}
                          onChange={(e) => updateOp(op.id, { ...op, position: e.target.value as any })}
                          className={INPUT}
                        >
                          <option value="bottom">{t('videoEdit.posBottom')}</option>
                          <option value="top">{t('videoEdit.posTop')}</option>
                          <option value="center">{t('videoEdit.posCenter')}</option>
                        </select>
                      </div>
                    )}

                    {op.kind === 'logo' && (
                      <div className="grid gap-2 sm:grid-cols-2">
                        <select
                          aria-label={t('videoEdit.logoAsset')}
                          value={op.logoAssetId}
                          onChange={(e) => updateOp(op.id, { ...op, logoAssetId: e.target.value })}
                          className={INPUT}
                        >
                          {logoImages.map((img) => (
                            <option key={img.id} value={img.id}>
                              {img.filename}
                            </option>
                          ))}
                        </select>
                        <select
                          aria-label={t('videoEdit.logoCorner')}
                          value={op.corner}
                          onChange={(e) => updateOp(op.id, { ...op, corner: e.target.value as any })}
                          className={INPUT}
                        >
                          <option value="top_right">Top right</option>
                          <option value="top_left">Top left</option>
                          <option value="bottom_right">Bottom right</option>
                          <option value="bottom_left">Bottom left</option>
                        </select>
                      </div>
                    )}

                    {op.kind === 'speed' && (
                      <label className="block text-[11px] text-gray-400">
                        {t('videoEdit.speedFactor')}
                        <input
                          type="number"
                          min={0.5}
                          max={2.0}
                          step="0.1"
                          value={op.factor}
                          onChange={(e) => updateOp(op.id, { ...op, factor: Number(e.target.value) })}
                          className={`mt-1 ${INPUT}`}
                        />
                      </label>
                    )}

                    {op.kind === 'fade' && (
                      <div className="grid grid-cols-2 gap-2">
                        <label className="text-[11px] text-gray-400">
                          {t('videoEdit.fadeIn')}
                          <input
                            type="number"
                            min={0}
                            max={5}
                            step="0.2"
                            value={op.inSec}
                            onChange={(e) => updateOp(op.id, { ...op, inSec: Number(e.target.value) })}
                            className={`mt-1 ${INPUT}`}
                          />
                        </label>
                        <label className="text-[11px] text-gray-400">
                          {t('videoEdit.fadeOut')}
                          <input
                            type="number"
                            min={0}
                            max={5}
                            step="0.2"
                            value={op.outSec}
                            onChange={(e) => updateOp(op.id, { ...op, outSec: Number(e.target.value) })}
                            className={`mt-1 ${INPUT}`}
                          />
                        </label>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Save Destination */}
          <div>
            <label htmlFor="ve-mode" className="mb-1 block text-xs font-medium text-gray-300">
              {t('videoEdit.saveModeLabel')}
            </label>
            <select
              id="ve-mode"
              value={saveMode}
              onChange={(e) => setSaveMode(e.target.value as 'new' | 'replace')}
              className={INPUT}
            >
              <option value="new">{t('videoEdit.modeNew')}</option>
              <option value="replace">{t('videoEdit.modeReplace')}</option>
            </select>
          </div>

          {error && (
            <p role="alert" className="text-xs text-red-400">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={rendering}
              onClick={onClose}
              className="rounded-md border border-gray-700 px-3.5 py-2 text-sm text-gray-200 hover:bg-gray-800 disabled:opacity-40"
            >
              {t('common.cancel')}
            </button>
            <PrimaryButton type="submit" disabled={rendering || operations.length === 0}>
              {rendering ? t('videoEdit.rendering') : t('videoEdit.renderBtn')}
            </PrimaryButton>
          </div>
        </form>
      </div>
    </div>
  )
}
