import { and, asc, eq, gte, inArray, isNull, sql } from 'drizzle-orm'
import {
  inWorldNoticeText,
  notificationGroupOf,
  resolveGroupChannels,
  type NotificationChannelPrefs,
  type VirviLocale,
} from '@virvixr/shared'
import { config } from '../config.js'
import { db } from '../db/connection.js'
import { notifications, notificationSettings, users } from '../db/schema.js'
import { sendEmail } from '../services/email.js'
import { resolveEmailLocale, wrapEmailHtml } from '../services/email-i18n.js'

export const MAX_INSTANT_EMAILS_PER_HOUR = 6
export const MAX_INSTANT_EMAILS_PER_DAY = 20
export const DIGEST_COOLDOWN_MS = 20 * 60 * 60 * 1000
export const MAX_DIGEST_ITEMS = 25

export type EmailSender = (to: string, subject: string, html: string) => Promise<boolean>

const escapeHtml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

const str = (v: unknown, fallback: string) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 120) : fallback)

interface NotificationEmailStrings {
  subjectPrefix: string
  digestSubject: (count: number) => string
  digestHeading: string
  digestIntro: (count: number) => string
  openVirvi: string
  managePrefs: string
  sceneUpdate: (scene: string, latest: string) => string
  studioInvite: (inviter: string, design: string) => string
  studioPackageReady: (design: string, category: string) => string
  studioActivity: (design: string) => string
  backupFailed: string
  moderationNotice: (name: string) => string
  securityAlert: string
  proofWelcomeDropPaid: (amountMana: number) => string
  contractPayment: (name: string) => string
  eventListingChanged: (event: string) => string
  communityStream: (name: string) => string
  streamingMeterWarning: (remainingMinutes: number) => string
  streamingMeterExhausted: string
  streamingMeterLiveGrace: (graceMinutes: number) => string
  studioPromptMeterWarning: (remaining: number) => string
  studioPromptMeterExhausted: string
  fallbackBody: string
}

