import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { EN_MESSAGES } from './i18n/messages'
import { linkedWalletNote } from './dcl-link-wallet'

/** Linking a wallet from the deploy panel always says what happened, even when nothing changed (2026-12-07). */
describe('linkedWalletNote', () => {
  const have = ['0xc2877b05cfe462e585fe3de8046f7528998af6f1']

  it('says a wallet that was already linked is already linked, and how to pick another', () => {
    expect(linkedWalletNote(have, '0xC2877b05CFE462e585fe3de8046f7528998af6f1'))
      .toBe('0xc287…f6f1 is already linked to your account. To link a different wallet, switch to it in your wallet app first.')
  })

  it('confirms a newly linked wallet', () => {
    expect(linkedWalletNote(have, '0x1c307a6b2bf6cfc43d980f633a3e76a0e8ba3f5b')).toBe('Linked 0x1c30…3f5b.')
  })
})

describe('the Genesis City Land tab', () => {
  const src = readFileSync(fileURLToPath(new URL('../components/dcl/AddDclDestinationPanel.tsx', import.meta.url)), 'utf8')
  const land = src.slice(src.indexOf('TAB 2: GENESIS CITY LAND'))

  it('lists the linked wallets and offers to link another, as the Worlds tab does', () => {
    expect(land).toContain("t('addDcl.linkedWalletOne'")
    expect(land).toContain("t('addDcl.linkedWalletMany'")
    expect(land).toContain("t('addDcl.linkAnotherWallet')")
    expect(EN_MESSAGES['addDcl.linkedWalletOne']).toContain('Linked wallet:')
    expect(EN_MESSAGES['addDcl.linkedWalletMany']).toContain('Linked wallets:')
    expect(EN_MESSAGES['addDcl.linkAnotherWallet']).toBe('+ Link another wallet')
  })

  it('shows the note after linking', () => {
    expect(src.match(/\{linkNote && /g)?.length).toBeGreaterThanOrEqual(3)
  })
})
