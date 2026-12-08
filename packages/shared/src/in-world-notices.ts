import { resolveLocale, type VirviLocale } from './i18n.js'

/**
 * Notices shown in-world as well as in the bell (LIV-30): the ones a person can act on while they're in a scene. The
 * server writes the text with these (respecting the recipient's LIV-28 locale), so every platform's HUD shows the
 * same localized words; the website's bell uses them too.
 */
export const IN_WORLD_NOTICE_KINDS = [
  'dcl_stream_ending', 'dcl_stream_stopped', 'dcl_stream_key_expiring', 'dcl_stream_key_expired', 'beat_minted', 'giveaway_sent',
] as const
export type InWorldNoticeKind = (typeof IN_WORLD_NOTICE_KINDS)[number]

export const isInWorldNotice = (kind: string): kind is InWorldNoticeKind => (IN_WORLD_NOTICE_KINDS as readonly string[]).includes(kind)

const str = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 120) : fallback)
const shortWallet = (w: string) => `${w.slice(0, 6)}…${w.slice(-4)}`

interface LocalizedNoticeCopy {
  yourScene: string
  fromAnEvent: string
  yourGiveaway: string
  dclStreamEnding: (scene: string, mins: number) => string
  dclStreamStopped: (scene: string) => string
  dclStreamKeyExpiring: (scene: string, hours: number) => string
  dclStreamKeyExpired: (scene: string) => string
  beatMinted: (beat: string, wallet: string | null) => string
  giveawaySent: (name: string) => string
}

