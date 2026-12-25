'use client'

import { useState } from 'react'
import type { ManagedProofIdentity } from '@/lib/proof'
import { evaluateIdentityHardening, type IdentityTabId } from '@/lib/proof-hardening'

interface Props {
  identity: ManagedProofIdentity
  onNavigateTab: (tab: IdentityTabId) => void
}

export default function HardeningCoach({ identity, onNavigateTab }: Props) {
  const [expanded, setExpanded] = useState(false)
  const summary = evaluateIdentityHardening(identity)

  const toneStyles =
    summary.tierTone === 'emerald'
      ? {
          wrap: 'border-emerald-500/35 bg-emerald-950/20',
          badge: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
          bar: 'bg-emerald-400',
          cta: 'bg-emerald-500 text-gray-950 hover:bg-emerald-400',
        }
      : summary.tierTone === 'indigo'
        ? {
            wrap: 'border-indigo-500/35 bg-indigo-950/20',
            badge: 'border-indigo-500/40 bg-indigo-500/15 text-indigo-200',
            bar: 'bg-indigo-400',
            cta: 'bg-indigo-500 text-white hover:bg-indigo-400',
          }
        : summary.tierTone === 'blue'
          ? {
              wrap: 'border-blue-500/35 bg-blue-950/20',
              badge: 'border-blue-500/40 bg-blue-500/15 text-blue-200',
              bar: 'bg-blue-400',
              cta: 'bg-blue-600 text-white hover:bg-blue-500',
            }
          : {
              wrap: 'border-amber-500/35 bg-amber-950/15',
              badge: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
              bar: 'bg-amber-400',
              cta: 'bg-amber-400 text-gray-950 hover:bg-amber-300',
            }

  return (
    <div className={`rounded-xl border p-4 space-y-3 ${toneStyles.wrap}`}>
      {/* Progress Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-gray-300">
            Identity Hardening
          </span>
          <span className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${toneStyles.badge}`}>
            Stage {summary.stage} of 5 · {summary.stageLabel}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="text-xs font-medium text-gray-300 underline underline-offset-2 hover:text-white"
        >
          {expanded ? 'Hide roadmap' : `View all 5 milestones (${summary.completedCoreCount}/4 core)`}
        </button>
      </div>

      {/* Progress Bar */}
      <div
        role="progressbar"
        aria-valuenow={summary.completedCoreCount}
        aria-valuemin={0}
        aria-valuemax={summary.totalCoreCount}
        aria-label={`Identity hardening progress: ${summary.completedCoreCount} of ${summary.totalCoreCount} core milestones complete`}
        className="h-1.5 w-full overflow-hidden rounded-full bg-gray-800/90"
      >
        <div
          className={`h-full rounded-full transition-all motion-reduce:transition-none ${toneStyles.bar}`}
          style={{ width: `${Math.max(8, summary.progressPct)}%` }}
        />
      </div>

      {/* Single Recommended Next Step (or Hardened celebration + pro shortcuts) */}
      {summary.nextStep ? (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
          <div className="min-w-[220px] flex-1 space-y-0.5">
            <p className="text-xs font-semibold text-white">
              Next step: {summary.nextStep.title}
            </p>
            <p className="text-xs leading-relaxed text-gray-300">
              {summary.nextStep.whyItMatters}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigateTab(summary.nextStep!.targetTab)}
            className={`shrink-0 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${toneStyles.cta}`}
          >
            {summary.nextStep.ctaLabel}
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
          <div className="min-w-[220px] flex-1 space-y-0.5">
            <p className="text-xs font-semibold text-emerald-200">
              Core hardening complete! Your identity is anchored, backed up, multi-factor, and quantum-ready.
            </p>
            <p className="text-xs text-gray-300">
              Optional next upgrades: run a safe Backup Test Drill, name Trusted Guardians, arm Silent Duress
              Protection, or delegate a scoped AI Agent.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onNavigateTab('recovery')}
              className="rounded-lg border border-emerald-500/40 bg-emerald-950/40 px-3 py-1.5 text-xs font-semibold text-emerald-200 hover:bg-emerald-900/40"
            >
              Recovery &amp; Guardians
            </button>
            <button
              type="button"
              onClick={() => onNavigateTab('safety')}
              className="rounded-lg border border-indigo-500/40 bg-indigo-950/40 px-3 py-1.5 text-xs font-semibold text-indigo-200 hover:bg-indigo-900/40"
            >
              Safety &amp; AI Agents
            </button>
          </div>
        </div>
      )}

      {/* Expandable 5-Milestone Educational Roadmap */}
      {expanded && (
        <ol className="space-y-2 border-t border-gray-800/80 pt-3">
          {summary.milestones.map((m) => (
            <li
              key={m.id}
              className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-gray-800/90 bg-gray-950/70 p-3"
            >
              <div className="flex items-start gap-2.5 min-w-[220px] flex-1">
                <span
                  aria-hidden="true"
                  className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[11px] font-bold ${
                    m.completed
                      ? 'bg-emerald-500/20 text-emerald-300'
                      : 'bg-gray-800 text-gray-400'
                  }`}
                >
                  {m.completed ? '✓' : m.stage}
                </span>
                <div className="space-y-0.5">
                  <p className={`text-xs font-semibold ${m.completed ? 'text-emerald-200' : 'text-white'}`}>
                    {m.title}
                  </p>
                  <p className="text-[11px] leading-relaxed text-gray-400">{m.whyItMatters}</p>
                  <p className="text-[11px] text-gray-500">
                    <strong className="text-gray-400">Protects against:</strong> {m.protectsAgainst}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onNavigateTab(m.targetTab)}
                className="shrink-0 rounded-md border border-gray-700 bg-gray-900 px-2.5 py-1 text-[11px] font-medium text-gray-200 hover:border-gray-500 hover:text-white"
              >
                {m.completed ? 'Manage' : m.ctaLabel}
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
