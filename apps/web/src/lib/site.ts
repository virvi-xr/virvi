/** Where "Advertise with Virvi" goes. Set to '/advertise' now that ad step 3 (self-serve buying) is live. */
export const ADVERTISE_PAGE: string | null = '/advertise'

/** Public links on the landing page. Docs are the server's own /docs/ unless NEXT_PUBLIC_DOCS_URL points elsewhere; Discord is null (and left out) until configured; privacy, terms, the Summit and the AR page are the app's own pages. */
export function siteLinks(
  env: { docs?: string; discord?: string } = { docs: process.env.NEXT_PUBLIC_DOCS_URL, discord: process.env.NEXT_PUBLIC_DISCORD_URL },
): { docs: string; privacy: string; terms: string; summit: string; ar: string; discord: string | null } {
  return {
    docs: env.docs || '/docs/',
    privacy: '/privacy/',
    terms: '/terms/',
    summit: '/summit/',
    ar: '/ar/',
    discord: env.discord || null,
  }
}