const COPY: Record<VirviLocale, LocalizedNoticeCopy> = {
  en: {
    yourScene: 'your scene',
    fromAnEvent: 'from an event',
    yourGiveaway: 'Your giveaway item',
    dclStreamEnding: (scene, mins) => `Decentraland stops streams after 4 hours: your stream in ${scene} stops in about ${mins} minutes. Start it again in OBS straight after to carry on.`,
    dclStreamStopped: (scene) => `Your stream in ${scene} stopped at Decentraland's 4-hour limit. Start it again in OBS to carry on.`,
    dclStreamKeyExpiring: (scene, hours) => `The Decentraland stream key for ${scene} expires in about ${hours} ${hours === 1 ? 'hour' : 'hours'}. Open the Virvi HUD's Stream tab to generate a new one for OBS.`,
    dclStreamKeyExpired: (scene) => `The Decentraland stream key for ${scene} has expired. Open the Virvi HUD's Stream tab to generate a new one for OBS.`,
    beatMinted: (beat, wallet) => `Your BEAT ${beat} is in your wallet${wallet ? ` ${shortWallet(wallet)}` : ''}`,
    giveawaySent: (name) => `${name}: your item was sent to your wallet. It shows in Decentraland once it settles.`,
  },
  ja: {
    yourScene: 'シーン',
    fromAnEvent: 'イベントのBEAT',
    yourGiveaway: 'リワードアイテム',
    dclStreamEnding: (scene, mins) => `Decentralandの配信は4時間で自動終了します。${scene}の配信は約${mins}分後に終了します。継続するにはOBSで再開始してください。`,
    dclStreamStopped: (scene) => `${scene}の配信がDecentralandの4時間制限で停止しました。OBSから再開始してください。`,
    dclStreamKeyExpiring: (scene, hours) => `${scene}のDecentraland配信キーは約${hours}時間後に期限切れになります。Virvi HUDの配信タブから新しいキーを発行してください。`,
    dclStreamKeyExpired: (scene) => `${scene}のDecentraland配信キーが期限切れになりました。Virvi HUDの配信タブから新しいキーを発行してください。`,
    beatMinted: (beat, wallet) => `BEAT「${beat}」がウォレット${wallet ? ` ${shortWallet(wallet)}` : ''}に届きました。`,
    giveawaySent: (name) => `${name}：アイテムをウォレットに送信しました。処理が完了するとDecentralandに表示されます。`,
  },
  es: {
    yourScene: 'tu escena',
    fromAnEvent: 'de un evento',
    yourGiveaway: 'Tu recompensa',
    dclStreamEnding: (scene, mins) => `Decentraland detiene las transmisiones tras 4 horas: tu transmisión en ${scene} terminará en unos ${mins} minutos. Reiníciala en OBS enseguida para continuar.`,
    dclStreamStopped: (scene) => `Tu transmisión en ${scene} se detuvo al llegar al límite de 4 horas de Decentraland. Reiníciala en OBS para continuar.`,
    dclStreamKeyExpiring: (scene, hours) => `La clave de transmisión de Decentraland para ${scene} vence en unas ${hours} ${hours === 1 ? 'hora' : 'horas'}. Abre la pestaña Stream del HUD de Virvi para generar una nueva para OBS.`,
    dclStreamKeyExpired: (scene) => `La clave de transmisión de Decentraland para ${scene} ha vencido. Abre la pestaña Stream del HUD de Virvi para generar una nueva para OBS.`,
    beatMinted: (beat, wallet) => `Tu BEAT ${beat} ya está en tu billetera${wallet ? ` ${shortWallet(wallet)}` : ''}`,
    giveawaySent: (name) => `${name}: tu artículo fue enviado a tu billetera. Aparecerá en Decentraland en cuanto se confirme.`,
  },
  'pt-BR': {
    yourScene: 'sua cena',
    fromAnEvent: 'de um evento',
    yourGiveaway: 'Seu item de recompensa',
    dclStreamEnding: (scene, mins) => `A Decentraland encerra transmissões após 4 horas: sua live em ${scene} termina em cerca de ${mins} minutos. Reinicie no OBS em seguida para continuar.`,
    dclStreamStopped: (scene) => `Sua live em ${scene} foi encerrada no limite de 4 horas da Decentraland. Reinicie no OBS para continuar.`,
    dclStreamKeyExpiring: (scene, hours) => `A chave de transmissão da Decentraland para ${scene} expira em cerca de ${hours} ${hours === 1 ? 'hora' : 'horas'}. Abra a aba Stream do HUD Virvi para gerar uma nova para o OBS.`,
    dclStreamKeyExpired: (scene) => `A chave de transmissão da Decentraland para ${scene} expirou. Abra a aba Stream do HUD Virvi para gerar uma nova para o OBS.`,
    beatMinted: (beat, wallet) => `Seu BEAT ${beat} está na sua carteira${wallet ? ` ${shortWallet(wallet)}` : ''}`,
    giveawaySent: (name) => `${name}: seu item foi enviado para sua carteira. Ele aparecerá na Decentraland assim que confirmar.`,
  },
  ko: {
    yourScene: '씬',
    fromAnEvent: '이벤트 BEAT',
    yourGiveaway: '보상 아이템',
    dclStreamEnding: (scene, mins) => `Decentraland 방송은 4시간 후 자동 종료됩니다. ${scene} 방송이 약 ${mins}분 후 종료됩니다. 계속하려면 OBS에서 다시 시작하세요.`,
    dclStreamStopped: (scene) => `${scene} 방송이 Decentraland 4시간 제한으로 종료되었습니다. OBS에서 다시 시작하세요.`,
    dclStreamKeyExpiring: (scene, hours) => `${scene}의 Decentraland 방송 키가 약 ${hours}시간 후 만료됩니다. Virvi HUD의 Stream 탭에서 새 키를 생성하세요.`,
    dclStreamKeyExpired: (scene) => `${scene}의 Decentraland 방송 키가 만료되었습니다. Virvi HUD의 Stream 탭에서 새 키를 생성하세요.`,
    beatMinted: (beat, wallet) => `BEAT '${beat}'이(가) 지갑${wallet ? ` ${shortWallet(wallet)}` : ''}에 도착했습니다.`,
    giveawaySent: (name) => `${name}: 아이템이 지갑으로 전송되었습니다. 처리가 완료되면 Decentraland에 표시됩니다.`,
  },
  'zh-CN': {
    yourScene: '你的场景',
    fromAnEvent: '活动 BEAT',
    yourGiveaway: '奖励物品',
    dclStreamEnding: (scene, mins) => `Decentraland 直播 4 小时后会自动停止：你在 ${scene} 的直播约在 ${mins} 分钟后停止。请在 OBS 中重新开始以继续直播。`,
    dclStreamStopped: (scene) => `你在 ${scene} 的直播已达到 Decentraland 4 小时上限并停止。请在 OBS 中重新开始。`,
    dclStreamKeyExpiring: (scene, hours) => `${scene} 的 Decentraland 推流密钥将在约 ${hours} 小时后过期。请打开 Virvi HUD 的 Stream 标签页重新生成密钥。`,
    dclStreamKeyExpired: (scene) => `${scene} 的 Decentraland 推流密钥已过期。请打开 Virvi HUD 的 Stream 标签页重新生成密钥。`,
    beatMinted: (beat, wallet) => `你的 BEAT「${beat}」已发送到你的钱包${wallet ? ` ${shortWallet(wallet)}` : ''}`,
    giveawaySent: (name) => `${name}：物品已发送到你的钱包，确认后将在 Decentraland 中显示。`,
  },
  ru: {
    yourScene: 'вашей сцене',
    fromAnEvent: 'с события',
    yourGiveaway: 'Ваша награда',
    dclStreamEnding: (scene, mins) => `Decentraland останавливает трансляции через 4 часа: ваш стрим в ${scene} остановится примерно через ${mins} мин. Запустите его снова в OBS, чтобы продолжить.`,
    dclStreamStopped: (scene) => `Ваш стрим в ${scene} остановлен из-за 4-часового лимита Decentraland. Запустите его снова в OBS.`,
    dclStreamKeyExpiring: (scene, hours) => `Срок действия ключа трансляции Decentraland для ${scene} истекает примерно через ${hours} ч. Откройте вкладку Stream в Virvi HUD, чтобы создать новый ключ.`,
    dclStreamKeyExpired: (scene) => `Срок действия ключа трансляции Decentraland для ${scene} истёк. Откройте вкладку Stream в Virvi HUD, чтобы создать новый ключ.`,
    beatMinted: (beat, wallet) => `Ваш BEAT ${beat} доставлен в кошелёк${wallet ? ` ${shortWallet(wallet)}` : ''}`,
    giveawaySent: (name) => `${name}: предмет отправлен в ваш кошелёк и появится в Decentraland после подтверждения.`,
  },
  fr: {
    yourScene: 'votre scène',
    fromAnEvent: "d'un événement",
    yourGiveaway: 'Votre récompense',
    dclStreamEnding: (scene, mins) => `Decentraland arrête les diffusions après 4 heures : votre diffusion dans ${scene} s'arrêtera dans environ ${mins} minutes. Relancez-la dans OBS pour continuer.`,
    dclStreamStopped: (scene) => `Votre diffusion dans ${scene} s'est arrêtée à la limite de 4 heures de Decentraland. Relancez-la dans OBS pour continuer.`,
    dclStreamKeyExpiring: (scene, hours) => `La clé de diffusion Decentraland pour ${scene} expire dans environ ${hours} ${hours === 1 ? 'heure' : 'heures'}. Ouvrez l'onglet Stream du HUD Virvi pour en générer une nouvelle.`,
    dclStreamKeyExpired: (scene) => `La clé de diffusion Decentraland pour ${scene} a expiré. Ouvrez l'onglet Stream du HUD Virvi pour en générer une nouvelle.`,
    beatMinted: (beat, wallet) => `Votre BEAT ${beat} est dans votre portefeuille${wallet ? ` ${shortWallet(wallet)}` : ''}`,
    giveawaySent: (name) => `${name} : votre objet a été envoyé dans votre portefeuille. Il apparaîtra dans Decentraland dès confirmation.`,
  },
  de: {
    yourScene: 'deiner Szene',
    fromAnEvent: 'von einem Event',
    yourGiveaway: 'Dein Belohnungs-Item',
    dclStreamEnding: (scene, mins) => `Decentraland beendet Streams nach 4 Stunden: Dein Stream in ${scene} endet in etwa ${mins} Minuten. Starte ihn danach in OBS neu, um fortzufahren.`,
    dclStreamStopped: (scene) => `Dein Stream in ${scene} wurde nach dem 4-Stunden-Limit von Decentraland gestoppt. Starte ihn in OBS neu.`,
    dclStreamKeyExpiring: (scene, hours) => `Der Decentraland-Stream-Schlüssel für ${scene} läuft in etwa ${hours} ${hours === 1 ? 'Stunde' : 'Stunden'} ab. Öffne den Stream-Tab im Virvi HUD für einen neuen Schlüssel.`,
    dclStreamKeyExpired: (scene) => `Der Decentraland-Stream-Schlüssel für ${scene} ist abgelaufen. Öffne den Stream-Tab im Virvi HUD für einen neuen Schlüssel.`,
    beatMinted: (beat, wallet) => `Dein BEAT ${beat} ist in deiner Wallet${wallet ? ` ${shortWallet(wallet)}` : ''}`,
    giveawaySent: (name) => `${name}: Dein Item wurde an deine Wallet gesendet und erscheint nach der Bestätigung in Decentraland.`,
  },
}

/** The notice's localized text, or null for a kind that isn't shown in-world. */
export function inWorldNoticeText(kind: string, d: Record<string, unknown>, locale?: string | null): string | null {
  const c = COPY[resolveLocale([locale])]
  const scene = str(d.sceneName, c.yourScene)
  switch (kind) {
    case 'dcl_stream_ending': {
      const mins = typeof d.minutesLeft === 'number' ? d.minutesLeft : 30
      return c.dclStreamEnding(scene, mins)
    }
    case 'dcl_stream_stopped':
      return c.dclStreamStopped(scene)
    case 'dcl_stream_key_expiring': {
      const hours = typeof d.hoursLeft === 'number' ? d.hoursLeft : 24
      return c.dclStreamKeyExpiring(scene, hours)
    }
    case 'dcl_stream_key_expired':
      return c.dclStreamKeyExpired(scene)
    case 'beat_minted': {
      const wallet = typeof d.wallet === 'string' && /^0x[0-9a-fA-F]{40}$/.test(d.wallet) ? d.wallet : null
      return c.beatMinted(str(d.beatName, c.fromAnEvent), wallet)
    }
    case 'giveaway_sent':
      return c.giveawaySent(str(d.giveawayName, c.yourGiveaway))
    default:
      return null
  }
}
