'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import Link from 'next/link'
import type { InteractivePackCategory, InteractivePackManifest, InteractivePackVariant } from '@virvixr/shared'
import { useApi } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'
import { Badge, ConfirmAction } from '@/components/ui'

interface InstalledPack {
  elementId: string
  instanceId: string | null
  presetId: string
  name: string
  enabled: boolean
  packId: string
  packName: string
  packVersion: string
  variantId: string
  variantName: string
  config: Record<string, boolean | number | string>
  position: { x: number; y: number; z: number }
  rotation: { x: number; y: number; z: number }
  scale: { x: number; y: number; z: number }
}

const INPUT =
  'w-full rounded-md border border-gray-800 bg-gray-950 px-2.5 py-1.5 text-sm text-white outline-none focus:border-blue-400'

const ASSET_PACK_IDS = new Set(['dcl-cat-kit', 'dcl-lounge-kit'])

const CATEGORY_TABS: ReadonlyArray<{ id: 'all' | InteractivePackCategory; key: MessageKey }> = [
  { id: 'all', key: 'sceneEd.packs.catAll' },
  { id: 'games', key: 'sceneEd.packs.catGames' },
  { id: 'social', key: 'sceneEd.packs.catSocial' },
  { id: 'companions', key: 'sceneEd.packs.catCompanions' },
  { id: 'stage', key: 'sceneEd.packs.catStage' },
]

