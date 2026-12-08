import { localeDir, normalizeLocale, SUPPORTED_LOCALES, type VirviLocale } from '@virvixr/shared'

export interface EmailCopy {
  verifySubject: string
  verifyHeading: string
  verifyBody: string
  verifyCta: string
  verifyFooter: string

  resetSubject: string
  resetHeading: string
  resetBody: string
  resetCta: string
  resetFooter: string

  orgInviteSubject: string
  orgInviteHeading: string
  orgInviteBody: string
  orgInviteCta: string
  orgInviteFooter: string

  designInviteSubject: string
  designInviteHeading: string
  designInviteBody: string
  designInviteCta: string
  designInviteFooter: string
}

export const EMAIL_MESSAGES: Record<VirviLocale, EmailCopy> = {
  en: {
    verifySubject: 'Confirm your email for Virvi',
    verifyHeading: 'Confirm your email',
    verifyBody: 'Open the link below to confirm this is your email address for your Virvi account. The link works once and expires in 24 hours.',
    verifyCta: 'Confirm my email',
    verifyFooter: "If you didn't make a Virvi account, you can ignore this email.",

    resetSubject: 'Reset your Virvi password',
    resetHeading: 'Reset your password',
    resetBody: 'Click the link below to reset your password. This link expires in 1 hour.',
    resetCta: 'Reset Password',
    resetFooter: "If you didn't request this, you can ignore this email.",

    orgInviteSubject: "You've been invited to {orgName} on Virvi",
    orgInviteHeading: "You've been invited to {orgName}",
    orgInviteBody: '{inviterName} invited you to join their organization on Virvi.',
    orgInviteCta: 'Accept Invite',
    orgInviteFooter: "If you don't have a Virvi account, you'll be able to create one.",

    designInviteSubject: '{inviterName} invited you to {designName} on Virvi',
    designInviteHeading: "You've been invited to a design",
    designInviteBody: '{inviterName} invited you to join {designName} in the Virvi Design Studio.',
    designInviteCta: 'Open the invite',
    designInviteFooter: "The invite expires in 14 days. If you don't have a Virvi account, you can make one first.",
  },

  ja: {
    verifySubject: 'Virviのメールアドレスを確認してください',
    verifyHeading: 'メールアドレスの確認',
    verifyBody: '以下のリンクを開いて、Virviアカウントのメールアドレスを確認してください。リンクは1回限り有効で、24時間後に期限切れになります。',
    verifyCta: 'メールアドレスを確認',
    verifyFooter: 'Virviアカウントを作成した覚えがない場合は、このメールを無視してください。',

    resetSubject: 'Virviのパスワードをリセット',
    resetHeading: 'パスワードのリセット',
    resetBody: '以下のリンクをクリックしてパスワードをリセットしてください。このリンクは1時間後に期限切れになります。',
    resetCta: 'パスワードをリセット',
    resetFooter: 'このリクエストに心当たりがない場合は、このメールを無視してください。',

    orgInviteSubject: 'Virviの {orgName} に招待されました',
    orgInviteHeading: '{orgName} への招待',
    orgInviteBody: '{inviterName} があなたをVirviの組織に招待しました。',
    orgInviteCta: '招待を承認',
    orgInviteFooter: 'Virviアカウントをお持ちでない場合でも、すぐに作成できます。',

    designInviteSubject: '{inviterName} がVirviの「{designName}」に招待しました',
    designInviteHeading: 'デザインに招待されました',
    designInviteBody: '{inviterName} があなたをVirvi Design Studioの「{designName}」に招待しました。',
    designInviteCta: '招待を開く',
    designInviteFooter: '招待は14日間有効です。Virviアカウントをお持ちでない場合は、先に作成できます。',
  },

  es: {
    verifySubject: 'Confirma tu correo electrónico en Virvi',
    verifyHeading: 'Confirma tu correo electrónico',
    verifyBody: 'Abre el siguiente enlace para confirmar que este es el correo de tu cuenta de Virvi. El enlace funciona una vez y caduca en 24 horas.',
    verifyCta: 'Confirmar mi correo',
    verifyFooter: 'Si no creaste una cuenta de Virvi, puedes ignorar este correo.',

    resetSubject: 'Restablece tu contraseña de Virvi',
    resetHeading: 'Restablece tu contraseña',
    resetBody: 'Haz clic en el siguiente enlace para restablecer tu contraseña. Este enlace caduca en 1 hora.',
    resetCta: 'Restablecer contraseña',
    resetFooter: 'Si no solicitaste esto, puedes ignorar este correo.',

    orgInviteSubject: 'Te invitaron a {orgName} en Virvi',
    orgInviteHeading: 'Te invitaron a {orgName}',
    orgInviteBody: '{inviterName} te invitó a unirte a su organización en Virvi.',
    orgInviteCta: 'Aceptar invitación',
    orgInviteFooter: 'Si aún no tienes una cuenta de Virvi, podrás crear una.',

    designInviteSubject: '{inviterName} te invitó a {designName} en Virvi',
    designInviteHeading: 'Te invitaron a un diseño',
    designInviteBody: '{inviterName} te invitó a colaborar en {designName} en Virvi Design Studio.',
    designInviteCta: 'Abrir invitación',
    designInviteFooter: 'La invitación caduca en 14 días. Si no tienes cuenta de Virvi, puedes crear una primero.',
  },

  'pt-BR': {
    verifySubject: 'Confirme seu e-mail na Virvi',
    verifyHeading: 'Confirme seu e-mail',
    verifyBody: 'Abra o link abaixo para confirmar que este é o e-mail da sua conta Virvi. O link funciona uma vez e expira em 24 horas.',
    verifyCta: 'Confirmar meu e-mail',
    verifyFooter: 'Se você não criou uma conta na Virvi, pode ignorar este e-mail.',

    resetSubject: 'Redefina sua senha da Virvi',
    resetHeading: 'Redefina sua senha',
    resetBody: 'Clique no link abaixo para redefinir sua senha. Este link expira em 1 hora.',
    resetCta: 'Redefinir senha',
    resetFooter: 'Se você não solicitou isso, pode ignorar este e-mail.',

    orgInviteSubject: 'Você foi convidado para {orgName} na Virvi',
    orgInviteHeading: 'Você foi convidado para {orgName}',
    orgInviteBody: '{inviterName} convidou você para entrar na organização na Virvi.',
    orgInviteCta: 'Aceitar convite',
    orgInviteFooter: 'Se você ainda não tem uma conta Virvi, poderá criar uma.',

    designInviteSubject: '{inviterName} convidou você para {designName} na Virvi',
    designInviteHeading: 'Você foi convidado para um design',
    designInviteBody: '{inviterName} convidou você para colaborar em {designName} no Virvi Design Studio.',
    designInviteCta: 'Abrir convite',
    designInviteFooter: 'O convite expira em 14 dias. Se você não tem conta na Virvi, pode criar uma primeiro.',
  },

  ko: {
    verifySubject: 'Virvi 이메일 주소를 확인해 주세요',
    verifyHeading: '이메일 확인',
    verifyBody: '아래 링크를 열어 Virvi 계정의 이메일 주소를 확인해 주세요. 이 링크는 1회만 사용할 수 있으며 24시간 후 만료됩니다.',
    verifyCta: '이메일 확인하기',
    verifyFooter: 'Virvi 계정을 만든 적이 없다면 이 이메일을 무시하셔도 됩니다.',

    resetSubject: 'Virvi 비밀번호 재설정',
    resetHeading: '비밀번호 재설정',
    resetBody: '아래 링크를 클릭하여 비밀번호를 재설정하세요. 이 링크는 1시간 후 만료됩니다.',
    resetCta: '비밀번호 재설정',
    resetFooter: '요청하지 않으셨다면 이 이메일을 무시하셔도 됩니다.',

    orgInviteSubject: 'Virvi의 {orgName}에 초대되었습니다',
    orgInviteHeading: '{orgName} 초대',
    orgInviteBody: '{inviterName} 님이 Virvi 조직에 회원님을 초대했습니다.',
    orgInviteCta: '초대 수락',
    orgInviteFooter: 'Virvi 계정이 없어도 바로 새 계정을 만들 수 있습니다.',

    designInviteSubject: '{inviterName} 님이 Virvi의 {designName}에 초대했습니다',
    designInviteHeading: '디자인에 초대되었습니다',
    designInviteBody: '{inviterName} 님이 Virvi Design Studio의 {designName}에 회원님을 초대했습니다.',
    designInviteCta: '초대 열기',
    designInviteFooter: '초대는 14일 후 만료됩니다. Virvi 계정이 없다면 먼저 만들 수 있습니다.',
  },

  'zh-CN': {
    verifySubject: '请确认你的 Virvi 电子邮箱',
    verifyHeading: '确认你的邮箱',
    verifyBody: '请打开下方链接确认这是你用于 Virvi 账号的电子邮箱。该链接仅可使用一次，将在 24 小时后失效。',
    verifyCta: '确认我的邮箱',
    verifyFooter: '如果你没有创建 Virvi 账号，可以忽略此邮件。',

    resetSubject: '重置你的 Virvi 密码',
    resetHeading: '重置你的密码',
    resetBody: '点击下方链接重置你的密码。该链接将在 1 小时后失效。',
    resetCta: '重置密码',
    resetFooter: '如果你没有发起此请求，可以忽略此邮件。',

    orgInviteSubject: '你被邀请加入 Virvi 上的 {orgName}',
    orgInviteHeading: '你被邀请加入 {orgName}',
    orgInviteBody: '{inviterName} 邀请你加入他们在 Virvi 上的组织。',
    orgInviteCta: '接受邀请',
    orgInviteFooter: '如果你还没有 Virvi 账号，可以立即创建一个。',

    designInviteSubject: '{inviterName} 邀请你加入 Virvi 上的 {designName}',
    designInviteHeading: '你收到了一个设计邀请',
    designInviteBody: '{inviterName} 邀请你在 Virvi Design Studio 中协作参与 {designName}。',
    designInviteCta: '打开邀请',
    designInviteFooter: '此邀请 14 天内有效。如果你还没有 Virvi 账号，可以先创建一个。',
  },

  ru: {
    verifySubject: 'Подтвердите электронную почту для Virvi',
    verifyHeading: 'Подтвердите эл. почту',
    verifyBody: 'Откройте ссылку ниже, чтобы подтвердить адрес электронной почты для вашего аккаунта Virvi. Ссылка одноразовая и действует 24 часа.',
    verifyCta: 'Подтвердить почту',
    verifyFooter: 'Если вы не создавали аккаунт Virvi, просто проигнорируйте это письмо.',

    resetSubject: 'Сброс пароля Virvi',
    resetHeading: 'Сброс пароля',
    resetBody: 'Нажмите на ссылку ниже, чтобы сбросить пароль. Ссылка действительна в течение 1 часа.',
    resetCta: 'Сбросить пароль',
    resetFooter: 'Если вы не запрашивали сброс, просто проигнорируйте это письмо.',

    orgInviteSubject: 'Вас пригласили в {orgName} на Virvi',
    orgInviteHeading: 'Приглашение в {orgName}',
    orgInviteBody: '{inviterName} приглашает вас присоединиться к организации на Virvi.',
    orgInviteCta: 'Принять приглашение',
    orgInviteFooter: 'Если у вас еще нет аккаунта Virvi, вы сможете создать его.',

    designInviteSubject: '{inviterName} приглашает вас в проект {designName} на Virvi',
    designInviteHeading: 'Вас пригласили в дизайн-проект',
    designInviteBody: '{inviterName} приглашает вас присоединиться к {designName} в Virvi Design Studio.',
    designInviteCta: 'Открыть приглашение',
    designInviteFooter: 'Приглашение действует 14 дней. Если у вас нет аккаунта Virvi, вы можете сначала создать его.',
  },

  fr: {
    verifySubject: 'Confirmez votre adresse e-mail pour Virvi',
    verifyHeading: 'Confirmez votre e-mail',
    verifyBody: 'Ouvrez le lien ci-dessous pour confirmer cette adresse e-mail pour votre compte Virvi. Ce lien est à usage unique et expire dans 24 heures.',
    verifyCta: 'Confirmer mon e-mail',
    verifyFooter: "Si vous n'avez pas créé de compte Virvi, vous pouvez ignorer cet e-mail.",

    resetSubject: 'Réinitialisez votre mot de passe Virvi',
    resetHeading: 'Réinitialisez votre mot de passe',
    resetBody: 'Cliquez sur le lien ci-dessous pour réinitialiser votre mot de passe. Ce lien expire dans 1 heure.',
    resetCta: 'Réinitialiser le mot de passe',
    resetFooter: "Si vous n'êtes pas à l'origine de cette demande, vous pouvez ignorer cet e-mail.",

    orgInviteSubject: 'Vous êtes invité à rejoindre {orgName} sur Virvi',
    orgInviteHeading: 'Invitation à rejoindre {orgName}',
    orgInviteBody: '{inviterName} vous a invité à rejoindre son organisation sur Virvi.',
    orgInviteCta: "Accepter l'invitation",
    orgInviteFooter: "Si vous n'avez pas encore de compte Virvi, vous pourrez en créer un.",

    designInviteSubject: '{inviterName} vous a invité sur {designName} sur Virvi',
    designInviteHeading: 'Vous êtes invité à collaborer sur un design',
    designInviteBody: '{inviterName} vous a invité à rejoindre {designName} dans Virvi Design Studio.',
    designInviteCta: "Ouvrir l'invitation",
    designInviteFooter: "L'invitation expire dans 14 jours. Si vous n'avez pas de compte Virvi, vous pouvez d'abord en créer un.",
  },

  de: {
    verifySubject: 'Bestätige deine E-Mail-Adresse für Virvi',
    verifyHeading: 'E-Mail-Adresse bestätigen',
    verifyBody: 'Öffne den Link unten, um diese E-Mail-Adresse für dein Virvi-Konto zu bestätigen. Der Link ist einmalig gültig und läuft in 24 Stunden ab.',
    verifyCta: 'Meine E-Mail bestätigen',
    verifyFooter: 'Wenn du kein Virvi-Konto erstellt hast, kannst du diese E-Mail ignorieren.',

    resetSubject: 'Setze dein Virvi-Passwort zurück',
    resetHeading: 'Passwort zurücksetzen',
    resetBody: 'Klicke auf den Link unten, um dein Passwort zurückzusetzen. Dieser Link läuft in 1 Stunde ab.',
    resetCta: 'Passwort zurücksetzen',
    resetFooter: 'Wenn du dies nicht angefordert hast, kannst du diese E-Mail ignorieren.',

    orgInviteSubject: 'Du wurdest zu {orgName} auf Virvi eingeladen',
    orgInviteHeading: 'Einladung zu {orgName}',
    orgInviteBody: '{inviterName} hat dich eingeladen, der Organisation auf Virvi beizutreten.',
    orgInviteCta: 'Einladung annehmen',
    orgInviteFooter: 'Falls du noch kein Virvi-Konto hast, kannst du eines erstellen.',

    designInviteSubject: '{inviterName} hat dich zu {designName} auf Virvi eingeladen',
    designInviteHeading: 'Du wurdest zu einem Design eingeladen',
    designInviteBody: '{inviterName} hat dich eingeladen, an {designName} im Virvi Design Studio mitzuarbeiten.',
    designInviteCta: 'Einladung öffnen',
    designInviteFooter: 'Die Einladung läuft in 14 Tagen ab. Falls du noch kein Virvi-Konto hast, kannst du zuerst eines erstellen.',
  },
}

export function resolveEmailLocale(raw?: string | null): VirviLocale {
  return normalizeLocale(raw) ?? 'en'
}

export function interpolate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? vars[k] : `{${k}}`))
}

export function wrapEmailHtml(locale: VirviLocale, innerHtml: string): string {
  return `<div lang="${locale}" dir="${localeDir(locale)}">${innerHtml}</div>`
}

export { SUPPORTED_LOCALES }
