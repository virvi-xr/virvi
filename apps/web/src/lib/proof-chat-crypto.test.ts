import { describe, expect, it } from 'vitest'
import {
  acceptHybridPqSession,
  decryptSenderCopy,
  generateLocalChatDevice,
  initiateHybridPqSession,
  ratchetDecryptMessage,
  ratchetEncryptMessage,
  unwrapChatDeviceKeysWithPassphrase,
  unwrapChatDeviceKeysWithPrf,
  wrapChatDeviceKeysWithPassphrase,
  wrapChatDeviceKeysWithPrf,
  type ChatMessagePlaintext,
} from './proof-chat-crypto'

describe('Hybrid Post-Quantum E2EE Chat Engine (X25519 + ML-KEM-768 + Double Ratchet)', () => {
  it('completes a full multi-turn hybrid PQXDH + Double Ratchet conversation including out-of-order delivery and self-copy', async () => {
    const aliceUrn = 'urn:virvi:identity:11111111-1111-4111-8111-111111111111'
    const bobUrn = 'urn:virvi:identity:22222222-2222-4222-8222-222222222222'
    const convId = 'conv-pq-1'

    const alice = await generateLocalChatDevice({
      identityId: 'id-alice',
      identityUrn: aliceUrn,
      genesisFingerprint: 'a'.repeat(96),
      deviceLabel: 'Alice Laptop',
      oneTimePrekeyCount: 5,
    })
    const bob = await generateLocalChatDevice({
      identityId: 'id-bob',
      identityUrn: bobUrn,
      genesisFingerprint: 'b'.repeat(96),
      deviceLabel: 'Bob Phone',
      oneTimePrekeyCount: 5,
    })

    // Alice initiates hybrid X25519 + ML-KEM-768 session with Bob's bundle + 1 OPK
    let aliceSess = await initiateHybridPqSession({
      conversationId: convId,
      myKeys: alice.localKeys,
      peerBundle: bob.publicBundle,
      peerOneTimePrekey: bob.publicOneTimePrekeys[0],
    })

    const msg1: ChatMessagePlaintext = {
      v: 1,
      conversationId: convId,
      messageId: 'm1',
      senderIdentityUrn: aliceUrn,
      recipientIdentityUrn: bobUrn,
      sentAt: '2027-01-01T12:00:00.000Z',
      kind: 'message',
      body: 'Hey Bob! Quantum-safe E2EE works!',
    }
    const enc1 = await ratchetEncryptMessage({ session: aliceSess, myKeys: alice.localKeys, plaintext: msg1 })
    aliceSess = enc1.nextSession
    expect(enc1.envelope.header.init?.mlKem768CipherText).toBeTruthy()
    expect(enc1.envelope.ciphertext).not.toContain('Quantum-safe')

    // Alice can decrypt her own sender self-copy
    const selfCopy1 = await decryptSenderCopy({
      myKeys: alice.localKeys,
      conversationId: convId,
      messageId: 'm1',
      senderCopy: enc1.senderCopy,
    })
    expect(selfCopy1.body).toBe(msg1.body)

    // Alice sends a 2nd message before Bob even replies (same sending chain)
    const msg2: ChatMessagePlaintext = { ...msg1, messageId: 'm2', body: 'Message 2 arrives first!' }
    const enc2 = await ratchetEncryptMessage({ session: aliceSess, myKeys: alice.localKeys, plaintext: msg2 })
    aliceSess = enc2.nextSession

    // Bob accepts the PQXDH init header and decrypts msg2 OUT OF ORDER before msg1
    const accepted = await acceptHybridPqSession({
      conversationId: convId,
      peerIdentityUrn: aliceUrn,
      myKeys: bob.localKeys,
      init: enc2.envelope.header.init!,
    })
    expect(accepted.consumedOneTimePrekeyId).toBe(1)
    let bobSess = accepted.session

    const dec2 = await ratchetDecryptMessage({
      session: bobSess,
      myDeviceId: bob.localKeys.deviceId,
      senderDeviceId: alice.localKeys.deviceId,
      conversationId: convId,
      messageId: 'm2',
      envelope: enc2.envelope,
    })
    bobSess = dec2.nextSession
    expect(dec2.plaintext.body).toBe('Message 2 arrives first!')

    // Now delayed msg1 arrives and decrypts via cached skipped key
    const dec1 = await ratchetDecryptMessage({
      session: bobSess,
      myDeviceId: bob.localKeys.deviceId,
      senderDeviceId: alice.localKeys.deviceId,
      conversationId: convId,
      messageId: 'm1',
      envelope: enc1.envelope,
    })
    bobSess = dec1.nextSession
    expect(dec1.plaintext.body).toBe(msg1.body)

    // Bob replies -> triggers DH ratchet rotation on Alice's side!
    const msg3: ChatMessagePlaintext = {
      v: 1,
      conversationId: convId,
      messageId: 'm3',
      senderIdentityUrn: bobUrn,
      recipientIdentityUrn: aliceUrn,
      sentAt: '2027-01-01T12:01:00.000Z',
      kind: 'message',
      body: 'Got both, Alice! Ratchet rotated.',
    }
    const enc3 = await ratchetEncryptMessage({ session: bobSess, myKeys: bob.localKeys, plaintext: msg3 })
    bobSess = enc3.nextSession

    const dec3 = await ratchetDecryptMessage({
      session: aliceSess,
      myDeviceId: alice.localKeys.deviceId,
      senderDeviceId: bob.localKeys.deviceId,
      conversationId: convId,
      messageId: 'm3',
      envelope: enc3.envelope,
    })
    aliceSess = dec3.nextSession
    expect(dec3.plaintext.body).toBe('Got both, Alice! Ratchet rotated.')
    expect(aliceSess.pendingInit).toBeUndefined()

    // Tampering with AAD (e.g. replaying ciphertext under a different messageId) fails AES-GCM authentication
    await expect(
      ratchetDecryptMessage({
        session: bobSess,
        myDeviceId: bob.localKeys.deviceId,
        senderDeviceId: alice.localKeys.deviceId,
        conversationId: convId,
        messageId: 'm-tampered',
        envelope: enc1.envelope,
      }),
    ).rejects.toThrow()
  })

  it('wraps and unwraps chat device keys cleanly via WebAuthn PRF and PBKDF2 passphrase vaults', async () => {
    const dev = await generateLocalChatDevice({
      identityId: 'id-v',
      identityUrn: 'urn:virvi:identity:11111111-1111-4111-8111-111111111111',
      genesisFingerprint: 'c'.repeat(96),
      deviceLabel: 'Vault Device',
      oneTimePrekeyCount: 2,
    })

    // PRF vault
    const prfOutput = new Uint8Array(32).fill(0x5a)
    const salt = new Uint8Array(32).fill(0x3c)
    const prfVault = await wrapChatDeviceKeysWithPrf({
      keys: dev.localKeys,
      prfOutput,
      salt,
      wrappingCredentialId: 'cred-123',
    })
    const fromPrf = await unwrapChatDeviceKeysWithPrf({ vault: prfVault, prfOutput })
    expect(fromPrf.mlKem768SecretKey).toBe(dev.localKeys.mlKem768SecretKey)
    expect(fromPrf.historyKey).toBe(dev.localKeys.historyKey)

    // Wrong PRF output fails
    await expect(
      unwrapChatDeviceKeysWithPrf({ vault: prfVault, prfOutput: new Uint8Array(32).fill(0x99) }),
    ).rejects.toThrow()

    // Passphrase vault
    const pwVault = await wrapChatDeviceKeysWithPassphrase({
      keys: dev.localKeys,
      passphrase: 'correct-horse-battery-staple',
      iterations: 310_000,
    })
    const fromPw = await unwrapChatDeviceKeysWithPassphrase({
      vault: pwVault,
      passphrase: 'correct-horse-battery-staple',
    })
    expect(fromPw.x25519IdentityPriv).toBe(dev.localKeys.x25519IdentityPriv)
    await expect(
      unwrapChatDeviceKeysWithPassphrase({ vault: pwVault, passphrase: 'wrong-passphrase-value' }),
    ).rejects.toThrow()
  })
})