const STRINGS: Record<VirviLocale, NotificationEmailStrings> = {
  en: {
    subjectPrefix: 'Virvi',
    digestSubject: (n) => `Your Virvi update (${n} ${n === 1 ? 'notification' : 'notifications'})`,
    digestHeading: 'While you were away',
    digestIntro: (n) => `Here ${n === 1 ? 'is 1 unread update' : `are ${n} unread updates`} from your Virvi account:`,
    openVirvi: 'Open Virvi',
    managePrefs: 'Manage notification preferences',
    sceneUpdate: (scene, latest) => `A new Virvi runtime update (${latest}) is available for ${scene}. Redeploy when ready.`,
    studioInvite: (inviter, design) => `${inviter} invited you to collaborate on "${design}" in Virvi Design Studio.`,
    studioPackageReady: (design, cat) => `Your ${cat} package for "${design}" is ready to download.`,
    studioActivity: (design) => `New activity on "${design}" in Virvi Design Studio.`,
    backupFailed: 'Your scheduled Virvi account backup failed. Open Settings to check your backup connection.',
    moderationNotice: (name) => `There is an important moderation update regarding "${name}".`,
    securityAlert: 'Important Virvi Proof security alert on your account. Review your identity settings.',
    proofWelcomeDropPaid: (amt) => `Your Virvi Proof Welcome Drop of ${amt} MANA has been sent to your verified wallet on Polygon.`,
    contractPayment: (name) => `Payment activity recorded for "${name}".`,
    eventListingChanged: (event) => `A linked external listing for "${event}" was moved or cancelled.`,
    communityStream: (name) => `Your community stream "${name}" has a review update.`,
    streamingMeterWarning: (rem) =>
      `You have used 80% of your streaming allowance for this billing period (${rem} minutes left). Add streaming hours in Settings to avoid interruptions.`,
    streamingMeterExhausted:
      'You have reached 100% of your streaming allowance for this billing period. Upgrade your plan or add a streaming hours pack in Settings to keep going live.',
    streamingMeterLiveGrace: (grace) =>
      `Your live stream has reached 100% of your streaming allowance for this billing period. You have a ${grace}-minute grace period to wrap up or add a streaming hours pack in Settings.`,
    studioPromptMeterWarning: (rem) =>
      `You have used 80% of your Design Studio prompt allowance (${rem} left). Add a prompt pack anytime so you don't lose momentum.`,
    studioPromptMeterExhausted:
      'You have reached 100% of your included Design Studio prompts. Grab a prompt pack to keep building right away.',
    fallbackBody: 'You have a new update on Virvi.',
  },
  ja: {
    subjectPrefix: 'Virvi',
    digestSubject: (n) => `Virvi ダイジェスト（未読 ${n} 件）`,
    digestHeading: '新着のお知らせ',
    digestIntro: (n) => `Virviアカウントに ${n} 件の未読通知があります：`,
    openVirvi: 'Virviを開く',
    managePrefs: '通知設定を変更',
    sceneUpdate: (scene, latest) => `シーン「${scene}」に新しいVirviランタイム（${latest}）が利用可能です。準備ができたら再デプロイしてください。`,
    studioInvite: (inviter, design) => `${inviter}さんがVirvi Design Studioの「${design}」に招待しました。`,
    studioPackageReady: (design, cat) => `「${design}」の${cat}パッケージのダウンロード準備が整いました。`,
    studioActivity: (design) => `Virvi Design Studioの「${design}」に新しい更新があります。`,
    backupFailed: '定期バックアップに失敗しました。設定からバックアップ接続を確認してください。',
    moderationNotice: (name) => `「${name}」に関する重要なモデレーション通知があります。`,
    securityAlert: 'Virvi Proofの重要なセキュリティ通知があります。ID設定を確認してください。',
    proofWelcomeDropPaid: (amt) => `Virvi Proofウェルカムドロップの${amt} MANAがPolygon上の認証済みウォレットに送金されました。`,
    contractPayment: (name) => `「${name}」で新しい支払いアクティビティが記録されました。`,
    eventListingChanged: (event) => `「${event}」にリンクされた外部イベント情報が変更または中止されました。`,
    communityStream: (name) => `コミュニティ配信「${name}」の審査結果が更新されました。`,
    streamingMeterWarning: (rem) => `今期の配信時間枠の80%を使用しました（残り${rem}分）。中断を避けるには設定から配信時間を追加してください。`,
    streamingMeterExhausted: '今期の配信時間枠を100%使用しました。配信を続けるには設定からプランをアップグレードするか配信時間パックを追加してください。',
    streamingMeterLiveGrace: (grace) => `現在のライブ配信が今期の配信時間枠の上限（100%）に達しました。${grace}分間の猶予時間内に配信を終了するか、設定から配信時間パックを追加してください。`,
    studioPromptMeterWarning: (rem) => `Design Studioのプロンプト枠を80%使用しました（残り${rem}回）。制作を止めないようプロンプトパックを追加できます。`,
    studioPromptMeterExhausted: 'Design Studioの含まれるプロンプト枠を100%使用しました。続けて作成するにはプロンプトパックを追加してください。',
    fallbackBody: 'Virviに新しい通知があります。',
  },
  es: {
    subjectPrefix: 'Virvi',
    digestSubject: (n) => `Tu resumen de Virvi (${n} ${n === 1 ? 'notificación' : 'notificaciones'})`,
    digestHeading: 'Mientras no estabas',
    digestIntro: (n) => `Tienes ${n} ${n === 1 ? 'actualización sin leer' : 'actualizaciones sin leer'} en tu cuenta de Virvi:`,
    openVirvi: 'Abrir Virvi',
    managePrefs: 'Administrar preferencias de notificación',
    sceneUpdate: (scene, latest) => `Hay una nueva versión de Virvi (${latest}) disponible para ${scene}. Vuelve a desplegar cuando estés listo.`,
    studioInvite: (inviter, design) => `${inviter} te invitó a colaborar en "${design}" en Virvi Design Studio.`,
    studioPackageReady: (design, cat) => `Tu paquete de ${cat} para "${design}" está listo para descargar.`,
    studioActivity: (design) => `Hay nueva actividad en "${design}" en Virvi Design Studio.`,
    backupFailed: 'Tu copia de seguridad programada de Virvi falló. Revisa Configuración.',
    moderationNotice: (name) => `Hay una actualización importante de moderación sobre "${name}".`,
    securityAlert: 'Alerta de seguridad importante de Virvi Proof en tu cuenta. Revisa tu configuración de identidad.',
    proofWelcomeDropPaid: (amt) => `Tu Welcome Drop de Virvi Proof de ${amt} MANA ya se envió a tu billetera verificada en Polygon.`,
    contractPayment: (name) => `Se registró actividad de pago para "${name}".`,
    eventListingChanged: (event) => `Un listado externo vinculado a "${event}" cambió o se canceló.`,
    communityStream: (name) => `Tu transmisión comunitaria "${name}" tiene una actualización de revisión.`,
    streamingMeterWarning: (rem) =>
      `Usaste el 80% de tu cuota de transmisión de este periodo de facturación (quedan ${rem} minutos). Agrega horas de transmisión en Ajustes para evitar interrupciones.`,
    streamingMeterExhausted:
      'Alcanzaste el 100% de tu cuota de transmisión de este periodo de facturación. Mejora tu plan o agrega un paquete de horas en Ajustes para seguir transmitiendo en vivo.',
    streamingMeterLiveGrace: (grace) =>
      `Tu transmisión en vivo alcanzó el 100% de tu cuota de este periodo. Tienes un periodo de gracia de ${grace} minutos para cerrar o agregar un paquete de horas en Ajustes.`,
    studioPromptMeterWarning: (rem) =>
      `Usaste el 80% de tus prompts incluidos de Design Studio (te quedan ${rem}). Agrega un paquete de prompts cuando quieras para no perder el ritmo.`,
    studioPromptMeterExhausted:
      'Alcanzaste el 100% de tus prompts incluidos de Design Studio. Agrega un paquete de prompts para seguir creando al instante.',
    fallbackBody: 'Tienes una nueva notificación en Virvi.',
  },
  'pt-BR': {
    subjectPrefix: 'Virvi',
    digestSubject: (n) => `Seu resumo do Virvi (${n} ${n === 1 ? 'notificação' : 'notificações'})`,
    digestHeading: 'Enquanto você esteve fora',
    digestIntro: (n) => `Você tem ${n} ${n === 1 ? 'atualização não lida' : 'atualizações não lidas'} na sua conta Virvi:`,
    openVirvi: 'Abrir Virvi',
    managePrefs: 'Gerenciar preferências de notificação',
    sceneUpdate: (scene, latest) => `Uma nova atualização do Virvi (${latest}) está disponível para ${scene}. Faça o redeploy quando estiver pronto.`,
    studioInvite: (inviter, design) => `${inviter} convidou você para colaborar em "${design}" no Virvi Design Studio.`,
    studioPackageReady: (design, cat) => `Seu pacote de ${cat} para "${design}" está pronto para download.`,
    studioActivity: (design) => `Nova atividade em "${design}" no Virvi Design Studio.`,
    backupFailed: 'Seu backup automático do Virvi falhou. Verifique as Configurações.',
    moderationNotice: (name) => `Há uma atualização importante de moderação sobre "${name}".`,
    securityAlert: 'Alerta de segurança importante do Virvi Proof na sua conta. Revise suas configurações de identidade.',
    proofWelcomeDropPaid: (amt) => `Seu Welcome Drop do Virvi Proof de ${amt} MANA foi enviado para sua carteira verificada na Polygon.`,
    contractPayment: (name) => `Atividade de pagamento registrada para "${name}".`,
    eventListingChanged: (event) => `Um evento externo vinculado a "${event}" foi alterado ou cancelado.`,
    communityStream: (name) => `Sua transmissão comunitária "${name}" recebeu uma atualização de revisão.`,
    streamingMeterWarning: (rem) =>
      `Você usou 80% da sua cota de transmissão neste período (${rem} minutos restantes). Adicione horas nas Configurações para evitar interrupções.`,
    streamingMeterExhausted:
      'Você atingiu 100% da sua cota de transmissão neste período. Faça upgrade do plano ou adicione um pacote de horas nas Configurações para continuar ao vivo.',
    streamingMeterLiveGrace: (grace) =>
      `Sua transmissão ao vivo atingiu 100% da cota deste período. Você tem ${grace} minutos de tolerância para encerrar ou adicionar um pacote de horas nas Configurações.`,
    studioPromptMeterWarning: (rem) =>
      `Você usou 80% dos seus prompts incluídos no Design Studio (${rem} restantes). Adicione um pacote de prompts quando quiser para manter o ritmo.`,
    studioPromptMeterExhausted:
      'Você atingiu 100% dos seus prompts incluídos no Design Studio. Adicione um pacote de prompts para continuar criando agora mesmo.',
    fallbackBody: 'Você tem uma nova atualização no Virvi.',
  },
  ko: {
    subjectPrefix: 'Virvi',
    digestSubject: (n) => `Virvi 요약 알림 (읽지 않은 알림 ${n}건)`,
    digestHeading: '새로운 업데이트',
    digestIntro: (n) => `Virvi 계정에 읽지 않은 알림 ${n}건이 있습니다:`,
    openVirvi: 'Virvi 열기',
    managePrefs: '알림 설정 관리',
    sceneUpdate: (scene, latest) => `${scene}에 새로운 Virvi 런타임 업데이트(${latest})가 있습니다. 준비되면 다시 배포하세요.`,
    studioInvite: (inviter, design) => `${inviter}님이 Virvi Design Studio의 "${design}"에 초대했습니다.`,
    studioPackageReady: (design, cat) => `"${design}"의 ${cat} 패키지가 다운로드할 준비가 되었습니다.`,
    studioActivity: (design) => `Virvi Design Studio의 "${design}"에 새 활동이 있습니다.`,
    backupFailed: '예약된 Virvi 계정 백업에 실패했습니다. 설정에서 백업 연결을 확인하세요.',
    moderationNotice: (name) => `"${name}"에 대한 중요한 검토 알림이 있습니다.`,
    securityAlert: '계정에 중요한 Virvi Proof 보안 알림이 있습니다. 신원 설정을 확인하세요.',
    proofWelcomeDropPaid: (amt) => `Virvi Proof 웰컴 드롭 ${amt} MANA가 Polygon의 인증된 지갑으로 전송되었습니다.`,
    contractPayment: (name) => `"${name}"에 결제 활동이 기록되었습니다.`,
    eventListingChanged: (event) => `"${event}"에 연결된 외부 일정이 변경되거나 취소되었습니다.`,
    communityStream: (name) => `커뮤니티 스트림 "${name}"의 검토 상태가 업데이트되었습니다.`,
    streamingMeterWarning: (rem) => `이번 결제 주기의 스트리밍 한도를 80% 사용했습니다(남은 시간 ${rem}분). 중단을 방지하려면 설정에서 스트리밍 시간을 추가하세요.`,
    streamingMeterExhausted: '이번 결제 주기의 스트리밍 한도를 100% 사용했습니다. 계속 방송하려면 설정에서 플랜을 업그레이드하거나 스트리밍 시간 팩을 추가하세요.',
    streamingMeterLiveGrace: (grace) => `현재 라이브 방송이 이번 결제 주기의 스트리밍 한도(100%)에 도달했습니다. ${grace}분의 유예 시간 내에 방송을 마무리하거나 설정에서 시간 팩을 추가하세요.`,
    studioPromptMeterWarning: (rem) => `Design Studio 프롬프트 한도의 80%를 사용했습니다(남은 횟수 ${rem}회). 끊김 없이 작업하려면 프롬프트 팩을 추가하세요.`,
    studioPromptMeterExhausted: '포함된 Design Studio 프롬프트 한도를 100% 사용했습니다. 바로 계속 제작하려면 프롬프트 팩을 추가하세요.',
    fallbackBody: 'Virvi에 새로운 알림이 있습니다.',
  },
  'zh-CN': {
    subjectPrefix: 'Virvi',
    digestSubject: (n) => `Virvi 每日摘要（${n} 条未读通知）`,
    digestHeading: '最新动态',
    digestIntro: (n) => `你的 Virvi 账户有 ${n} 条未读更新：`,
    openVirvi: '打开 Virvi',
    managePrefs: '管理通知偏好设置',
    sceneUpdate: (scene, latest) => `场景“${scene}”有新的 Virvi 运行时版本（${latest}）可用，请在方便时重新部署。`,
    studioInvite: (inviter, design) => `${inviter} 邀请你在 Virvi Design Studio 中协作“${design}”。`,
    studioPackageReady: (design, cat) => `“${design}”的 ${cat} 资源包已准备好下载。`,
    studioActivity: (design) => `Virvi Design Studio 中的“${design}”有新动态。`,
    backupFailed: '你的 Virvi 定时备份失败，请打开设置检查备份连接。',
    moderationNotice: (name) => `关于“${name}”有重要审核通知。`,
    securityAlert: '你的账户有重要的 Virvi Proof 安全警报，请检查身份设置。',
    proofWelcomeDropPaid: (amt) => `你的 Virvi Proof 迎新空投 ${amt} MANA 已发送至你在 Polygon 上已验证的钱包。`,
    contractPayment: (name) => `“${name}”记录了新的付款活动。`,
    eventListingChanged: (event) => `与“${event}”关联的外部活动列表已更改或取消。`,
    communityStream: (name) => `你的社区直播“${name}”有新的审核更新。`,
    streamingMeterWarning: (rem) => `本账单周期的直播时长额度已使用 80%（剩余 ${rem} 分钟）。请在设置中添加直播时长以避免中断。`,
    streamingMeterExhausted: '本账单周期的直播时长额度已用完（100%）。请在设置中升级方案或添加直播时长包以继续直播。',
    streamingMeterLiveGrace: (grace) => `你当前的直播已达到本账单周期 100% 的时长额度。你有 ${grace} 分钟宽限期来结束直播或在设置中添加时长包。`,
    studioPromptMeterWarning: (rem) => `你已使用 Design Studio 包含提示词额度的 80%（剩余 ${rem} 次）。随时购买提示词包即可保持创作不断档。`,
    studioPromptMeterExhausted: '你已用完 Design Studio 包含的提示词额度（100%）。购买提示词包即可立即继续创作。',
    fallbackBody: '你在 Virvi 上有新通知。',
  },
  ru: {
    subjectPrefix: 'Virvi',
    digestSubject: (n) => `Дайджест Virvi (${n} новых уведомлений)`,
    digestHeading: 'Новые уведомления',
    digestIntro: (n) => `В вашем аккаунте Virvi есть непрочитанные обновления (${n}):`,
    openVirvi: 'Открыть Virvi',
    managePrefs: 'Настроить уведомления',
    sceneUpdate: (scene, latest) => `Доступно обновление среды Virvi (${latest}) для сцены «${scene}». Разверните обновление, когда будете готовы.`,
    studioInvite: (inviter, design) => `${inviter} пригласил(а) вас к совместной работе над «${design}» в Virvi Design Studio.`,
    studioPackageReady: (design, cat) => `Пакет ${cat} для «${design}» готов к загрузке.`,
    studioActivity: (design) => `Новая активность в проекте «${design}» в Virvi Design Studio.`,
    backupFailed: 'Не удалось выполнить резервное копирование аккаунта Virvi. Проверьте настройки.',
    moderationNotice: (name) => `Важное уведомление модерации по объекту «${name}».`,
    securityAlert: 'Важное оповещение безопасности Virvi Proof для вашего аккаунта. Проверьте настройки.',
    proofWelcomeDropPaid: (amt) => `Ваш приветственный дроп Virvi Proof (${amt} MANA) отправлен на ваш подтверждённый кошелёк в сети Polygon.`,
    contractPayment: (name) => `Зафиксирована платёжная операция по контракту «${name}».`,
    eventListingChanged: (event) => `Связанное внешнее объявление события «${event}» изменено или отменено.`,
    communityStream: (name) => `Обновлён статус проверки вашего стрима «${name}».`,
    streamingMeterWarning: (rem) => `Вы использовали 80% лимита стриминга за этот период (осталось ${rem} мин.). Добавьте часы в настройках, чтобы избежать перерывов.`,
    streamingMeterExhausted: 'Вы достигли 100% лимита стриминга за этот период. Обновите тариф или добавьте пакет часов в настройках, чтобы продолжить трансляции.',
    streamingMeterLiveGrace: (grace) => `Ваша текущая трансляция достигла 100% лимита за этот период. У вас есть ${grace} мин. льготного времени, чтобы завершить эфир или добавить пакет часов в настройках.`,
    studioPromptMeterWarning: (rem) => `Вы использовали 80% промптов Design Studio (осталось ${rem}). Добавьте пакет промптов, чтобы не останавливать работу.`,
    studioPromptMeterExhausted: 'Вы достигли 100% включённых промптов Design Studio. Добавьте пакет промптов, чтобы сразу продолжить создание.',
    fallbackBody: 'У вас новое уведомление в Virvi.',
  },
  fr: {
    subjectPrefix: 'Virvi',
    digestSubject: (n) => `Votre résumé Virvi (${n} ${n === 1 ? 'notification' : 'notifications'})`,
    digestHeading: 'Pendant votre absence',
    digestIntro: (n) => `Vous avez ${n} ${n === 1 ? 'mise à jour non lue' : 'mises à jour non lues'} sur votre compte Virvi :`,
    openVirvi: 'Ouvrir Virvi',
    managePrefs: 'Gérer les préférences de notification',
    sceneUpdate: (scene, latest) => `Une nouvelle mise à jour Virvi (${latest}) est disponible pour ${scene}. Redéployez dès que possible.`,
    studioInvite: (inviter, design) => `${inviter} vous a invité à collaborer sur « ${design} » dans Virvi Design Studio.`,
    studioPackageReady: (design, cat) => `Votre pack ${cat} pour « ${design} » est prêt à être téléchargé.`,
    studioActivity: (design) => `Nouvelle activité sur « ${design} » dans Virvi Design Studio.`,
    backupFailed: 'Votre sauvegarde automatique Virvi a échoué. Vérifiez vos paramètres.',
    moderationNotice: (name) => `Une mise à jour importante de modération concerne « ${name} ».`,
    securityAlert: 'Alerte de sécurité importante Virvi Proof sur votre compte. Vérifiez vos paramètres d’identité.',
    proofWelcomeDropPaid: (amt) => `Votre Welcome Drop Virvi Proof de ${amt} MANA a été envoyé vers votre portefeuille vérifié sur Polygon.`,
    contractPayment: (name) => `Activité de paiement enregistrée pour « ${name} ».`,
    eventListingChanged: (event) => `Une annonce externe liée à « ${event} » a été modifiée ou annulée.`,
    communityStream: (name) => `Votre flux communautaire « ${name} » a reçu une mise à jour de révision.`,
    streamingMeterWarning: (rem) => `Vous avez utilisé 80 % de votre quota de streaming pour cette période (${rem} minutes restantes). Ajoutez des heures dans Paramètres pour éviter toute coupure.`,
    streamingMeterExhausted: 'Vous avez atteint 100 % de votre quota de streaming pour cette période. Passez au forfait supérieur ou ajoutez un pack d’heures dans Paramètres pour continuer en direct.',
    streamingMeterLiveGrace: (grace) => `Votre diffusion en direct a atteint 100 % de votre quota pour cette période. Vous disposez d’une période de grâce de ${grace} minutes pour conclure ou ajouter un pack d’heures dans Paramètres.`,
    studioPromptMeterWarning: (rem) => `Vous avez utilisé 80 % de vos prompts inclus dans Design Studio (${rem} restants). Ajoutez un pack de prompts quand vous le souhaitez.`,
    studioPromptMeterExhausted: 'Vous avez atteint 100 % de vos prompts inclus dans Design Studio. Ajoutez un pack de prompts pour continuer immédiatement.',
    fallbackBody: 'Vous avez une nouvelle notification sur Virvi.',
  },
  de: {
    subjectPrefix: 'Virvi',
    digestSubject: (n) => `Deine Virvi-Übersicht (${n} ${n === 1 ? 'Benachrichtigung' : 'Benachrichtigungen'})`,
    digestHeading: 'Während deiner Abwesenheit',
    digestIntro: (n) => `Du hast ${n} ${n === 1 ? 'ungelesene Benachrichtigung' : 'ungelesene Benachrichtigungen'} in deinem Virvi-Konto:`,
    openVirvi: 'Virvi öffnen',
    managePrefs: 'Benachrichtigungen verwalten',
    sceneUpdate: (scene, latest) => `Ein neues Virvi-Update (${latest}) ist für ${scene} verfügbar. Stelle die Szene neu bereit, sobald du bereit bist.`,
    studioInvite: (inviter, design) => `${inviter} hat dich zu „${design}“ im Virvi Design Studio eingeladen.`,
    studioPackageReady: (design, cat) => `Dein ${cat}-Paket für „${design}“ steht zum Download bereit.`,
    studioActivity: (design) => `Neue Aktivität bei „${design}“ im Virvi Design Studio.`,
    backupFailed: 'Deine geplante Virvi-Kontosicherung ist fehlgeschlagen. Prüfe die Einstellungen.',
    moderationNotice: (name) => `Es gibt eine wichtige Moderationsmeldung zu „${name}“.`,
    securityAlert: 'Wichtige Virvi-Proof-Sicherheitsmeldung für dein Konto. Prüfe deine Identitätseinstellungen.',
    proofWelcomeDropPaid: (amt) => `Dein Virvi-Proof-Willkommens-Drop über ${amt} MANA wurde an deine verifizierte Polygon-Wallet gesendet.`,
    contractPayment: (name) => `Zahlungsaktivität für „${name}“ wurde erfasst.`,
    eventListingChanged: (event) => `Ein verknüpfter externer Eintrag für „${event}“ wurde verschoben oder abgesagt.`,
    communityStream: (name) => `Für deinen Community-Stream „${name}“ gibt es ein Prüf-Update.`,
    streamingMeterWarning: (rem) => `Du hast 80 % deines Streaming-Kontingents für diesen Abrechnungszeitraum verbraucht (${rem} Minuten übrig). Füge in den Einstellungen Stunden hinzu, um Unterbrechungen zu vermeiden.`,
    streamingMeterExhausted: 'Du hast 100 % deines Streaming-Kontingents für diesen Abrechnungszeitraum erreicht. Upgrade deinen Tarif oder füge ein Stundenpaket in den Einstellungen hinzu, um weiter live zu gehen.',
    streamingMeterLiveGrace: (grace) => `Dein laufender Livestream hat 100 % deines Kontingents für diesen Zeitraum erreicht. Du hast ${grace} Minuten Kulanzzeit zum Beenden oder um in den Einstellungen ein Stundenpaket hinzuzufügen.`,
    studioPromptMeterWarning: (rem) => `Du hast 80 % deiner enthaltenen Design-Studio-Prompts verbraucht (${rem} übrig). Füge jederzeit ein Prompt-Paket hinzu, um weiterzuarbeiten.`,
    studioPromptMeterExhausted: 'Du hast 100 % deiner enthaltenen Design-Studio-Prompts erreicht. Hol dir ein Prompt-Paket, um sofort weiterzubauen.',
    fallbackBody: 'Du hast eine neue Benachrichtigung auf Virvi.',
  },
}

