export type AdminCostCategory =
  | 'infrastructure'
  | 'ai'
  | 'storage_email'
  | 'blockchain'
  | 'domains_licenses'
  | 'payment_fees'
  | 'contractors'
  | 'marketing'
  | 'other'

export type AdminCostCadence = 'monthly' | 'annual' | 'one_time'

export const COST_CATEGORY_OPTIONS: Array<{ value: AdminCostCategory; label: string }> = [
  { value: 'infrastructure', label: 'Infrastructure & Hosting' },
  { value: 'ai', label: 'AI & LLM Usage' },
  { value: 'storage_email', label: 'Storage, CDN & Email' },
  { value: 'blockchain', label: 'Blockchain & RPC Gas' },
  { value: 'domains_licenses', label: 'Domains & Licenses' },
  { value: 'payment_fees', label: 'Payment Processing Fees' },
  { value: 'contractors', label: 'Contractors & Creators' },
  { value: 'marketing', label: 'Marketing & Events' },
  { value: 'other', label: 'Other Operating Costs' },
]

export const COST_CADENCE_LABELS: Record<AdminCostCadence, string> = {
  monthly: 'Monthly',
  annual: 'Annual (÷12)',
  one_time: 'One-time',
}

export interface AdminCostEntryView {
  id: string
  name: string
  vendor: string
  category: AdminCostCategory
  cadence: AdminCostCadence
  amountCents: number
  monthlyCentsForSelectedMonth: number
  appliesToSelectedMonth: boolean
  startMonth: string
  endMonth: string | null
  notes: string
  active: boolean
  createdAt: string
  updatedAt: string
}

export interface MonthlyBucketSummary {
  month: string
  studioPaidAiCents: number
  studioTrialAiCents: number
  assistantAiCents: number
  variableAiCents: number
  vendorLedgerCents: number
  paymentFeesCents: number
  r2EstimatedCents: number
  totalCostCents: number
  studioRevenueCents: number
  beatRevenueCents: number
  contractsRevenueCents: number
  subscriptionMrrCents: number
  totalRevenueCents: number
  netCents: number
}

export interface LiveVendorSignals {
  stripe: {
    configured: boolean
    grossCents: number | null
    feesCents: number | null
    refundsCents: number | null
    netCents: number | null
    transactionCount: number | null
    error?: string
  }
  railway: {
    configured: boolean
    estimatedMonthlyCents: number | null
    projectName: string | null
    error?: string
  }
  relayerWallets: Array<{
    chain: 'polygon' | 'base'
    symbol: string
    address: string | null
    balanceFormatted: string | null
    lowBalance: boolean
    error?: string
  }>
}

export interface TopAiUserSpend {
  userId: string
  displayName: string
  email: string | null
  role: string
  tier: string
  paidViaStripe: boolean
  studioAiCents: number
  studioPrompts: number
  assistantAiCents: number
  assistantMessages: number
  assistantTokensIn: number
  assistantTokensOut: number
  totalAiCents: number
  studioRevenueCents: number
  netCents: number
}

export interface AdminMonthlyCostsReport {
  month: string
  generatedAt: string
  summary: MonthlyBucketSummary & {
    studioPrompts: number
    assistantMessages: number
    assistantTokensIn: number
    assistantTokensOut: number
    activePaidSubscriptions: number
    subscriptionsByTier: Record<string, number>
  }
  unitEconomics: {
    studioMarginCents: number
    assistantVsMrrCents: number
  }
  footprint: {
    r2StorageBytes: number
    r2StorageGb: number
    r2EstimatedMonthlyCents: number
    runningHyperfyWorlds: number
    streamingSessionsCount: number
    streamingHours: number
  }
  categories: Array<{
    category: AdminCostCategory
    label: string
    autoCents: number
    ledgerCents: number
    totalCents: number
  }>
  autoLineItems: Array<{
    id: string
    name: string
    vendor: string
    category: AdminCostCategory
    amountCents: number
    detail: string
  }>
  topAiUsers: TopAiUserSpend[]
  entries: AdminCostEntryView[]
  trend: MonthlyBucketSummary[]
  live: LiveVendorSignals | null
}

/** One-click presets matching Virvi's actual production stack so filling in vendor bills takes seconds. */
export const VIRVI_COST_PRESETS: Array<{
  label: string
  name: string
  vendor: string
  category: AdminCostCategory
  cadence: AdminCostCadence
  defaultUsd: string
  notes: string
}> = [
  {
    label: 'Railway',
    name: 'Railway (virvi-server + Postgres)',
    vendor: 'Railway',
    category: 'infrastructure',
    cadence: 'monthly',
    defaultUsd: '25',
    notes: 'Main API, web dashboard & Postgres hosting',
  },
  {
    label: 'Fly.io Streaming',
    name: 'Fly.io Streaming Server (live.virvi.io)',
    vendor: 'Fly.io',
    category: 'infrastructure',
    cadence: 'monthly',
    defaultUsd: '65',
    notes: 'performance-2x machine + dedicated IPv4 for RTMP/HLS',
  },
  {
    label: 'Fly.io Worlds & Workers',
    name: 'Fly.io Worlds Router, PG & Studio Workers',
    vendor: 'Fly.io',
    category: 'infrastructure',
    cadence: 'monthly',
    defaultUsd: '20',
    notes: 'Worlds router, worlds Postgres & on-demand worker compute',
  },
  {
    label: 'Cloudflare',
    name: 'Cloudflare R2 / DNS / Turnstile',
    vendor: 'Cloudflare',
    category: 'storage_email',
    cadence: 'monthly',
    defaultUsd: '5',
    notes: 'Object storage & DNS',
  },
  {
    label: 'Resend Email',
    name: 'Resend Transactional Email',
    vendor: 'Resend',
    category: 'storage_email',
    cadence: 'monthly',
    defaultUsd: '20',
    notes: 'Auth, notifications & event emails',
  },
  {
    label: 'Blockchain RPC',
    name: 'Polygon & Base RPC / Relayer Gas',
    vendor: 'Alchemy / RPC',
    category: 'blockchain',
    cadence: 'monthly',
    defaultUsd: '20',
    notes: 'RPC plan + POL/ETH relayer top-ups',
  },
  {
    label: 'Apple Developer',
    name: 'Apple Developer Program',
    vendor: 'Apple',
    category: 'domains_licenses',
    cadence: 'annual',
    defaultUsd: '99',
    notes: 'iOS & visionOS distribution ($99/yr amortized monthly)',
  },
  {
    label: 'Domains',
    name: 'Virvi Domains (virvi.io, etc.)',
    vendor: 'Registrar',
    category: 'domains_licenses',
    cadence: 'annual',
    defaultUsd: '70',
    notes: 'Annual domain renewals amortized monthly',
  },
  {
    label: 'Contractor / Modeler',
    name: '3D Modeler / Contractor Invoice',
    vendor: 'Contractor',
    category: 'contractors',
    cadence: 'one_time',
    defaultUsd: '250',
    notes: 'Asset pack or contract work',
  },
]

export function formatUsd(cents: number): string {
  const neg = cents < 0
  const abs = Math.abs(cents) / 100
  const formatted = abs.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return neg ? `-$${formatted}` : `$${formatted}`
}

export function formatSignedUsd(cents: number): string {
  if (cents > 0) return `+${formatUsd(cents)}`
  return formatUsd(cents)
}

export function shiftMonthStr(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number)
  const d = new Date(Date.UTC(y, m - 1 + delta, 1))
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
}

export function currentMonthStr(now = new Date()): string {
  return `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`
}
