import { describe, it, expect } from 'vitest'
import { badgeText, inviteActionable, notificationText, senderNames } from './notifications'

const base = { gone: false, open: false }

describe('notificationText', () => {
  it('names who invited you, linking the Studio page', () => {
    expect(notificationText({ ...base, open: true, kind: 'studio_invite', data: { inviteId: 'i', designId: 'd1', designName: 'Red cap', inviterName: 'Sam', role: 'viewer' } }))
      .toEqual({ text: 'Sam invited you to Red cap', href: '/studio' })
  })
  it('keeps an answered invite you are on as the invite line, linking the design', () => {
    expect(notificationText({ ...base, kind: 'studio_invite', data: { inviteId: 'i', designId: 'd1', designName: 'Red cap', inviterName: 'Sam', role: 'viewer' } }))
      .toEqual({ text: 'Sam invited you to Red cap', href: '/studio/d1' })
  })
  it('says one sender sent a prompt', () => {
    expect(notificationText({ ...base, kind: 'studio_prompts', data: { designId: 'd1', designName: 'Red cap', senders: ['Sam'], count: 1 } }))
      .toEqual({ text: 'Sam sent a prompt on Red cap', href: '/studio/d1' })
  })
  it('counts several prompts', () => {
    expect(notificationText({ ...base, kind: 'studio_prompts', data: { designId: 'd1', designName: 'Red cap', senders: ['Sam', 'Alex'], count: 3 } }).text)
      .toBe('Sam and Alex sent 3 prompts on Red cap')
  })
  it('counts several prompts from one sender', () => {
    expect(notificationText({ ...base, kind: 'studio_prompts', data: { designId: 'd1', designName: 'Red cap', senders: ['Sam'], count: 2 } }).text)
      .toBe('Sam sent 2 prompts on Red cap')
  })
  it('says a package is ready, with the category label', () => {
    expect(notificationText({ ...base, kind: 'studio_package_ready', data: { designId: 'd1', designName: 'Red cap', category: 'upper_body' } }))
      .toEqual({ text: 'The upper body package for Red cap is ready to download', href: '/studio/d1' })
  })
  it('says you are the owner now', () => {
    expect(notificationText({ ...base, kind: 'studio_owner', data: { designId: 'd1', designName: 'Red cap' } }))
      .toEqual({ text: "You're now the owner of Red cap", href: '/studio/d1' })
  })
  it('says a gone item is no longer shared, with no link', () => {
    for (const kind of ['studio_invite', 'studio_prompts', 'studio_package_ready', 'studio_owner']) {
      expect(notificationText({ gone: true, open: false, kind, data: { designId: 'd1', designName: 'Red cap', inviterName: 'Sam' } }))
        .toEqual({ text: 'Red cap is no longer shared with you', href: null })
    }
  })
})

describe('inviteActionable', () => {
  it('shows Accept and Decline only for an open invite', () => {
    const inv = { kind: 'studio_invite', gone: false }
    expect(inviteActionable({ ...inv, open: true })).toBe(true)
    expect(inviteActionable({ ...inv, open: false })).toBe(false)
    expect(inviteActionable({ kind: 'studio_invite', gone: true, open: false })).toBe(false)
    expect(inviteActionable({ kind: 'studio_prompts', gone: false, open: false })).toBe(false)
  })
})

describe('senderNames', () => {
  it('lists one, two, and more', () => {
    expect(senderNames(['Sam'])).toBe('Sam')
    expect(senderNames(['Sam', 'Alex'])).toBe('Sam and Alex')
    expect(senderNames(['Sam', 'Alex', 'Kim', 'Lee'])).toBe('Sam, Alex and 2 others')
    expect(senderNames(['Sam', 'Alex', 'Kim'])).toBe('Sam, Alex and 1 other')
  })
})

describe('badgeText', () => {
  it('hides at 0, shows up to 9, then 9+', () => {
    expect(badgeText(0)).toBeNull()
    expect(badgeText(1)).toBe('1')
    expect(badgeText(9)).toBe('9')
    expect(badgeText(10)).toBe('9+')
  })
})

