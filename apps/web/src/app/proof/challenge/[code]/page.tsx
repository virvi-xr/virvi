import LiveChallengeClient from './client'

export async function generateStaticParams() {
  return [{ code: '_' }]
}

export const metadata = {
  title: 'Virvi Proof Live Challenge',
  description: 'Review and fulfill or independently verify a live Virvi Proof cryptographic challenge.',
}

export default function LiveChallengePage() {
  return <LiveChallengeClient />
}
