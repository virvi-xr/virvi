import type { Metadata } from 'next'
import { AboutClient } from './AboutClient'

export const metadata: Metadata = {
  title: 'About Virvi',
  description: 'Who makes Virvi: Livication LLC, founded by Steven A. Williams.',
}

// The company and the people behind Virvi. Token listings (Polygonscan) ask for the team to be shown with links to
// their professional profiles; keep this factual and in step with the founder's own sites.
export default function AboutPage() {
  return (
    <main className="min-h-screen bg-gray-950 px-4 py-12 sm:px-6">
      <AboutClient />
    </main>
  )
}