describe('scene update and moderation notices (LIV-30)', () => {
  const base = { gone: false, open: false }
  it('a scene behind the latest release says how to update', () => {
    expect(notificationText({ ...base, kind: 'scene_update', data: { sceneId: 's1', sceneName: 'Club', latest: '2.23.0', virviDeploys: true } }))
      .toEqual({ text: 'Club can update to Virvi 2.23.0. Redeploy it to update.', href: '/scenes/s1' })
    expect(notificationText({ ...base, kind: 'scene_update', data: { sceneId: 's1', sceneName: 'Club', latest: '2.23.0', virviDeploys: false } }).text)
      .toBe('Club can update to Virvi 2.23.0. Update @virvixr/dcl in its project and deploy it.')
  })
  it('takedowns and appeal outcomes', () => {
    expect(notificationText({ ...base, kind: 'model_taken_down', data: { assetName: 'Chair', reason: 'Copyright claim' } }))
      .toEqual({ text: 'Virvi took down your model Chair: Copyright claim. You can appeal.', href: '/assets/' })
    expect(notificationText({ ...base, kind: 'model_appeal', data: { assetName: 'Chair', decision: 'restored' } }).text).toBe('Your appeal was accepted: Chair can be shared again')
    expect(notificationText({ ...base, kind: 'model_appeal', data: { assetName: 'Chair', decision: 'rejected', response: 'It breaks the rules.' } }).text)
      .toBe('Your appeal for Chair was turned down: It breaks the rules.')
  })
})

describe('BEAT and giveaway notices (LIV-30)', () => {
  const base = { gone: false, open: false }
  it("says the BEAT is in the wallet and links to the wallet's page", () => {
    const w = '0x' + 'ab'.repeat(20)
    const r = notificationText({ ...base, kind: 'beat_minted', data: { beatName: 'Friday gig', wallet: w } })
    expect(r.text).toBe(`Your BEAT Friday gig is in your wallet ${w.slice(0, 6)}…${w.slice(-4)}`)
    expect(r.href).toMatch(/^\/w\/0x/i)
    expect(notificationText({ ...base, kind: 'beat_minted', data: { beatName: 'Gig', wallet: 'nope' } })).toEqual({ text: 'Your BEAT Gig is in your wallet', href: null })
  })
  it('says a giveaway item was sent, and links to the collection', () => {
    expect(notificationText({ ...base, kind: 'giveaway_sent', data: { giveawayName: 'Hat drop' } }))
      .toEqual({ text: 'Hat drop: your item was sent to your wallet. It shows in Decentraland once it settles.', href: '/collection' })
  })
})

describe('listing change notices (LIV-90)', () => {
  it('say what happened and open the event', async () => {
    const { notificationText } = await import('./notifications')
    const base = { kind: 'event_listing_changed', gone: false, open: false }
    expect(notificationText({ ...base, data: { eventId: 'e1', eventName: 'Gig', listingTitle: 'Rush', platform: 'decentraland', cancelled: false } }))
      .toEqual({ text: "Rush moved on Decentraland. Check Gig's times.", href: '/events?id=e1' })
    expect(notificationText({ ...base, data: { eventId: 'e1', eventName: 'Gig', listingTitle: 'Rush', platform: 'vrchat', cancelled: true } }).text)
      .toBe("Rush was cancelled on VRChat. Gig hasn't changed.")
  })
})

describe('Decentraland stream notices (LIV-245)', () => {
  it('say what Decentraland does and what to do, and open the scene', async () => {
    const { notificationText } = await import('./notifications')
    const n = (kind: string, data: Record<string, unknown>) => notificationText({ kind, data, gone: false, open: false } as any)
    expect(n('dcl_stream_ending', { sceneId: 's1', sceneName: 'Club', minutesLeft: 30 })).toEqual({ text: 'Decentraland stops streams after 4 hours: your stream in Club stops in about 30 minutes. Start it again in OBS straight after to carry on.', href: '/scenes/s1' })
    expect(n('dcl_stream_stopped', { sceneId: 's1', sceneName: 'Club' }).text).toBe("Your stream in Club stopped at Decentraland's 4-hour limit. Start it again in OBS to carry on.")
    expect(n('dcl_stream_key_expiring', { sceneId: 's1', sceneName: 'Club', hoursLeft: 1 }).text).toMatch(/expires in about 1 hour\./)
    expect(n('dcl_stream_key_expired', { sceneId: 's1', sceneName: 'Club' }).text).toMatch(/has expired/)
  })
})

