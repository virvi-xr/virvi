'use client'
import { useEffect, useReducer, useRef, useState } from 'react'
import Link from 'next/link'
import type { StudioVertexSelection } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { requireSafeHttpUrl } from '@/lib/safe-url'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import { openSignUp } from '@/lib/trial'
import { PrimaryButton } from '@/components/ui'
import {
  agentLabel, canSend, takeUnsent, categoryLabel, checkoutHref, composerState, formatCents, latestRenderUrl, trialCtx, trialNudge, initialTicks, progressFor, refusalMessage, slotSelection,
  type Quote, type Refusal, type StudioDetail, type StudioEvent, type StudioMessage, type StudioProposal, type StudioUsage, fixableCheck,
} from '@/lib/studio'
import { canRate, canTryAgain, revisionUnder } from '@/lib/studio-ratings'
import Rating from './Rating'
import { HELP_WAITING, TEAM_CHAT_MAX, TEAM_CHAT_NOTE, designControls, helpState, lastConversational, messageIsViewers, messageLabel, noteCaption, runningPrompt, showTeamSwitch, supportTargets } from '@/lib/studio-support'
import { boxState } from '@/lib/studio-people'
import { customerReply } from '@/lib/studio-reply'
import {
  HELP_IDLE, MAX_PROMPT, NO_CHOICE, canImprove, choiceSlots, helpFailure, helpReducer, helpsWith, outgoingMessage, reaskBody, tooLong,
  type EmoteChoice, type SlotChoice,
} from '@/lib/studio-prompt'
import { IDEA_NONE, ideaIdToSend, ideaReducer } from '@/lib/studio-ideas'
import { EmoteChips, HelpPanel, ImproveButton, PromptGuide, SlotChips } from './PromptHelper'
import { AgentPicker } from '../AgentPicker'
import Markdown from '@/components/Markdown'
import Uploads from './Uploads'
import WaitSteps from './WaitSteps'
import { createWarmer, waitSteps } from '@/lib/studio-wait'
import { appendAnnotationNote } from '@/lib/studio-annotate'
import { rovingKeys, rovingTabIndex } from '@/lib/roving'


/** The longest help request (the server's studio/help.ts HELP_MAX). */
const HELP_MAX = 2000

type Props = {
  designId: string; detail: StudioDetail; usage: StudioUsage | null; events: StudioEvent[]; onChanged: () => Promise<void>
  /** For a 👍's "Finalize this": the quote, and opening Finalize with these pieces ticked. */
  quote?: Quote | null; onFinalize?: (categories: string[]) => void
  /** Appends a starter line into the prompt box (e.g. after attaching an annotated frame). */
  promptAppend?: { note: string; n: number } | null
  /** Optional 3D clay vertex selection to attach to the next prompt (LIV-179 Phase 1). */
  vertexSelection?: StudioVertexSelection | null
  onClearVertexSelection?: () => void
}

