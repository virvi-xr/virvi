import { Suspense } from 'react'
import ClaimWithCode from './client'

export const metadata = { title: 'Claim your BEAT · Virvi' }

export default function Page() {
  return <Suspense><ClaimWithCode /></Suspense>
}
