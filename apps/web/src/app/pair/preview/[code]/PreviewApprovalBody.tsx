'use client'

import type { PreviewRequestInfo } from '@/lib/api'
import { useI18n } from '@/lib/i18n/context'
import { shortWallet } from '@/lib/preview-editing'
import { PrimaryButton } from '@/components/ui'

/**
 * The request card: what the preview asks for and, when the account may, Allow and Cancel. An approve that failed
 * for a reason other than a gone request shows its error above the buttons, so the person can try again.
 */
export function PreviewApprovalBody({ info, busy, approveError, onAllow, onCancel }: {
  info: PreviewRequestInfo
  busy: boolean
  approveError: string | null
  onAllow: () => void
  onCancel: () => void
}) {
  const { t } = useI18n()
  return (
    <div className="mt-4 space-y-4 text-sm text-gray-300">
      <div className="space-y-1 rounded-lg border border-gray-800 bg-gray-950 p-3">
        {/* No name for an account that can't edit the scene: the server sends none */}
        {info.scene.name !== null && (
          <p><span className="text-gray-500">{t('pair.preview.sceneLabel')}</span> <strong className="text-white">{info.scene.name}</strong></p>
        )}
        {/* The label is text the preview reported (a folder name): plain text only, never a link or HTML */}
        <p className="break-words">{t('pair.preview.reportedBy', { label: info.label })}</p>
        <p><span className="text-gray-500">{t('pair.preview.walletLabel')}</span> <span className="font-mono text-xs text-white" title={info.wallet}>{shortWallet(info.wallet)}</span></p>
      </div>
      {info.reason === 'no_access' && (
        <p role="alert" className="text-amber-300">{t('pair.preview.noAccess')}</p>
      )}
      {info.reason === 'wallet_not_linked' && (
        <div role="alert" className="space-y-2 text-amber-300">
          <p>{t('pair.preview.walletNotLinked')}</p>
          <a href="/settings?tab=wallets" target="_blank" rel="noopener" className="inline-block rounded-md bg-gray-800 px-3 py-1.5 text-gray-100 hover:bg-gray-700">
            {t('pair.preview.linkWallet')}
          </a>
          <p className="text-xs text-gray-400">{t('pair.preview.linkWalletHint')}</p>
        </div>
      )}
      {info.canApprove && (
        <>
          <p>{t('pair.preview.explainer')}</p>
          {approveError && (
            <div role="alert" className="rounded-lg border border-red-800 bg-red-950/40 p-3 text-sm text-red-200">
              {approveError}
            </div>
          )}
          <div className="flex gap-2">
            <PrimaryButton type="button" disabled={busy} onClick={onAllow} className="flex-1 justify-center">
              {busy ? t('pair.preview.allowing') : t('pair.preview.allow')}
            </PrimaryButton>
            <button type="button" disabled={busy} onClick={onCancel} className="rounded-md bg-gray-800 px-4 py-2 text-sm hover:bg-gray-700">
              {t('pair.preview.cancel')}
            </button>
          </div>
        </>
      )}
    </div>
  )
}
