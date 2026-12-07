import OpenMicClient from './client'

export function generateStaticParams() {
  return [{ sessionId: '_' }]
}

export default function OpenMicPage() {
  return <OpenMicClient />
}
