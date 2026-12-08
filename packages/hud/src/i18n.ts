/**
 * In-world HUD localization for the 9 most-used metaverse languages (LIV-28).
 * Platform-agnostic so Decentraland, Hyperfy, and native AR/XR HUD renderers
 * share one consistent multi-language dictionary.
 */

import { normalizeLocale, type VirviLocale } from '@virvixr/shared'

export const HUD_EN_MESSAGES = {
  'hud.panel.assetBrowser': 'Asset Browser',
  'hud.panel.sceneLayout': 'Scene Layout',
  'hud.panel.eventControl': 'Event Controls',
  'hud.panel.streamControl': 'Stream Controls',
  'hud.panel.worldStatus': 'World Status',
  'hud.panel.notifications': 'Notifications',
  'hud.panel.openMic': 'Open Mic',

  'hud.status.live': 'Live',
  'hud.status.offline': 'Offline',
  'hud.status.visitors': '{count} visitors',
  'hud.status.loading': 'Loading...',

  'hud.action.open': 'Open',
  'hud.action.close': 'Close',
  'hud.action.save': 'Save',
  'hud.action.cancel': 'Cancel',
  'hud.action.claimReward': 'Claim Reward',
  'hud.action.joinStage': 'Join Stage',
  'hud.action.leaveStage': 'Leave Stage',
  'hud.action.mute': 'Mute',
  'hud.action.unmute': 'Unmute',
  'hud.action.privacy': 'Privacy',
} as const

export type HudMessageKey = keyof typeof HUD_EN_MESSAGES
export type HudMessageCatalog = Record<HudMessageKey, string>

