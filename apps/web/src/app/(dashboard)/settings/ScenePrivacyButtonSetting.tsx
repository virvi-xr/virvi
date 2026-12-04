'use client'

import { useEffect, useState } from 'react'
import { DEFAULT_PRIVACY_BUTTON, formatPrivacyButtonSummary, type PrivacyButtonConfig } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { PrivacyButtonConfigurator } from '@/components/PrivacyButtonConfigurator'

/**
 * Account-wide default for the in-scene "Privacy" button (Settings → Account & Security).
 * Individual scenes inherit this unless overridden in Scene → Access & Settings → Settings.
 */
export function ScenePrivacyButtonSetting() {
  const api = useApi()
  const { user, scenePass } = useAuth()
  const allowed = Boolean(user?.id && !user.trial && !scenePass)
  const [loaded, setLoaded] = useState(false)
  const [saved, setSaved] = useState<PrivacyButtonConfig>({ ...DEFAULT_PRIVACY_BUTTON })
  const [draft, setDraft] = useState<PrivacyButtonConfig>({ ...DEFAULT_PRIVACY_BUTTON })
  const [customized, setCustomized] = useState(false)
  const [saving, setSaving] = useState(false)
  const [statusMsg, setStatusMsg] = useState<string | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  useEffect(() => {
    if (!allowed) return
    let cancelled = false
    api.getPrivacyButtonDefault()
      .then((res) => {
        if (cancelled) return
        setSaved(res.privacyButton)
        setDraft(res.privacyButton)
        setCustomized(res.customized)
        setLoaded(true)
      })
      .catch(() => {
        if (!cancelled) setLoaded(true)
      })
    return () => { cancelled = true }
  }, [allowed, api])

  if (!allowed) return null

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)

  const handleSave = async () => {
    setSaving(true)
    setErrorMsg(null)
    setStatusMsg(null)
    try {
      const res = await api.updatePrivacyButtonDefault(draft)
      setSaved(res.privacyButton)
      setDraft(res.privacyButton)
      setCustomized(res.customized)
      setStatusMsg('Account-wide Privacy button default saved.')
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save Privacy button settings.')
    } finally {
      setSaving(false)
    }
  }

  const handleReset = async () => {
    setSaving(true)
    setErrorMsg(null)
    setStatusMsg(null)
    try {
      const res = await api.updatePrivacyButtonDefault(null)
      setSaved(res.privacyButton)
      setDraft(res.privacyButton)
      setCustomized(res.customized)
      setStatusMsg('Reset to Virvi default (Virvi Card Column).')
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not reset Privacy button settings.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-medium text-gray-200">In-Scene Privacy Button (Account Default)</h3>
          <p className="mt-1 text-sm text-gray-400">
            Choose whether the small &ldquo;Privacy&rdquo; button appears in your scenes after a visitor has answered
            the analytics notice, and where it sits on screen. Each scene can override this in its own Settings tab.
          </p>
        </div>
        <span className="rounded-full border border-gray-700 bg-gray-950 px-2.5 py-0.5 text-xs text-gray-300">
          {formatPrivacyButtonSummary(saved)}
        </span>
      </div>

      {loaded && (
        <div className="mt-4">
          <PrivacyButtonConfigurator
            idPrefix="account-privacy-btn"
            value={draft}
            onChange={(next) => {
              setDraft(next)
              setStatusMsg(null)
            }}
            disabled={saving}
          />

          {errorMsg && <p role="alert" className="mt-3 text-xs text-red-400">{errorMsg}</p>}
          {statusMsg && <p className="mt-3 text-xs text-emerald-400">{statusMsg}</p>}

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={saving || !dirty}
              onClick={handleSave}
              className="rounded-md bg-accent px-3.5 py-1.5 text-xs font-semibold text-accent-ink hover:bg-accent-hover disabled:opacity-40"
            >
              {saving ? 'Saving…' : 'Save account default'}
            </button>
            {customized && (
              <button
                type="button"
                disabled={saving}
                onClick={handleReset}
                className="rounded-md border border-gray-700 px-3 py-1.5 text-xs text-gray-300 hover:border-gray-500 hover:text-white disabled:opacity-40"
              >
                Reset to built-in default
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