/** The left column: the agent picker, the conversation, and the message box. */
export default function Conversation({ designId, detail, usage, events, onChanged, quote = null, onFinalize, promptAppend = null, vertexSelection = null, onClearVertexSelection }: Props) {
  const { t } = useI18n()
  const api = useApi()
  const meId = useAuth().user?.id ?? null
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [refusal, setRefusal] = useState<Refusal | null>(null)
  // Support writes to the agent (a prompt) or to the people on the design only (a note, which starts nothing)
  const [to, setTo] = useState<'agent' | 'people'>('agent')
  // On a shared design, members write to the agent or to the team (team chat starts no job and uses no prompt)
  const [teamTarget, setTeamTarget] = useState<'agent' | 'team'>('agent')
  // Help: asking Virvi support to step in (the form is open while `asking`)
  const [asking, setAsking] = useState(false)
  const helping = helpState(detail)
  const listRef = useRef<HTMLDivElement>(null)
  const [dropped, setDropped] = useState<File[] | null>(null)
  const [dragging, setDragging] = useState(false)
  // Helping with the first prompt: what it is (slots, or the kind of move), and "Improve my prompt"
  const [slotChoice, setSlotChoice] = useState<SlotChoice>(NO_CHOICE)
  const [emoteChoice, setEmoteChoice] = useState<EmoteChoice>({ move: null, playback: null })
  const [help, dispatchHelp] = useReducer(helpReducer, HELP_IDLE)
  const [helpOff, setHelpOff] = useState(false)
  // The example idea the box's words came from (edits keep it), sent with the first message so it is retired
  const [idea, dispatchIdea] = useReducer(ideaReducer, IDEA_NONE)
  // The box holds a suggestion made with the chips' sentence, so Send doesn't add it again (changing a chip does)
  const [chipsInWords, setChipsInWords] = useState(false)
  const chooseSlots = (c: SlotChoice) => { setSlotChoice(c); setChipsInWords(false); warm() }
  const chooseEmote = (c: EmoteChoice) => { setEmoteChoice(c); setChipsInWords(false); warm() }
  // Starting the machine once the person starts on a prompt (typing, a chip, a file), not on opening the page
  const apiRef = useRef(api)
  apiRef.current = api
  const [warmer] = useState(() => createWarmer((id) => apiRef.current.warmStudioDesign(id)))

  // From /try/studio: the design was made but its first prompt was refused; offer it again here (read once, then gone)
  useEffect(() => {
    let store: Storage | null = null
    try { store = sessionStorage } catch { /* blocked storage */ }
    const unsent = takeUnsent(store, designId)
    if (!unsent) return
    setText(unsent.text)
    if (unsent.refusal) setRefusal({ text: unsent.refusal })
  }, [designId])

  // From an annotated screenshot on the stage: append a note referencing the uploaded PNG and focus the box
  useEffect(() => {
    if (!promptAppend?.note) return
    setText((prev) => appendAnnotationNote(prev, promptAppend.note))
    warm()
    const box = document.getElementById('studio-prompt') as HTMLTextAreaElement | null
    if (box) {
      box.scrollIntoView({ behavior: 'smooth', block: 'center' })
      box.focus({ preventScroll: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [promptAppend?.n])

  const composer = composerState(detail, usage, new Date())
  const controls = designControls(detail)
  const teamSwitch = showTeamSwitch(detail, composer.mode === 'paused')
  const sendingToTeam = teamSwitch && teamTarget === 'team'
  // Support's own allowance is no business of this design's
  const nudge = detail.support ? null : trialNudge(usage)
  const active = detail.activeJob?.type === 'prompt' ? detail.activeJob : null
  // While a prompt runs, whose it is ("Working on Sam's prompt"); a viewer has no box (LIV-159)
  const box = boxState(detail.role, runningPrompt(detail, meId), meId)
  const busyLine = composer.mode === 'busy' && typeof box === 'object' ? box.busyFor : null
  const note = busyLine ?? composer.note
  function warm() { if (canSend(composer.mode) && !active) warmer(designId) }
  // Until the agent's first progress line: the steps, timed from when the prompt was sent (or first seen here)
  const steps = active ? waitSteps(active, events) : null
  const seen = useRef<{ id: string; at: number } | null>(null)
  if (active && seen.current?.id !== active.id) seen.current = { id: active.id, at: Date.now() }
  const waitSince = (active?.createdAt && Date.parse(active.createdAt)) || (seen.current?.at ?? Date.now())
  const failing = detail.pieces.filter((p) => fixableCheck(p.revision?.checker))
  const lastMessage = lastConversational(detail.messages)
  const openProposal = lastMessage?.role === 'agent' && lastMessage.proposal?.slots?.length && !active ? lastMessage : null
  const kind = detail.design.kind
  // Before the first message of a wearable or an emote: the chips and the guide
  const firstPrompt = !lastConversational(detail.messages) && !active && helpsWith(kind)

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
  }, [detail.messages.length, !!active])

  const send = async (body: Parameters<typeof api.sendStudioPrompt>[1]) => {
    setSending(true)
    setRefusal(null)
    try {
      await api.sendStudioPrompt(designId, body)
      if (body.text) {
        setText('')
        dispatchIdea({ type: 'replaced' })
      }
      if (body.selection) onClearVertexSelection?.()
      await onChanged()
    } catch (err) {
      setRefusal(refusalMessage(err as never, new Date()))
      // A refusal (busy from another tab, a timeout after the server queued it) may mean the design moved on
      onChanged().catch(() => {})
    } finally {
      setSending(false)
    }
  }

  /** The message the box sends (and Improve my prompt rewrites): the first one carries what the chips say. */
  const outgoing = (t: string) => outgoingMessage(t, firstPrompt && helpsWith(kind) ? { kind, slots: slotChoice, emote: emoteChoice, inWords: chipsInWords } : null)

  const submit = () => {
    const t = text.trim()
    if (!t || !canSend(composer.mode) || sending) return
    const body = outgoing(t)
    const long = tooLong(body)
    if (long) {
      setRefusal({ text: long })
      return
    }
    dispatchHelp({ type: 'dismiss' })
    const ideaId = ideaIdToSend(idea, firstPrompt)
    const selection = kind === 'wearable' && vertexSelection ? vertexSelection : undefined
    send({ ...body, ...(ideaId ? { ideaId } : {}), ...(selection ? { selection } : {}) })
  }

  /** With no body: the draft as it would be sent. A question's option re-asks with the suggestion as edited. */
  const askHelp = async (body?: { text: string; selectedSlots?: string[]; answers?: Record<string, string> }) => {
    const ask: { text: string; selectedSlots?: string[]; answers?: Record<string, string> } = body ?? outgoing(text.trim())
    if (!ask.text.trim()) return
    dispatchHelp({ type: 'ask', answers: body?.answers })
    try {
      const { answers, ...rest } = ask
      const r = await api.studioPromptHelp(designId, { ...rest, text: rest.text.slice(0, MAX_PROMPT), ...(answers && Object.keys(answers).length ? { answers } : {}) })
      dispatchHelp({ type: 'answered', help: r })
    } catch (err) {
      const f = helpFailure(err as never)
      if (f.unavailable) {
        setHelpOff(true)
        dispatchHelp({ type: 'dismiss' })
      } else dispatchHelp({ type: 'failed', message: f.message })
    }
  }
  const canHelp = helpsWith(kind) && !helpOff

  const switchAgent = async (agent: string) => {
    setRefusal(null)
    try {
      await api.updateStudioDesign(designId, { agent })
      await onChanged()
    } catch (err) {
      setRefusal(refusalMessage(err as never, new Date()))
    }
  }

  return (
    <section aria-label={t('studioTools.conversationAria')}
      className={`flex min-w-0 flex-col rounded-lg border bg-gray-900 ${dragging ? 'border-blue-400' : 'border-gray-800'}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true) } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false) }}
      onDrop={(e) => { if (e.dataTransfer.files.length) { e.preventDefault(); setDropped([...e.dataTransfer.files]) } setDragging(false) }}>
      {/* Switching the agent is the owner's; support sees which it is, other members don't get the picker */}
      {(controls.switchAgent || detail.support || helping.show) && (
        <div className="border-b border-gray-800 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {(controls.switchAgent || detail.support)
              ? <AgentPicker name="design-agent" value={detail.design.agent} onChange={switchAgent} disabled={!!active || sending || !controls.switchAgent} />
              : <span />}
            {helping.show && !helping.open && !asking && (
              <button type="button" onClick={() => setAsking(true)}
                className="rounded-md border border-gray-800 px-3 py-1.5 text-sm text-gray-300 hover:border-gray-700 hover:text-white">
                {t('studioTools.helpBtn')}
              </button>
            )}
          </div>
          {helping.show && asking && !helping.open && <AskHelpForm designId={designId} onCancel={() => setAsking(false)} onSent={async () => { setAsking(false); await onChanged() }} />}
          {helping.open && (
            <p className="mt-2 text-sm text-emerald-300" role="status">
              {detail.support ? t('studioTools.supportHelpOpen') : HELP_WAITING}
            </p>
          )}
        </div>
      )}

      {/* A log: new messages are read out; focusable so the keyboard can scroll it (LIV-42) */}
      <div ref={listRef} role="log" aria-label={t('studioTools.messagesAria')} tabIndex={0} className="flex max-h-[60vh] min-h-64 flex-1 flex-col gap-3 overflow-y-auto p-4">
        {detail.messages.length === 0 && !active && (
          <p className="m-auto max-w-sm text-center text-sm text-gray-500">
            {detail.design.kind === 'emote'
              ? t('studioTools.emptyEmotePrompt')
              : t('studioTools.emptyWearablePrompt')}
          </p>
        )}
        {detail.messages.map((m) => {
          const rev = revisionUnder(m, detail)
          return (
            <Message key={m.id} m={m} label={messageLabel(m, detail, meId)} viewers={messageIsViewers(m, detail, meId)} raw={!!detail.support}>
              {m.role === 'note' && noteCaption(detail) && <p className="mt-1 text-xs text-emerald-300/70">{noteCaption(detail)}</p>}
              {m === openProposal && m.proposal && controls.act && (
                <ProposalPicker proposal={m.proposal} raw={!!detail.support} disabled={sending || composer.mode === 'out' || composer.mode === 'paused'}
                  onBuild={(slots) => send({ text: `Build these: ${slots.map(categoryLabel).join(', ')}`, selectedSlots: slots })} />
              )}
              {rev && (
                <Rating designId={designId} rev={rev} canRate={canRate(detail)} quote={quote} canPrompt={canTryAgain(composer.mode, !!active || sending)} busy={!!active}
                  onChanged={onChanged} onFinalize={(c) => onFinalize?.(c)} onKeepGoing={() => document.getElementById('studio-prompt')?.focus()} />
              )}
            </Message>
          )
        })}
        {/* What the agent is doing, not a reply: no bubble, a dashed rule and muted italics, so it can't pass for its answer */}
        {active && (
          <div className="max-w-[85%] self-start border-l-2 border-dashed border-gray-700 py-1 pl-3 text-sm" aria-live="polite">
            <p className="mb-1 flex items-center gap-2 text-xs text-gray-500">
              <span className="inline-block h-2 w-2 shrink-0 animate-pulse rounded-full bg-blue-400" aria-hidden="true" />
              {t('studioTools.agentIsWorking', { agent: agentLabel(detail.design.agent) })}
            </p>
            <div className="italic text-gray-400">
              {steps ? <WaitSteps steps={steps} since={waitSince} typicalSec={detail.typicalFirstReplySec} />
                : <Markdown text={progressFor(events, active.id) ?? (active.status === 'queued' ? t('studioTools.startingStudio') : t('studioTools.working'))} />}
            </div>
          </div>
        )}
      </div>

      <div className="border-t border-gray-800 p-3">
        <Uploads designId={designId} kind={detail.design.kind} uploads={detail.uploads ?? []} disabled={composer.mode === 'archived' || composer.mode === 'paused'} dropped={dropped} onChanged={onChanged} readOnly={!controls.uploads} onAttach={warm} />
        {detail.support && (
          <div role="radiogroup" aria-label={t('studioTools.sendToAria')} onKeyDown={rovingKeys} className="mb-2 inline-flex rounded-md border border-gray-800 p-0.5 text-sm">
            {(['agent', 'people'] as const).map((tKey, i) => (
              <button key={tKey} type="button" role="radio" aria-checked={to === tKey} tabIndex={rovingTabIndex(to === tKey, i, true)} onClick={() => setTo(tKey)}
                className={`rounded px-3 py-1 ${to === tKey ? 'bg-gray-800 text-white' : 'text-gray-400 hover:text-gray-200'}`}>
                {supportTargets(detail.support!)[tKey]}
              </button>
            ))}
          </div>
        )}
        {teamSwitch && (
          <div role="radiogroup" aria-label={t('studioTools.sendToAria')} onKeyDown={rovingKeys} className="mb-2 inline-flex rounded-md border border-gray-800 p-0.5 text-sm">
            {([['agent', t('studioTools.toAgent')], ['team', t('studioTools.toTeam')]] as const).map(([tKey, label], i) => (
              <button key={tKey} type="button" role="radio" aria-checked={teamTarget === tKey} tabIndex={rovingTabIndex(teamTarget === tKey, i, true)} onClick={() => setTeamTarget(tKey)}
                className={`rounded px-3 py-1 ${teamTarget === tKey ? 'bg-gray-800 text-white' : 'text-gray-400 hover:text-gray-200'}`}>
                {label}
              </button>
            ))}
          </div>
        )}
        {detail.support && to === 'people' ? <NoteForm designId={designId} onChanged={onChanged} />
          : sendingToTeam ? <TeamChatForm designId={designId} onChanged={onChanged} />
          : (<>
        {refusal && <RefusalLine refusal={refusal} usage={controls.topup ? usage : null} onFix={() => send({ fixChecks: true })} />}
        {failing.length > 0 && !active && controls.act && (
          <button type="button" disabled={sending} onClick={() => send({ fixChecks: true })}
            className="mb-2 rounded-md border border-amber-500/40 px-3 py-1.5 text-sm text-amber-200 hover:bg-amber-500/10 disabled:opacity-50">
            {t('studioTools.fixCheckerFree')}
          </button>
        )}
        {composer.mode === 'continue' && (
          <div className="mb-2 flex flex-wrap items-center gap-3 text-sm text-gray-400">
            <span>{t('studioTools.agentPausedNote')}</span>
            <PrimaryButton type="button" disabled={sending} onClick={() => send({ continue: true })}>{t('studioWs.continue')}</PrimaryButton>
          </div>
        )}
        {composer.mode === 'out' && usage?.trial ? (
          <OutOfPrompts detail={detail} />
        ) : composer.mode === 'out' || composer.mode === 'archived' || composer.mode === 'paused' || composer.mode === 'viewer' ? (
          <div className="text-sm text-gray-400">
            <p>{composer.note}</p>
            {composer.mode === 'out' && usage && controls.topup && <TopupButton usage={usage} onRefusal={setRefusal} />}
          </div>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); submit() }}>
            {firstPrompt && kind === 'wearable' && <SlotChips choice={slotChoice} onChange={chooseSlots} disabled={sending} />}
            {firstPrompt && kind === 'emote' && <EmoteChips choice={emoteChoice} onChange={chooseEmote} disabled={sending} />}
            {canHelp && (
              <HelpPanel state={help} onEdit={(prompt) => dispatchHelp({ type: 'edit', prompt })}
                onAnswer={(id, option) => { if (help.status === 'ready') askHelp(reaskBody(help, id, option, outgoing(text.trim()).selectedSlots)) }}
                onUse={(prompt) => { setText(prompt.slice(0, MAX_PROMPT)); dispatchIdea({ type: 'replaced' }); setChipsInWords(firstPrompt); dispatchHelp({ type: 'dismiss' }); document.getElementById('studio-prompt')?.focus() }}
                onDismiss={() => dispatchHelp({ type: 'dismiss' })} />
            )}
            {kind === 'wearable' && vertexSelection && (
              <div className="mb-2 flex items-center justify-between gap-2 rounded-md border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1.5 text-xs text-cyan-100">
                <span>
                  {t('studioWs.vertexAttachedChip', {
                    count: vertexSelection.blenderIndices.length,
                    piece: categoryLabel(vertexSelection.category),
                    shape: vertexSelection.bodyShape === 'male' ? t('studioWs.shapeMale') : t('studioWs.shapeFemale'),
                  })}
                </span>
                <button
                  type="button"
                  onClick={() => onClearVertexSelection?.()}
                  aria-label={t('studioWs.vertexRemoveChip')}
                  className="rounded px-1.5 py-0.5 text-cyan-200 hover:bg-cyan-500/20 hover:text-white"
                >
                  ×
                </button>
              </div>
            )}
            <label htmlFor="studio-prompt" className="sr-only">{t('studioTools.messageAgentSr')}</label>
            <textarea id="studio-prompt" value={text} rows={3} maxLength={MAX_PROMPT}
              disabled={composer.mode === 'busy'}
              onChange={(e) => { setText(e.target.value); dispatchIdea({ type: 'typed', text: e.target.value }); warm() }}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }}
              placeholder={busyLine ?? (detail.support ? t('studioTools.placeholderSupport') : t('studioTools.placeholderUser'))}
              className="w-full resize-y rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-white outline-none focus:border-blue-400 disabled:opacity-60" />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
              <div className="text-xs text-gray-500">
                <p>{note}</p>
                {nudge && <p className="mt-0.5 text-amber-300">{nudge}</p>}
              </div>
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                {canHelp && <ImproveButton disabled={!canImprove(text, canSend(composer.mode) && !sending, help)} onClick={() => askHelp()} />}
                <PrimaryButton type="submit" disabled={!canSend(composer.mode) || sending || !text.trim()}>{t('studioTools.send')}</PrimaryButton>
              </div>
            </div>
            {firstPrompt && helpsWith(kind) && (
              <PromptGuide designId={designId} kind={kind} chips={kind === 'wearable' ? { kind, slots: slotChoice } : { kind, emote: emoteChoice }}
                draft={text} slots={kind === 'wearable' ? choiceSlots(slotChoice) : undefined} hasUploads={(detail.uploads ?? []).length > 0}
                onExample={(i) => { setText(i.text); dispatchIdea({ type: 'tapped', idea: i }); warm(); document.getElementById('studio-prompt')?.focus() }} />
            )}
          </form>
        )}
        </>)}
      </div>
    </section>
  )
}

/**
 * `label`: who said it, when it is said (messageLabel); `viewers`: on the right, as the viewer's own words; `raw`: the
 * agent's reply as written (Virvi support), not in the customer's terms (customerReply).
 */
function Message({ m, label, viewers, raw, children }: { m: StudioMessage; label: string | null; viewers: boolean; raw: boolean; children?: React.ReactNode }) {
  if (m.role === 'system') {
    return (
      <div className="self-center px-4 text-center text-xs text-gray-500">
        <p>{m.text}</p>
        {children}
      </div>
    )
  }
  const words = m.role === 'user' || m.role === 'note' || m.role === 'help' || m.role === 'team'
  const tone = m.support
    ? 'bg-emerald-600/15 text-emerald-50 border border-emerald-500/30'
    : m.role === 'team'
      ? 'border border-gray-700/80 bg-gray-800/60 text-gray-100'
      : words
        ? 'bg-blue-600/20 text-blue-50'
        : 'border border-gray-800 bg-gray-950 text-gray-200'
  return (
    <div className={`max-w-[85%] break-words rounded-lg px-3 py-2 text-sm ${viewers ? 'self-end' : 'self-start'} ${words ? 'whitespace-pre-wrap' : ''} ${tone}`}>
      {label && <p className={`mb-1 text-xs ${m.support ? 'font-medium text-emerald-300' : m.role === 'team' ? 'text-gray-400' : 'text-gray-500'}`}>{label}</p>}
      {words ? m.text : <Markdown text={raw ? m.text : customerReply(m.text)} />}
      {children}
    </div>
  )
}

/**
 * Asking Virvi support to step in, with the design or a question the agent can't answer: free, and open while out of
 * prompts. Support replies in this conversation.
 */
function AskHelpForm({ designId, onCancel, onSent }: { designId: string; onCancel: () => void; onSent: () => Promise<void> }) {
  const { t } = useI18n()
  const api = useApi()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async () => {
    const tStr = text.trim()
    if (!tStr || sending) return
    setSending(true)
    setError(null)
    try {
      await api.askStudioHelp(designId, tStr)
      setText('')
      await onSent()
    } catch (err) {
      setError(refusalMessage(err as never, new Date()).text)
    } finally {
      setSending(false)
    }
  }
  return (
    <form className="mt-3" onSubmit={(e) => { e.preventDefault(); submit() }}>
      <label htmlFor="studio-help" className="mb-1 block text-sm text-gray-300">{t('studioTools.needHelpWith')}</label>
      {error && <p className="mb-2 text-sm text-amber-300" role="alert">{error}</p>}
      <textarea id="studio-help" value={text} rows={3} maxLength={HELP_MAX} autoFocus onChange={(e) => setText(e.target.value)}
        placeholder={t('studioTools.helpPlaceholder')}
        className="w-full resize-y rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-white outline-none focus:border-emerald-400" />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-gray-500">{t('studioTools.helpHint')}</p>
        <div className="flex gap-2">
          <button type="button" onClick={onCancel} className="rounded-md px-3 py-1.5 text-sm text-gray-400 hover:text-white">{t('studio.cancel')}</button>
          <PrimaryButton type="submit" disabled={sending || !text.trim()}>{sending ? t('studioTools.sending') : t('studioTools.askVirviSupport')}</PrimaryButton>
        </div>
      </div>
    </form>
  )
}

/**
 * Support's note to the people on the design: it shows in their conversation and rings their bell, starts no agent and
 * can be sent while the agent works. The agent reads it with the next prompt.
 */
function NoteForm({ designId, onChanged }: { designId: string; onChanged: () => Promise<void> }) {
  const { t } = useI18n()
  const api = useApi()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async () => {
    const tStr = text.trim()
    if (!tStr || sending) return
    setSending(true)
    setError(null)
    try {
      await api.sendStudioSupportNote(designId, tStr)
      setText('')
      await onChanged()
    } catch (err) {
      setError(refusalMessage(err as never, new Date()).text)
    } finally {
      setSending(false)
    }
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); submit() }}>
      {error && <p className="mb-2 text-sm text-amber-300" role="alert">{error}</p>}
      <label htmlFor="studio-note" className="sr-only">{t('studioTools.messagePeopleSr')}</label>
      <textarea id="studio-note" value={text} rows={3} maxLength={MAX_PROMPT} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }}
        placeholder={t('studioTools.notePlaceholder')}
        className="w-full resize-y rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-white outline-none focus:border-emerald-400" />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-gray-500">{t('studioTools.noteHint')}</p>
        <PrimaryButton type="submit" disabled={sending || !text.trim()}>{sending ? t('studioTools.sending') : t('studioTools.send')}</PrimaryButton>
      </div>
    </form>
  )
}

/**
 * Team chat on a shared design (LIV-159 Phase 3): live in the conversation, never starts a job or uses a prompt, and
 * stays open while the agent works. The agent reads messages since its last reply on the next prompt.
 */
function TeamChatForm({ designId, onChanged }: { designId: string; onChanged: () => Promise<void> }) {
  const { t } = useI18n()
  const api = useApi()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async () => {
    const tStr = text.trim()
    if (!tStr || sending) return
    setSending(true)
    setError(null)
    try {
      await api.sendStudioTeamMessage(designId, tStr)
      setText('')
      await onChanged()
    } catch (err) {
      setError(refusalMessage(err as never, new Date()).text)
    } finally {
      setSending(false)
    }
  }
  return (
    <form onSubmit={(e) => { e.preventDefault(); submit() }}>
      {error && <p className="mb-2 text-sm text-amber-300" role="alert">{error}</p>}
      <label htmlFor="studio-team" className="sr-only">{t('studioTools.messageTeamSr')}</label>
      <textarea id="studio-team" value={text} rows={3} maxLength={TEAM_CHAT_MAX} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() } }}
        placeholder={t('studioTools.teamPlaceholder')}
        className="w-full resize-y rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-white outline-none focus:border-blue-400" />
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        <p className="text-xs text-gray-500">{TEAM_CHAT_NOTE}</p>
        <PrimaryButton type="submit" disabled={sending || !text.trim()}>{sending ? t('studioTools.sending') : t('studioTools.send')}</PrimaryButton>
      </div>
    </form>
  )
}

function ProposalPicker({ proposal, raw, disabled, onBuild }: { proposal: StudioProposal; raw: boolean; disabled: boolean; onBuild: (slots: string[]) => void }) {
  const { t } = useI18n()
  const [ticked, setTicked] = useState(() => initialTicks(proposal))
  const sel = slotSelection(proposal, ticked)
  const toggle = (c: string) => setTicked((prev) => {
    const next = new Set(prev)
    if (next.has(c)) next.delete(c)
    else next.add(c)
    return next
  })
  return (
    <fieldset className="mt-3 space-y-1.5">
      <legend className="mb-1 text-xs text-gray-500">{t('studioTools.whichPiecesBuild')}</legend>
      {proposal.slots.map((s) => (
        <label key={s.category} className="flex cursor-pointer items-start gap-2">
          <input type="checkbox" className="mt-0.5" checked={ticked.has(s.category)} onChange={() => toggle(s.category)} />
          <span>
            <span className="capitalize">{categoryLabel(s.category)}</span>
            {s.recommended && <span className="ml-2 text-xs text-emerald-300">{t('studioTools.recommended')}</span>}
            {s.reason && <span className="block text-xs text-gray-500">{raw ? s.reason : customerReply(s.reason)}</span>}
          </span>
        </label>
      ))}
      <PrimaryButton type="button" className="mt-2" disabled={disabled || !sel.canBuild} onClick={() => onBuild(sel.slots)}>{t('studioTools.buildThese')}</PrimaryButton>
    </fieldset>
  )
}

function RefusalLine({ refusal, usage, onFix }: { refusal: Refusal; usage: StudioUsage | null; onFix: () => void }) {
  const { t } = useI18n()
  return (
    <div className="mb-2 flex flex-wrap items-center gap-2 text-sm text-amber-300" role="alert">
      <span>{refusal.text}</span>
      {refusal.action === 'settings' && <Link href="/settings" className="underline">{t('studio.settings')}</Link>}
      {refusal.action === 'fix' && <button type="button" onClick={onFix} className="underline">{t('studioTools.fixIt')}</button>}
      {refusal.action === 'topup' && usage && <TopupButton usage={usage} />}
    </div>
  )
}

function TopupButton({ usage, onRefusal }: { usage: StudioUsage; onRefusal?: (r: Refusal) => void }) {
  const { t } = useI18n()
  const api = useApi()
  const [busy, setBusy] = useState(false)
  const buy = async () => {
    // With MANA on, the checkout page offers card and MANA side by side
    if (usage.mana) {
      window.location.assign(checkoutHref({ kind: 'topup', packs: 1 }))
      return
    }
    setBusy(true)
    try {
      const r = await api.buyStudioPrompts(1, 'card')
      // Credit that covers the pack in full is spent at once: there is no Stripe page to go to
      if ('url' in r) window.location.assign(requireSafeHttpUrl(r.url, 'checkout URL'))
      else window.location.reload()
    } catch (err) {
      onRefusal?.(refusalMessage(err as never, new Date()))
      setBusy(false)
    }
  }
  return (
    <PrimaryButton type="button" className="mt-2" disabled={busy} onClick={buy}>
      {t('studioTools.buyPromptsBtn', { prompts: usage.topup.prompts, price: formatCents(usage.topup.cents) })}
    </PrimaryButton>
  )
}

/** A trial with no free prompts left: the design stays, and an account keeps it going. */
function OutOfPrompts({ detail }: { detail: StudioDetail }) {
  const { t } = useI18n()
  const image = latestRenderUrl(detail)
  const signUp = () => { openSignUp({ action: 'more_prompts', ctx: trialCtx(detail) }).catch(() => {}) }
  return (
    <div className="rounded-lg border border-gray-800 bg-gray-950 p-4 text-sm">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {image && <img src={image} alt={t('studioTools.latestRenderAlt', { name: detail.design.name })} className="mb-3 max-h-48 w-full rounded-md bg-gray-900 object-contain" />}
      <p className="text-gray-200">{t('studioTools.outOfPromptsTrial')}</p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <PrimaryButton type="button" onClick={signUp}>{t('studio.createAccount')}</PrimaryButton>
        <a href="/#features" className="text-blue-300 underline">{t('studioTools.seePlans')}</a>
      </div>
    </div>
  )
}
