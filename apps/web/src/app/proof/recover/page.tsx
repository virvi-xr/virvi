import type { Metadata } from 'next'
import { RecoverIdentityClient } from './RecoverIdentityClient'

export const metadata: Metadata = {
  title: 'Recover Virvi Proof Identity · Lost All Devices',
  description:
    'Lost access to all your passkey devices? Use your 24-word recovery phrase or Offline Recovery Kit to initiate time-delayed recovery and enroll a new device.',
}

export default function ProofRecoverPage() {
  return <RecoverIdentityClient />
}
