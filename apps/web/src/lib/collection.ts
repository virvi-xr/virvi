/** The Collection page (LIV-160): what /api/collection returns, gift attribution, filters and labels. */

export type CollectionKind = 'wearable' | 'emote' | 'ens' | 'parcel' | 'estate'
export interface CollectionGift {
  from: string
  dclName: string | null
  virviName: string | null
  at: string | null
  via: 'transfer' | 'mint'
}
export interface CollectionItem {
  id: string; kind: CollectionKind; name: string; image: string | null; rarity: string | null; slot: string | null
  network: 'ETHEREUM' | 'MATIC'; contractAddress: string; tokenId: string; wallet: string; url: string
  gift?: CollectionGift | null
}
export interface Collection {
  wallets: string[]
  items: CollectionItem[]
  unavailable: string[]
  truncated: string[]
  giftsUnavailable?: boolean
}

export type KindFilter = 'all' | 'wearable' | 'emote' | 'ens' | 'land'
export const KIND_FILTERS: [KindFilter, string][] = [['all', 'Everything'], ['wearable', 'Wearables'], ['emote', 'Emotes'], ['ens', 'Names'], ['land', 'Land']]
export const KIND_LABEL: Record<CollectionKind, string> = { wearable: 'Wearable', emote: 'Emote', ens: 'Name', parcel: 'Parcel', estate: 'Estate' }

const RARITY_ORDER = ['unique', 'mythic', 'exotic', 'legendary', 'epic', 'rare', 'uncommon', 'common', 'base']
const rank = (r: string | null) => { const i = r ? RARITY_ORDER.indexOf(r) : -1; return i < 0 ? RARITY_ORDER.length : i }

export const shortWallet = (w: string) => `${w.slice(0, 6)}…${w.slice(-4)}`

/** Human-readable sender name for a gift: Decentraland name (plus Virvi name if different), or shortened wallet. */
export function senderLabel(g: CollectionGift): string {
  const dcl = g.dclName?.trim() || null
  const virvi = g.virviName?.trim() || null
  if (dcl && virvi && dcl.toLowerCase() !== virvi.toLowerCase()) return `${dcl} (${virvi} on Virvi)`
  return dcl ?? virvi ?? shortWallet(g.from)
}

export function formatGiftDate(iso: string | null): string | null {
  if (!iso) return null
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

const matchesKind = (i: CollectionItem, k: KindFilter) => k === 'all' || (k === 'land' ? i.kind === 'parcel' || i.kind === 'estate' : i.kind === k)

function matchesQuery(i: CollectionItem, q: string): boolean {
  if (!q) return true
  if (i.name.toLowerCase().includes(q)) return true
  if (i.gift) {
    if (i.gift.from.toLowerCase().includes(q)) return true
    if (i.gift.dclName?.toLowerCase().includes(q)) return true
    if (i.gift.virviName?.toLowerCase().includes(q)) return true
  }
  return false
}

/** Items for the filters, rarest first, then by name; and how many of each kind there are, for the filter labels. */
export function filterCollection(
  items: CollectionItem[],
  f: { kind: KindFilter; wallet: string | 'all'; query: string; giftsOnly?: boolean },
): CollectionItem[] {
  const q = f.query.trim().toLowerCase()
  return items
    .filter((i) => matchesKind(i, f.kind) && (f.wallet === 'all' || i.wallet === f.wallet) && (!f.giftsOnly || Boolean(i.gift)) && matchesQuery(i, q))
    .sort((a, b) => rank(a.rarity) - rank(b.rarity) || a.name.localeCompare(b.name))
}

export function kindCounts(items: CollectionItem[]): Record<KindFilter, number> {
  const out: Record<KindFilter, number> = { all: items.length, wearable: 0, emote: 0, ens: 0, land: 0 }
  for (const i of items) out[i.kind === 'parcel' || i.kind === 'estate' ? 'land' : (i.kind as KindFilter)]++
  return out
}

export function giftCount(items: CollectionItem[]): number {
  let n = 0
  for (const i of items) if (i.gift) n++
  return n
}

export interface GiftSenderGroup {
  sender: string
  label: string
  items: CollectionItem[]
}

/** Groups gifted items by sender wallet, most gifts first, then alphabetically by sender label. */
export function groupByGiftSender(items: CollectionItem[]): GiftSenderGroup[] {
  const map = new Map<string, GiftSenderGroup>()
  for (const i of items) {
    if (!i.gift) continue
    const key = i.gift.from.toLowerCase()
    const existing = map.get(key)
    if (existing) existing.items.push(i)
    else map.set(key, { sender: key, label: senderLabel(i.gift), items: [i] })
  }
  return [...map.values()].sort((a, b) => b.items.length - a.items.length || a.label.localeCompare(b.label))
}

/** "Earring · Common", "Name", "Estate". */
export function itemSubtitle(i: CollectionItem): string {
  const slot = i.slot ? i.slot.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase()) : KIND_LABEL[i.kind]
  return i.rarity ? `${slot}, ${i.rarity.replace(/^\w/, (c) => c.toUpperCase())}` : slot
}
