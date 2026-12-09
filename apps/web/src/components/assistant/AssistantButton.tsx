'use client'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { AssistantAccess } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { SparkleIcon } from '@/components/icons'
import { useI18n } from '@/lib/i18n/context'

/** The assistant's status for the signed-in account (`hidden` until it loads, and when it is off for them). */
export function useAssistantAccess(enabled: boolean): { access: AssistantAccess; refresh: () => void } {
  const api = useApi()
  const [access, setAccess] = useState<AssistantAccess>({ state: 'hidden' })
  const live = useRef(true)
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])
  const refresh = useCallback(() => {
    if (!enabled) { setAccess({ state: 'hidden' }); return }
    api.getAssistantStatus().then((a) => { if (live.current) setAccess(a) }).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled])
  useEffect(() => {
    if (!enabled) { setAccess({ state: 'hidden' }); return }
    refresh()
  }, [enabled, refresh])
  return { access, refresh }
}

/** Anything on a dashboard page can ask the layout to open the panel; the layout owns the panel's state. */
const OPEN_EVENT = 'virvi:open-assistant'
export const openAssistant = () => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(OPEN_EVENT)) }

/** Opens the panel when a page calls `openAssistant()`. */
export function useAssistantOpenRequest(enabled: boolean, open: () => void) {
  useEffect(() => {
    if (!enabled) return
    window.addEventListener(OPEN_EVENT, open)
    return () => window.removeEventListener(OPEN_EVENT, open)
  }, [enabled, open])
}

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)

/** Cmd/Ctrl-K toggles the panel, unless focus is in a text field outside the panel (the panel's own composer is fine). */
export function useAssistantShortcut(enabled: boolean, toggle: () => void) {
  useEffect(() => {
    if (!enabled) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'k' || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return
      const t = e.target instanceof HTMLElement ? e.target : null
      const typing = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
      if (typing && !t!.closest('[data-assistant-panel]')) return
      e.preventDefault()
      toggle()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [enabled, toggle])
}

/** The "Assistant" button in the header; the layout leaves it out for trials, scene passes and a hidden assistant. */
export function AssistantButton({ access, open, onToggle }: { access: AssistantAccess; open: boolean; onToggle: () => void }) {
  const { t } = useI18n()
  if (access.state === 'hidden') return null
  return (
    <button type="button" onClick={onToggle} aria-haspopup="dialog" aria-expanded={open} title={t('assistant.buttonTitle', { shortcut: isMac() ? '⌘K' : 'Ctrl K' })}
      className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm text-gray-400 transition-colors hover:bg-white/[0.05] hover:text-white">
      <SparkleIcon size={18} />
      <span>{t('assistant.name')}</span>
    </button>
  )
}
