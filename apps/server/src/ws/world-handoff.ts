import type { Actor } from '../auth/actor.js'
import type { SessionClaims } from '../auth/tokens.js'
import { messageSender } from './relay-limit.js'

// The existing DCL SDK understands user_message callbacks. Reserve this id
// for private deliveries, never for the open multiplayer broadcast path.
export const WORLD_HANDOFF_ID = 'virvi.world.handoff.v1'

type Peer = {
  sessionId: string
  auth?: Actor | null
  send: (type: string, packet: unknown) => void
}
export type WorldPart = NonNullable<SessionClaims['worldPart']>
type Grant = { sceneId: string; source: string; expires: number; linked: boolean; part?: WorldPart }

export function mayReportCast(part: WorldPart | undefined) {
  return !part || part.id === part.source
}

function member(peer: Peer, grant: Grant | undefined, sceneId: string, now: number) {
  const actor = peer.auth
  if (!grant || !sceneId || grant.sceneId !== sceneId || grant.source !== 'scene' || grant.linked || !(grant.expires > now)) return
  if (!grant.part?.setupId || !grant.part.id || !grant.part.source) return
  if (!actor?.verified || !actor.userId || !actor.wallet || !/^0x[0-9a-f]{40}$/i.test(actor.wallet)) return
  return { wallet: actor.wallet.toLowerCase(), ...grant.part }
}

// Forward only within this room, only to the same authenticated player.
// Nothing is stored or replayed. Payloads never grant roles or edit a preset.
export function routeWorldHandoff(sceneId: string, sender: Peer, peers: Iterable<Peer>, grant: (id: string) => Grant | undefined, message: unknown, now: number) {
  const data = (message as { data?: unknown } | null)?.data
  if (typeof data !== 'string' || !data || data.length > 1024) return
  const owner = member(sender, grant(sender.sessionId), sceneId, now)
  if (!owner) return
  const from = messageSender(sender.sessionId, sender.auth ?? null, false)
  for (const peer of peers) {
    if (peer.sessionId === sender.sessionId || peer.auth?.userId !== sender.auth?.userId) continue
    const recipient = member(peer, grant(peer.sessionId), sceneId, now)
    if (!recipient || recipient.wallet !== owner.wallet || recipient.setupId !== owner.setupId ||
        recipient.id === owner.id || recipient.source !== owner.source) continue
    peer.send('user_message', { messageId: WORLD_HANDOFF_ID, type: 'inbound', from, data })
  }
}
