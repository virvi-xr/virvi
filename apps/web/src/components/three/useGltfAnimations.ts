'use client'
import { useEffect, useRef } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import * as THREE from 'three'

/**
 * Auto-plays and loops every embedded glTF AnimationClip on `root` inside an R3F `<Canvas>`.
 * When `demand` is true (for `<Canvas frameloop="demand">`), calls `invalidate()` only while
 * active clips are playing so static scenes keep zero idle CPU overhead.
 */
export function useGltfAnimations(
  root: THREE.Object3D | null | undefined,
  animations: readonly THREE.AnimationClip[] | null | undefined,
  opts?: { demand?: boolean; playing?: boolean },
): void {
  const mixerRef = useRef<THREE.AnimationMixer | null>(null)
  const invalidate = useThree((s) => s.invalidate)
  const playing = opts?.playing ?? true
  const demand = opts?.demand ?? false

  useEffect(() => {
    if (!root || !animations || animations.length === 0) {
      mixerRef.current = null
      return
    }
    const mixer = new THREE.AnimationMixer(root)
    for (const clip of animations) {
      const action = mixer.clipAction(clip)
      action.setLoop(THREE.LoopRepeat, Infinity)
      action.play()
    }
    mixerRef.current = mixer
    if (demand && playing) invalidate()
    return () => {
      mixer.stopAllAction()
      mixer.uncacheRoot(root)
      if (mixerRef.current === mixer) mixerRef.current = null
    }
  }, [root, animations, demand, playing, invalidate])

  useFrame((_, delta) => {
    const mixer = mixerRef.current
    if (!mixer || !playing) return
    mixer.update(Math.min(delta, 0.1))
    if (demand) invalidate()
  })
}
