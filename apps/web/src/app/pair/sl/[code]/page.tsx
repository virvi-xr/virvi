import SlPairClient from './client'

// Static export has one page for every Second Life pairing code; the client reads the real code from the address bar.
export async function generateStaticParams() {
  return [{ code: '_' }]
}

export default function Page() {
  return <SlPairClient />
}
