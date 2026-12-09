'use client'
import { BEAT_CHAIN_INFO } from '@virvixr/shared'
import { useI18n } from '@/lib/i18n/context'
import type { ContractInfo } from '@/lib/transparency'

const link = 'text-blue-400 underline underline-offset-2 hover:text-blue-300'

/** The smart contracts Virvi uses (BEATs, LIV-11): each with its page on Polygonscan and its source in the repo. */
export function Contracts({ contracts }: { contracts: ContractInfo[] }) {
  const { t } = useI18n()
  if (contracts.length === 0) return <p className="text-gray-400">{t('transparency.contractsNone')}</p>
  return (
    <ul className="space-y-3">
      {contracts.map((c) => (
        <li key={c.chain} className="rounded-lg border border-gray-800 bg-gray-900 p-3 text-sm">
          <p className="font-medium text-white">{t('transparency.contractsChainTitle', { chain: BEAT_CHAIN_INFO[c.chain]?.label ?? c.chain })}</p>
          <p className="mt-1 min-w-0 break-all font-mono text-xs text-gray-300">{c.address}</p>
          <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            <a href={c.explorerUrl} className={link}>{t('transparency.contractsPolygonscan')}</a>
            <a href={c.sourceUrl} className={link}>
              {c.deployedCommit
                ? t('transparency.contractsSourceDeployed', { commit: c.deployedCommit.slice(0, 8) })
                : t('transparency.contractsSource')}
            </a>
          </p>
          {!c.deployedCommit && <p className="mt-1 text-xs text-gray-400">{t('transparency.contractsNoCommit')}</p>}
        </li>
      ))}
    </ul>
  )
}
