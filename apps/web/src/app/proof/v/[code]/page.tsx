import ShortProofVerifyClient from './client'

export async function generateStaticParams() {
  return [{ code: '_' }]
}

export const metadata = {
  title: 'Verify Virvi Proof',
  description: 'Independently verify a Virvi Proof cryptographic identity artifact in your browser.',
}

export default function ShortProofVerifyPage() {
  return <ShortProofVerifyClient />
}
