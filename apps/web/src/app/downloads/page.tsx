import type { Metadata } from 'next'
import { DownloadsLanding } from './DownloadsLanding'

export const metadata: Metadata = {
  title: 'Downloads',
  description: 'Virvi Manager for the Decentraland Creator Hub, the Virvi app for Hyperfy, and the Virvi AR apps for Meta Quest, iPhone and Apple Vision Pro.',
}

/** virvi.io/downloads: Virvi for Creator Hub and Hyperfy, and the AR apps to come. */
export default function DownloadsPage() {
  return <DownloadsLanding />
}
