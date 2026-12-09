'use client'
import { useI18n } from '@/lib/i18n/context'
import { useDialog } from '@/lib/use-dialog'
import { XSmallIcon } from './icons'
import { BrandMark } from './BrandMark'

/**
 * Collapsible slide-over navigation drawer for `< md` viewports (LIV-260).
 * Keeps keyboard focus trapped inside and restores it on close via `useDialog`.
 */
export function MobileNavDrawer({
  open,
  onClose,
  brandHref,
  children,
}: {
  open: boolean
  onClose: () => void
  brandHref: string
  children: React.ReactNode
}) {
  const { t } = useI18n()
  const ref = useDialog(open, onClose)
  if (!open) return null
  return (
    <div className="fixed inset-0 z-50 flex md:hidden" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="fixed inset-0 bg-black/70" aria-hidden="true" onClick={onClose} />
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label={t('ui.navigation')}
        className="relative z-10 flex h-full w-72 max-w-[85vw] flex-col border-r border-gray-800 bg-gray-950 shadow-2xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-gray-800 px-4 py-3.5">
          <BrandMark href={brandHref} />
          <button
            type="button"
            onClick={onClose}
            aria-label={t('ui.closeNavigation')}
            className="rounded-md p-1.5 text-gray-400 hover:bg-white/[0.05] hover:text-white"
          >
            <XSmallIcon size={18} />
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</div>
      </div>
    </div>
  )
}