export function ScenePacksTab({
  sceneId,
  presetId,
  onChanged,
}: {
  sceneId: string
  presetId?: string | null
  onChanged?: () => void
}) {
  const { t } = useI18n()
  const api = useApi()

  const [catalog, setCatalog] = useState<InteractivePackManifest[]>([])
  const [installed, setInstalled] = useState<InstalledPack[]>([])
  const [drafts, setDrafts] = useState<Record<string, InstalledPack>>({})
  const [category, setCategory] = useState<'all' | InteractivePackCategory>('all')
  const [loading, setLoading] = useState(true)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [redeployHint, setRedeployHint] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const loadAll = useCallback(async () => {
    setError(null)
    try {
      const [catRes, instRes] = await Promise.all([
        api.listInteractivePacks(),
        api.listScenePacks(sceneId, presetId),
      ])
      setCatalog(catRes.packs ?? [])
      const rows = instRes.packs ?? []
      setInstalled(rows)
      setDrafts(Object.fromEntries(rows.map((r) => [r.elementId, { ...r, config: { ...r.config }, position: { ...r.position } }])))
    } catch (err: any) {
      setError(err?.body?.message || err?.message || t('sceneEd.packs.errLoad'))
    } finally {
      setLoading(false)
    }
  }, [api, presetId, sceneId, t])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  const variantLookup = useMemo(() => {
    const map = new Map<string, { pack: InteractivePackManifest; variant: InteractivePackVariant }>()
    for (const pack of catalog) {
      for (const variant of pack.variants) {
        map.set(`${pack.id}:${variant.id}`, { pack, variant })
      }
    }
    return map
  }, [catalog])

  const filteredCatalog = useMemo(
    () => (category === 'all' ? catalog : catalog.filter((p) => p.category === category)),
    [catalog, category],
  )

  const updateDraft = (elementId: string, updater: (prev: InstalledPack) => InstalledPack) => {
    setDrafts((prev) => {
      const current = prev[elementId]
      if (!current) return prev
      return { ...prev, [elementId]: updater(current) }
    })
  }

  const handleInstall = async (pack: InteractivePackManifest, variant: InteractivePackVariant) => {
    const key = `add:${pack.id}:${variant.id}`
    setBusyKey(key)
    setError(null)
    setNotice(null)
    try {
      await api.installScenePack(sceneId, {
        packId: pack.id,
        variantId: variant.id,
        presetId,
      })
      setNotice(t('sceneEd.packs.added', { name: variant.name }))
      setRedeployHint(ASSET_PACK_IDS.has(pack.id))
      await loadAll()
      onChanged?.()
    } catch (err: any) {
      setError(err?.body?.message || err?.message || t('sceneEd.packs.errAction'))
    } finally {
      setBusyKey(null)
    }
  }

  const handleSave = async (elementId: string) => {
    const draft = drafts[elementId]
    if (!draft) return
    setBusyKey(`save:${elementId}`)
    setError(null)
    setNotice(null)
    try {
      await api.updateScenePack(sceneId, elementId, {
        name: draft.name,
        enabled: draft.enabled,
        config: draft.config,
        position: draft.position,
      })
      setNotice(t('sceneEd.packs.saved'))
      setRedeployHint(ASSET_PACK_IDS.has(draft.packId))
      await loadAll()
      onChanged?.()
    } catch (err: any) {
      setError(err?.body?.message || err?.message || t('sceneEd.packs.errAction'))
    } finally {
      setBusyKey(null)
    }
  }

  const handleRemove = async (elementId: string) => {
    const target = installed.find((i) => i.elementId === elementId)
    setBusyKey(`rm:${elementId}`)
    setError(null)
    setNotice(null)
    try {
      await api.removeScenePack(sceneId, elementId)
      setNotice(t('sceneEd.packs.removed'))
      setRedeployHint(!!target && ASSET_PACK_IDS.has(target.packId))
      await loadAll()
      onChanged?.()
    } catch (err: any) {
      setError(err?.body?.message || err?.message || t('sceneEd.packs.errAction'))
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-semibold text-white">{t('sceneEd.packs.title')}</h2>
        <p className="mt-1 text-sm text-gray-400">{t('sceneEd.packs.subtitle')}</p>
      </div>

      {notice && (
        <div role="status" className="space-y-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-200">
          <p>{notice}</p>
          {redeployHint && (
            <p className="text-xs text-emerald-100/90">
              {t('sceneEd.packs.redeployHint')}{' '}
              <Link href={`/sync?scene=${encodeURIComponent(sceneId)}`} className="font-medium text-white underline hover:text-emerald-100">
                {t('sceneEd.packs.openSyncCta')}
              </Link>
            </p>
          )}
        </div>
      )}
      {error && (
        <div role="alert" className="rounded-lg border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-sm text-red-200">
          {error}
        </div>
      )}

      {/* Installed Packs */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-300">
            {t('sceneEd.packs.installedHeading')} ({installed.length})
          </h3>
        </div>

        {loading ? (
          <div className="rounded-xl border border-gray-800 bg-gray-900/40 p-6 text-sm text-gray-500">…</div>
        ) : installed.length === 0 ? (
          <div className="rounded-xl border border-dashed border-gray-800 bg-gray-900/30 p-6 text-sm text-gray-400">
            {t('sceneEd.packs.installedEmpty')}
          </div>
        ) : (
          <div className="space-y-4">
            {installed.map((item) => {
              const draft = drafts[item.elementId] ?? item
              const meta = variantLookup.get(`${item.packId}:${item.variantId}`)
              const saving = busyKey === `save:${item.elementId}`
              const removing = busyKey === `rm:${item.elementId}`
              return (
                <div key={item.elementId} className="rounded-xl border border-gray-800 bg-gray-900/60 p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-white">{item.name}</span>
                      <Badge tone="neutral">{item.packId}</Badge>
                      <Badge tone="info">{item.variantName}</Badge>
                      <Badge tone={draft.enabled ? 'success' : 'warning'}>
                        {draft.enabled ? t('sceneEd.packs.enabled') : t('sceneEd.packs.disabled')}
                      </Badge>
                    </div>
                    <div className="flex items-center gap-2">
                      <label className="inline-flex items-center gap-1.5 text-xs text-gray-300">
                        <input
                          type="checkbox"
                          checked={draft.enabled}
                          onChange={(e) => updateDraft(item.elementId, (p) => ({ ...p, enabled: e.target.checked }))}
                          aria-label={t('sceneEd.packs.enabled')}
                          className="h-4 w-4 rounded border-gray-700 bg-gray-950"
                        />
                        {t('sceneEd.packs.enabled')}
                      </label>
                      <ConfirmAction
                        prompt={t('sceneEd.packs.removePrompt', { name: item.name })}
                        confirmLabel={t('sceneEd.packs.remove')}
                        disabled={removing}
                        onConfirm={() => void handleRemove(item.elementId)}
                      >
                        {t('sceneEd.packs.remove')}
                      </ConfirmAction>
                    </div>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-4">
                    <div className="sm:col-span-1">
                      <label htmlFor={`pack-name-${item.elementId}`} className="mb-1 block text-xs text-gray-400">
                        {t('sceneEd.packs.nameLabel')}
                      </label>
                      <input
                        id={`pack-name-${item.elementId}`}
                        type="text"
                        value={draft.name}
                        onChange={(e) => updateDraft(item.elementId, (p) => ({ ...p, name: e.target.value }))}
                        className={INPUT}
                      />
                    </div>
                    {(['x', 'y', 'z'] as const).map((axis) => (
                      <div key={axis}>
                        <label htmlFor={`pack-${axis}-${item.elementId}`} className="mb-1 block text-xs text-gray-400">
                          {axis === 'x' ? t('sceneEd.packs.posX') : axis === 'y' ? t('sceneEd.packs.posY') : t('sceneEd.packs.posZ')}
                        </label>
                        <input
                          id={`pack-${axis}-${item.elementId}`}
                          type="number"
                          step="0.25"
                          value={draft.position[axis]}
                          onChange={(e) =>
                            updateDraft(item.elementId, (p) => ({
                              ...p,
                              position: { ...p.position, [axis]: Number(e.target.value) || 0 },
                            }))
                          }
                          className={INPUT}
                        />
                      </div>
                    ))}
                  </div>

                  {meta && meta.variant.configFields.length > 0 && (
                    <div className="grid gap-3 border-t border-gray-800/80 pt-3 sm:grid-cols-3">
                      {meta.variant.configFields.map((field) => {
                        const fieldId = `pack-cfg-${item.elementId}-${field.key}`
                        const val = draft.config[field.key] ?? field.defaultValue
                        if (field.type === 'boolean') {
                          return (
                            <label key={field.key} htmlFor={fieldId} className="flex items-center gap-2 text-xs text-gray-300">
                              <input
                                id={fieldId}
                                type="checkbox"
                                checked={Boolean(val)}
                                onChange={(e) =>
                                  updateDraft(item.elementId, (p) => ({
                                    ...p,
                                    config: { ...p.config, [field.key]: e.target.checked },
                                  }))
                                }
                                className="h-4 w-4 rounded border-gray-700 bg-gray-950"
                              />
                              <span>{field.label}</span>
                            </label>
                          )
                        }
                        if (field.type === 'select') {
                          return (
                            <div key={field.key}>
                              <label htmlFor={fieldId} className="mb-1 block text-xs text-gray-400">
                                {field.label}
                              </label>
                              <select
                                id={fieldId}
                                value={String(val)}
                                onChange={(e) =>
                                  updateDraft(item.elementId, (p) => ({
                                    ...p,
                                    config: { ...p.config, [field.key]: e.target.value },
                                  }))
                                }
                                className={INPUT}
                              >
                                {field.options.map((o) => (
                                  <option key={o.value} value={o.value}>
                                    {o.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                          )
                        }
                        return (
                          <div key={field.key}>
                            <label htmlFor={fieldId} className="mb-1 block text-xs text-gray-400">
                              {field.label}
                            </label>
                            <input
                              id={fieldId}
                              type="number"
                              min={field.min}
                              max={field.max}
                              step={field.step ?? 1}
                              value={Number(val)}
                              onChange={(e) =>
                                updateDraft(item.elementId, (p) => ({
                                  ...p,
                                  config: { ...p.config, [field.key]: Number(e.target.value) || 0 },
                                }))
                              }
                              className={INPUT}
                            />
                          </div>
                        )
                      })}
                    </div>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void handleSave(item.elementId)}
                      className="rounded-md bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
                    >
                      {saving ? t('sceneEd.packs.saving') : t('sceneEd.packs.save')}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      {/* Catalog Picker */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-gray-300">
            {t('sceneEd.packs.browseHeading')}
          </h3>
          <div className="flex flex-wrap gap-1.5">
            {CATEGORY_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setCategory(tab.id)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  category === tab.id
                    ? 'bg-blue-500/20 text-blue-200 ring-1 ring-blue-500/40'
                    : 'bg-gray-900 text-gray-400 hover:text-gray-200'
                }`}
              >
                {t(tab.key)}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          {filteredCatalog.map((pack) => (
            <div key={pack.id} className="rounded-xl border border-gray-800 bg-gray-900/50 p-4 space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="font-semibold text-white">{pack.name}</h3>
                    <span className="rounded bg-gray-800 px-1.5 py-0.5 font-mono text-[11px] text-gray-300">
                      {pack.packageName}
                    </span>
                  </div>
                  <p className="mt-1 text-xs text-gray-400">{pack.description}</p>
                </div>
                {pack.multiplayerSync && <Badge tone="info">{t('sceneEd.packs.multiplayerBadge')}</Badge>}
              </div>

              <div className="space-y-2 border-t border-gray-800/80 pt-3">
                {pack.variants.map((variant) => {
                  const adding = busyKey === `add:${pack.id}:${variant.id}`
                  return (
                    <div
                      key={variant.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-800/80 bg-gray-950/60 px-3 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-white">{variant.name}</span>
                          <span className="text-[11px] text-gray-500">
                            {variant.maxPlayers > 0
                              ? t('sceneEd.packs.playersLabel', { count: variant.maxPlayers })
                              : t('sceneEd.packs.ambientLabel')}
                          </span>
                          <span className="text-[11px] text-gray-500">
                            {t('sceneEd.packs.trisLabel', { tris: variant.estimatedTriangles.toLocaleString() })}
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-gray-400">{variant.summary}</p>
                      </div>
                      <button
                        type="button"
                        disabled={adding}
                        onClick={() => void handleInstall(pack, variant)}
                        className="shrink-0 rounded-md bg-white/10 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/20 disabled:opacity-50"
                      >
                        {adding ? t('sceneEd.packs.adding') : t('sceneEd.packs.addVariant', { name: variant.name })}
                      </button>
                    </div>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}
