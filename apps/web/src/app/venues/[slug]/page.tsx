import { VenueLanding } from './VenueLanding'

export async function generateStaticParams() {
  return [{ slug: '_' }]
}

// One exported page for every venue; the browser reads the link name from the address and loads that venue.
export const metadata = {
  title: 'Book a venue',
  description: 'See where a Virvi venue is live, when it is free, and book it for your event.',
}

/** virvi.io/venues/<link name>: one venue's public booking page, for anyone, signed in or not. */
export default function Page() {
  return <VenueLanding />
}
