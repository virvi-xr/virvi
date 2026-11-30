import { describe, it, expect } from 'vitest'
import { ensProvider, ensResolver, resolveRecipient } from '../src/beats/recipient.js'

describe('resolveRecipient', () => {
  it('takes an address in any case, trimmed, and stores it lowercase', async () => {
    expect(await resolveRecipient('  0xAbC0000000000000000000000000000000000001\n')).toEqual({ wallet: '0xabc0000000000000000000000000000000000001', name: null })
  })
  it('resolves a .eth name, normalised (case, spaces, subdomains)', async () => {
    ensResolver.resolve = async (n) => (n === 'steve.eth' || n === 'pay.steve.eth' ? '0xAbC0000000000000000000000000000000000001' : null)
    expect(await resolveRecipient('Steve.ETH ')).toEqual({ wallet: '0xabc0000000000000000000000000000000000001', name: 'steve.eth' })
    expect((await resolveRecipient('pay.steve.eth')).name).toBe('pay.steve.eth')
  })
  it('a name with no address is name_not_found; junk and unnormalisable names are bad_address', async () => {
    ensResolver.resolve = async () => null
    await expect(resolveRecipient('nobody.eth')).rejects.toMatchObject({ code: 'name_not_found', status: 404 })
    await expect(resolveRecipient('0x123')).rejects.toMatchObject({ code: 'bad_address', status: 400 })
    await expect(resolveRecipient('st​eve.eth')).rejects.toMatchObject({ code: 'bad_address' })
    await expect(resolveRecipient(42)).rejects.toMatchObject({ code: 'bad_address' })
  })
  it('the zero address is bad_address, and a name pointing at it is name_not_found', async () => {
    await expect(resolveRecipient('0x0000000000000000000000000000000000000000')).rejects.toMatchObject({ code: 'bad_address', status: 400 })
    await expect(resolveRecipient(' 0x0000000000000000000000000000000000000000\n')).rejects.toMatchObject({ code: 'bad_address' })
    ensResolver.resolve = async () => '0x0000000000000000000000000000000000000000'
    await expect(resolveRecipient('burn.eth')).rejects.toMatchObject({ code: 'name_not_found', status: 404 })
  })
  it('an RPC failure is ens_unavailable, never a silent miss', async () => {
    ensResolver.resolve = async () => { throw new Error('timeout') }
    await expect(resolveRecipient('steve.eth')).rejects.toMatchObject({ code: 'ens_unavailable', status: 503 })
  })
  it('never follows a name off-chain (CCIP-Read would fetch any URL the name owner chooses)', () => {
    expect(ensProvider().disableCcipRead).toBe(true)
  })
})