describe('streaming meter notices (LIV-176)', () => {
  it('renders 80% warning and 100% exhaustion notices linking to /settings', async () => {
    const { notificationText } = await import('./notifications')
    const n = (kind: string, data: Record<string, unknown>) => notificationText({ kind, data, gone: false, open: false } as any)
    expect(n('streaming_meter_warning', { remainingMinutes: 150 })).toEqual({
      text: "You've used 80% of your streaming allowance this billing period (150 minutes left). Add streaming hours in Settings to avoid interruptions.",
      href: '/settings',
    })
    expect(n('streaming_meter_exhausted', {})).toEqual({
      text: "You've used 100% of your streaming allowance for this billing period. Add a streaming pack or upgrade your plan in Settings to keep going live.",
      href: '/settings',
    })
  })
})

describe('backup notices (LIV-248)', () => {
  it('says what failed and where to fix it', async () => {
    const { notificationText } = await import('./notifications')
    expect(notificationText({ kind: 'backup_failed', data: { error: "The bucket wasn't found. Check its name and the storage address." } } as never)).toEqual({
      text: "Your automatic backup didn't work: The bucket wasn't found. Check its name and the storage address. Virvi tries again every 3 hours.",
      href: '/settings#backups',
    })
  })
})

describe("What's on notices (LIV-34)", () => {
  it('says which event, why, and that it still runs', async () => {
    const { notificationText } = await import('./notifications')
    expect(notificationText({ kind: 'listing_hidden', data: { eventId: 'e1', eventName: 'My night', reason: 'Hateful title' } } as never)).toEqual({
      text: "My night was taken off What's on: Hateful title. It's still yours, and still runs. Contact support if you think this is wrong.",
      href: '/events?id=e1',
    })
  })
})

describe('account warnings (LIV-34)', () => {
  it('says what it is about and what comes next', async () => {
    const { notificationText } = await import('./notifications')
    expect(notificationText({ kind: 'account_warning', data: { reason: 'Please stop posting spam' } } as never)).toEqual({
      text: 'A warning from Virvi about your account: Please stop posting spam. If it happens again, your account may be suspended.',
      href: '/terms/',
    })
  })
})

describe('Virvi Proof security alerts & unknown notification kinds (LIV-272)', () => {
  it('renders proof_security_alert with headline, handle, detail, and links to /identity', () => {
    expect(
      notificationText({
        ...base,
        kind: 'proof_security_alert',
        data: {
          handle: 'steven',
          headline: 'Recovery kit added',
          detail: 'Offline recovery key registered with 48h hold.',
        },
      }),
    ).toEqual({
      text: 'Recovery kit added (@steven): Offline recovery key registered with 48h hold.',
      href: '/identity',
    })
  })

  it('renders proof_welcome_drop_paid with Polygonscan link in English and Spanish (LIV-294)', async () => {
    const { loadLocaleCatalog } = await import('./i18n/messages')
    await loadLocaleCatalog('es')
    const txHash = '0x' + 'ab'.repeat(32)
    const explorerUrl = `https://polygonscan.com/tx/${txHash}`
    const item = {
      ...base,
      kind: 'proof_welcome_drop_paid',
      data: {
        amountMana: 100,
        walletAddress: '0x1000000000000000000000000000000000000001',
        txHash,
        explorerUrl,
      },
    }
    expect(notificationText(item, 'en')).toEqual({
      text: 'Your 100 MANA Virvi Proof Welcome Drop reached 0x1000…0001 on Polygon — view on Polygonscan',
      href: explorerUrl,
    })
    expect(notificationText(item, 'es')).toEqual({
      text: 'Tu Welcome Drop de Virvi Proof de 100 MANA llegó a 0x1000…0001 en Polygon — ver en Polygonscan',
      href: explorerUrl,
    })
    // Rejects non-polygonscan URLs cleanly
    expect(
      notificationText({ ...item, data: { ...item.data, explorerUrl: 'https://evil.example/tx/123' } }, 'en').href,
    ).toBe('/identity')
  })

  it('never falls back to "a design" for unknown non-studio notification kinds', () => {
    expect(notificationText({ ...base, kind: 'future_feature_notice', data: {} })).toEqual({
      text: 'New notification',
      href: null,
    })
    expect(notificationText({ ...base, kind: 'future_feature_notice', data: { headline: 'Custom notice' } })).toEqual({
      text: 'Custom notice',
      href: null,
    })
  })
})

