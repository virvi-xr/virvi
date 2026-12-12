/**
 * Public Venues & Availability routes (IA-6 / LIV-265):
 * No authentication required; serves only `isListed === true` venues on live scenes with
 * anonymized booked time slots so `/cities` can display live availability.
 */
import type { FastifyInstance } from 'fastify'
import { getPublicVenueAvailability, getPublicVenueBySlug, listPublicVenues } from '../venues/public.js'

export default async function publicVenueRoutes(app: FastifyInstance) {
  const limit = { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }

  app.get('/api/public/venues', limit, async (_request, reply) => {
    reply.header('Cache-Control', 'public, max-age=60')
    return reply.send({ venues: await listPublicVenues() })
  })

  // One listed venue by its link name, for its public booking page (/venues/<slug>)
  app.get<{ Params: { slug: string } }>('/api/public/venues/by-slug/:slug', limit, async (request, reply) => {
    const venue = await getPublicVenueBySlug(request.params.slug)
    if (!venue) return reply.status(404).send({ error: 'Venue not found' })
    reply.header('Cache-Control', 'public, max-age=60')
    return reply.send({ venue })
  })

  app.get<{ Params: { venueId: string } }>('/api/public/venues/:venueId/availability', limit, async (request, reply) => {
    const venue = await getPublicVenueAvailability(request.params.venueId)
    if (!venue) return reply.status(404).send({ error: 'Venue not found' })
    reply.header('Cache-Control', 'public, max-age=60')
    return reply.send({ venue, bookedSlots: venue.upcomingBooked })
  })
}
