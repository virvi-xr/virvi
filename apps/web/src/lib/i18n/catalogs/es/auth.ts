import type { AuthMessageKey } from '../en/auth'

/**
 * Neutral Latin American Spanish (`es`, tú register) translations for
 * authentication flows, org invites, password reset, email verification, OAuth, and app sign-in.
 */
export const AUTH_ES_MESSAGES = {
  // Auth callback & handoff
  'auth.signingIn': 'Iniciando sesión...',
  'auth.backToLogin': 'Volver al inicio de sesión',
  'auth.goToLogin': 'Ir al inicio de sesión',
  'auth.goToDashboard': 'Ir al panel',
  'auth.handoff.linkSignsInAs': 'Este enlace inicia sesión como:',
  'auth.handoff.continueAsThem': 'Continuar con esta cuenta',
  'auth.handoff.staySignedInAs': 'Seguir con la sesión iniciada como',

  // Org invite
  'auth.invite.invalidToken': 'Token de invitación inválido o faltante.',
  'auth.invite.failed': 'No se pudo aceptar la invitación.',
  'auth.invite.accepting': 'Aceptando invitación...',
  'auth.invite.acceptedTitle': 'Invitación aceptada',
  'auth.invite.acceptedBody': 'Has sido agregado a la organización.',
  'auth.invite.loginTitle': 'Has sido invitado',
  'auth.invite.loginBody':
    'Inicia sesión o crea una cuenta para aceptar esta invitación. Se aplicará automáticamente después de iniciar sesión.',

  // Reset password
  'auth.reset.title': 'Restablece tu contraseña',
  'auth.reset.invalidToken': 'Token de restablecimiento inválido o faltante.',
  'auth.reset.successTitle': 'Contraseña restablecida',
  'auth.reset.successBody': 'Tu contraseña se ha actualizado. Ya puedes iniciar sesión con tu nueva contraseña.',
  'auth.reset.minLength': 'La contraseña debe tener al menos 8 caracteres.',
  'auth.reset.mismatch': 'Las contraseñas no coinciden.',
  'auth.reset.failed': 'No se pudo restablecer la contraseña.',
  'auth.reset.newPassword': 'Nueva contraseña',
  'auth.reset.confirmPassword': 'Confirmar contraseña',
  'auth.reset.submitting': 'Restableciendo...',
  'auth.reset.submit': 'Restablecer contraseña',

  // Verify email
  'auth.verify.confirming': 'Confirmando tu correo electrónico…',
  'auth.verify.okTitle': 'Correo confirmado',
  'auth.verify.okBody': '{email} quedó confirmado para tu cuenta de Virvi.',
  'auth.verify.goToVirvi': 'Ir a Virvi',
  'auth.verify.errorTitle': 'Ese enlace no funcionó',
  'auth.verify.openSettings': 'Abrir Ajustes',
  'auth.verify.networkError': 'Error de red. Recarga la página para intentarlo de nuevo.',

  // OAuth authorize
  'oauth.titleNamed': 'Conectar {name} a Virvi',
  'oauth.titleGeneric': 'Conectar una app a Virvi',
  'oauth.unregisteredRedirect':
    'El enlace de inicio de sesión de esta app redirige a una dirección no registrada, así que Virvi no la conectará.',
  'oauth.unknownApp': 'Virvi no reconoce esta app. Vuelve a iniciar la conexión desde la app.',
  'oauth.chooseScene': 'Elige al menos una escena o permite que la app use todas.',
  'oauth.unsafeRedirect': 'Se rechazó una URL de redirección insegura.',
  'oauth.connectFailed': 'No se pudo conectar la app. Inténtalo de nuevo.',
  'oauth.fullAccountRequired': 'Inicia sesión con una cuenta completa de Virvi para conectar una app.',
  'oauth.consentIntro':
    '{app} quiere usar tu cuenta de Virvi ({account}) a través del servidor MCP de Virvi y te devolverá a',
  'oauth.onlyTrust': 'Solo conecta apps en las que confíes.',
  'oauth.legend': 'Qué puede hacer',
  'oauth.readOnlyLabel': 'Solo lectura:',
  'oauth.readOnlyDesc': 'ver tus escenas, eventos, archivos multimedia y analítica, sin modificar nada.',
  'oauth.fullAccessLabel': 'Acceso completo:',
  'oauth.fullAccessDesc':
    'también modificar escenas, presets, elementos, horarios y eventos, igual que tú. Los pagos, publicaciones, sorteos e invitaciones siguen siendo exclusivos del panel.',
  'oauth.limitScenes': 'Solo algunas escenas (no podrá ver nada más)',
  'oauth.loadingScenes': 'Cargando tus escenas…',
  'oauth.noScenes': 'Todavía no tienes escenas.',
  'oauth.scenesLegend': 'Escenas que la app puede usar',
  'oauth.durationNote':
    'La conexión dura 90 días. Aparece en Ajustes → Claves API junto con la actividad de la app, y eliminarla ahí le quita el acceso.',
  'oauth.allow': 'Permitir',
  'oauth.deny': 'Denegar',
  'oauth.oidcTitleNamed': 'Iniciar sesión en {name} con Virvi',
  'oauth.oidcTitleGeneric': 'Iniciar sesión con Virvi',
  'oauth.oidcIntro': '{app} quiere iniciar sesión como {account} y devolverte a',
  'oauth.oidcScopesHeading': 'Información que recibirá esta app',
  'oauth.oidcReadOnlyNote':
    'Iniciar sesión solo comparte los datos de identidad indicados arriba. No puede editar tus escenas, archivos multimedia ni claves API, y puedes revocarlo en cualquier momento desde Ajustes → Cuenta.',
  'oauth.oidcContinue': 'Continuar con Virvi',
  'oauth.oidcPkceRequired': 'Esta app pública no envió un desafío PKCE S256, por lo que Virvi rechazó la solicitud.',
  'oauth.oidcScopeNotAllowed': 'Esta app solicitó un alcance (scope) que no tiene permitido usar.',
  'oauth.scope.openid.label': 'ID de cuenta Virvi',
  'oauth.scope.openid.desc': 'Confirma tu identidad con un identificador estable de Virvi.',
  'oauth.scope.profile.label': 'Perfil y usuario',
  'oauth.scope.profile.desc': 'Tu nombre visible, handle de Virvi Proof (si tienes uno) y avatar.',
  'oauth.scope.email.label': 'Correo electrónico',
  'oauth.scope.email.desc': 'Tu dirección de correo electrónico y si está verificada.',
  'oauth.scope.proof.label': 'Virvi Proof y reputación',
  'oauth.scope.proof.desc': 'Tu URN de Virvi Proof, huella génesis, cantidad de cuentas verificadas, karma y nivel de confianza.',
  'oauth.scope.wallets.label': 'Wallets verificadas',
  'oauth.scope.wallets.desc': 'Las direcciones de wallet que verificaste criptográficamente en Virvi.',

  // Virvi App Sign-In / Signed-In
  'appSignIn.title': 'Iniciar sesión en la app de Virvi',
  'appSignIn.signedInAs': 'Sesión iniciada como {account}.',
  'appSignIn.yourAccount': 'tu cuenta',
  'appSignIn.continue': 'Continuar a la app de Virvi',
  'appSignIn.notYou': '¿No eres tú?',
  'appSignIn.working': 'Iniciando sesión en la app de Virvi…',
  'appSignIn.didntOpen': 'Si la app de Virvi no se abrió, vuelve a ella e inténtalo de nuevo.',
  'appSignIn.codeHint': 'Si el enlace del navegador no vuelve a la app, usa «Iniciar sesión con un código» dentro de la app de Virvi.',
  'appSignedIn.title': 'Sesión iniciada',
  'appSignedIn.body': 'Puedes volver a la app de Virvi y cerrar esta pestaña.',
} as const satisfies Record<AuthMessageKey, string>
