import { describe, expect, it, vi } from 'vitest'
import { mayReportCast, routeWorldHandoff, WORLD_HANDOFF_ID } from '../src/ws/world-handoff.js'

const auth = { userId: 'rider', role: 'viewer', wallet: '0x' + 'a'.repeat(40), verified: true }
const part = { setupId:'world', id:'park', source:'gardens' }
const grant = { sceneId: 'scene', source: 'scene', expires: 11, linked: false, part }
const grants=(id:string)=>id==='from'?{...grant,part:{...part,id:'mountain'}}:grant
const sender = { sessionId: 'from', auth, send: vi.fn() }
const receive = () => ({ sessionId: 'recipient', auth, send: vi.fn() })

describe('handoff between scenes in a World', () => {
  it('targets the other session of the same verified wallet and stamps the sender', () => {
    const peer = receive()
    const stranger = { ...receive(), sessionId: 'stranger', auth: { ...auth, wallet: '0x' + 'b'.repeat(40) } }
    routeWorldHandoff('scene', sender, [sender,peer,stranger], grants, { data: 'ride', from: stranger.auth }, 10)
    expect(peer.send).toHaveBeenCalledWith('user_message', {
      messageId: WORLD_HANDOFF_ID, type: 'inbound', data: 'ride',
      from: { sessionId: 'from', wallet: auth.wallet, userId: auth.userId, guest: false, staff: false }
    })
    expect(sender.send).not.toHaveBeenCalled()
    expect(stranger.send).not.toHaveBeenCalled()
  })

  it('rejects guests, different users, expired passes, unbound sessions, other scenes and linked approvals in either direction', () => {
    const peer = receive()
    for (const invalid of [undefined, { ...grant, expires: 10 }, { ...grant, sceneId: 'other' },
      { ...grant, linked: true }, { ...grant, source: 'wearable' }]) {
      for (const id of [peer.sessionId, sender.sessionId]) {
        routeWorldHandoff('scene', sender, [peer], (sid) => id === sid ? invalid : grants(sid), { data: 'ride' }, 10)
      }
    }
    for (const invalid of [null, { ...auth, verified:false }, { ...auth, userId:'different' }, { ...auth, wallet:null }]){
      routeWorldHandoff('scene', { ...sender, auth: invalid }, [peer], grants, { data: 'ride' }, 10)
      routeWorldHandoff('scene', sender, [{ ...peer, auth: invalid }], grants, { data: 'ride' }, 10)
    }
    for (const data of [undefined, {}, 'x'.repeat(1025), '']) {
      routeWorldHandoff('scene', sender, [peer], grants, { data }, 10)
    }
    expect(peer.send).not.toHaveBeenCalled()
  })

  it('requires different signed parts in the same setup with the same source',()=>{
    const peer = receive()
    for(const invalid of [undefined, {...part,setupId:'other'}, {...part,source:'other'}, {...part,id:'mountain'}]){
      routeWorldHandoff('scene',sender,[peer],id=>id==='from'?grants(id):{...grant,part:invalid},
        { data:'ride', worldPart:part },10)
    }
    routeWorldHandoff('scene',sender,[peer],id=>id==='from'?{...grant,part:undefined}:grants(id),{data:'ride'},10)
    expect(peer.send).not.toHaveBeenCalled()
  })

  it('keeps existing standalone Cast reports and accepts only the signed source in a linked World',()=>{
    expect(mayReportCast(undefined)).toBe(true)
    expect(mayReportCast(part)).toBe(false)
    expect(mayReportCast({...part,id:'gardens'})).toBe(true)
  })
})
