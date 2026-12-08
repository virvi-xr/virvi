/**
 * Pure helpers and types for the Design Studio shared prompt pool panel (LIV-159 phase 2).
 */

export type PoolKind = 'gift' | 'credit'
export type PoolLedgerAction = 'add' | 'spend' | 'give_back' | 'take_back' | 'return'

export interface StudioPoolContribution {
  id: string
  userId: string | null
  displayName: string | null
  kind: PoolKind
  amount: number
  remaining: number
  createdAt: string
  closedAt: string | null
}

export interface StudioPoolUsageRow {
  userId: string | null
  displayName: string | null
  used: number
}

export interface StudioPoolLedgerRow {
  id: string
  contributionId: string | null
  userId: string | null
  displayName: string | null
  kind: PoolKind
  action: PoolLedgerAction
  delta: number
  reason: string | null
  createdAt: string
}

export interface StudioPoolState {
  totalRemaining: number
  giftedRemaining: number
  creditRemaining: number
  contributions: StudioPoolContribution[]
  usageByMember: StudioPoolUsageRow[]
  ledger: StudioPoolLedgerRow[]
  myCredits: {
    gifted: number
    balance: number
  }
}

export const poolKindLabel = (kind: PoolKind): string =>
  kind === 'gift' ? 'Gifted prompts' : 'Bought prompts'

export const poolPersonName = (displayName: string | null | undefined): string =>
  displayName?.trim() || 'Someone'

export function poolLedgerLine(row: StudioPoolLedgerRow): string {
  const who = poolPersonName(row.displayName)
  const kindWord = row.kind === 'gift' ? 'gifted' : 'bought'
  const n = Math.abs(row.delta)
  const unit = n === 1 ? 'prompt' : 'prompts'
  switch (row.action) {
    case 'add':
      return `${who} added ${n} ${kindWord} ${unit}`
    case 'spend':
      return `${who} used 1 ${kindWord} prompt`
    case 'give_back':
      if (row.delta === 0) return `1 ${kindWord} prompt returned to ${who}`
      return `1 ${kindWord} prompt returned to the pool`
    case 'take_back':
      return `${who} took back ${n} ${kindWord} ${unit}`
    case 'return':
      if (row.reason === 'account_delete') return `${n} ${kindWord} ${unit} cleared (account deleted)`
      if (row.reason === 'archive') return `${n} ${kindWord} ${unit} returned to ${who} (design archived)`
      if (row.reason === 'leave') return `${n} ${kindWord} ${unit} returned to ${who} (left design)`
      if (row.reason === 'remove') return `${n} ${kindWord} ${unit} returned to ${who} (removed)`
      if (row.reason === 'demote') return `${n} ${kindWord} ${unit} returned to ${who} (changed to viewer)`
      return `${n} ${kindWord} ${unit} returned to ${who}`
  }
}

export function poolRefusal(err: { status?: number; body?: { error?: string; code?: string; message?: string } } | null | undefined): string {
  const code = err?.body?.code ?? err?.body?.error
  if (code === 'insufficient_prompts') return err?.body?.message || 'You do not have enough prompts of that kind.'
  if (code === 'archived') return 'This design is archived. Unarchive it before adding prompts.'
  if (code === 'nothing_to_take_back') return 'You have no unspent prompts left in this pool.'
  if (code === 'invalid_amount') return err?.body?.message || 'Enter a whole number of prompts.'
  if (code === 'paused' || err?.status === 403) return 'Your account cannot add prompts to this pool right now.'
  return err?.body?.message || 'Could not update the prompt pool.'
}
