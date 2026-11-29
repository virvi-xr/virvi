import { describe, it, expect } from 'vitest'
import { claimCodeMessage } from './beat-claim-code'

describe('claim code wording (LIV-181)', () => {
  it('says what to do next', () => {
    expect(claimCodeMessage('code_expired')).toMatch(/Scan the code at the door again/)
    expect(claimCodeMessage('wallet_required')).toMatch(/Link one to your account/)
    expect(claimCodeMessage('other', 'Server text')).toBe('Server text')
  })
})
