import type { FastifyInstance, FastifyReply } from 'fastify'
import { and, eq, inArray, isNotNull, or, sql } from 'drizzle-orm'
import { BEAT_CHAIN_INFO, BEAT_CHAINS, type BeatChain, type BeatStatus } from '@virvixr/shared'
import { config } from '../config.js'
import { db } from '../db/connection.js'
import { beatContracts, beats, mediaAssets } from '../db/schema.js'

/**
 * BEAT token metadata (LIV-11): public JSON that wallets and marketplaces read, at the contract's URI
 * `{PUBLIC_URL}/api/beats/metadata/{chain}/{id}.json` (the base URI is set on the contract at deploy, contracts/README.md). `{id}` is decimal or the 64 lowercase hex digits ERC-1155's `{id}` substitution
 * gives; `contract.json` is the ERC-7572 collection metadata. No bearer is read. Dark (404) unless BEAT_ENABLED, by the
 * hook in beats/routes.ts.
 */

export const BEAT_METADATA_ROUTE = '/api/beats/metadata/:chain/:file'
/** LIV-247: Contract-scoped metadata route for customer-owned branded contracts (`contract.json` & `{id}.json`). */
export const BEAT_CONTRACT_METADATA_ROUTE = '/api/beats/metadata/:chain/:contractAddress/:file'
const METADATA_CHAINS = new Set<string>([...BEAT_CHAINS, 'base'])
const ETH_ADDR_RE = /^0x[0-9a-fA-F]{40}$/
/** Served from go-live (when the BEAT goes on chain with locked metadata) and after; any BEAT already on chain is served
 * whatever its status, so live tokens keep their metadata after an admin cancel (standards M5). */
const SHOWN: BeatStatus[] = ['live', 'ended']
const MAX_ID = (1n << 63n) - 1n
const DECIMAL = /^(0|[1-9][0-9]*)\.json$/
const HEX = /^([0-9a-f]{64})\.json$/
const COLLECTION_DESCRIPTION = "BEATs are free attendance tokens from Virvi events. Each one shows that a wallet signed in from the event's scene and stayed connected for the minimum time. Hosts pay for them; visitors never pay or sign anything. Each token says whether it can be transferred."

const base = (url: string) => url.replace(/\/+$/, '') + '/'
/** A URL made absolute against the server (a local upload's public URL is a path). */
function absolute(url: string): string {
  try {
    return new URL(url, base(config.publicUrl)).toString()
  } catch {
    return virviLogoUrl()
  }
}
/** The Virvi icon the web app serves (square PNG). */
export const virviLogoUrl = () => new URL('icon-512.png', base(config.webAppUrl)).toString()

/** A BEAT's image as an absolute URL: the frozen copy, else the live media file, else the Virvi logo. */
export function beatImageUrl(frozenUrl: string | null, mediaUrl: string | null): string {
  if (frozenUrl) return absolute(frozenUrl)
  if (mediaUrl) return absolute(mediaUrl)
  return virviLogoUrl()
}

/** The token id named by a file, or null (not canonical, or past the bigint column). */
export function parseTokenFile(file: string): bigint | null {
  const d = DECIMAL.exec(file)
  const h = d ? null : HEX.exec(file)
  if (!d && !h) return null
  const id = d ? BigInt(d[1]) : BigInt(`0x${h![1]}`)
  return id > MAX_ID ? null : id
}

const unix = (d: Date) => Math.floor(d.getTime() / 1000)

/** The plain line a non-tradeable BEAT's description ends with (standards M1): marketplaces show a Sell button anyway. */
export const NOT_TRADEABLE_NOTE = "This BEAT can't be sold or transferred. It stays in the wallet it was sent to."
/** Where every BEAT's token links to (standards M2): there is no public page per BEAT yet. */
export const BEAT_EXTERNAL_URL = 'https://virvi.io/beat'

type Row = typeof beats.$inferSelect

/** Where the event is, as the description's "Where" line says it: the location's label, with an online event's link. */
export function beatPlace(b: Pick<Row, 'locationLabel' | 'locationType' | 'locationUrl'>): string | null {
  if (!b.locationLabel) return null
  if (b.locationType === 'online' && b.locationUrl) return `${b.locationLabel} (${b.locationUrl})`
  return b.locationLabel
}

/** The description's "Where" line. */
function whereLine(b: Row): string | null {
  const place = beatPlace(b)
  return place ? `Where: ${place}` : null
}

function chainLabelOf(chain: string): string {
  if (chain === 'base') return 'Base'
  return BEAT_CHAIN_INFO[chain as BeatChain]?.label ?? chain
}

export function buildTokenMetadataJson(
  b: Row,
  opts: {
    mediaUrl?: string | null
    chainLabel?: string
    overrides?: { fallbackName?: string; fallbackDescription?: string; fallbackImageUrl?: string; externalUrl?: string } | null
  } = {},
) {
  const baseDesc = b.description || opts.overrides?.fallbackDescription || ''
  const description = [baseDesc, whereLine(b), b.tradeable ? null : NOT_TRADEABLE_NOTE].filter((x): x is string => !!x).join('\n\n')
  const img = b.imageUrl || opts.mediaUrl ? beatImageUrl(b.imageUrl, opts.mediaUrl ?? null) : opts.overrides?.fallbackImageUrl || virviLogoUrl()
  return {
    name: b.name || opts.overrides?.fallbackName || 'Attendance Token',
    description,
    image: img,
    external_url: opts.overrides?.externalUrl || BEAT_EXTERNAL_URL,
    attributes: [
      { trait_type: 'Starts', display_type: 'date', value: unix(b.startsAt) },
      // The scheduled end, also after the host ended it early (standards M7); the actual end is its own attribute
      { trait_type: 'Ends', display_type: 'date', value: unix(b.scheduledEndsAt ?? b.endsAt) },
      ...(b.scheduledEndsAt ? [{ trait_type: 'Ended early', display_type: 'date', value: unix(b.endsAt) }] : []),
      { trait_type: 'Tradeable', value: b.tradeable ? 'Yes' : 'No' },
      // Searchable on marketplaces that have no soulbound display (standards M1)
      { trait_type: 'Transfers', value: b.tradeable ? 'Transferable' : 'Non-transferable (soulbound)' },
      { trait_type: 'Location type', value: b.locationType === 'in_person' ? 'In person' : 'Virtual' },
      ...(b.locationLabel ? [{ trait_type: 'Location', value: b.locationLabel }] : []),
      { trait_type: 'Supply', display_type: 'number', value: b.supplyCap },
      { trait_type: 'Minimum minutes', display_type: 'number', value: Math.round(b.minPresentSeconds / 60) },
      { trait_type: 'Network', value: opts.chainLabel ?? chainLabelOf(b.chain) },
    ],
  }
}

