import type { Metadata } from 'next'
import { Inter, JetBrains_Mono } from 'next/font/google'
import '@/styles/globals.css'
import { AuthProvider } from '@/lib/auth'
import { I18nProvider } from '@/lib/i18n/context'
import { SignUpSheet } from '@/components/SignUpSheet'
import { BrandingHead } from '@/components/BrandingHead'
import { ErrorReporting } from '@/components/ErrorReporting'
import { ErrorPrompts } from '@/components/ErrorPrompts'
import { CookieConsentBanner } from '@/components/CookieConsentBanner'
import { ContinuityWarningBanner } from '@/components/ContinuityWarningBanner'

const inter = Inter({ subsets: ['latin', 'latin-ext', 'cyrillic'], variable: '--font-inter', display: 'swap' })
const mono = JetBrains_Mono({ subsets: ['latin', 'latin-ext', 'cyrillic'], variable: '--font-jetbrains-mono', display: 'swap' })

const description =
  'Spatial worlds, live Decentraland venues, NFT holder allowlists, giveaways, and cryptographic identity verification with Virvi Proof.'

export const metadata: Metadata = {
  metadataBase: new URL('https://virvi.io'),
  title: { default: 'Virvi', template: '%s · Virvi' },
  description,
  icons: { icon: [{ url: '/favicon.ico', sizes: '32x32' }, { url: '/virvi-symbol.svg', type: 'image/svg+xml' }], apple: '/apple-touch-icon.png' },
  manifest: '/site.webmanifest',
  openGraph: {
    type: 'website',
    title: 'Virvi — Spatial Worlds, Live Venues & Cryptographic Identity',
    description,
    siteName: 'Virvi',
    images: [{ url: '/og.png', width: 1200, height: 630, alt: 'Virvi — Spatial Worlds, Live Venues & Cryptographic Identity' }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Virvi — Spatial Worlds, Live Venues & Cryptographic Identity',
    description,
    images: ['/og.png'],
  },
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${mono.variable}`}>
      <body className="bg-gray-950 font-sans text-white antialiased">
        <BrandingHead />
        <ContinuityWarningBanner />
        <AuthProvider><I18nProvider><ErrorReporting />{children}<SignUpSheet /><ErrorPrompts /><CookieConsentBanner /></I18nProvider></AuthProvider>
      </body>
    </html>
  )
}
