import { WhatsOnEvent } from '@/components/whats-on/WhatsOnEvent'

export async function generateStaticParams() {
  return [{ id: '_' }]
}

// One exported page for every event; the server puts each event's own title and preview tags in (LIV-244).
export const metadata = {
  title: "An event on What's on",
  description: "An event on in a virtual world, on Virvi's What's on.",
}

export default function Page() {
  return <WhatsOnEvent />
}
