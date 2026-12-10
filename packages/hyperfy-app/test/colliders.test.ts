import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { isColliderName, stripColliders } from '../src/colliders.js'
import type { HNode } from '../src/sandbox.js'

function fakeNode(opts: { id?: string; name?: string; geometry?: { name?: string } | null } = {}): HNode {
  const n: HNode = {
    id: opts.id,
    name: opts.name ?? 'group',
    active: true,
    geometry: opts.geometry ?? null,
    position: new Vector3(),
    rotation: { set: () => {} },
    scale: new Vector3(1, 1, 1),
    children: [],
    add(child: HNode) {
      this.children!.push(child)
    },
    remove(child: HNode) {
      const i = this.children!.indexOf(child)
      if (i >= 0) this.children!.splice(i, 1)
    },
  }
  return n
}

describe('Decentraland collider stripping in Hyperfy', () => {
  it('matches Decentraland _collider naming case-insensitively, just like AR spaces', () => {
    expect(isColliderName('Wall_collider')).toBe(true)
    expect(isColliderName('box_Collider.001')).toBe(true)
    expect(isColliderName('Door_collider_box')).toBe(true)
    expect(isColliderName('Chair_collider_1')).toBe(true)
    expect(isColliderName('Collider')).toBe(false)
    expect(isColliderName('Chair')).toBe(false)
    expect(isColliderName('mesh')).toBe(false)
    expect(isColliderName('')).toBe(false)
    expect(isColliderName(undefined)).toBe(false)
    expect(isColliderName(null)).toBe(false)
  })

  it('removes _collider nodes, nested collider subtrees, and mesh-named colliders while preserving visible parts and native Hyperfy physics colliders', () => {
    const root = fakeNode({ id: '$root', name: 'group' })
    const chair = fakeNode({ id: 'Chair', name: 'group' })
    const seat = fakeNode({ id: 'Seat', name: 'mesh' })
    const colliderGroup = fakeNode({ id: 'Chair_collider', name: 'group' })
    const colliderMesh = fakeNode({ id: 'Primitive_0', name: 'mesh' })
    const byGeometry = fakeNode({ id: 'Node12', name: 'mesh', geometry: { name: 'Table_Collider' } })
    const nativeCollider = fakeNode({ id: 'Wall_collider', name: 'collider' })

    colliderGroup.add(colliderMesh)
    chair.add(seat)
    chair.add(colliderGroup)
    root.add(chair)
    root.add(byGeometry)
    root.add(nativeCollider)

    expect(stripColliders(root)).toBe(2)
    expect(root.children!.map((c) => c.id)).toEqual(['Chair', 'Wall_collider'])
    expect(chair.children!.map((c) => c.id)).toEqual(['Seat'])
    expect(colliderGroup.active).toBe(false)
    expect(byGeometry.active).toBe(false)
    expect(nativeCollider.active).toBe(true)
  })

  it('handles sibling colliders without skipping entries during mutation', () => {
    const root = fakeNode({ id: '$root', name: 'group' })
    root.add(fakeNode({ id: 'A_collider', name: 'mesh' }))
    root.add(fakeNode({ id: 'B_collider', name: 'mesh' }))
    root.add(fakeNode({ id: 'VisibleMesh', name: 'mesh' }))
    root.add(fakeNode({ id: 'C_collider', name: 'mesh' }))

    expect(stripColliders(root)).toBe(3)
    expect(root.children!.map((c) => c.id)).toEqual(['VisibleMesh'])
  })
})
