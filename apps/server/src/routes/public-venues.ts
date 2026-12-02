/**
 * Public Venues & Availability routes (IA-6 / LIV-265):
 * No authentication required; serves only `isListed === true` venues on live scenes with
 * anonymized booked time slots so `/cities` can display live availability.
 */
import type { FastifyInstance } from 'fastify'
import { getPublicVenueAvailability, listPublicVenues } from '../venues/public.js'

export default async function publicVenueRoutes(app: FastifyInstance) {
  app.get('/api/public/venues', async (_request, reply) => {
    return reply.send({ venues: await listPublicVenues() })
  })

  app.get<{ Params: { venueId: string } }>('/api/public/venues/:venueId/availability', async (request, reply) => {
    const venue = await getPublicVenueAvailability(request.params.venueId)
    if (!venue) return reply.status(404).send({ error: 'Venue not found' })
    return reply.send({ venue, bookedSlots: venue.upcomingBooked })
  })
}
