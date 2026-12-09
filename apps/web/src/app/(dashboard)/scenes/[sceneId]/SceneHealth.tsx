'use client'
import { useEffect, useState } from 'react'
import { useApi } from '@/lib/api'
import { useAuth } from '@/lib/auth'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import {
  fill, formatBytes,
  type BudgetMetric, type BudgetPlatform, type BudgetState, type BudgetTarget, type SceneHealth as Health,
} from '@/lib/scene-health'

const TONE: Record<BudgetState, { bar: string; text: string; dot: string }> = {
  within: { bar: 'bg-emerald-500', text: 'text-emerald-300', dot: 'bg-emerald-400' },
  close: { bar: 'bg-amber-400', text: 'text-amber-300', dot: 'bg-amber-400' },
  over: { bar: 'bg-red-500', text: 'text-red-300', dot: 'bg-red-400' },
}

const STATE_KEYS: Record<BudgetState, MessageKey> = {
  within: 'sceneEd.healthState.within',
  close: 'sceneEd.healthState.close',
  over: 'sceneEd.healthState.over',
}

const METRIC_KEYS: Record<BudgetMetric['key'], MessageKey> = {
  triangles: 'sceneEd.healthMetric.triangles',
  entities: 'sceneEd.healthMetric.entities',
  bytes: 'sceneEd.healthMetric.bytes',
  textures: 'sceneEd.healthMetric.textures',
  textureMemory: 'sceneEd.healthMetric.textureMemory',
}