describe('Spanish (es) notification rendering (LIV-299)', () => {
  it('translates notification types, sender lists, and streaming alerts into Spanish', async () => {
    const { loadLocaleCatalog } = await import('./i18n/messages')
    await loadLocaleCatalog('es')

    expect(senderNames(['Sam', 'Alex', 'Kai', 'Rae'], 'es')).toBe('Sam, Alex y 2 personas más')
    expect(
      notificationText(
        { ...base, kind: 'scene_update', data: { sceneId: 's1', sceneName: 'Plaza', latest: '2.24.0', virviDeploys: true } },
        'es',
      ),
    ).toEqual({
      text: 'Plaza puede actualizarse a Virvi 2.24.0. Vuelve a desplegarla para actualizar.',
      href: '/scenes/s1',
    })
    expect(
      notificationText({ ...base, kind: 'streaming_meter_warning', data: { remainingMinutes: 45 } }, 'es'),
    ).toEqual({
      text: 'Usaste el 80% de tu cuota de transmisión de este periodo de facturación (quedan 45 minutos). Agrega horas de transmisión en Ajustes para evitar interrupciones.',
      href: '/settings',
    })
    expect(
      notificationText({ ...base, kind: 'streaming_meter_exhausted', data: {} }, 'es').text,
    ).toContain('100% de tu cuota de transmisión')
    expect(
      notificationText({ ...base, kind: 'streaming_meter_exhausted', data: { liveGraceMinutes: 15 } }, 'es'),
    ).toEqual({
      text: 'Tu transmisión en vivo alcanzó el 100% de tu cuota de este periodo. Tienes un periodo de gracia de 15 minutos para cerrar o agregar horas en Ajustes.',
      href: '/settings',
    })
    expect(
      notificationText({ ...base, kind: 'studio_prompt_meter_warning', data: { remaining: 3 } }, 'es'),
    ).toEqual({
      text: 'Usaste el 80% de tus prompts incluidos de Design Studio (quedan 3). Agrega un paquete de prompts cuando quieras para seguir creando.',
      href: '/studio/checkout/?topup=1',
    })
    expect(
      notificationText({ ...base, kind: 'studio_prompt_meter_exhausted', data: {} }, 'es'),
    ).toEqual({
      text: 'Usaste el 100% de tus prompts incluidos de Design Studio. Agrega un paquete de prompts para seguir creando al instante.',
      href: '/studio/checkout/?topup=1',
    })
    expect(
      notificationText(
        { ...base, kind: 'studio_invite', open: true, data: { inviterName: 'Ana', designId: 'd1', designName: 'Chaqueta' } },
        'es',
      ),
    ).toEqual({
      text: 'Ana te invitó a Chaqueta',
      href: '/studio',
    })
    expect(
      notificationText(
        { ...base, kind: 'contract_payment', data: { contractId: 'c1', contractName: 'Split', amount: '100', tokenSymbol: 'MANA', chainLabel: 'Polygon', estimatedShare: '50' } },
        'es',
      ),
    ).toEqual({
      text: 'Split recibió 100 MANA en Polygon (tu parte est.: 50 MANA)',
      href: '/contracts?id=c1',
    })
  }, 15_000)
})
