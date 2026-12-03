import ProofProfileClient from './client'

export async function generateStaticParams() {
  return [{ handle: '_' }]
}

export const metadata = {
  title: 'Virvi Proof Identity Profile',
  description: 'Verify a persistent cryptographic identity, public signing keys, and SHA-384 continuity history on Virvi Proof.',
}

export default function ProofProfilePage() {
  return <ProofProfileClient />
}
