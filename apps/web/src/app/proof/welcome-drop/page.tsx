import type { Metadata } from 'next'
import { WelcomeDropPublicClient } from './WelcomeDropPublicClient'

export const metadata: Metadata = {
  title: 'Virvi Proof Welcome Drop · 100 MANA on Polygon',
  description:
    'The first 50 verified Virvi Proof accounts automatically receive 100 MANA on Polygon — gasless, on-chain, and open to real community members.',
}

export default function ProofWelcomeDropPage() {
  return <WelcomeDropPublicClient />
}
