import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { loadLocaleCatalog, translate } from '@/lib/i18n/messages'

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

describe("a venue's public booking page (/venues/<link name>)", () => {
  it('is one exported page for every venue, outside the dashboard', () => {
    const page = source('./[slug]/page.tsx')
    expect(page).toContain("return [{ slug: '_' }]")
    expect(page).toContain("title: 'Book a venue'")
    expect(source('./[slug]/VenueLanding.tsx')).toContain('<VenueBookingPage />')
  })
  it('loads the venue by its link name and books through the signed-in API', () => {
    const client = source('../../components/cities/VenueBookingPage.tsx')
    expect(client).toContain('/api/public/venues/by-slug/')
    expect(client).toContain('api.bookVenue(')
    // Signed-out visitors and trials are sent to sign in, and come back to this venue
    expect(client).toContain('/signin?next=${encodeURIComponent(pagePath)}')
    expect(client).toContain('!!user && !user.trial')
  })
  it('is where the Cities page and the Venue tab send people to book', () => {
    expect(source('../../components/cities/RentableVenuesShowcase.tsx')).toContain('href={venuePageHref(v.slug)}')
    const tab = source('../(dashboard)/scenes/[sceneId]/SceneVenueTab.tsx')
    expect(tab).toContain('href={venuePageHref(venue.slug)}')
    expect(tab).toContain("t('sceneEd.venueCopyBookingLink')")
  })
  it('has its copy in English and Spanish', async () => {
    await loadLocaleCatalog('es')
    expect(translate('en', 'venuePage.signInCta')).toBe('Sign in to book')
    expect(translate('es', 'venuePage.signInCta')).toBe('Iniciar sesión para reservar')
    expect(translate('en', 'venuePage.ruleLength', { min: 1, max: 12 })).toBe('A booking lasts 1–12 hours.')
  })
})

describe("a booking's crew screen (LIV-341)", () => {
  it('opens from a booking for anyone who can manage crew, and calls the crew API', () => {
    const page = source('../(dashboard)/virvi-cities/page.tsx')
    expect(page).toContain("b.scopes.includes('crew')")
    expect(page).toContain('<BookingCrewPanel bookingId={b.id}')
    const panel = source('../../components/cities/BookingCrewPanel.tsx')
    for (const call of ['api.getBookingCrew(', 'api.addBookingCrew(', 'api.updateBookingCrew(', 'api.removeBookingCrew(']) {
      expect(panel, call).toContain(call)
    }
  })
  it('names every role and permission in English and Spanish', async () => {
    await loadLocaleCatalog('es')
    expect(translate('en', 'crew.roleCohost')).toBe('Co-host')
    expect(translate('es', 'crew.roleCohost')).toBe('Coanfitrión')
    expect(translate('en', 'crew.scopeCrew')).toBe('Manage crew')
    expect(translate('es', 'crew.add')).toBe('Agregar al equipo')
  })
})

describe('a booking just made shows as reserved', () => {
  it('both booking forms reload past the browser cache after booking', () => {
    const page = source('../../components/cities/VenueBookingPage.tsx')
    const showcase = source('../../components/cities/RentableVenuesShowcase.tsx')
    expect(page).toContain("fresh ? { cache: 'reload' } : undefined")
    expect(page).toContain('await load(true)')
    expect(showcase).toContain("fresh ? { cache: 'reload' } : undefined")
    expect(showcase).toContain('await loadVenues(true)')
  })
})

describe('host access to a booking preset', () => {
  it('links both confirmations directly to the booking even without a linked event', () => {
    for (const file of ['VenueBookingPage', 'RentableVenuesShowcase']) {
      const page = source(`../../components/cities/${file}.tsx`)
      expect(page).toContain('res.booking.id')
      expect(page).toContain('bookingPresetHref(confirmed.bookingId)')
      expect(page.indexOf('bookingPresetHref(confirmed.bookingId)')).toBeLessThan(page.indexOf('{confirmed.eventId &&'))
    }
  })
  it('routes each screen grant to its own editor from My bookings', () => {
    const page = source('../(dashboard)/virvi-cities/page.tsx')
    expect(page).toContain("b.scopes.includes('screens')")
    expect(page).toContain('bookingPresetHref(b.id)')
    expect(page).toContain("useSearchParams().get('booking')")
    expect(page).toContain('<BookingPresetEditor ')
  })
})
