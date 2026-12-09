'use client'
import { BroadcastIcon, ChartIcon, CubeIcon, GiftIcon, LayersIcon, ScenesIcon } from '@/components/icons'
import { useI18n } from '@/lib/i18n/context'
import type { MessageKey } from '@/lib/i18n/messages'

const FEATURES: ReadonlyArray<{ Icon: typeof ScenesIcon; titleKey: MessageKey; textKey: MessageKey }> = [
  { Icon: ScenesIcon, titleKey: 'landing.features.sceneControl.title', textKey: 'landing.features.sceneControl.text' },
  { Icon: BroadcastIcon, titleKey: 'landing.features.streaming.title', textKey: 'landing.features.streaming.text' },
  { Icon: ChartIcon, titleKey: 'landing.features.analytics.title', textKey: 'landing.features.analytics.text' },
  { Icon: GiftIcon, titleKey: 'landing.features.events.title', textKey: 'landing.features.events.text' },
  { Icon: CubeIcon, titleKey: 'landing.features.inWorld.title', textKey: 'landing.features.inWorld.text' },
  { Icon: LayersIcon, titleKey: 'landing.features.multiWorld.title', textKey: 'landing.features.multiWorld.text' },
]

export function Features() {
  const { t } = useI18n()
  return (
    <section id="features" className="mx-auto max-w-6xl scroll-mt-6 px-4 py-14 sm:px-6">
      <h2 className="max-w-2xl text-3xl font-semibold tracking-tight text-white sm:text-4xl">{t('landing.features.heading')}</h2>
      <ul className="mt-10 grid gap-x-12 border-t border-gray-800 md:grid-cols-2">
        {FEATURES.map(({ Icon, titleKey, textKey }) => (
          <li key={titleKey} className="flex gap-4 border-b border-gray-800 py-6">
            <span className="mt-0.5 shrink-0 text-blue-300"><Icon size={24} /></span>
            <div>
              <h3 className="font-semibold text-white">{t(titleKey)}</h3>
              <p className="mt-1 max-w-md text-gray-400">{t(textKey)}</p>
            </div>
          </li>
        ))}
      </ul>
      <p className="mt-6 text-sm text-gray-500">
        {t('landing.features.alsoIncluded')}
      </p>
    </section>
  )
}
