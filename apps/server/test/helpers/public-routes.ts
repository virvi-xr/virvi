// Shared by the scene-pass and trial guard route walks.
// Routes that never read a bearer token (signed fetch, webhook keys, codes, public browse, static).
// A new public route must be added here deliberately, with its reason.
// Exact `METHOD url` matches.
export const PUBLIC_EXACT = [
  'POST /api/auth/register', // creates an account from email + password; no bearer
  'POST /api/auth/login', // email + password; no bearer
  'POST /api/auth/refresh', // takes a refresh token only; an access token (pass or account) gets 401 "Not a refresh token"
  'POST /api/auth/trial', // public: Turnstile token + device id; creates a trial session
  'POST /api/auth/platform', // DCL signed fetch; issues the pass
  'GET /api/auth/providers', // static list of enabled sign-in providers
  'POST /api/auth/forgot-password', // email only
  'POST /api/auth/reset-password', // reset token in body
  'POST /api/auth/verify-email', // the emailed link's token in body (LIV-161)
  'POST /api/auth/wallet/challenge', // nonce for an address; no bearer
  'POST /api/auth/handoff/exchange', // single-use code in body
  'POST /api/setup', // DCL signed fetch (location setup)
  'POST /api/setup/status', // DCL signed fetch (location setup status)
  'GET /api/setup/scene', // public: Virvi scene for a set-up location (guest content-only connect)
  'GET /api/setup/models', // public: model list for a set-up location
  'GET /api/hyperfy/feed', // world-key auth
  'POST /api/hyperfy/analytics', // world-key auth
  'GET /api/hyperfy/beat', // world-key auth; the world's scene's BEAT and code (LIV-193)
  'POST /api/beats/claim-code/open', // public: a fresh, signed door code is the permission (LIV-181)
  'GET /api/hyperfy/beat-qr.png', // public: the QR of a fresh, signed Hyperfy code shown in-world (LIV-193)
  'POST /api/hyperfy/rule-click', // world-key auth; the world's app passes on a visitor's click (LIV-196)
  'POST /api/hyperfy/pair', // world-key auth; the HUD starts a pairing
  'GET /api/hyperfy/pair/:code/qr.png', // public: the code is the auth (QR of its approve link)
  'POST /api/hyperfy/pair/:code/claim', // the code plus the browser secret is the auth
  'POST /api/hyperfy/pairings/:id/renew', // the pairing's browser secret is the auth
  'POST /api/hyperfy/pairings/vouch', // world-secret auth; a hosted world speaks for its player
  'GET /api/hyperfy/app.hyp', // public: the built Virvi Hyperfy app download
  'GET /.well-known/oauth-protected-resource', // public: OAuth metadata for MCP clients (LIV-170)
  'GET /.well-known/oauth-protected-resource/mcp', // public: the same, at the resource's path
  'GET /.well-known/oauth-authorization-server', // public: OAuth server metadata
  'POST /oauth/register', // public: dynamic client registration (an app, not a person)
  'POST /oauth/token', // the one-time code plus its PKCE verifier is the auth
  'GET /api/oauth/clients/:clientId', // public: an app's name and redirect URIs, for the approval page
  'GET /api/public/events', // public: What's on, public sources only (LIV-244)
  'GET /api/public/events/:id', // public: one event from a public source (LIV-244)
  'POST /api/public/events/:id/report', // public: anyone may report a What's on listing; rate-limited per network (LIV-34)
  'GET /api/platforms', // public: extensible world/metaverse registry (verified worlds; optional bearer adds caller's own) (LIV-289)
  'GET /api/open-mic/sessions/:sessionId/public', // public: live Open Mic stage/lineup board (LIV-288)
  'GET /api/scenes/:sceneId/open-mic/active', // public: active Open Mic summary for in-world HUDs & visitors (LIV-288)
  'POST /api/ar/spaces/:id/analytics', // public for a published space (visits from a headset)
  'POST /api/ar/spaces/:id/report', // public for a published space (a visitor reports it from the headset menu)
  'POST /api/ar/pair', // public: a headset starts a pairing with the hash of its secret
  'POST /api/ar/pair/:code/claim', // the code plus the headset secret is the auth
  'POST /api/ar/devices/:id/pass', // the headset secret is the auth
  'POST /api/ar/devices/:id/end', // the headset secret is the auth
  'POST /api/ar/devices/:id/spaces', // the headset secret is the auth
  'POST /api/ar/devices/:id/scenes', // the headset secret is the auth
  'POST /api/ar/devices/:id/room-scans', // the headset secret is the auth (saves to the headset's approver only)
  'GET /.well-known/apple-app-site-association', // public: the iOS universal links file, nothing of ours in it
  'GET /.well-known/assetlinks.json', // public: the Android app links file, nothing of ours in it
  'POST /api/ingest', // DCL signed fetch / ingest key
  'GET /api/analytics/consent', // a visitor's analytics decision: signed fetch or visitor id, as /api/ingest
  'POST /api/analytics/consent',
  'POST /api/analytics/claims/check-signed', // DCL signed fetch
  'POST /api/ads/serve', // DCL signed fetch (ads for the signed scene's spaces)
  'POST /api/ads/events', // DCL signed fetch (ad views from the signed scene)
  'POST /api/streaming/authorize', // media server callback, shared secret
  'GET /api/streaming/live-keys', // media server callback, shared secret
  'POST /api/streaming/webhook', // media server callback, shared secret
  'POST /api/billing/webhook', // Stripe signature
  'GET /api/assets', // public browse list (never reads a bearer)
  'GET /api/assets/:id', // public asset detail
  'GET /api/assets/categories', // public category list
  'GET /api/studio/wall', // public: the studio wall of fame (shown designs' names, creators and signed preview frames)
  'GET /api/catalog/packs', // public credits list (no bearer)
  'POST /api/advertiser-leads', // public: landing page early-access form (anonymous visitors, never reads a bearer)
  'POST /api/summit/signups', // public: the virvi.io/summit sign-up form (anonymous visitors, never reads a bearer)
  'POST /api/errors', // public: error reports from guests, trials and accounts; an optional bearer only picks the user to count (hashed), never grants anything
  'POST /api/errors/reports', // public: a crash screen's Report; an optional bearer only names the sender
  'POST /api/errors/prompt', // public: "should I ask?" for an error; an optional account bearer applies that account's own prompt state, nothing else
  'GET /api/studio/render-frames/*', // the signed frame token is the auth (no bearer)
  'GET /api/studio/piece-sounds/*', // the signed sound token is the auth (no bearer)
  'GET /api/beats/metadata/:chain/:file', // public: BEAT token metadata and contract.json for wallets and marketplaces (LIV-11); dark unless BEAT_ENABLED
  'GET /api/beats/metadata/:chain/:contractAddress/:file', // public: custom BEAT contract metadata and token JSON for wallets and marketplaces
  'GET /api/wallets/:address/beats', // public: the BEATs a wallet holds, for virvi.io/w/<wallet> (LIV-185); only what the chain shows, never accounts or names
  'POST /api/app-launch-signups', // public: app launch notify-me sign-up form
  'GET /api/downloads/virvi-manager.zip', // public: latest Virvi Manager desktop zip download
  'GET /api/downloads/virvi-manager-:version.zip', // public: versioned Virvi Manager desktop zip download
  'GET /api/downloads/info', // public: Virvi Manager release version metadata
  'GET /api/welcome-back/:code', // public: welcome-back code preview (the code itself is the auth)
  'GET /api/health', // health check
  'GET /api/trust/stats', // public: Virvi Trust reputation rules & totals
  'GET /api/trust/leaderboard', // public: Virvi Trust community reputation directory
  'GET /api/trust/profiles/:handleOrUrn', // public: per-identity Virvi Trust Karma/Dharma profile
  'GET /api/proof/handle-available', // public: Virvi Proof handle availability check
  'GET /api/proof/profiles/:handleOrUrn', // public: Virvi Proof public identity profile
  'GET /api/proof/profiles/:handleOrUrn/manifest.json', // public: Virvi Proof Public Key Manifest v1/v2
  'GET /api/proof/profiles/:handleOrUrn/og.png', // public: 1200x630 Open Graph PNG social card for Virvi Proof profiles
  'GET /api/proof/artifacts/:shortCode', // public: opt-in Virvi Proof short reference link
  'GET /api/proof/transparency/checkpoint', // public: RFC 6962 Merkle transparency checkpoint
  'GET /api/proof/transparency/inclusion/:eventId', // public: RFC 6962 Merkle inclusion proof
  'GET /api/proof/transparency/consistency', // public: RFC 6962 Merkle consistency proof
  'POST /api/proof/challenges', // public: creates a live challenge for an identity to sign
  'GET /api/proof/challenges/:challengeCode', // public: fetches live challenge details
  'POST /api/proof/proofs/verify', // public: server-assisted Virvi Proof verification
  'GET /api/proof/delegations/:delegationId/status', // public: delegation revocation/expiry status
  'POST /api/proof/delegations/verify', // public: server-assisted delegated agent statement verification
  'GET /api/proof/profiles/:handleOrUrn/attestations', // public: received peer attestations
  'GET /api/proof/attestations/:attestationId/status', // public: peer attestation revocation/expiry status
  'POST /api/proof/attestations/verify', // public: server-assisted peer attestation verification
  'GET /api/proof/profiles/:handleOrUrn/org-audit', // public: org hash-chained audit trail
  'GET /api/proof/org/authorizations/:authorizationId/status', // public: org member authorization status
  'POST /api/proof/org/verify', // public: server-assisted org statement verification
  'GET /api/contracts/public/share/:token', // public: capability-token contract share link
  'GET /api/contracts/vaults/public/:token', // public: capability-token public vault summary
  'GET /api/contracts/vaults/by-event/:eventId', // public: public vault badge lookup by event
  'GET /api/sponsorships/public', // public: public sponsorship marketplace listings
  'GET /api/public/venues', // public: public venue directory
  'GET /api/public/venues/:venueId/availability', // public: public venue availability slots
  'GET /api/public/venues/by-slug/:slug', // public: one listed venue by its booking-page slug; never reads a bearer
  'GET /api/public/platforms', // public: the platform registry for What's on; never reads the request
  'GET /api/ads/pricing', // public: ad network pricing for the landing page; never reads the request
  'GET /api/ads/inventory', // public: ad network inventory totals; never reads the request
  'GET /api/city/buildings', // public: listed Virvi City buildings; reads only the query
  'GET /api/interactive-packs', // public: the static list of interactive packs; never reads the request
  'GET /api/proof/welcome-drop/public', // public: whether the welcome drop is on; never reads the request
  'GET /api/assets/:id/reviews', // public reviews of an asset; an optional account bearer only marks the caller's own review, a pass or trial reads as signed out
  'POST /api/scenes/:id/report', // public: anyone may report a scene; an optional account bearer only names the reporter, a pass or trial counts as anonymous (LIV-34)
  'POST /api/ads/:id/report', // public: anyone may report an ad; the same rule as the scene report (LIV-34)
  'GET /api/studio/preview-meshes/*', // the signed mesh token is the auth (no bearer); it names the member, whose access is checked again (LIV-179)
  'GET /api/hyperfy/auth/world', // public: a hosted world's name and allowed redirect, for the world sign-in page
  'POST /api/hyperfy/auth/exchange', // world key + world secret auth; the one-time code plus its PKCE verifier
  'POST /api/hyperfy/auth/session', // world key + world secret auth; re-checks a signed-in player's role
  'POST /api/sl/pair', // public: a Second Life HUD starts a pairing with the hash of its secret
  'POST /api/sl/pair/:code/claim', // the code plus the HUD secret is the auth
  'POST /api/sl/pairings/:id/renew', // the pairing's HUD secret is the auth
  'POST /api/preview/requests', // DCL signed fetch (a local preview asks for approval)
  'GET /api/resonite/world/state', // world-key auth (a session token is not a world key: 401)
  'GET /api/resonite/beat-qr.png', // public: the QR of a fresh, signed Resonite code shown in-world
  'POST /api/auth/passkey/register/options', // email + display name; no bearer (an expired trial token gets 401 trial_expired, as sign-up does)
  'POST /api/auth/passkey/register/verify', // the passkey attestation is the auth; only a live trial token is read (to convert it), as POST /api/auth/register does
  'POST /api/auth/passkey/login/options', // starts a passkey sign-in; no bearer
  'POST /api/auth/passkey/login/verify', // the passkey assertion is the auth
  'GET /.well-known/openid-configuration', // public: OpenID Connect discovery
  'GET /.well-known/jwks.json', // public: the keys that sign ID tokens
  'POST /oauth/revoke', // RFC 7009: the token in the body is the auth (plus the client secret for a confidential app)
  'GET /oauth/userinfo', // an OIDC access token only (its own prefix); a session token, pass or trial gets 401 invalid_token
  'POST /oauth/userinfo', // the same
  'GET /api/status', // public status page (LIV-40): component states, uptime and incidents, nothing personal
  'GET /api/transparency', // what this server says it runs (LIV-165): public by design
  'GET /.well-known/security.txt', // security contact (LIV-165)
  'GET /api/dmca/policy', // public DMCA / IP policy and designated copyright agent (LIV-35)
  'POST /api/dmca/notices', // public statutory DMCA takedown request submission (LIV-35)
  'GET /api/instance', // public: install mode and version (no secrets)
  'GET /metrics', // Prometheus scrape
  'GET /', // static dashboard
  'GET /*', // static dashboard files
]
// startsWith matches — only genuinely prefixed families.
export const PUBLIC_PREFIX = [
  'GET /api/auth/google', // OAuth redirect + callback
  'GET /api/auth/discord', // OAuth redirect + callback
  'GET /api/auth/apple', // OAuth redirect (Sign in with Apple)
  'POST /api/auth/apple/callback', // Apple posts the result back as a form
  'GET /api/upload/', // companion upload: the code is the auth
  'POST /api/upload/', // companion upload: the code is the auth
  'GET /hook/', // platform hooks: per-hook secret in the URL
  'POST /hook/', // platform hooks: per-hook secret in the URL
  'GET /api/docs', // Swagger UI and its static files
  'GET /uploads/', // static uploaded media
  'GET /api/studio/worker/', // studio worker machines: the per-design worker token is the auth
  'PUT /api/studio/worker/', // studio worker machines: the per-design worker token is the auth
  'POST /api/studio/worker/', // studio worker machines: the per-design worker token is the auth
  'GET /api/imports/build/', // scene build boxes: the one-build token is the auth
  'POST /api/imports/build/', // scene build boxes: the one-build token is the auth
  'GET /api/scene-code/build/', // the scene-builder box for scene code (LIV-256): the one-build token is the auth
  'GET /api/scene-code/preview/', // a preview machine's one fetch (LIV-256): the one-preview token is the auth
  'POST /api/scene-code/build/', // the scene-builder box for scene code (LIV-256): the one-build token is the auth
]
// Read an optional bearer but treat a scene pass as no bearer (so the walk cannot see a 403).
// Each entry has its own test below.
export const IGNORES_SCENE_PASS = [
  'POST /api/auth/wallet/verify', // a pass never links a wallet; it signs in as the wallet instead
]
// Take a bearer, but only their own kind of pass, which they check themselves without `authenticate`.
// Not public: the walks assert that any other bearer gets 403 with the error named here, never a 2xx.
export const OWN_PASS: Record<string, string> = {
  'GET /api/sl/hud/state': 'sl_pass_required', // a Second Life HUD pass (via 'second_life') with a live pairing
  'POST /api/sl/hud/preset': 'sl_pass_required',
  'POST /api/sl/hud/video': 'sl_pass_required',
  'POST /api/sl/hud/image': 'sl_pass_required',
}
export const isPublic = (method: string, url: string) => {
  const key = `${method} ${url}`
  return PUBLIC_EXACT.includes(key) || PUBLIC_PREFIX.some((p) => key.startsWith(p)) || IGNORES_SCENE_PASS.includes(key)
}

