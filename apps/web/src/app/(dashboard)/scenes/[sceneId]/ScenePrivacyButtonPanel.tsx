'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import {
  DEFAULT_PRIVACY_BUTTON,
  type PrivacyButtonAnchor,
  type PrivacyButtonConfig,
} from '@virvixr/shared'
import { PrivacyButtonConfigurator } from '@/components/PrivacyButtonConfigurator'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

const ANCHOR_KEYS: Record<PrivacyButtonAnchor, MessageKey> = {
  column: 'sceneEd.privAnchor.column',
  'top-left': 'sceneEd.privAnchor.top-left',
  'top-center': 'sceneEd.privAnchor.top-center',
  'top-right': 'sceneEd.privAnchor.top-right',
  'bottom-left': 'sceneEd.privAnchor.bottom-left',
  'bottom-center': 'sceneEd.privAnchor.bottom-center',
  'bottom-right': 'sceneEd.privAnchor.bottom-right',
}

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
  const { t } = useI18n()
  const effectiveDefault = accountDefault ?? DEFAULT_PRIVACY_BUTTON
  const hasOverride = sceneOverride !== null && sceneOverride !== undefined
  const [useCustom, setUseCustom] = useState(hasOverride)
  const [draft, setDraft] = useState<PrivacyButtonConfig>(sceneOverride ?? effectiveDefault)
  const [saving, setSaving] = useState(false)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  const formatSummary = (cfg: PrivacyButtonConfig): string => {
    if (!cfg.visible) return t('sceneEd.privHidden')
    const anchor = t(ANCHOR_KEYS[cfg.position])
    if (cfg.offsetX === 0 && cfg.offsetY === 0) return anchor
    const fmt = (n: number) => `${n >= 0 ? '+' : ''}${n}${cfg.unit}`
    return `${anchor} (X ${fmt(cfg.offsetX)}, Y ${fmt(cfg.offsetY)})`
  }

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
      setStatusMsg(nextPayload ? t('sceneEd.privSavedCustom') : t('sceneEd.privSavedDefault'))
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('sceneEd.privErrUpdate'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="mt-6 rounded-lg border border-gray-800 bg-gray-900 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white">{t('sceneEd.privHeading')}</h2>
          <p className="mt-1 text-sm text-gray-400">
            {t('sceneEd.privDesc')}
          </p>
        </div>
        <span className="rounded-full border border-gray-700 bg-gray-950 px-2.5 py-0.5 text-xs text-gray-300">
          {hasOverride ? t('sceneEd.privBadgeOverride') : t('sceneEd.privBadgeDefault')}:{' '}
          {formatSummary(sceneOverride ?? effectiveDefault)}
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
          {t('sceneEd.privUseDefault')}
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
          {t('sceneEd.privCustomize')}
        </button>
      </div>

      {!useCustom ? (
        <p className="mt-3 text-xs text-gray-400">
          {t('sceneEd.privInheriting')} <strong className="text-gray-200">{formatSummary(effectiveDefault)}</strong>.{' '}
          <Link href="/settings/" className="text-blue-300 underline underline-offset-2 hover:text-white">
            {t('sceneEd.privChangeSettings')}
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
          {saving ? t('common.saving') : t('sceneEd.privSaveBtn')}
        </button>
      </div>
    </section>
  )
}
