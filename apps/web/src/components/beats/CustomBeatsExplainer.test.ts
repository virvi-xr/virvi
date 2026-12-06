import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CustomBeatsExplainer } from './CustomBeatsExplainer'

describe('CustomBeatsExplainer (/beat/custom)', () => {
  const html = renderToStaticMarkup(createElement(CustomBeatsExplainer))

  it('explains both deploying from VirviBrandedBeat.sol and importing existing contracts', () => {
    expect(html).toContain('Your brand. Your contract.')
    expect(html).toContain('VirviBrandedBeat.sol')
    expect(html).toContain('DEFAULT_ADMIN_ROLE')
    expect(html).toContain('MINTER_ROLE')
    expect(html).toContain('MintSkipped')
    expect(html).toContain('ERC-6454')
    expect(html).toContain('Delegated Mint')
    expect(html).toContain('Pre-Minted Vault Transfer')
    expect(html).toContain('setBaseURI')
  })

  it('includes comparison table and navigation links to rewards, how-it-works, and transparency', () => {
    expect(html).toContain('Virvi Custom BEATs vs. traditional attendance token platforms')
    expect(html).toContain('href="/beat/how-it-works/"')
    expect(html).toContain('href="/transparency/"')
    expect(html).toContain('next=%2Frewards')
  })

  it('stays brand-neutral and never mentions legacy or third-party example brands', () => {
    expect(html).not.toMatch(/vlm|roustan|memento|pit pass|old guy/i) // virvi-rename: keep
  })
})