/** Localized single-line summary + action URL for any notification kind. */
export function formatNotificationForEmail(
  kind: string,
  data: Record<string, unknown>,
  locale?: string | null,
): { locale: VirviLocale; text: string; actionUrl: string } {
  const loc = resolveEmailLocale(locale)
  const s = STRINGS[loc]
  const base = config.publicUrl.replace(/\/+$/, '')

  const inWorld = inWorldNoticeText(kind, data, loc)
  if (inWorld) {
    const actionUrl =
      kind === 'beat_minted' || kind === 'giveaway_sent'
        ? `${base}/beats`
        : typeof data.sceneId === 'string'
          ? `${base}/scenes/${encodeURIComponent(data.sceneId)}`
          : base
    return { locale: loc, text: inWorld, actionUrl }
  }

  switch (kind) {
    case 'scene_update':
      return {
        locale: loc,
        text: s.sceneUpdate(str(data.sceneName, 'your scene'), str(data.latest, 'latest')),
        actionUrl: typeof data.sceneId === 'string' ? `${base}/scenes/${encodeURIComponent(data.sceneId)}` : `${base}/scenes`,
      }
    case 'studio_invite':
      return {
        locale: loc,
        text: s.studioInvite(str(data.inviterName, 'Someone'), str(data.designName, 'a design')),
        actionUrl: typeof data.designId === 'string' ? `${base}/studio/${encodeURIComponent(data.designId)}` : `${base}/studio`,
      }
    case 'studio_package_ready':
      return {
        locale: loc,
        text: s.studioPackageReady(str(data.designName, 'your design'), str(data.category, 'wearable')),
        actionUrl: typeof data.designId === 'string' ? `${base}/studio/${encodeURIComponent(data.designId)}` : `${base}/studio`,
      }
    case 'studio_prompts':
    case 'studio_owner':
    case 'studio_support_note':
    case 'studio_help':
      return {
        locale: loc,
        text: s.studioActivity(str(data.designName, 'your design')),
        actionUrl: typeof data.designId === 'string' ? `${base}/studio/${encodeURIComponent(data.designId)}` : `${base}/studio`,
      }
    case 'backup_failed':
      return { locale: loc, text: s.backupFailed, actionUrl: `${base}/settings` }
    case 'model_taken_down':
    case 'model_appeal':
    case 'listing_hidden':
    case 'account_warning':
      return { locale: loc, text: s.moderationNotice(str(data.assetName ?? data.eventName, 'your content')), actionUrl: `${base}/settings` }
    case 'proof_security_alert':
      return { locale: loc, text: s.securityAlert, actionUrl: `${base}/proof` }
    case 'proof_welcome_drop_paid': {
      const amountMana = typeof data.amountMana === 'number' && Number.isFinite(data.amountMana) ? data.amountMana : 100
      const explorerUrl =
        typeof data.explorerUrl === 'string' && /^https:\/\/(?:amoy\.)?polygonscan\.com\/tx\/0x[a-fA-F0-9]{64}$/.test(data.explorerUrl)
          ? data.explorerUrl
          : `${base}/identity`
      return { locale: loc, text: s.proofWelcomeDropPaid(amountMana), actionUrl: explorerUrl }
    }
    case 'contract_payment':
    case 'contract_distributed':
      return { locale: loc, text: s.contractPayment(str(data.contractName, 'your contract')), actionUrl: `${base}/contracts` }
    case 'event_listing_changed':
      return { locale: loc, text: s.eventListingChanged(str(data.eventName, 'your event')), actionUrl: `${base}/events` }
    case 'community_stream':
      return { locale: loc, text: s.communityStream(str(data.streamName, 'your stream')), actionUrl: `${base}/streams` }
    case 'streaming_meter_warning': {
      const rem = typeof data.remainingMinutes === 'number' ? data.remainingMinutes : 0
      return {
        locale: loc,
        text: s.streamingMeterWarning(rem),
        actionUrl: `${base}/settings`,
      }
    }
    case 'streaming_meter_exhausted': {
      const grace = typeof data.liveGraceMinutes === 'number' && data.liveGraceMinutes > 0 ? data.liveGraceMinutes : 0
      return {
        locale: loc,
        text: grace > 0 ? s.streamingMeterLiveGrace(grace) : s.streamingMeterExhausted,
        actionUrl: `${base}/settings`,
      }
    }
    case 'studio_prompt_meter_warning': {
      const rem = typeof data.remaining === 'number' ? data.remaining : 0
      return {
        locale: loc,
        text: s.studioPromptMeterWarning(rem),
        actionUrl: `${base}/studio/checkout/?topup=1`,
      }
    }
    case 'studio_prompt_meter_exhausted':
      return {
        locale: loc,
        text: s.studioPromptMeterExhausted,
        actionUrl: `${base}/studio/checkout/?topup=1`,
      }
    default:
      return { locale: loc, text: s.fallbackBody, actionUrl: base }
  }
}

