import type { HNode } from './sandbox.js'

/**
 * Decentraland's convention: a node or mesh named with `_collider` (case-insensitive)
 * is collision-only and is never drawn. Matches AR spaces (`Colliders.swift`) and web 3D previews.
 */
export function isColliderName(name: unknown): boolean {
  return typeof name === 'string' && name.toLowerCase().includes('_collider')
}

function geometryNameOf(node: HNode): unknown {
  const geom = node.geometry
  return geom && typeof geom === 'object' ? (geom as { name?: unknown }).name : undefined
}

/**
 * Removes Decentraland `_collider` nodes (and everything under them) from a loaded Hyperfy model tree
 * before it is mounted into the scene, so they don't render as solid blocks or intercept clicks.
 * Native Hyperfy physics collider nodes (`node.name === 'collider'`) are left untouched.
 */
export function stripColliders(root: HNode): number {
  let removed = 0
  const visit = (parent: HNode): void => {
    const raw = parent.children
    if (!Array.isArray(raw) || raw.length === 0) return
    // Copy before mutating because real Hyperfy Node.children is spliced in place by remove().
    const children = raw.slice()
    for (const child of children) {
      if (!child || typeof child !== 'object') continue
      // Native Hyperfy physics collider nodes (`props.node === 'collider'`) are already invisible.
      if (child.name === 'collider') continue
      if (isColliderName(child.id) || isColliderName(child.name) || isColliderName(geometryNameOf(child))) {
        child.active = false
        if (typeof parent.remove === 'function') {
          parent.remove(child)
        }
        removed++
      } else {
        visit(child)
      }
    }
  }
  visit(root)
  return removed
}