/** The scene's triangles, entities, texture memory and size against each platform's limits, before deploying (LIV-41). */
export function SceneHealth({ sceneId }: { sceneId: string }) {
  const { t } = useI18n()
  const api = useApi()
  const { token } = useAuth()
  const [health, setHealth] = useState<Health | null>(null)
  const [platform, setPlatform] = useState<BudgetPlatform>('decentraland')
  const [error, setError] = useState<string | null>(null)
  const load = async () => {
    try { setHealth(await api.getSceneHealth(sceneId)); setError(null) } catch (e: any) {
      setError(e?.message === 'Forbidden' ? t('sceneEd.healthForbidden') : e?.message ?? t('sceneEd.healthErrLoad'))
    }
  }
  // useApi() returns new functions every render; reload when the scene or session changes
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load() }, [sceneId, token])
  // Models are measured in the background on the first look: check back until they're done
  useEffect(() => {
    if (!health?.measuring) return
    const timer = setTimeout(() => load(), 5_000)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [health])

  const platforms = health?.platforms ?? []
  const activePlatform = platforms.find((p) => p.platform === platform) ?? null
  const activeState: BudgetState = activePlatform ? activePlatform.state : (health?.state ?? 'within')
  const activeSuggestions = activePlatform ? activePlatform.suggestions : (health?.suggestions ?? [])

  const localizedTargetLabel = (target: BudgetTarget): string => {
    if (target.kind === 'none') return t('sceneEd.healthTargetNone')
    if (target.kind === 'world') {
      return target.parcels === 1
        ? t('sceneEd.healthTargetWorldOne', { name: target.name, count: 1 })
        : t('sceneEd.healthTargetWorldMany', { name: target.name, count: target.parcels })
    }
    return target.parcels === 1
      ? t('sceneEd.healthTargetParcelsOne', { name: target.name, count: 1 })
      : t('sceneEd.healthTargetParcelsMany', { name: target.name, count: target.parcels })
  }

  return (
    <div className="rounded-lg border border-gray-800 bg-gray-900 p-6">
      <div className="mb-1 flex items-center justify-between">
        <h2 className="text-sm font-medium text-gray-300">{t('sceneEd.healthTitle')}</h2>
        <button type="button" onClick={() => load()} className="text-xs text-gray-400 hover:text-gray-200">{t('sceneEd.refresh')}</button>
      </div>
      <p className="mb-4 text-xs text-gray-400">{t('sceneEd.healthDesc')}</p>
      {error && <div role="alert" className="rounded-md border border-red-700 bg-red-900/50 px-4 py-2 text-sm text-red-300">{error}</div>}
      {health && (
        <div className="space-y-6">
          {platforms.length > 0 && (
            <div role="tablist" aria-label={t('sceneEd.healthPlatformsAria')} className="flex flex-wrap gap-2">
              {platforms.map((p, idx) => {
                const selected = p.platform === platform
                return (
                  <button
                    key={p.platform}
                    type="button"
                    role="tab"
                    id={`health-tab-${p.platform}`}
                    aria-selected={selected}
                    aria-controls={`health-panel-${p.platform}`}
                    tabIndex={selected ? 0 : -1}
                    onClick={() => setPlatform(p.platform)}
                    onKeyDown={(e) => {
                      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                        e.preventDefault()
                        const next = platforms[(idx + (e.key === 'ArrowRight' ? 1 : platforms.length - 1)) % platforms.length]
                        setPlatform(next.platform)
                        document.getElementById(`health-tab-${next.platform}`)?.focus()
                      }
                    }}
                    className={`flex items-center gap-2 rounded-md border px-3 py-1.5 text-xs font-medium transition ${
                      selected
                        ? 'border-blue-500 bg-blue-950/50 text-white'
                        : 'border-gray-800 bg-gray-950 text-gray-300 hover:border-gray-700 hover:text-white'
                    }`}
                  >
                    <span className={`h-2 w-2 rounded-full ${TONE[p.state].dot}`} aria-hidden="true" />
                    <span>{p.label}</span>
                    {p.connected && <span className="rounded bg-gray-800 px-1.5 py-0.5 text-[10px] text-gray-300">{t('sceneEd.healthConnected')}</span>}
                  </button>
                )
              })}
            </div>
          )}

          <div role="tabpanel" id={`health-panel-${platform}`} aria-labelledby={platforms.length > 0 ? `health-tab-${platform}` : undefined} className="space-y-6">
            <div>
              <p className={`text-sm font-medium ${TONE[activeState].text}`}>{t(STATE_KEYS[activeState])}</p>
              {activePlatform && <p className="mt-0.5 text-xs text-gray-400">{activePlatform.note}</p>}
            </div>
            {health.measuring > 0 && (
              <p role="status" className="text-xs text-gray-400">
                {health.measuring === 1
                  ? t('sceneEd.healthMeasuringOne', { count: 1 })
                  : t('sceneEd.healthMeasuringMany', { count: health.measuring })}
              </p>
            )}
            {health.textureMemory.textures > 0 && (
              <p className="text-sm text-gray-300">
                {health.textureMemory.textures === 1
                  ? t('sceneEd.healthTexMemOne', { size: formatBytes(health.textureMemory.bytes), count: 1 })
                  : t('sceneEd.healthTexMemMany', { size: formatBytes(health.textureMemory.bytes), count: health.textureMemory.textures })}
              </p>
            )}

            {platform === 'decentraland' ? (
              health.targets.map((target) => {
                const label = localizedTargetLabel(target)
                return (
                  <section key={target.id ?? 'none'} aria-label={label}>
                    <h3 className="mb-2 text-sm text-gray-200">{label}</h3>
                    <MetricList metrics={target.metrics} />
                  </section>
                )
              })
            ) : activePlatform ? (
              <section aria-label={activePlatform.label}>
                <h3 className="mb-2 text-sm text-gray-200">{t('sceneEd.healthPlatformBudget', { platform: activePlatform.label })}</h3>
                <MetricList metrics={activePlatform.metrics} />
              </section>
            ) : null}

            {activeSuggestions.length > 0 && (
              <section aria-label={t('sceneEd.healthWhatToDo')}>
                <h3 className="mb-2 text-sm text-gray-200">{t('sceneEd.healthWhatToDo')}</h3>
                <ul className="list-disc space-y-1 pl-5 text-sm text-gray-300">{activeSuggestions.map((s) => <li key={s}>{s}</li>)}</ul>
              </section>
            )}
          </div>

          {(health.byTriangles.length > 0 || health.bySize.length > 0 || health.byTextureMemory.length > 0) && (
            <div className="grid gap-6 sm:grid-cols-3">
              <Top title={t('sceneEd.healthMostTriangles')} rows={health.byTriangles.map((c) => ({ id: c.elementId, name: c.name, value: `${((c.triangles ?? 0) * c.copies).toLocaleString('en-US')}${c.copies > 1 ? t('sceneEd.healthCopies', { count: c.copies }) : ''}` }))} />
              <Top title={t('sceneEd.healthLargestFiles')} rows={health.bySize.map((c) => ({ id: c.elementId || c.name, name: c.name, value: formatBytes(c.bytes ?? 0) }))} />
              <Top title={t('sceneEd.healthMostTexMem')} rows={health.byTextureMemory.map((c) => ({ id: c.elementId, name: c.name, value: `${formatBytes(c.textureBytes ?? 0)}${c.maxTexturePx ? ` (${c.maxTexturePx} px)` : ''}` }))} />
            </div>
          )}
          {health.unmeasured > 0 && (
            <p className="text-xs text-gray-400">
              {health.unmeasured === 1
                ? t('sceneEd.healthUnmeasuredOne', { count: 1 })
                : t('sceneEd.healthUnmeasuredMany', { count: health.unmeasured })}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

function MetricList({ metrics }: { metrics: BudgetMetric[] }) {
  const { t } = useI18n()
  const formatVal = (m: BudgetMetric, n: number) =>
    m.key === 'bytes' || m.key === 'textureMemory' ? formatBytes(n) : n.toLocaleString('en-US')
  const lineFor = (m: BudgetMetric) =>
    m.limit === null
      ? formatVal(m, m.used)
      : t('sceneEd.healthOfLimit', { used: formatVal(m, m.used), limit: formatVal(m, m.limit) })
  const noteFor = (m: BudgetMetric) =>
    m.state !== 'over' ? null : m.blocks ? t('sceneEd.healthOverBlocks') : t('sceneEd.healthOverSlow')

  return (
    <ul className="space-y-3">
      {metrics.map((m) => {
        const label = t(METRIC_KEYS[m.key])
        const line = lineFor(m)
        const note = noteFor(m)
        return (
          <li key={m.key}>
            <div className="flex items-baseline justify-between text-sm">
              <span className="text-gray-300">{label}</span>
              <span className={TONE[m.state].text}>{line}{m.limit === null && <span className="text-gray-400">{t('sceneEd.healthNoWorldLimit')}</span>}</span>
            </div>
            {m.limit !== null && (
              <div role="progressbar" aria-label={`${label}: ${line}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={fill(m)} className="mt-1 h-1.5 rounded-full bg-gray-800">
                <div className={`h-full rounded-full ${TONE[m.state].bar}`} style={{ width: `${fill(m)}%` }} />
              </div>
            )}
            {note && <p className="mt-1 text-xs text-red-300">{note}</p>}
          </li>
        )
      })}
    </ul>
  )
}

function Top({ title, rows }: { title: string; rows: { id: string; name: string; value: string }[] }) {
  if (!rows.length) return null
  return (
    <section aria-label={title}>
      <h3 className="mb-2 text-sm text-gray-200">{title}</h3>
      <ol className="space-y-1 text-sm">
        {rows.map((r) => (
          <li key={r.id} className="flex justify-between gap-3"><span className="truncate text-gray-300">{r.name}</span><span className="shrink-0 text-gray-400">{r.value}</span></li>
        ))}
      </ol>
    </section>
  )
}
