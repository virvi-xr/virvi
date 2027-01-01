import type { Metadata } from 'next'
import ProofChatWorkspace from '@/components/proof/ProofChatWorkspace'

export const metadata: Metadata = {
  title: 'Encrypted Chat · Virvi Proof',
  description:
    'Zero-knowledge, hybrid post-quantum (X25519 + ML-KEM-768) end-to-end encrypted chat between verified Virvi Proof identities, with inline cryptographic Proof signatures.',
}

export default function ProofChatPage() {
  return <ProofChatWorkspace />
}
