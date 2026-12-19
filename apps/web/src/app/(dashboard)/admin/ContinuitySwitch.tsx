'use client'

import { useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { formatCheckInMethod, type AdminContinuityStatus } from '@/lib/continuity'
import { Skeleton } from '@/components/ui'

const STATE_BADGE: Record<AdminContinuityStatus['state'], { label: string; cls: string }> = {
  ok: {
    label: 'Healthy',
    cls: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
  },
  reminder_due: {
    label: 'Check-in overdue',
    cls: 'border-amber-500/40 bg-amber-500/10 text-amber-200',
  },
  warning: {
    label: 'Public warning active',
    cls: 'border-red-500/50 bg-red-500/15 text-red-200',
  },
  disabled: {
    label: 'Disabled',
    cls: 'border-gray-700 bg-gray-800 text-gray-300',
  },
}

export default function ContinuitySwitch() {
  const api = useApi()
  const [status, setStatus] = useState<AdminContinuityStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [note, setNote] = useState('')
  const [checkingIn, setCheckingIn] = useState(false)
  const [testingEmail, setTestingEmail] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [enabledDraft, setEnabledDraft] = useState(true)
  const [reminderDaysDraft, setReminderDaysDraft] = useState('7')
  const [warningDaysDraft, setWarningDaysDraft] = useState('30')
  const [savingSettings, setSavingSettings] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const syncDrafts = (s: AdminContinuityStatus) => {
    setEnabledDraft(s.enabled)
    setReminderDaysDraft(String(s.reminderDays))
    setWarningDaysDraft(String(s.warningDays))
  }

  useEffect(() => {
    setLoading(true)
    api
      .getAdminContinuity()
      .then((s) => {
        setStatus(s)
        syncDrafts(s)
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Failed to load continuity status'))
      .finally(() => setLoading(false))
  }, [api])

  const handleCheckIn = async () => {
    setCheckingIn(true)
    setError(null)
    setFeedback(null)
    try {
      const updated = await api.recordAdminContinuityCheckIn(note.trim() || undefined)
      setStatus(updated)
      syncDrafts(updated)
      setNote('')
      setFeedback('Operator check-in recorded. Timer reset and any active warnings cleared.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Check-in failed')
    } finally {
      setCheckingIn(false)
    }
  }

  const handleTestReminder = async () => {
    setTestingEmail(true)
    setError(null)
    setFeedback(null)
    try {
      const res = await api.sendAdminContinuityTestReminder()
      if (res.sent && res.to) {
        setFeedback(`Test reminder email sent to ${res.to}.`)
      } else if (!res.to) {
        setError('Your admin account has no email address configured.')
      } else {
        setError('SMTP is not configured on this server, so no email was sent.')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to send test reminder')
    } finally {
      setTestingEmail(false)
    }
  }

  const handleSaveSettings = async () => {
    setSavingSettings(true)
    setError(null)
    setFeedback(null)
    try {
      const reminderDays = Number.parseInt(reminderDaysDraft, 10)
      const warningDays = Number.parseInt(warningDaysDraft, 10)
      const updated = await api.updateAdminContinuitySettings({
        enabled: enabledDraft,
        reminderDays,
        warningDays,
      })
      setStatus(updated)
      syncDrafts(updated)
      setShowSettings(false)
      setFeedback('Continuity switch thresholds saved.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save settings')
    } finally {
      setSavingSettings(false)
    }
  }

  if (loading) {
    return (
      <div className="rounded-lg border border-gray-800 bg-gray-900 p-4">
        <Skeleton rows={2} />
      </div>
    )
  }

  if (!status) {
    return (
      <div className="rounded-lg border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-200" role="alert">
        {error ?? 'Could not load Operator Continuity Switch status.'}
      </div>
    )
  }

  const badge = STATE_BADGE[status.state]
  const borderClass =
    status.state === 'warning'
      ? 'border-red-500/50 bg-red-950/20'
      : status.state === 'reminder_due'
        ? 'border-amber-500/50 bg-amber-950/20'
        : 'border-gray-800 bg-gray-900'

  return (
    <section className={`rounded-lg border p-4 space-y-4 ${borderClass}`} aria-labelledby="continuity-switch-heading">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 id="continuity-switch-heading" className="text-lg font-semibold text-white">
              Operator Continuity Check-in (Dead Man&apos;s Switch)
            </h2>
            <span className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${badge.cls}`}>
              {badge.label}
            </span>
          </div>
          <p className="mt-1 text-xs text-gray-400">
            Resets on any fresh admin sign-in (email, OAuth, passkey, or wallet) or when clicking Check in now.
            Background token refreshes never reset the timer.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleTestReminder}
            disabled={testingEmail}
            className="rounded-md border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:border-gray-500 disabled:opacity-50"
          >
            {testingEmail ? 'Sending…' : 'Send test reminder'}
          </button>
          <button
            type="button"
            onClick={() => setShowSettings((v) => !v)}
            className="rounded-md border border-gray-700 bg-gray-800 px-3 py-1.5 text-xs text-gray-200 hover:border-gray-500"
          >
            {showSettings ? 'Close settings' : 'Thresholds'}
          </button>
        </div>
      </div>

      {error && (
        <p className="rounded border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-200" role="alert">
          {error}
        </p>
      )}
      {feedback && (
        <p className="rounded border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200" role="status">
          {feedback}
        </p>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-md border border-gray-800 bg-gray-950/60 p-3">
          <p className="text-xs text-gray-400">Last check-in</p>
          <p className="mt-1 text-sm font-medium text-white">
            {new Date(status.lastCheckInAt).toLocaleString()}
          </p>
          <p className="mt-0.5 text-xs text-gray-400">
            {formatCheckInMethod(status.lastCheckInMethod)}
            {status.lastCheckInByName ? ` · ${status.lastCheckInByName}` : ''}
          </p>
          {status.lastCheckInNote && (
            <p className="mt-1 text-xs italic text-gray-300">&ldquo;{status.lastCheckInNote}&rdquo;</p>
          )}
        </div>

        <div className="rounded-md border border-gray-800 bg-gray-950/60 p-3">
          <p className="text-xs text-gray-400">Time elapsed</p>
          <p className="mt-1 text-sm font-medium text-white">
            {status.daysSinceCheckIn} {status.daysSinceCheckIn === 1 ? 'day' : 'days'} ago
          </p>
          <p className="mt-0.5 text-xs text-gray-400">
            Reminder every {status.reminderDays}d · Public warning at {status.warningDays}d
          </p>
        </div>

        <div className="rounded-md border border-gray-800 bg-gray-950/60 p-3">
          <p className="text-xs text-gray-400">Public warning deadline</p>
          <p className="mt-1 text-sm font-medium text-white">
            {status.warningActive
              ? 'Active now'
              : `${status.daysUntilWarning} ${status.daysUntilWarning === 1 ? 'day' : 'days'} remaining`}
          </p>
          <p className="mt-0.5 text-xs text-gray-400">
            {status.warningActive
              ? `Triggered ${new Date(status.warningTriggeredAt ?? status.warningAt).toLocaleDateString()}`
              : `Triggers ${new Date(status.warningAt).toLocaleDateString()}`}
          </p>
        </div>

        <div className="rounded-md border border-gray-800 bg-gray-950/60 p-3">
          <p className="text-xs text-gray-400">Alert channels</p>
          <ul className="mt-1 space-y-0.5 text-xs text-gray-300">
            <li>Banner &amp; /status: <span className="text-emerald-300">Ready</span></li>
            <li>In-world HUD (owners): <span className="text-emerald-300">Ready</span></li>
            <li>
              User &amp; admin email:{' '}
              <span className={status.channels.smtpConfigured ? 'text-emerald-300' : 'text-amber-300'}>
                {status.channels.smtpConfigured ? 'SMTP ready' : 'SMTP not set'}
              </span>
            </li>
            <li>
              Discord webhook:{' '}
              <span className={status.channels.discordConfigured ? 'text-emerald-300' : 'text-gray-400'}>
                {status.channels.discordConfigured ? 'Configured' : 'Optional (not set)'}
              </span>
            </li>
          </ul>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={240}
          placeholder="Optional check-in note (e.g. All systems nominal)"
          aria-label="Optional check-in note"
          className="min-w-[240px] flex-1 rounded-md border border-gray-700 bg-gray-950 px-3 py-1.5 text-sm text-white placeholder-gray-500 focus:border-blue-500 focus:outline-none"
        />
        <button
          type="button"
          onClick={handleCheckIn}
          disabled={checkingIn}
          className="rounded-md bg-blue-600 px-4 py-1.5 text-sm font-medium text-white hover:bg-blue-500 disabled:opacity-50"
        >
          {checkingIn ? 'Checking in…' : 'Check in now'}
        </button>
      </div>

      {showSettings && (
        <div className="rounded-md border border-gray-800 bg-gray-950/80 p-3 space-y-3">
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <label className="flex items-center gap-2 text-gray-200">
              <input
                type="checkbox"
                checked={enabledDraft}
                onChange={(e) => setEnabledDraft(e.target.checked)}
              />
              Enable dead man&apos;s switch
            </label>
            <label className="flex items-center gap-2 text-gray-300">
              Admin reminder (days)
              <input
                type="number"
                min={1}
                max={60}
                value={reminderDaysDraft}
                onChange={(e) => setReminderDaysDraft(e.target.value)}
                className="w-20 rounded border border-gray-700 bg-gray-900 px-2 py-1 text-sm text-white"
              />
            </label>
            <label className="flex items-center gap-2 text-gray-300">
              Public warning (days)
              <input
                type="number"
                min={7}
                max={365}
                value={warningDaysDraft}
                onChange={(e) => setWarningDaysDraft(e.target.value)}
                className="w-20 rounded border border-gray-700 bg-gray-900 px-2 py-1 text-sm text-white"
              />
            </label>
            <button
              type="button"
              onClick={handleSaveSettings}
              disabled={savingSettings}
              className="rounded-md bg-emerald-600 px-3 py-1 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {savingSettings ? 'Saving…' : 'Save thresholds'}
            </button>
          </div>
          <p className="text-xs text-gray-400">
            Optional: set <code className="text-gray-200">DISCORD_CONTINUITY_WEBHOOK</code> in Railway env vars and GitHub Actions secrets
            to also alert Discord automatically if the 30-day switch trips or the server goes offline.
          </p>
        </div>
      )}
    </section>
  )
}
