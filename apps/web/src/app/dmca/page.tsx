import type { Metadata } from 'next'
import DmcaClient from '@/components/dmca/DmcaClient'

export const metadata: Metadata = {
  title: 'IP & DMCA Policy',
  description: 'How to submit a DMCA copyright takedown notice or counter-notice on Virvi, and our repeat-infringer policy.',
}

const link = 'text-blue-400 underline underline-offset-2 hover:text-blue-300'

export default function DmcaPage() {
  return (
    <main className="min-h-screen bg-gray-950 px-4 py-12 sm:px-6">
      <article className="mx-auto max-w-3xl text-gray-300">
        <a href="/" className="text-sm text-gray-400 hover:text-white">← Back to Virvi</a>
        <h1 className="mt-6 text-3xl font-semibold tracking-tight text-white">IP &amp; DMCA Copyright Policy</h1>
        <p className="mt-2 text-sm text-gray-400">
          Livication LLC (&quot;Virvi&quot;) respects the intellectual property rights of creators and responds promptly to valid notices of alleged copyright infringement under the Digital Millennium Copyright Act (17 U.S.C. § 512). Also see our{' '}
          <a href="/terms/" className={link}>Terms of Service</a> and{' '}
          <a href="/privacy/" className={link}>Privacy Policy</a>.
        </p>

        <div className="mt-8">
          <DmcaClient />
        </div>
      </article>
    </main>
  )
}
