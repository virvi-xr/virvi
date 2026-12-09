'use client'
import { useEffect, useState } from 'react'
import type { AssistantAccess, ShowItemState, ShowView } from '@virvixr/shared'
import { useApi, useDemoPrefix } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { Badge } from '@/components/ui'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { openAssistant, useAssistantAccess } from './AssistantButton'

const STATE: Record<ShowItemState, { labelKey: MessageKey; tone: 'neutral' | 'success' | 'warning' | 'danger' | 'info' }> = {
  todo: { labelKey: 'assistant.showTodo', tone: 'neutral' },
  waiting: { labelKey: 'assistant.showWaiting', tone: 'warning' },
  done: { labelKey: 'assistant.showDone', tone: 'success' },
  skipped: { labelKey: 'assistant.showSkipped', tone: 'neutral' },
}

/** The checklist of each show attached to an event: item, state badge, note, then the timeline and warning when set. Text only. */
export function ShowChecklist({ shows, onAsk }: { shows: ShowView[]; onAsk: () => void }) {
  const { t } = useI18n()
  if (shows.length === 0) return null
  return (
    <section className="mb-6 rounded-lg border border-gray-800 bg-gray-900/40 p-4">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{t('assistant.showChecklistTitle')}</h2>
        <button type="button" onClick={onAsk}
          className="rounded border border-gray-700 px-2 py-1 text-xs text-gray-300 hover:text-white">{t('assistant.askAssistant')}</button>
      </div>
      {shows.map((show) => (
        <div key={show.id} className="mb-3 last:mb-0">
          {shows.length > 1 && <p className="mb-1 text-xs text-gray-500">{show.title}</p>}
          <ul className="space-y-1.5">
            {show.items.map((item) => {
              const s = STATE[item.state] ?? STATE.todo
              return (
                <li key={item.id} className="flex items-start gap-2 rounded-md border border-gray-800 bg-gray-900/60 px-3 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm text-gray-100">{item.label}</p>
                    {item.note && <p className="mt-0.5 break-words text-xs text-gray-400">{item.note}</p>}
                  </div>
                  <Badge tone={s.tone}>{t(s.labelKey)}</Badge>
                </li>
              )
            })}
          </ul>
          {show.timeline && <p className="mt-2 text-xs text-gray-400">{show.timeline}</p>}
          {show.warning && <p className="mt-1 text-xs text-amber-300">{show.warning}</p>}
        </div>
      ))}
    </section>
  )
}

/** Whether the event page asks for its shows: never in the demo, and only once the assistant's status says it's there. */
export function loadsShows(access: AssistantAccess, demo: boolean): boolean {
  return !demo && access.state !== 'hidden'
}

/**
 * Loads the event's shows. A trial, a scene pass or the demo never asks (nor asks for the assistant's status); any refusal
 * or failure means no checklist.
 */
export function EventShowChecklist({ eventId }: { eventId: string }) {
  const api = useApi()
  const demo = useDemoPrefix() !== ''
  const { user, scenePass } = useAuth()
  const { access } = useAssistantAccess(!!user && !user.trial && !scenePass && !demo)
  const load = loadsShows(access, demo)
  const [shows, setShows] = useState<ShowView[]>([])
  useEffect(() => {
    let live = true
    setShows([])
    if (load) api.getAssistantShows(eventId).then((d) => { if (live) setShows(d.shows) }).catch(() => {})
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eventId, load])
  return <ShowChecklist shows={shows} onAsk={openAssistant} />
}
