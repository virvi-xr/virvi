'use client'
import { Moved } from '@/components/Moved'

/** Canonical Spaces route alias (LIV-260): forwards to `/scenes` while keeping query and hash. */
export default function SpacesAliasPage() {
  return <Moved to="/scenes" label="Spaces" />
}