export const HUD_MESSAGES: Record<VirviLocale, HudMessageCatalog> = {
  en: HUD_EN_MESSAGES,

  ja: {
    'hud.panel.assetBrowser': 'アセットブラウザ',
    'hud.panel.sceneLayout': 'シーンレイアウト',
    'hud.panel.eventControl': 'イベント管理',
    'hud.panel.streamControl': '配信コントロール',
    'hud.panel.worldStatus': 'ワールド状態',
    'hud.panel.notifications': '通知',
    'hud.panel.openMic': 'オープンマイク',

    'hud.status.live': 'ライブ中',
    'hud.status.offline': 'オフライン',
    'hud.status.visitors': '訪問者 {count}人',
    'hud.status.loading': '読み込み中...',

    'hud.action.open': '開く',
    'hud.action.close': '閉じる',
    'hud.action.save': '保存',
    'hud.action.cancel': 'キャンセル',
    'hud.action.claimReward': 'リワードを受け取る',
    'hud.action.joinStage': 'ステージに参加',
    'hud.action.leaveStage': 'ステージを退出',
    'hud.action.mute': 'ミュート',
    'hud.action.unmute': 'ミュート解除',
    'hud.action.privacy': 'プライバシー',
  },

  es: {
    'hud.panel.assetBrowser': 'Explorador de recursos',
    'hud.panel.sceneLayout': 'Diseño de escena',
    'hud.panel.eventControl': 'Controles de evento',
    'hud.panel.streamControl': 'Controles de transmisión',
    'hud.panel.worldStatus': 'Estado del mundo',
    'hud.panel.notifications': 'Notificaciones',
    'hud.panel.openMic': 'Micrófono abierto',

    'hud.status.live': 'En vivo',
    'hud.status.offline': 'Desconectado',
    'hud.status.visitors': '{count} visitantes',
    'hud.status.loading': 'Cargando...',

    'hud.action.open': 'Abrir',
    'hud.action.close': 'Cerrar',
    'hud.action.save': 'Guardar',
    'hud.action.cancel': 'Cancelar',
    'hud.action.claimReward': 'Reclamar recompensa',
    'hud.action.joinStage': 'Subir al escenario',
    'hud.action.leaveStage': 'Salir del escenario',
    'hud.action.mute': 'Silenciar',
    'hud.action.unmute': 'Activar audio',
    'hud.action.privacy': 'Privacidad',
  },

  'pt-BR': {
    'hud.panel.assetBrowser': 'Navegador de recursos',
    'hud.panel.sceneLayout': 'Layout da cena',
    'hud.panel.eventControl': 'Controles do evento',
    'hud.panel.streamControl': 'Controles de transmissão',
    'hud.panel.worldStatus': 'Status do mundo',
    'hud.panel.notifications': 'Notificações',
    'hud.panel.openMic': 'Microfone aberto',

    'hud.status.live': 'Ao vivo',
    'hud.status.offline': 'Offline',
    'hud.status.visitors': '{count} visitantes',
    'hud.status.loading': 'Carregando...',

    'hud.action.open': 'Abrir',
    'hud.action.close': 'Fechar',
    'hud.action.save': 'Salvar',
    'hud.action.cancel': 'Cancelar',
    'hud.action.claimReward': 'Resgatar recompensa',
    'hud.action.joinStage': 'Entrar no palco',
    'hud.action.leaveStage': 'Sair do palco',
    'hud.action.mute': 'Silenciar',
    'hud.action.unmute': 'Ativar som',
    'hud.action.privacy': 'Privacidade',
  },

  ko: {
    'hud.panel.assetBrowser': '에셋 브라우저',
    'hud.panel.sceneLayout': '씬 레이아웃',
    'hud.panel.eventControl': '이벤트 제어',
    'hud.panel.streamControl': '스트림 제어',
    'hud.panel.worldStatus': '월드 상태',
    'hud.panel.notifications': '알림',
    'hud.panel.openMic': '오픈 마이크',

    'hud.status.live': '라이브',
    'hud.status.offline': '오프라인',
    'hud.status.visitors': '방문자 {count}명',
    'hud.status.loading': '불러오는 중...',

    'hud.action.open': '열기',
    'hud.action.close': '닫기',
    'hud.action.save': '저장',
    'hud.action.cancel': '취소',
    'hud.action.claimReward': '리워드 받기',
    'hud.action.joinStage': '무대 참여',
    'hud.action.leaveStage': '무대 나가기',
    'hud.action.mute': '음소거',
    'hud.action.unmute': '음소거 해제',
    'hud.action.privacy': '개인정보',
  },

  'zh-CN': {
    'hud.panel.assetBrowser': '素材浏览器',
    'hud.panel.sceneLayout': '场景布局',
    'hud.panel.eventControl': '活动控制',
    'hud.panel.streamControl': '推流控制',
    'hud.panel.worldStatus': '世界状态',
    'hud.panel.notifications': '通知',
    'hud.panel.openMic': '开放麦',

    'hud.status.live': '直播中',
    'hud.status.offline': '离线',
    'hud.status.visitors': '{count} 位访客',
    'hud.status.loading': '加载中...',

    'hud.action.open': '打开',
    'hud.action.close': '关闭',
    'hud.action.save': '保存',
    'hud.action.cancel': '取消',
    'hud.action.claimReward': '领取奖励',
    'hud.action.joinStage': '上台',
    'hud.action.leaveStage': '下台',
    'hud.action.mute': '静音',
    'hud.action.unmute': '取消静音',
    'hud.action.privacy': '隐私',
  },

  ru: {
    'hud.panel.assetBrowser': 'Каталог ассетов',
    'hud.panel.sceneLayout': 'Компоновка сцены',
    'hud.panel.eventControl': 'Управление событием',
    'hud.panel.streamControl': 'Управление стримом',
    'hud.panel.worldStatus': 'Статус мира',
    'hud.panel.notifications': 'Уведомления',
    'hud.panel.openMic': 'Открытый микрофон',

    'hud.status.live': 'В эфире',
    'hud.status.offline': 'Офлайн',
    'hud.status.visitors': 'Посетителей: {count}',
    'hud.status.loading': 'Загрузка...',

    'hud.action.open': 'Открыть',
    'hud.action.close': 'Закрыть',
    'hud.action.save': 'Сохранить',
    'hud.action.cancel': 'Отмена',
    'hud.action.claimReward': 'Получить награду',
    'hud.action.joinStage': 'Выйти на сцену',
    'hud.action.leaveStage': 'Покинуть сцену',
    'hud.action.mute': 'Выкл. звук',
    'hud.action.unmute': 'Вкл. звук',
    'hud.action.privacy': 'Приватность',
  },

  fr: {
    'hud.panel.assetBrowser': 'Explorateur de ressources',
    'hud.panel.sceneLayout': 'Mise en scène',
    'hud.panel.eventControl': 'Contrôles d’événement',
    'hud.panel.streamControl': 'Contrôles de diffusion',
    'hud.panel.worldStatus': 'État du monde',
    'hud.panel.notifications': 'Notifications',
    'hud.panel.openMic': 'Micro ouvert',

    'hud.status.live': 'En direct',
    'hud.status.offline': 'Hors ligne',
    'hud.status.visitors': '{count} visiteurs',
    'hud.status.loading': 'Chargement...',

    'hud.action.open': 'Ouvrir',
    'hud.action.close': 'Fermer',
    'hud.action.save': 'Enregistrer',
    'hud.action.cancel': 'Annuler',
    'hud.action.claimReward': 'Réclamer la récompense',
    'hud.action.joinStage': 'Monter sur scène',
    'hud.action.leaveStage': 'Quitter la scène',
    'hud.action.mute': 'Couper le son',
    'hud.action.unmute': 'Réactiver le son',
    'hud.action.privacy': 'Confidentialité',
  },

  de: {
    'hud.panel.assetBrowser': 'Asset-Browser',
    'hud.panel.sceneLayout': 'Szenen-Layout',
    'hud.panel.eventControl': 'Event-Steuerung',
    'hud.panel.streamControl': 'Stream-Steuerung',
    'hud.panel.worldStatus': 'Weltstatus',
    'hud.panel.notifications': 'Benachrichtigungen',
    'hud.panel.openMic': 'Open Mic',

    'hud.status.live': 'Live',
    'hud.status.offline': 'Offline',
    'hud.status.visitors': '{count} Besucher',
    'hud.status.loading': 'Wird geladen...',

    'hud.action.open': 'Öffnen',
    'hud.action.close': 'Schließen',
    'hud.action.save': 'Speichern',
    'hud.action.cancel': 'Abbrechen',
    'hud.action.claimReward': 'Prämie einlösen',
    'hud.action.joinStage': 'Bühne betreten',
    'hud.action.leaveStage': 'Bühne verlassen',
    'hud.action.mute': 'Stummschalten',
    'hud.action.unmute': 'Ton aktivieren',
    'hud.action.privacy': 'Datenschutz',
  },
}

export function tHud(
  locale: VirviLocale | string | null | undefined,
  key: HudMessageKey,
  vars?: Record<string, string | number>,
): string {
  const resolved = normalizeLocale(locale) ?? 'en'
  const catalog = HUD_MESSAGES[resolved] ?? HUD_EN_MESSAGES
  const template = catalog[key] ?? HUD_EN_MESSAGES[key]
  if (!vars) return template
  return template.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? String(vars[k]) : `{${k}}`))
}
