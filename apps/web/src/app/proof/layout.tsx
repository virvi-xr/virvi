import type { Metadata } from 'next'

const title = 'Virvi Proof · Cryptographic Identity Verification'
const description =
  'Free, open-source cryptographic identity verification. Anchor your wallet, Discord, GitHub, X, and domain to passkeys & hardware keys — with post-quantum ML-DSA signing and Silent Duress Protection.'

export const metadata: Metadata = {
  title,
  description,
  openGraph: {
    type: 'website',
    siteName: 'Virvi Proof',
    title: 'Virvi Proof — Cryptographic Identity Anyone Can Verify',
    description,
    url: '/proof/',
    images: [
      {
        url: '/api/proof/og/landing.png',
        width: 1200,
        height: 630,
        alt: 'Virvi Proof cryptographic identity verification card',
      },
    ],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'Virvi Proof — Cryptographic Identity Anyone Can Verify',
    description,
    images: ['/api/proof/og/landing.png'],
  },
}

export default function ProofSectionLayout({ children }: { children: React.ReactNode }) {
  return children
}
