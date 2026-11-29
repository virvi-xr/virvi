import { Suspense } from 'react'
import ScanAttendees from './client'

export default function Page() {
  return <Suspense><ScanAttendees /></Suspense>
}