export function buildNotificationEmail(kind: string, data: Record<string, unknown>, locale?: string | null) {
  const { locale: loc, text, actionUrl } = formatNotificationForEmail(kind, data, locale)
  const s = STRINGS[loc]
  const settingsUrl = `${config.publicUrl.replace(/\/+$/, '')}/settings`
  const subject = `${s.subjectPrefix}: ${text.slice(0, 90)}`
  const html = wrapEmailHtml(
    loc,
    `
    <h2>${escapeHtml(s.subjectPrefix)}</h2>
    <p>${escapeHtml(text)}</p>
    <p><a href="${escapeHtml(actionUrl)}" style="background:#3b82f6;color:white;padding:10px 20px;border-radius:8px;text-decoration:none;display:inline-block">${escapeHtml(s.openVirvi)}</a></p>
    <p style="color:#666;font-size:12px"><a href="${escapeHtml(settingsUrl)}" style="color:#666">${escapeHtml(s.managePrefs)}</a></p>
  `,
  )
  return { locale: loc, subject, html }
}

export function buildNotificationDigestEmail(
  items: Array<{ kind: string; data: Record<string, unknown> }>,
  locale?: string | null,
) {
  const loc = resolveEmailLocale(locale)
  const s = STRINGS[loc]
  const base = config.publicUrl.replace(/\/+$/, '')
  const settingsUrl = `${base}/settings`
  const capped = items.slice(0, MAX_DIGEST_ITEMS)
  const listHtml = capped
    .map((item) => {
      const f = formatNotificationForEmail(item.kind, item.data, loc)
      return `<li style="margin:8px 0"><a href="${escapeHtml(f.actionUrl)}" style="color:#1d4ed8;text-decoration:none">${escapeHtml(f.text)}</a></li>`
    })
    .join('')
  const subject = s.digestSubject(capped.length)
  const html = wrapEmailHtml(
    loc,
    `
    <h2>${escapeHtml(s.digestHeading)}</h2>
    <p>${escapeHtml(s.digestIntro(capped.length))}</p>
    <ul style="padding-left:20px">${listHtml}</ul>
    <p><a href="${escapeHtml(base)}" style="background:#3b82f6;color:white;padding:10px 20px;border-radius:8px;text-decoration:none;display:inline-block">${escapeHtml(s.openVirvi)}</a></p>
    <p style="color:#666;font-size:12px"><a href="${escapeHtml(settingsUrl)}" style="color:#666">${escapeHtml(s.managePrefs)}</a></p>
  `,
  )
  return { locale: loc, subject, html }
}

