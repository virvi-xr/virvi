'use client'
import { Moved } from '@/components/Moved'

/** Canonical Rewards route alias (LIV-260): forwards to `/drops` while keeping query and hash. */
export default function RewardsAliasPage() {
  return <Moved to="/drops" label="Rewards" />
}
