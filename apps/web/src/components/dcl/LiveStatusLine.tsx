'use client'
// Shows what code is actually live on Decentraland (Virvi runtime version, custom Scene Code, or Creator Hub/imported code).
import Link from 'next/link'
import type { DclLiveStatus } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'

function shortEntity(id: string): string {
  return id.length > 18 ? `${id.slice(0, 10)}…${id.slice(-6)}` : id
}

export function LiveStatusLine({ liveStatus }: { liveStatus: DclLiveStatus | null | undefined }) {
  const { t } = useI18n()
  if (!liveStatus) return null

  return (
    <div className="rounded-md border border-gray-800 bg-gray-950/60 px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-gray-400">{t('dcl.liveOnDcl')}</span>
        {liveStatus.entityId && (
          <span className="font-mono text-gray-500" title={liveStatus.entityId}>
            {shortEntity(liveStatus.entityId)}
          </span>
        )}
      </div>

      {!liveStatus.reachable ? (
        <p className="mt-1 text-gray-400">{t('dcl.liveUnreachable')}</p>
      ) : liveStatus.codeSource === 'virvi_runtime' ? (
        <p className={`mt-1 ${liveStatus.runtimeBehind ? 'text-yellow-200' : 'text-green-300'}`}>
          {t('dcl.runtimeVersion', { version: String(liveStatus.liveRuntime ?? '') })}
          {liveStatus.runtimeBehind
            ? t('dcl.runtimeBehind', { latest: String(liveStatus.latestRuntime ?? '') })
            : t('dcl.runtimeLatest')}
        </p>
      ) : liveStatus.codeSource === 'custom_code' ? (
        <div className="mt-1 space-y-0.5">
          <p className="text-blue-200">
            {t('dcl.customCodeVer', { version: String(liveStatus.customCodeVersion ?? '') })}
            {liveStatus.liveRuntime != null ? t('dcl.runtimeSuffix', { version: String(liveStatus.liveRuntime) }) : ''}
          </p>
          <p className="text-gray-400">
            {t('dcl.customCodeNote')}
          </p>
        </div>
      ) : liveStatus.codeSource === 'creator_hub' ? (
        <div className="mt-1 space-y-1">
          <p className="text-yellow-200">{t('dcl.creatorHubTitle')}</p>
          <p className="text-gray-400">
            {t('dcl.creatorHubBefore')}
            <code className="text-gray-300">@virvixr/dcl</code>
            {t('dcl.creatorHubMid')}
            <Link href="/downloads/" className="text-blue-400 underline hover:text-blue-300">{t('dcl.downloadsLink')}</Link>
            {t('dcl.creatorHubAfter')}
          </p>
        </div>
      ) : liveStatus.codeSource === 'empty' ? (
        <p className="mt-1 text-gray-400">{t('dcl.emptyLocation')}</p>
      ) : (
        <p className="mt-1 text-gray-400">{t('dcl.unknownSource')}</p>
      )}

      {liveStatus.matchesRecordedEntity === false && (
        <p className="mt-1 text-yellow-200">
          {t('dcl.differsFromDeploy')}
        </p>
      )}
    </div>
  )
}