/** Checks hourly and daily instant-email rate limits for a user. */
export async function canSendInstantNotificationEmail(userId: string, now = new Date()): Promise<boolean> {
  const hourAgo = new Date(now.getTime() - 60 * 60 * 1000)
  const dayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000)
  const [counts] = await db
    .select({
      lastHour: sql<number>`count(*) filter (where ${notifications.emailedAt} >= ${hourAgo.toISOString()}::timestamptz)::int`,
      lastDay: sql<number>`count(*)::int`,
    })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), gte(notifications.emailedAt, dayAgo)))
  return Number(counts?.lastHour ?? 0) < MAX_INSTANT_EMAILS_PER_HOUR && Number(counts?.lastDay ?? 0) < MAX_INSTANT_EMAILS_PER_DAY
}

/** Sends one localized instant notification email if the recipient has a confirmed email and is within rate limits. */
export async function deliverInstantNotificationEmail(
  userId: string,
  notificationId: string | null,
  kind: string,
  data: Record<string, unknown>,
  now = new Date(),
  sender: EmailSender = sendEmail,
): Promise<'sent' | 'rate_limited' | 'skipped'> {
  const [u] = await db
    .select({ email: users.email, emailVerifiedAt: users.emailVerifiedAt, locale: users.locale })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1)
  // Only to a confirmed address (LIV-161): an unconfirmed one may belong to someone else
  if (!u?.email || !u.emailVerifiedAt) return 'skipped'

  if (!(await canSendInstantNotificationEmail(userId, now))) {
    // Leave emailedAt NULL so this notification rolls cleanly into the user's daily digest.
    return 'rate_limited'
  }

  const { subject, html } = buildNotificationEmail(kind, data, u.locale)
  const sent = await sender(u.email, subject, html)
  if (!sent) return 'skipped'

  if (notificationId) {
    await db.update(notifications).set({ emailedAt: now }).where(eq(notifications.id, notificationId))
  }
  await db
    .insert(notificationSettings)
    .values({ userId, lastEmailSentAt: now })
    .onConflictDoUpdate({ target: notificationSettings.userId, set: { lastEmailSentAt: now, updatedAt: sql`now()` } })
  return 'sent'
}

