import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { editableSpawn, parseSpawn, spawnErrorKey, SpawnPointPanel } from './SpawnPointPanel'

vi.mock('@/lib/i18n/context', () => ({ useI18n: () => ({
  t: (key: string, vars?: { x: number; z: number }) => vars ? `${key} ${vars.x},${vars.z}` : key,
}) }))

const plot = { base: '8,-2', parcels: ['7,-2', '8,-2', '9,-2', '8,-1'] }
const dest = {
  ownerUserId: 'owner', adopted: false, lastEntityId: 'today',
  spawn: { x: 15.25, y: 0, z: 4.5, editedFor: 'today' },
}
const live = {
  codeSource: 'virvi_runtime' as const, matchesRecordedEntity: true,
  managedSpawn: { x: 8, y: 0, z: 1 },
}

describe('World spawn point', () => {
  it('uses exact local metres, including internal edges and plots west of the base', () => {
    expect(parseSpawn(plot, '15.25', '4.5')).toEqual({ x: 15.25, z: 4.5 })
    expect(parseSpawn(plot, '-16', '0')).toEqual({ x: -16, z: 0 })
    expect(parseSpawn(plot, '0', '16')).toEqual({ x: 0, z: 16 })
  })

  it('rejects holes, external edges, missing coordinates and non-finite values', () => {
    for (const [x, z] of [['16', '16'], ['32', '1'], ['0', '-0.01'], ['-16.01', '0'],
      ['', '0'], ['0', ' '], ['NaN', '0'], ['0', 'Infinity']]) {
      expect(parseSpawn(plot, x, z)).toBeNull()
    }
  })

  it('distinguishes staged coordinates from the current deployment and ignores expired edits', () => {
    expect(editableSpawn(dest, live, 'owner', true)).toEqual({ current: dest.spawn, live: live.managedSpawn, staged: true })
    expect(editableSpawn({ ...dest, lastEntityId: 'tomorrow' }, live, 'owner', true))
      .toEqual({ current: live.managedSpawn, live: live.managedSpawn, staged: false })
    expect(editableSpawn({ ...dest, spawn: null }, live, 'owner', true)?.current).toEqual(live.managedSpawn)
  })

  it('restricts controls to the owner with full access to a matching, managed World', () => {
    expect(editableSpawn(dest, live, 'other', true)).toBeNull()
    expect(editableSpawn(dest, live, 'owner', false)).toBeNull()
    expect(editableSpawn(dest, null, 'owner', true)).toBeNull()
    for (const override of [{ adopted: true }, { kind: 'parcels' as const }, { pendingImportId: 'i' }, { lastEntityId: null }]) {
      expect(editableSpawn({ ...dest, ...override }, live, 'owner', true)).toBeNull()
    }
    for (const override of [{ matchesRecordedEntity: false }, { plotOutOfDate: true }, { managedSpawn: null },
      { codeSource: 'creator_hub' as const }, { codeSource: 'custom_code' as const }]) {
      expect(editableSpawn(dest, { ...live, ...override }, 'owner', true)).toBeNull()
    }
  })

  it('prefills both fields, shows the live point and disables unchanged submissions', () => {
    const html = renderToStaticMarkup(createElement(SpawnPointPanel, {
      plot, current: dest.spawn, live: live.managedSpawn, disabled: false, saving: false, onSave: vi.fn(),
    }))
    expect(html).toContain('worldSpawn.live 8,1')
    expect(html).toContain('value="15.25"')
    expect(html).toContain('value="4.5"')
    expect(html).toMatch(/<button type="submit" disabled/)
  })

  it('offers actionable errors for conflicting writes and invalid coordinates', () => {
    expect(spawnErrorKey('destination_changed')).toBe('worldSpawn.changed')
    expect(spawnErrorKey('spawn_out_of_bounds')).toBe('worldSpawn.invalid')
    expect(spawnErrorKey('deploy_in_progress')).toBe('worldSpawn.busy')
    expect(spawnErrorKey(null)).toBe('worldSpawn.failed')
  })
})
