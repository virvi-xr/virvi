import { describe, it, expect } from 'vitest'
import { appLaunchCsv } from './app-launch-csv'

describe('appLaunchCsv', () => {
  it('lists each sign-up and defuses formula cells', () => {
    const csv = appLaunchCsv([{ id: '1', email: '=cmd@x.com', apps: ['quest', 'iphone'], createdAt: '2026-12-04T00:00:00.000Z', updatedAt: '2026-12-04T00:00:00.000Z' }])
    expect(csv).toBe("Email,Apps,Signed up,Updated\r\n'=cmd@x.com,quest iphone,2026-12-04T00:00:00.000Z,2026-12-04T00:00:00.000Z\r\n")
  })
})
