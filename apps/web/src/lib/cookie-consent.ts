import type { VirviLocale } from '@virvixr/shared'

/**
 * Cookie & browser-storage consent state + 9-language legal & privacy copy (LIV-36 + LIV-28).
 */
export const COOKIE_CONSENT_KEY = 'virvi_cookie_consent_v1'
export const COOKIE_CONSENT_VERSION = 1

export type CookieConsentChoice = 'essential' | 'all'

export interface StoredCookieConsent {
  version: number
  choice: CookieConsentChoice
  updatedAt: string
}

export function parseCookieConsent(raw: string | null | undefined): StoredCookieConsent | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<StoredCookieConsent>
    if (
      parsed.version === COOKIE_CONSENT_VERSION &&
      (parsed.choice === 'essential' || parsed.choice === 'all') &&
      typeof parsed.updatedAt === 'string'
    ) {
      return { version: parsed.version, choice: parsed.choice, updatedAt: parsed.updatedAt }
    }
  } catch {
    // ignore malformed storage
  }
  return null
}

export function readCookieConsent(): StoredCookieConsent | null {
  if (typeof window === 'undefined') return null
  try {
    return parseCookieConsent(window.localStorage.getItem(COOKIE_CONSENT_KEY))
  } catch {
    return null
  }
}

export function writeCookieConsent(choice: CookieConsentChoice, now = new Date()): StoredCookieConsent {
  const record: StoredCookieConsent = {
    version: COOKIE_CONSENT_VERSION,
    choice,
    updatedAt: now.toISOString(),
  }
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(COOKIE_CONSENT_KEY, JSON.stringify(record))
    } catch {
      // storage blocked in private window
    }
  }
  return record
}

export interface CookieBannerCopy {
  ariaLabel: string
  title: string
  body: string
  privacyLink: string
  essentialOnly: string
  acceptAll: string
}

export const COOKIE_BANNER_COPY: Record<VirviLocale, CookieBannerCopy> = {
  en: {
    ariaLabel: 'Cookie and storage preferences',
    title: 'Cookies & browser storage',
    body: 'Virvi uses essential storage for sign-in and language settings (no third-party ad trackers), plus optional browser error diagnostics.',
    privacyLink: 'Privacy Policy',
    essentialOnly: 'Essential only',
    acceptAll: 'Accept all',
  },
  ja: {
    ariaLabel: 'Cookieおよびブラウザストレージの設定',
    title: 'Cookieとブラウザストレージ',
    body: 'Virviはログインと言語設定のための必須ストレージのみを使用します（サードパーティ広告トラッカーはありません）。任意でエラー診断を有効にできます。',
    privacyLink: 'プライバシーポリシー',
    essentialOnly: '必須のみ',
    acceptAll: 'すべて同意',
  },
  es: {
    ariaLabel: 'Preferencias de cookies y almacenamiento',
    title: 'Cookies y almacenamiento del navegador',
    body: 'Virvi usa almacenamiento esencial para iniciar sesión y recordar tu idioma (sin rastreadores publicitarios de terceros), más diagnósticos opcionales de errores.',
    privacyLink: 'Política de privacidad',
    essentialOnly: 'Solo esenciales',
    acceptAll: 'Aceptar todo',
  },
  'pt-BR': {
    ariaLabel: 'Preferências de cookies e armazenamento',
    title: 'Cookies e armazenamento do navegador',
    body: 'O Virvi usa armazenamento essencial para login e idioma (sem rastreadores de anúncios de terceiros), além de diagnósticos opcionais de erro.',
    privacyLink: 'Política de Privacidade',
    essentialOnly: 'Somente essenciais',
    acceptAll: 'Aceitar tudo',
  },
  ko: {
    ariaLabel: '쿠키 및 브라우저 저장소 설정',
    title: '쿠키 및 브라우저 저장소',
    body: 'Virvi는 로그인과 언어 설정을 위한 필수 저장소만 사용하며(제3자 광고 추적기 없음), 선택적으로 오류 진단을 활성화할 수 있습니다.',
    privacyLink: '개인정보 처리방침',
    essentialOnly: '필수 항목만',
    acceptAll: '모두 허용',
  },
  'zh-CN': {
    ariaLabel: 'Cookie 与浏览器存储偏好',
    title: 'Cookie 与浏览器存储',
    body: 'Virvi 仅使用必要的浏览器存储来保持登录与语言偏好（无第三方广告追踪器），并可选择开启浏览器错误诊断。',
    privacyLink: '隐私政策',
    essentialOnly: '仅必要项',
    acceptAll: '全部接受',
  },
  ru: {
    ariaLabel: 'Настройки cookie и хранилища браузера',
    title: 'Cookie и хранилище браузера',
    body: 'Virvi использует обязательное хранилище для входа и выбора языка (без сторонних рекламных трекеров), а также опциональную диагностику ошибок.',
    privacyLink: 'Политика конфиденциальности',
    essentialOnly: 'Только обязательные',
    acceptAll: 'Принять все',
  },
  fr: {
    ariaLabel: 'Préférences de cookies et de stockage',
    title: 'Cookies et stockage du navigateur',
    body: 'Virvi utilise un stockage essentiel pour la connexion et la langue (aucun traceur publicitaire tiers), ainsi que des diagnostics d’erreurs facultatifs.',
    privacyLink: 'Politique de confidentialité',
    essentialOnly: 'Essentiels uniquement',
    acceptAll: 'Tout accepter',
  },
  de: {
    ariaLabel: 'Cookie- und Speicher-Einstellungen',
    title: 'Cookies & Browser-Speicher',
    body: 'Virvi nutzt notwendigen Speicher für Anmeldung und Sprache (keine Werbe-Tracker Dritter) sowie optionale Fehlerdiagnose.',
    privacyLink: 'Datenschutz',
    essentialOnly: 'Nur notwendige',
    acceptAll: 'Alle akzeptieren',
  },
}

