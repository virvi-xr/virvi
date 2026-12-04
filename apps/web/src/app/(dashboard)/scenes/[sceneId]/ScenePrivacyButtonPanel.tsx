'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import {
  DEFAULT_PRIVACY_BUTTON,
  formatPrivacyButtonSummary,
  type PrivacyButtonConfig,
} from '@virvixr/shared'
import { PrivacyButtonConfigurator } from '@/components/PrivacyButtonConfigurator'

interface Props {
  sceneId: string
  sceneOverride: PrivacyButtonConfig | null | undefined
  accountDefault: PrivacyButtonConfig | null | undefined
  updateScene: (id: string, data: Record<string, unknown>) => Promise<unknown>
  onSaved: (nextOverride: PrivacyButtonConfig | null) => void
}

/**
 * Per-scene override for the in-scene "Privacy" button (Scene → Access & Settings → Settings).
 * Inherits the owner's account-wide default unless customized here.
 */
export function ScenePrivacyButtonPanel({
  sceneId,
  sceneOverride,
  accountDefault,
  updateScene,
  onSaved,
}: Props) {
  const effectiveDefault = accountDefault ?? DEFAULT_PRIVACY_BUTTON
  const hasOverride = sceneOverride !== null && sceneOverride !== undefined
  const [useCustom, setUseCustom] = useState(hasOverride)
  const [draft, setDraft] = useState<PrivacyButtonConfig>(sceneOverride ?? effectiveDefault)
  const [saving, setSaving] = useState(false)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  useEffect(() => {
    const nextHas = sceneOverride !== null && sceneOverride !== undefined
    setUseCustom(nextHas)
    setDraft(sceneOverride ?? (accountDefault ?? DEFAULT_PRIVACY_BUTTON))
  }, [sceneId, sceneOverride, accountDefault])

  const dirty = useCustom
    ? !hasOverride || JSON.stringify(draft) !== JSON.stringify(sceneOverride)
    : hasOverride

  const handleSave = async () => {
    setSaving(true)
    setErrorMsg(null)
    setStatusMsg(null)
    try {
      const nextPayload = useCustom ? draft : null
      await updateScene(sceneId, { privacyButton: nextPayload })
      onSaved(nextPayload)
      setStatusMsg(
        nextPayload
          ? 'Saved custom Privacy button settings for this scene.'
          : 'This scene now inherits your account-wide Privacy button default.',
      )
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update scene Privacy button settings.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="mt-6 rounded-lg border border-gray-800 bg-gray-900 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">In-Scene Privacy Button</h2>
          <p className="mt-1 text-sm text-gray-400">
            Control whether and where the &ldquo;Privacy&rdquo; reopen button appears inside this scene.
          </p>
        </div>
        <span className="rounded-full border border-gray-700 bg-gray-950 px-2.5 py-0.5 text-xs text-gray-300">
          {hasOverride ? 'Scene override' : 'Account default'}:{' '}
          {formatPrivacyButtonSummary(sceneOverride ?? effectiveDefault)}
        </span>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          disabled={saving}
          aria-pressed={!useCustom}
          onClick={() => {
            setUseCustom(false)
            setStatusMsg(null)
          }}
          className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
            !useCustom
              ? 'border-accent bg-accent/15 text-white'
              : 'border-gray-800 bg-gray-950 text-gray-300 hover:border-gray-700 hover:text-white'
          }`}
        >
          Use account default
        </button>
        <button
          type="button"
          disabled={saving}
          aria-pressed={useCustom}
          onClick={() => {
            setUseCustom(true)
            setStatusMsg(null)
          }}
          className={`rounded-md border px-3 py-1.5 text-xs font-medium transition-colors ${
            useCustom
              ? 'border-accent bg-accent/15 text-white'
              : 'border-gray-800 bg-gray-950 text-gray-300 hover:border-gray-700 hover:text-white'
          }`}
        >
          Customize for this scene
        </button>
      </div>

      {!useCustom ? (
        <p className="mt-3 text-xs text-gray-400">
          Inheriting account default: <strong className="text-gray-200">{formatPrivacyButtonSummary(effectiveDefault)}</strong>.{' '}
          <Link href="/settings/" className="text-blue-300 underline underline-offset-2 hover:text-white">
            Change account default in Settings
          </Link>
        </p>
      ) : (
        <div className="mt-4 rounded-lg border border-gray-800 bg-gray-950/50 p-4">
          <PrivacyButtonConfigurator
            idPrefix={`scene-${sceneId}-privacy-btn`}
            value={draft}
            onChange={(next) => {
              setDraft(next)
              setStatusMsg(null)
            }}
            disabled={saving}
          />
        </div>
      )}

      {errorMsg && <p role="alert" className="mt-3 text-xs text-red-400">{errorMsg}</p>}
      {statusMsg && <p className="mt-3 text-xs text-emerald-400">{statusMsg}</p>}

      <div className="mt-4">
        <button
          type="button"
          disabled={saving || !dirty}
          onClick={handleSave}
          className="rounded-md bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-40"
        >
          {saving ? 'Saving…' : 'Save scene Privacy button'}
        </button>
      </div>
    </section>
  )
}
