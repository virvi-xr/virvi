'use client'
import Link from 'next/link'
import { ArrowUpRightIcon } from '@/components/icons'
import { studioNextSteps } from '@/lib/conversion-bridges'
import type { SceneShape, StudioKind } from '@/lib/studio'
import { useI18n } from '@/lib/i18n/context'

/**
 * Post-finalize conversion bridges (IA-3 / LIV-262):
 * After a creator finalizes a Design Studio asset, guide them into Spaces, Virvi City,
 * Events (What's On), or Wearable Drops based on what they built.
 */
export function PostFinalizeNextSteps({
  kind,
  sceneShape,
  designName,
  readyCount,
  support = false,
}: {
  kind: StudioKind
  sceneShape?: SceneShape | null
  designName: string
  readyCount: number
  support?: boolean
}) {
  const { t } = useI18n()
  const steps = studioNextSteps({ kind, sceneShape, designName, readyCount, support })
  if (steps.length === 0) return null

  return (
    <section
      aria-label={t('studio.nextStepsAria')}
      className="rounded-lg border border-accent/25 bg-gray-900/90 p-4"
    >
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold text-white">{t('studio.bringIntoWorld')}</h3>
        <span className="font-mono text-[11px] uppercase tracking-wider text-accent">{t('studio.nextStepsEyebrow')}</span>
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {steps.map((step) => (
          <div key={step.id} className="flex flex-col justify-between gap-3 rounded-md border border-gray-800 bg-gray-950/70 p-3.5">
            <div className="space-y-1">
              <p className="font-mono text-[11px] uppercase tracking-wider text-gray-400">{step.eyebrow}</p>
              <p className="text-sm font-medium text-white">{step.title}</p>
              <p className="text-xs leading-relaxed text-gray-400">{step.body}</p>
            </div>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Link
                href={step.ctaHref}
                className="inline-flex items-center gap-1 rounded-md bg-gray-800 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-gray-700"
              >
                {step.ctaLabel}
                <ArrowUpRightIcon size={13} />
              </Link>
              {step.secondaryHref && step.secondaryLabel && (
                <Link href={step.secondaryHref} className="text-xs text-gray-300 underline underline-offset-2 hover:text-white">
                  {step.secondaryLabel}
                </Link>
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}
