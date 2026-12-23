import type { Metadata } from 'next'
import { WelcomeDropPublicClient } from './WelcomeDropPublicClient'

const title = 'Claim 100 MANA · Virvi Proof Welcome Drop'
const description =
  'First 50 verified Virvi Proof accounts automatically receive 100 Polygon MANA — gasless and on-chain. Verify an ETH/Polygon wallet + 1 proof (Discord 90d+, GitHub 90d+, custom domain, or 90d+ wallet/DCL NFT).'

export const metadata: Metadata = {
  title,
  description,
  openGraph: {
    type: 'website',
    siteName: 'Virvi Proof',
    title: 'Claim 100 MANA — Virvi Proof Welcome Drop',
    description,
    url: '/proof/welcome-drop/',
    images: [
      {
        url: '/api/proof/welcome-drop/og.png',
        width: 1200,
        height: 630,
        alt: 'Virvi Proof Welcome Drop: Claim 100 Polygon MANA for the first 50 verified accounts',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Claim 100 MANA — Virvi Proof Welcome Drop',
    description,
    images: ['/api/proof/welcome-drop/og.png'],
  },
}

export default function ProofWelcomeDropPage() {
  return <WelcomeDropPublicClient />
}
