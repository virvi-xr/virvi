import type { Metadata } from 'next'
import { Suspense } from 'react'
import { WelcomeBackClient } from './WelcomeBackClient'

export const metadata: Metadata = {
  title: 'Welcome Back — A Personal Apology & Invitation | Virvi',
  description:
    'A personal apology to former VLM clients from Steven Williams (Also Known As Unknower): redeem 2 years of Virvi Scale free, plus a VIP invite and $500 travel reimbursement for the Virvi Launch Summit in Melbourne, FL.',
  robots: { index: false, follow: false },
}

export default function WelcomeBackPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-gray-950 text-gray-400 flex items-center justify-center">Loading invitation…</div>}>
      <WelcomeBackClient />
    </Suspense>
  )
}
