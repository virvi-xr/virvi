import PreviewPairClient from './client'

// Static export has one page for every local preview request code; the client reads the real code from the address bar.
export async function generateStaticParams() {
  return [{ code: '_' }]
}

export default function Page() {
  return <PreviewPairClient />
}