export async function tokenMetadata(chain: BeatChain | 'base', id: bigint, contractAddress?: string) {
  const idText = id.toString()
  if (!contractAddress && chain === 'base') return null
  const conds = [
    or(inArray(beats.status, SHOWN), isNotNull(beats.createdOnChainTx), isNotNull(beats.createdOnChainAt)),
    or(sql`${beats.tokenId} = ${idText}::bigint`, eq(beats.externalTokenId, idText)),
  ]
  if (contractAddress) {
    conds.push(sql`lower(${beats.contractAddress}) = ${contractAddress.toLowerCase()}`)
  } else {
    conds.push(eq(beats.chain, chain as BeatChain))
  }
  const rows = await db.select().from(beats).where(and(...conds)).limit(10)
  for (const b of rows) {
    const [media, cc] = await Promise.all([
      b.imageUrl || !b.imageMediaId ? Promise.resolve(null) : db.query.mediaAssets.findFirst({ where: eq(mediaAssets.id, b.imageMediaId), columns: { publicUrl: true } }),
      b.customContractId ? db.select().from(beatContracts).where(eq(beatContracts.id, b.customContractId)).limit(1).then((r) => r[0] ?? null) : Promise.resolve(null),
    ])
    // Enforce chain scoping for contract-scoped metadata so a contract address on one chain never leaks another chain's BEAT
    const effectiveChain = cc?.chain ?? b.chain
    if (effectiveChain !== chain) continue
    return buildTokenMetadataJson(b, {
      mediaUrl: media?.publicUrl ?? null,
      chainLabel: chainLabelOf(effectiveChain),
      overrides: cc?.metadataOverrides ?? null,
    })
  }
  return null
}

/** ERC-7572 collection metadata (standards M3). Supports customer-owned branded collections when `contract` is provided. */
export function collectionMetadata(contract?: {
  name: string
  symbol: string
  metadataOverrides?: { fallbackDescription?: string; fallbackImageUrl?: string; externalUrl?: string } | null
} | null) {
  if (contract) {
    const img = contract.metadataOverrides?.fallbackImageUrl || virviLogoUrl()
    return {
      name: contract.name,
      symbol: contract.symbol || 'BEAT',
      description: contract.metadataOverrides?.fallbackDescription || `${contract.name} attendance tokens issued on-chain.`,
      image: img,
      featured_image: img,
      external_link: contract.metadataOverrides?.externalUrl || 'https://virvi.io',
    }
  }
  return {
    name: 'Virvi BEAT',
    symbol: 'BEAT',
    description: COLLECTION_DESCRIPTION,
    image: virviLogoUrl(),
    featured_image: virviLogoUrl(),
    external_link: 'https://virvi.io',
  }
}

export default async function beatMetadataRoutes(app: FastifyInstance) {
  const missing = (reply: FastifyReply) => reply.status(404).header('access-control-allow-origin', '*').send({ error: 'not_found', message: 'Not found.' })

  app.get<{ Params: { chain: string; file: string } }>(BEAT_METADATA_ROUTE, async (request, reply) => {
    const { chain, file } = request.params
    if (!METADATA_CHAINS.has(chain)) return missing(reply)
    let body: object | null
    if (file === 'contract.json') {
      body = collectionMetadata()
    } else {
      const id = parseTokenFile(file)
      body = id === null ? null : await tokenMetadata(chain as BeatChain | 'base', id)
    }
    if (!body) return missing(reply)
    return reply
      .header('access-control-allow-origin', '*')
      .header('cache-control', 'public, max-age=300')
      .type('application/json')
      .send(body)
  })

  app.get<{ Params: { chain: string; contractAddress: string; file: string } }>(BEAT_CONTRACT_METADATA_ROUTE, async (request, reply) => {
    const { chain, contractAddress, file } = request.params
    if (!METADATA_CHAINS.has(chain) || !ETH_ADDR_RE.test(contractAddress)) return missing(reply)
    let body: object | null
    if (file === 'contract.json') {
      const [cc] = await db
        .select()
        .from(beatContracts)
        .where(and(eq(beatContracts.chain, chain as 'polygon' | 'polygon-amoy' | 'base'), eq(beatContracts.addressLower, contractAddress.toLowerCase())))
        .limit(1)
      if (!cc) return missing(reply)
      body = collectionMetadata(cc)
    } else {
      const id = parseTokenFile(file)
      body = id === null ? null : await tokenMetadata(chain as BeatChain | 'base', id, contractAddress)
    }
    if (!body) return missing(reply)
    return reply
      .header('access-control-allow-origin', '*')
      .header('cache-control', 'public, max-age=300')
      .type('application/json')
      .send(body)
  })
}
