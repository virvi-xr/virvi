'use client'
import { useState } from 'react'
import { useI18n } from '@/lib/i18n/context'

/** A shortened wallet address (full on hover) with a Copy button. */
export function CopyWallet({ wallet }: { wallet: string }) {
  const { t } = useI18n()
  const [copied, setCopied] = useState(false)
  return (
    <span className="inline-flex items-center gap-2">
      <span className="font-mono text-xs text-gray-400" title={wallet}>{`${wallet.slice(0, 6)}…${wallet.slice(-4)}`}</span>
      <button type="button" aria-label={t('sceneEd.copyWalletAria', { wallet })} className="text-xs text-orange-400 hover:underline"
        onClick={() => { navigator.clipboard?.writeText(wallet).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }).catch(() => {}) }}>
        {copied ? t('sceneEd.copied') : t('sceneEd.copy')}
      </button>
    </span>
  )
}
