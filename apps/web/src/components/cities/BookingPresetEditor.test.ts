import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { DCL_STREAM_SRC, validBookingSource } from '@virvixr/shared'
import { bookingChanges, bookingPresetHref, type BookingElement, type BookingPreset } from '@/lib/booking-preset'
import { loadLocaleCatalog, translate } from '@/lib/i18n/messages'
import { BookingPresetPanel } from './BookingPresetEditor'

// Rendering and choosing fields must not issue a write. Only the explicit Save handler needs the API.
vi.mock('@/lib/api', () => ({ useApi: () => ({}) }))

const video: BookingElement = { id: 'v', type: 'video', name: 'Garden stage', liveSrc: 'https://example.org/stream', enableLiveStream: true }
const image: BookingElement = { id: 'i', type: 'image', name: 'Lobby poster', textureSrc: 'https://example.org/poster.jpg' }
const preset: BookingPreset = {
  id: 'clone', title: 'Opening night', venueName: 'Aurora Gardens', active: false,
  startsAt: '2027-02-04T20:00:00Z', endsAt: '2027-02-04T22:00:00Z',
  liveFrom: '2027-02-04T19:00:00Z', liveUntil: '2027-02-04T22:15:00Z',
  elements: [video, image],
}
const render = (overrides: Partial<BookingPreset> = {}) => renderToStaticMarkup(createElement(BookingPresetPanel, {
  bookingId: 'reservation', preset: { ...preset, ...overrides }, onSaved: vi.fn(),
}))

describe('Booking preset', () => {
  it('targets the reservation, even for a second booking at the same venue', () => {
    expect(bookingPresetHref('a/b')).toBe('/virvi-cities/?booking=a%2Fb')
    expect(bookingPresetHref('first')).not.toBe(bookingPresetHref('second'))
  })
  it('shows the booking, its activation and return, with separate explicit saves', () => {
    const html = render()
    for (const text of ['Opening night', 'Aurora Gardens', 'Preparing', 'returns to its default preset', 'Garden stage',
      'Lobby poster', 'Use Decentraland stream', 'Stream enabled', 'My Library']) expect(html).toContain(text)
    expect(html.match(/<button [^>]*disabled=""[^>]*>Save<\/button>/g)).toHaveLength(2)
    expect(html).not.toContain('/scenes')
  })
  it('uses the actual live status and offers controls only for the returned elements', () => {
    const html = render({ active: true, elements: [video] })
    expect(html).toContain('Live at the venue')
    expect(html).toContain('immediately')
    expect(html).not.toContain('My Library')
    expect(render({ elements: [image] })).not.toContain('Stream enabled')
    expect(render({ elements: [] })).toContain('shared any screens or images')
  })
  it('only includes changed fields for that type of media', () => {
    expect(bookingChanges(video, video.liveSrc, true)).toBeNull()
    expect(bookingChanges(video, video.liveSrc, false)).toEqual({ enableLiveStream: false })
    expect(bookingChanges(video, DCL_STREAM_SRC, true)).toEqual({ liveSrc: DCL_STREAM_SRC })
    expect(bookingChanges(video, DCL_STREAM_SRC, false)).toEqual({ liveSrc: DCL_STREAM_SRC, enableLiveStream: false })
    expect(bookingChanges(image, image.textureSrc, true)).toBeNull()
    expect(bookingChanges(image, ' https://example.org/new.png ', true)).toEqual({ textureSrc: 'https://example.org/new.png' })
  })
  it('accepts HTTPS sources and only permits the Decentraland shortcut for a video', () => {
    expect(validBookingSource('video', DCL_STREAM_SRC)).toBe(true)
    expect(validBookingSource('image', DCL_STREAM_SRC)).toBe(false)
    for (const type of ['image', 'video'] as const) {
      expect(validBookingSource(type, 'https://example.org/file')).toBe(true)
      for (const value of ['', 'http://example.org/file', 'https:///empty', 'https://example.org/white space', 'livekit-video://other', 'https://user:pass@example.org', 'https://example.org/' + 'a'.repeat(4096)]) {
        expect(validBookingSource(type, value)).toBe(false)
      }
    }
  })
  it('explains the return to the venue default in Spanish', async () => {
    await loadLocaleCatalog('es')
    expect(translate('es', 'bookingPreset.edit')).toBe('Editar preset')
    expect(translate('es', 'bookingPreset.restore', { until: '1 mar' })).toContain('preset predeterminado el 1 mar')
  })
})
