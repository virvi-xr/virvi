import type { Metadata } from 'next'
import SubmitEventClient from './client'

export const metadata: Metadata = {
  title: "Submit an event — What's on in the metaverse",
  description: "Add your metaverse, VR, livestream, or in-person event to Virvi's What's On calendar across Decentraland, Hyperfy, Second Life, VRChat, Resonite, and more.",
}

export default function SubmitEventPage() {
  return <SubmitEventClient />
}
