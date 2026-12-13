import { HoldersEligibilityClient } from './HoldersEligibilityClient'

export async function generateStaticParams() {
  return [{ slug: '_' }]
}

export const metadata = {
  title: 'Decentraland Item Eligibility Check · Virvi',
  description: 'Check whether your wallet qualifies for a Decentraland creator item holders or first-buyers snapshot.',
}

/** virvi.io/holders/<slug>: public read-only Decentraland eligibility page (LIV-332). */
export default function Page() {
  return <HoldersEligibilityClient />
}
