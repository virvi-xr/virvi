'use client'
// Shows what code is actually live on Decentraland (Virvi runtime version, custom Scene Code, or Creator Hub/imported code).
import Link from 'next/link'
import type { DclLiveStatus } from '@/lib/api'

function shortEntity(id: string): string {
  return id.length > 18 ? `${id.slice(0, 10)}…${id.slice(-6)}` : id
}

export function LiveStatusLine({ liveStatus }: { liveStatus: DclLiveStatus | null | undefined }) {
  if (!liveStatus) return null

  return (
    <div className="rounded-md border border-gray-800 bg-gray-950/60 px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-gray-400">Live on Decentraland</span>
        {liveStatus.entityId && (
          <span className="font-mono text-gray-500" title={liveStatus.entityId}>
            {shortEntity(liveStatus.entityId)}
          </span>
        )}
      </div>

      {!liveStatus.reachable ? (
        <p className="mt-1 text-gray-400">Couldn&apos;t read live status from Decentraland right now.</p>
      ) : liveStatus.codeSource === 'virvi_runtime' ? (
        <p className={`mt-1 ${liveStatus.runtimeBehind ? 'text-yellow-200' : 'text-green-300'}`}>
          Virvi runtime v{liveStatus.liveRuntime}
          {liveStatus.runtimeBehind
            ? ` · v${liveStatus.latestRuntime} update available — click Redeploy now to upgrade.`
            : ' (latest)'}
        </p>
      ) : liveStatus.codeSource === 'custom_code' ? (
        <div className="mt-1 space-y-0.5">
          <p className="text-blue-200">
            Custom Scene Code v{liveStatus.customCodeVersion}
            {liveStatus.liveRuntime != null ? ` · runtime v${liveStatus.liveRuntime}` : ''}
          </p>
          <p className="text-gray-400">
            Managed from the Code tab. Redeploy keeps your custom code unless you rebuild or switch back to the built-in runtime.
          </p>
        </div>
      ) : liveStatus.codeSource === 'creator_hub' ? (
        <div className="mt-1 space-y-1">
          <p className="text-yellow-200">Creator Hub / imported scene code</p>
          <p className="text-gray-400">
            Virvi leaves your Creator Hub or imported code untouched on Redeploy. To update the Virvi HUD or SDK here, update{' '}
            <code className="text-gray-300">@virvixr/dcl</code> or download the latest Virvi Manager item from{' '}
            <Link href="/downloads/" className="text-blue-400 underline hover:text-blue-300">Downloads</Link>{' '}
            and redeploy from Creator Hub or Import.
          </p>
        </div>
      ) : liveStatus.codeSource === 'empty' ? (
        <p className="mt-1 text-gray-400">No scene is live at this location yet.</p>
      ) : (
        <p className="mt-1 text-gray-400">Live scene source could not be determined.</p>
      )}

      {liveStatus.matchesRecordedEntity === false && (
        <p className="mt-1 text-yellow-200">
          Live entity differs from Virvi&apos;s last deploy (changed outside Virvi).
        </p>
      )}
    </div>
  )
}
