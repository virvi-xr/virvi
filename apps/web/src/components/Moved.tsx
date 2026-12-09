'use client'
import Link from 'next/link'
import { useI18n } from '@/lib/i18n/context'
import { useMovedTo } from '@/lib/redirect'

/** A moved page's old address: forwards to `to` (keeping query and hash), with a link for when that doesn't happen. */
export function Moved({ to, label }: { to: string; label: string }) {
  const { t } = useI18n()
  useMovedTo(to)
  return (
    <p className="p-6 text-sm text-gray-400">
      {t('ui.movedTo')} <Link href={to} className="text-blue-400 hover:text-blue-300">{label}</Link>.
    </p>
  )
}