export interface DigestRunResult {
  usersEmailed: number
  notificationsIncluded: number
}

/**
 * Daily email digest runner (LIV-30): bundles each user's unread, un-emailed notifications whose group
 * uses `daily` (or overflowed `instant` rate limits) into ONE localized email, respecting a 20h cooldown.
 */
export async function sendNotificationDigests(
  now = new Date(),
  sender: EmailSender = sendEmail,
): Promise<DigestRunResult> {
  const pending = await db
    .select({
      id: notifications.id,
      userId: notifications.userId,
      kind: notifications.kind,
      data: notifications.data,
      createdAt: notifications.createdAt,
    })
    .from(notifications)
    .where(and(isNull(notifications.readAt), isNull(notifications.emailedAt)))
    .orderBy(asc(notifications.createdAt))
    .limit(5000)

  if (!pending.length) return { usersEmailed: 0, notificationsIncluded: 0 }

  const byUser = new Map<string, typeof pending>()
  for (const row of pending) {
    const list = byUser.get(row.userId) ?? []
    list.push(row)
    byUser.set(row.userId, list)
  }

  const userIds = [...byUser.keys()]
  const [userRows, settingRows] = await Promise.all([
    db.select({ id: users.id, email: users.email, emailVerifiedAt: users.emailVerifiedAt, locale: users.locale }).from(users).where(inArray(users.id, userIds)),
    db.select().from(notificationSettings).where(inArray(notificationSettings.userId, userIds)),
  ])
  const userMap = new Map(userRows.map((u) => [u.id, u]))
  const settingMap = new Map(settingRows.map((s) => [s.userId, s]))

  let usersEmailed = 0
  let notificationsIncluded = 0

  for (const [userId, items] of byUser) {
    const u = userMap.get(userId)
    if (!u?.email || !u.emailVerifiedAt) continue // only to a confirmed address, as the instant emails
    const st = settingMap.get(userId)
    if (st && st.emailDigestEnabled === false) continue
    if (st?.lastDigestSentAt && now.getTime() - st.lastDigestSentAt.getTime() < DIGEST_COOLDOWN_MS) continue

    const muted = st?.muted ?? []
    const channels = (st?.channels ?? {}) as NotificationChannelPrefs
    const eligible = items.filter((item) => {
      if (item.kind === 'studio_invite') return false // dedicated invite email with accept link already sent
      const group = notificationGroupOf(item.kind)
      if (!group) return true // critical ungrouped notifications always qualify if not emailed yet
      const pref = resolveGroupChannels(group, muted, channels)
      return pref.email !== 'off'
    })
    if (!eligible.length) continue

    const batch = eligible.slice(0, MAX_DIGEST_ITEMS)
    const { subject, html } = buildNotificationDigestEmail(
      batch.map((b) => ({ kind: b.kind, data: (b.data ?? {}) as Record<string, unknown> })),
      u.locale,
    )
    const sent = await sender(u.email, subject, html)
    if (!sent) continue

    await db
      .update(notifications)
      .set({ emailedAt: now })
      .where(inArray(notifications.id, batch.map((b) => b.id)))
    await db
      .insert(notificationSettings)
      .values({ userId, lastDigestSentAt: now })
      .onConflictDoUpdate({
        target: notificationSettings.userId,
        set: { lastDigestSentAt: now, updatedAt: sql`now()` },
      })

    usersEmailed++
    notificationsIncluded += batch.length
  }

  return { usersEmailed, notificationsIncluded }
}
