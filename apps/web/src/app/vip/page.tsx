import { Suspense } from 'react'
import type { Metadata } from 'next'
import { WelcomeBackClient } from '../welcome-back/WelcomeBackClient'

export const metadata: Metadata = {
  title: 'Personal VIP Invitation — Virvi',
  description:
    'A personal founder invitation from Steven Williams (Also Known As Unknower): claim complimentary Virvi Scale access and a confirmed VIP seat at the Virvi Launch Summit in Melbourne, FL.',
  robots: { index: false, follow: false },
}

export default function VipInvitePage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-gray-950 text-sm text-gray-400">
          Loading your VIP invitation…
        </div>
      }
    >
      <WelcomeBackClient defaultKind="vip_invite" />
    </Suspense>
  )
}
