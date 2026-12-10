/**
 * Extended English UI strings for authentication callbacks, handoffs, invites,
 * password resets, email verification, OAuth authorization, and app sign-in (LIV-297).
 */
export const AUTH_EN_MESSAGES = {
  // Auth callback & handoff
  'auth.signingIn': 'Signing you in...',
  'auth.backToLogin': 'Back to login',
  'auth.goToLogin': 'Go to login',
  'auth.goToDashboard': 'Go to dashboard',
  'auth.handoff.linkSignsInAs': 'This link signs you in as:',
  'auth.handoff.continueAsThem': 'Continue as them',
  'auth.handoff.staySignedInAs': 'Stay signed in as',

  // Org invite
  'auth.invite.invalidToken': 'Invalid or missing invite token.',
  'auth.invite.failed': 'Failed to accept invite.',
  'auth.invite.accepting': 'Accepting invite...',
  'auth.invite.acceptedTitle': 'Invite accepted',
  'auth.invite.acceptedBody': 'You have been added to the organization.',
  'auth.invite.loginTitle': 'You have been invited',
  'auth.invite.loginBody':
    'Log in or create an account to accept this invite. The invite will be applied automatically after you sign in.',

  // Reset password
  'auth.reset.title': 'Reset your password',
  'auth.reset.invalidToken': 'Invalid or missing reset token.',
  'auth.reset.successTitle': 'Password reset successful',
  'auth.reset.successBody': 'Your password has been updated. You can now log in with your new password.',
  'auth.reset.minLength': 'Password must be at least 8 characters.',
  'auth.reset.mismatch': 'Passwords do not match.',
  'auth.reset.failed': 'Failed to reset password.',
  'auth.reset.newPassword': 'New password',
  'auth.reset.confirmPassword': 'Confirm password',
  'auth.reset.submitting': 'Resetting...',
  'auth.reset.submit': 'Reset Password',

  // Verify email
  'auth.verify.confirming': 'Confirming your email…',
  'auth.verify.okTitle': 'Email confirmed',
  'auth.verify.okBody': '{email} is confirmed for your Virvi account.',
  'auth.verify.goToVirvi': 'Go to Virvi',
  'auth.verify.errorTitle': "That link didn't work",
  'auth.verify.openSettings': 'Open Settings',
  'auth.verify.networkError': 'Network error. Reload the page to try again.',

  // OAuth authorize
  'oauth.titleNamed': 'Connect {name} to Virvi',
  'oauth.titleGeneric': 'Connect an app to Virvi',
  'oauth.unregisteredRedirect': "This app's sign-in link sends you somewhere it didn't register, so Virvi won't connect it.",
  'oauth.unknownApp': "Virvi doesn't know this app. Start connecting again from the app.",
  'oauth.chooseScene': 'Choose at least one scene, or let the app use all of them.',
  'oauth.unsafeRedirect': 'Refused unsafe redirect URL.',
  'oauth.connectFailed': "Couldn't connect the app. Try again.",
  'oauth.fullAccountRequired': 'Sign in with a full Virvi account to connect an app.',
  'oauth.consentIntro':
    "{app} wants to use your Virvi account ({account}) through Virvi's MCP server, and will send you back to",
  'oauth.onlyTrust': 'Only connect apps you trust.',
  'oauth.legend': 'What it can do',
  'oauth.readOnlyLabel': 'Read only:',
  'oauth.readOnlyDesc': 'see your scenes, events, media and analytics, and change nothing.',
  'oauth.fullAccessLabel': 'Full access:',
  'oauth.fullAccessDesc':
    'also change scenes, presets, items, schedules and events, as you can. Paying, publishing, raffles and inviting people stay with you in the dashboard.',
  'oauth.limitScenes': "Only some scenes (it then can't see anything else)",
  'oauth.loadingScenes': 'Loading your scenes…',
  'oauth.noScenes': 'You have no scenes yet.',
  'oauth.scenesLegend': 'Scenes the app can use',
  'oauth.durationNote':
    'The connection lasts 90 days. It shows in Settings → API Keys, with what the app did, and deleting it there cuts the app off.',
  'oauth.allow': 'Allow',
  'oauth.deny': 'Deny',
  'oauth.oidcTitleNamed': 'Sign in to {name} with Virvi',
  'oauth.oidcTitleGeneric': 'Sign in with Virvi',
  'oauth.oidcIntro': '{app} wants to sign you in as {account} and return you to',
  'oauth.oidcScopesHeading': 'Information this app will receive',
  'oauth.oidcReadOnlyNote':
    'Signing in only shares the identity details listed above. It cannot edit your scenes, media, or API keys, and you can revoke it anytime in Settings → Account.',
  'oauth.oidcContinue': 'Continue with Virvi',
  'oauth.oidcPkceRequired': "This public app didn't send a PKCE S256 challenge, so Virvi refused the sign-in request.",
  'oauth.oidcScopeNotAllowed': 'This app requested a scope it is not permitted to use.',
  'oauth.scope.openid.label': 'Virvi Account ID',
  'oauth.scope.openid.desc': 'Confirms your identity with a stable Virvi user ID.',
  'oauth.scope.profile.label': 'Profile & Handle',
  'oauth.scope.profile.desc': 'Your display name, Virvi Proof handle (if set), and profile avatar.',
  'oauth.scope.email.label': 'Email Address',
  'oauth.scope.email.desc': 'Your account email address and verification status.',
  'oauth.scope.proof.label': 'Virvi Proof & Reputation',
  'oauth.scope.proof.desc': 'Your Virvi Proof identity URN, genesis fingerprint, verified bindings count, karma, and trust tier.',
  'oauth.scope.wallets.label': 'Verified Wallets',
  'oauth.scope.wallets.desc': 'Wallet addresses you have cryptographically verified on Virvi.',

  // Virvi App Sign-In / Signed-In
  'appSignIn.title': 'Sign in to the Virvi app',
  'appSignIn.signedInAs': 'Signed in as {account}.',
  'appSignIn.yourAccount': 'your account',
  'appSignIn.continue': 'Continue to the Virvi app',
  'appSignIn.notYou': 'Not you?',
  'appSignIn.working': 'Signing you in to the Virvi app…',
  'appSignIn.didntOpen': "If the Virvi app didn't open, go back to it and try again.",
  'appSignIn.codeHint': 'If the browser link does not return to the app, use Sign in with a code in the Virvi app instead.',
  'appSignedIn.title': "You're signed in",
  'appSignedIn.body': 'You can return to the Virvi app and close this tab.',
} as const

export type AuthMessageKey = keyof typeof AUTH_EN_MESSAGES
