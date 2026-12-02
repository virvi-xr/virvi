'use client'
import { Moved } from '@/components/Moved'

/** Canonical Library route alias (LIV-260): forwards to `/media` while keeping query and hash. */
export default function LibraryAliasPage() {
  return <Moved to="/media" label="Library" />
}
