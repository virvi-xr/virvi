'use client'
// Card on Sync & Worlds for a Decentraland World or Genesis City LAND parcels linked for self-deployment via SDK / Creator Hub.
import { useState } from 'react'
import { MultiSceneWorldPanel } from './MultiSceneWorldPanel'
import { useApi, type DclDestination, type DclLinkedLocation } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { signErrorMessage } from '@/lib/deploy'
import { jumpInUrl } from '@/lib/wizard/run'
import { Badge, ConfirmAction } from '@/components/ui'

const secondaryBtn = 'rounded-md bg-gray-800 px-3 py-1.5 text-xs font-medium text-gray-200 hover:bg-gray-700 disabled:opacity-50'

function parcelsJumpInUrl(base: string): string {
  return `https://decentraland.org/play/?position=${encodeURIComponent(base)}`
}

export function LinkedLocationCard({
  sceneId,
  location,
  canManage,
  onUnlinked,
  onAdopted,
}: {
  sceneId: string
  location: DclLinkedLocation
  canManage: boolean
  onUnlinked: (id: string, notice: string) => void
  onAdopted: (dest: DclDestination) => void
}) {
  const { t } = useI18n()
  const api = useApi()
  const [busy, setBusy] = useState<'unlink' | 'adopt' | null>(null)
  const [layout, setLayout] = useState(location.worldLayout ?? null)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const label = location.kind === 'world'
    ? (location.worldName ?? location.locationKey)
    : t('linkDcl.cardParcelsTitle', { base: location.base ?? location.locationKey })
  const href = location.kind === 'world' && location.worldName
    ? jumpInUrl(location.worldName)
    : location.base ? parcelsJumpInUrl(location.base) : null

  const copySnippet = async () => {
    try {
      await navigator.clipboard.writeText('await createVirvi()')
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard blocked; snippet is visible on screen
    }
  }

  const unlink = async () => {
    setBusy('unlink')
    setError(null)
    try {
      await api.unlinkSceneDclLocation(sceneId, location.id)
      onUnlinked(location.id, t('linkDcl.unlinkedNotice', { place: label }))
    } catch (err) {
      setError(signErrorMessage(err, { ownerWallet: '', worldName: label }))
    } finally {
      setBusy(null)
    }
  }

  const adopt = async () => {
    if (!location.worldName) return
    setBusy('adopt')
    setError(null)
    try {
      const { destination } = await api.createDclDestination({ sceneId, world: location.worldName, mode: 'sign' })
      onAdopted(destination)
    } catch (err) {
      setError(signErrorMessage(err, { ownerWallet: '', worldName: location.worldName }))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="space-y-3 rounded-lg border border-gray-800 bg-gray-900 p-5 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {href ? (
              <a href={href} target="_blank" rel="noreferrer" className="truncate text-base font-medium text-white hover:text-blue-300">
                {label}
              </a>
            ) : (
              <p className="truncate text-base font-medium text-white">{label}</p>
            )}
            <Badge tone="info">{t('linkDcl.sdkBadge')}</Badge>
            <Badge tone={location.deploymentEntityId ? 'success' : 'neutral'}>
              {location.deploymentEntityId ? t('linkDcl.statusLive') : t('linkDcl.statusAwaitingDeploy')}
            </Badge>
          </div>
          <p className="mt-1 text-xs text-gray-400">
            {location.kind === 'parcels' && location.parcels.length > 0
              ? t('linkDcl.cardParcelsSub', { count: location.parcels.length })
              : t('linkDcl.cardWorldSub')}
          </p>
        </div>

        {canManage && (
          <div className="flex flex-wrap items-center gap-2">
            {location.kind === 'world' && location.adoptable && !layout && (
              <button type="button" onClick={adopt} disabled={busy !== null} className={secondaryBtn}>
                {busy === 'adopt' ? t('dcl.connecting') : t('linkDcl.letVirviDeployBtn')}
              </button>
            )}
            <ConfirmAction
              prompt={t('linkDcl.unlinkPrompt', { place: label })}
              confirmLabel={t('linkDcl.unlinkConfirm')}
              onConfirm={unlink}
              disabled={busy !== null}
              className="rounded-md bg-gray-800 px-3 py-1.5 text-xs font-medium text-red-300 hover:bg-gray-700 disabled:opacity-50"
            >
              {busy === 'unlink' ? t('linkDcl.unlinking') : t('linkDcl.unlinkBtn')}
            </ConfirmAction>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-gray-800 bg-gray-950 px-3 py-2 text-xs text-gray-300">
        <span>
          {t('linkDcl.codeHintBefore')}
          <code className="text-blue-300">await createVirvi()</code>
          {t('linkDcl.codeHintAfter')}
        </span>
        <button type="button" onClick={copySnippet} className="shrink-0 rounded bg-gray-800 px-2.5 py-1 text-xs text-gray-200 hover:bg-gray-700">
          {copied ? t('sceneEd.finish.copied') : t('sceneEd.finish.copy')}
        </button>
      </div>

      {location.kind === 'world' && location.worldName && canManage && (
        <MultiSceneWorldPanel sceneId={sceneId} setupId={location.id} world={location.worldName}
          saved={layout} onSaved={setLayout} />
      )}

      {error && <p className="text-xs text-red-300" role="alert">{error}</p>}
    </div>
  )
}
