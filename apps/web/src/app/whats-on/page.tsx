import { WhatsOnBoard } from '@/components/whats-on/WhatsOnBoard'

export const metadata = {
  title: "What's on in the metaverse",
  description: "Events on now and coming up across Decentraland, Second Life and other virtual worlds, in your time zone. Find one and go.",
  openGraph: { title: "What's on in the metaverse", description: 'Events on now and coming up across Decentraland, Second Life and other virtual worlds.' },
}

export default function Page() {
  return <WhatsOnBoard />
}