export interface LegalSummaryCopy {
  privacyTitle: string
  termsTitle: string
  agePoint: string
  cookiesPoint: string
  rightsPoint: string
  subprocessorsPoint: string
  englishControllingNote: string
}

export const LEGAL_SUMMARY_COPY: Record<VirviLocale, LegalSummaryCopy> = {
  en: {
    privacyTitle: 'Privacy at a glance',
    termsTitle: 'Terms at a glance',
    agePoint: '18+ only: Virvi accounts, Design Studio, and payments are for adults aged 18 or older (or age of majority).',
    cookiesPoint: 'No third-party ad cookies: only essential session/language storage and opt-in diagnostics.',
    rightsPoint: 'Your data rights: export your account data or delete your visitor/account data anytime in Settings.',
    subprocessorsPoint: 'Transparent subprocessors: all third-party infrastructure providers are listed below.',
    englishControllingNote: '',
  },
  ja: {
    privacyTitle: 'プライバシー概要',
    termsTitle: '利用規約の概要',
    agePoint: '18歳以上限定：Virviのアカウント、Design Studio、決済は18歳以上（または法定成人年齢以上）の方が対象です。',
    cookiesPoint: 'サードパーティ広告Cookieなし：必須のセッション・言語設定と任意のエラー診断のみ使用します。',
    rightsPoint: 'データ管理の権利：設定ページからいつでもデータのエクスポートや削除ができます。',
    subprocessorsPoint: '委託先（サブプロセッサ）の公開：すべての外部処理サービスを以下に明記しています。',
    englishControllingNote: '以下の英語本文が法的効力を持つ正文となります。',
  },
  es: {
    privacyTitle: 'Privacidad en resumen',
    termsTitle: 'Términos en resumen',
    agePoint: 'Solo mayores de 18 años: las cuentas de Virvi, Design Studio y los pagos son para personas mayores de 18 años.',
    cookiesPoint: 'Sin cookies publicitarias de terceros: solo almacenamiento esencial de sesión/idioma y diagnósticos opcionales.',
    rightsPoint: 'Tus derechos de datos: exporta o elimina tus datos en cualquier momento desde Configuración.',
    subprocessorsPoint: 'Subprocesadores transparentes: todos los proveedores externos figuran en la lista inferior.',
    englishControllingNote: 'El texto en inglés que aparece a continuación es la versión legalmente vinculante.',
  },
  'pt-BR': {
    privacyTitle: 'Privacidade em resumo',
    termsTitle: 'Termos em resumo',
    agePoint: 'Apenas maiores de 18 anos: contas Virvi, Design Studio e pagamentos são destinados a maiores de 18 anos.',
    cookiesPoint: 'Sem cookies de anúncios de terceiros: apenas armazenamento essencial de sessão/idioma e diagnósticos opcionais.',
    rightsPoint: 'Seus direitos de dados: exporte ou exclua seus dados a qualquer momento em Configurações.',
    subprocessorsPoint: 'Subprocessadores transparentes: todos os serviços terceiros estão listados abaixo.',
    englishControllingNote: 'O texto em inglês abaixo é a versão legalmente vinculativa.',
  },
  ko: {
    privacyTitle: '개인정보 요약',
    termsTitle: '이용약관 요약',
    agePoint: '만 18세 이상 전용: Virvi 계정, Design Studio 및 결제는 만 18세 이상 성인만 이용할 수 있습니다.',
    cookiesPoint: '제3자 광고 쿠키 없음: 필수 세션/언어 저장소와 선택적 오류 진단만 사용합니다.',
    rightsPoint: '데이터 권리: 설정에서 언제든지 계정 데이터를 내보내거나 삭제할 수 있습니다.',
    subprocessorsPoint: '투명한 수탁사 목록: 데이터를 처리하는 모든 외부 서비스가 아래에 공개되어 있습니다.',
    englishControllingNote: '아래 영문 본문이 법적 효력을 갖는 기준 문서입니다.',
  },
  'zh-CN': {
    privacyTitle: '隐私概要',
    termsTitle: '服务条款概要',
    agePoint: '仅限 18 岁及以上：Virvi 账户、Design Studio 和支付功能仅面向年满 18 周岁（或当地法定成年年龄）的用户。',
    cookiesPoint: '无第三方广告 Cookie：仅使用必要的登录/语言存储以及可选的错误诊断。',
    rightsPoint: '你的数据权利：随时在“设置”中导出你的数据或删除访客/账户数据。',
    subprocessorsPoint: '透明的第三方处理方：下文列出了所有处理数据的基础设施服务商。',
    englishControllingNote: '下方英文正文为具有法律约束力的正式版本。',
  },
  ru: {
    privacyTitle: 'Конфиденциальность вкратце',
    termsTitle: 'Условия использования вкратце',
    agePoint: 'Только 18+: аккаунты Virvi, Design Studio и платежи предназначены для лиц от 18 лет.',
    cookiesPoint: 'Без сторонних рекламных cookie: только обязательное хранилище сессии/языка и опциональная диагностика.',
    rightsPoint: 'Ваши права на данные: вы можете экспортировать или удалить свои данные в любое время в Настройках.',
    subprocessorsPoint: 'Список обработчиков: все сторонние сервисы инфраструктуры перечислены ниже.',
    englishControllingNote: 'Юридическую силу имеет приведённый ниже текст на английском языке.',
  },
  fr: {
    privacyTitle: 'Confidentialité en bref',
    termsTitle: 'Conditions en bref',
    agePoint: '18 ans et plus : les comptes Virvi, le Design Studio et les paiements sont réservés aux personnes âgées de 18 ans ou plus.',
    cookiesPoint: 'Aucun cookie publicitaire tiers : uniquement le stockage essentiel de session/langue et des diagnostics facultatifs.',
    rightsPoint: 'Vos droits sur vos données : exportez ou supprimez vos données à tout moment dans Paramètres.',
    subprocessorsPoint: 'Sous-traitants transparents : tous nos prestataires techniques sont listés ci-dessous.',
    englishControllingNote: 'Le texte anglais ci-dessous constitue la version juridiquement contraignante.',
  },
  de: {
    privacyTitle: 'Datenschutz auf einen Blick',
    termsTitle: 'Nutzungsbedingungen auf einen Blick',
    agePoint: 'Ab 18 Jahren: Virvi-Konten, Design Studio und Zahlungen richten sich ausschließlich an Personen ab 18 Jahren.',
    cookiesPoint: 'Keine Werbe-Cookies Dritter: nur notwendiger Sitzungs-/Sprachspeicher und optionale Diagnose.',
    rightsPoint: 'Deine Datenrechte: Exportiere oder lösche deine Daten jederzeit in den Einstellungen.',
    subprocessorsPoint: 'Transparente Auftragsverarbeiter: Alle externen Dienste sind unten aufgeführt.',
    englishControllingNote: 'Der nachfolgende englische Text ist rechtlich maßgeblich.',
  },
}
