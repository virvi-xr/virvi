# Editing-off guidance and preview editing: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Decentraland HUD says why editing is off and what to do, and an owner can approve their local preview from the dashboard to edit one scene for 24 hours.

**Architecture:** The server names the editing state at sign-in (`editing` on the `POST /api/auth/platform` answer) so the HUD never guesses. A new `preview_approvals` table backs a dashboard approval; an approved preview gets a scene pass with `via: 'preview'` that `authenticate` holds to the routes a Hyperfy pass may use and checks against the approval on every request. The package's `sceneId` branch is rebuilt around the `editing` answer.

**Tech Stack:** Fastify, Drizzle (versioned migrations in `apps/server/drizzle`), vitest; `@virvixr/dcl` (source in `packages/adapter-dcl`, published from `packages/dcl`); Next.js static export; Astro docs.

**Spec:** `docs/superpowers/specs/2026-12-12-hud-editing-off-and-preview-editing-design.md`

## Global Constraints

- Node 22 for every command: `PATH="$HOME/.nvm/versions/node/v22.23.3/bin:$PATH"`. A fresh worktree needs `pnpm install` then `pnpm turbo typecheck --filter=@virvixr/server --filter=@virvixr/web`.
- Server tests: `cd apps/server && pnpm vitest run test/<file>` (Postgres on `localhost:5432`, database `vlm_test`; set `TEST_DATABASE_URL=postgres://vlm:vlm_dev@localhost:5432/vlm_test_b` when another run is using `vlm_test`).
- No path gives a local preview edit rights without a dashboard Approve for that scene.
- An approval lasts 24 hours from approval, dies on revoke, and stops working the moment the approving account loses edit access.
- A preview pass opens exactly the routes with `config.scenePass.hyperfy` and nothing else.
- Every new route is added to the guard lists with its reason: `test/helpers/public-routes.ts`, the Hyperfy/AR/trial walks, `test/cross-account-walk.test.ts`.
- Dashboard strings in English and Spanish, catalogs in parity. The in-world HUD panel is English only.
- Database error codes are read through `uniqueViolation` (`src/beats/errors.ts`), never `err.code`.
- Copy: no wording that tells an owner they lack a role. Use the spec's headings and body text verbatim.
- Commit messages end with `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

## Review Focus

1. A second preview sign-in after the approval expired mid-session: requests answer 401 `preview_approval_ended` and the HUD returns to the "Editing is off in this preview" panel, not an error state. (Task 3, Task 5)
2. Two projects on the same wallet, one approved: the other project's sign-in stays a visitor. (Task 3)
3. The approving account is demoted from editor after approving: the next request with the pass is refused. (Task 3)
4. A scene that passes `sceneId` at a deployed, linked location, visited by a wallet with no role: no HUD, and content, raffle, BEAT and giveaway cards still work. (Task 5)
5. An old package (no knowledge of `editing`) against the new server, and the new package against a server without `editing` (self-hosted, older): both behave as today. (Task 3, Task 5)

---

### Task 1: `preview_approvals` table and service

**Files:**
- Modify: `apps/server/src/db/schema.ts` (after `secondLifePairings`)
- Create: `apps/server/drizzle/00NN_*.sql` via `pnpm --filter @virvixr/server db:generate`
- Create: `apps/server/src/preview/approvals.ts`
- Test: `apps/server/test/preview-approvals.test.ts`

**Interfaces:**
- Produces:
  - Table `previewApprovals`: `id`, `sceneId` (fk scenes, cascade), `userId` (fk users, cascade, null until approved), `wallet` (lower case), `previewKey`, `label`, `role` (`'host' | 'cohost' | 'editor' | null`), `codeHash` (unique), `codeExpiresAt`, `approvedAt`, `expiresAt` (null until approved), `revokedAt`, `lastSeenAt`, `createdAt`.
  - `previewKeyFor(wallet: string, signedSceneId: string): string` — sha256 hex of `` `${wallet.toLowerCase()}\n${signedSceneId}` ``.
  - `previewLabel(signedSceneId: string): string` — for a `b64-` id, the last path segment of the decoded text, control characters stripped, at most 80 characters; otherwise `'Local preview'`.
  - `PREVIEW_APPROVAL_TTL_MS = 24 * 60 * 60_000`, `PREVIEW_CODE_TTL_MS = 10 * 60_000`.
  - `startPreviewRequest(input: { sceneId: string; wallet: string; signedSceneId: string }): Promise<{ code: string; expiresAt: Date }>` — throws `PreviewError(404, 'scene_not_found')` for an unknown or deleted scene. Reuses a pending, unexpired row for the same `previewKey` and scene by issuing it a new code.
  - `previewRequestByCode(code: string): Promise<Row | null>` — pending and unexpired only.
  - `approvePreview(input: { code: string; userId: string; role: 'host' | 'cohost' | 'editor' }, now?: Date): Promise<Row>` — sets `userId`, `role`, `approvedAt`, `expiresAt = now + 24h`, clears the code. Revokes any earlier live approval for the same `previewKey` and scene.
  - `liveApproval(input: { wallet: string; signedSceneId: string; sceneId: string }, now?: Date): Promise<Row | null>`
  - `approvalLive(id: string, now?: Date): Promise<boolean>` — approved, not revoked, not expired. Cached 5 seconds, like `pairingLive`.
  - `listPreviewApprovals(sceneId: string, now?: Date): Promise<Row[]>` — live ones, newest first.
  - `revokePreviewApproval(id: string, sceneId: string): Promise<boolean>`
  - `class PreviewError extends Error { status: number; code: string }`

- [ ] **Step 1: Write the failing tests** in `test/preview-approvals.test.ts`:
  - `previewLabel('b64-' + base64('/Users/a/Proj-Host'))` is `'Proj-Host'`; `previewLabel('bafk…')` is `'Local preview'`; a 300-character segment is cut to 80.
  - start → `previewRequestByCode(code)` returns the row; after 10 minutes + 1 ms it returns null.
  - approve → `liveApproval` returns it for the same wallet, signed id and scene; null for another signed id; null for another scene; null 24 hours + 1 ms later.
  - approving a second request for the same key and scene revokes the first.
  - `revokePreviewApproval` with another scene's id returns false and leaves the row live.
- [ ] **Step 2: Run** `pnpm vitest run test/preview-approvals.test.ts` — fails: module not found.
- [ ] **Step 3: Add the table, generate the migration, implement `approvals.ts`.** Code format and hashing: reuse `HYPERFY_PAIRING` code alphabet and `sha256` as `routes/second-life.ts` does.
- [ ] **Step 4: Run** the test file and `pnpm --filter @virvixr/server db:check` — pass.
- [ ] **Step 5: Commit** `feat(preview): preview approvals table and service`.

### Task 2: Approval routes

**Files:**
- Create: `apps/server/src/routes/preview-approvals.ts`; register in `apps/server/src/app.ts` beside the Second Life routes
- Modify: `apps/server/test/helpers/public-routes.ts`, `apps/server/test/cross-account-walk.test.ts`
- Test: `apps/server/test/preview-approval-routes.test.ts`

**Interfaces:**
- Consumes: Task 1's service; `verifyDclSignedFetch` as `routes/auth.ts` uses it; `getSceneAccess`, `actorFromClaims`; the account-session guard from `routes/second-life.ts` (`requireAccountSession`).
- Produces:
  - `POST /api/preview/requests` — Decentraland signed fetch, body `{ sceneId }`. 403 `preview_only` unless the signed realm hostname matches `/^(localhost|127\.0\.0\.1)(:\d+)?$/`. 403 `guest` for a guest. Rate limit 10 a minute. 201 `{ approveUrl: '<webAppUrl>/pair/preview/<code>', expiresAt }`.
  - `GET /api/preview/requests/:code` — account session. 200 `{ scene: { id, name }, label, wallet, canApprove: boolean, reason: null | 'no_access' | 'wallet_not_linked', hours: 24 }`. 404 for an unknown or expired code.
  - `POST /api/preview/requests/:code/approve` — account session, rate limit 30 a minute. 403 `no_access` unless the account's access to the scene is host, co-host or editor (same mapping as `roleForAccess` in `routes/second-life.ts`); 403 `wallet_not_linked` unless the wallet is one of the account's verified wallets. 200 `{ approval: { id, expiresAt } }`. Records scene activity with `via: 'preview'`.
  - `GET /api/scenes/:sceneId/preview-approvals` — account session with edit access. 200 `{ approvals: [{ id, label, wallet, role, approvedAt, expiresAt, lastSeenAt }] }`.
  - `DELETE /api/scenes/:sceneId/preview-approvals/:id` — same access. 204; 404 when it is not that scene's.

- [ ] **Step 1: Write the failing tests**: each status above, plus: a deployed-realm signed fetch to the start route is 403 `preview_only`; user B cannot read, approve, list or revoke A's scene's approvals (403 or 404, nothing changed); approving with the right account but an unlinked wallet is 403 `wallet_not_linked`.
- [ ] **Step 2: Run** — fails: 404s.
- [ ] **Step 3: Implement the routes.** Add `POST /api/preview/requests` to `PUBLIC_EXACT` ("DCL signed fetch (a local preview asks for approval)"); add the `:code` and `:sceneId` routes to `CASES` or `NOT_CROSS_ACCOUNT` in the cross-account walk.
- [ ] **Step 4: Run** the new file plus `test/scene-pass-guard.test.ts test/trial-guard.test.ts test/cross-account-walk.test.ts` — pass.
- [ ] **Step 5: Commit** `feat(preview): request, approve, list and revoke routes`.

### Task 3: Sign-in answers `editing`; the preview pass

**Files:**
- Modify: `apps/server/src/auth/tokens.ts` (`via` gains `'preview'`; claims gain optional `approvalId`), `apps/server/src/auth/scene-pass.ts`, `apps/server/src/auth/scene-binding.ts`, `apps/server/src/routes/auth.ts` (the `POST /api/auth/platform` handler), `apps/server/src/middleware/auth.ts`
- Modify: `packages/shared/src` (export the `EditingStatus` type)
- Test: `apps/server/test/preview-pass.test.ts`, additions to `apps/server/test/scene-pass-guard.test.ts`

**Interfaces:**
- Consumes: Task 1's `liveApproval`, `approvalLive`.
- Produces:
  - In `@virvixr/shared`:
    ```ts
    export type EditingOffReason =
      | 'preview_unapproved' | 'guest' | 'no_role' | 'not_linked' | 'linked_elsewhere'
      | 'deployment_unrecognised' | 'scene_deleted' | 'directory_down'
    export type EditingStatus =
      | { state: 'on'; role: 'host' | 'cohost' | 'editor' | 'viewer'; editAreas: unknown[] | null; preview?: { approvalId: string; expiresAt: string } }
      | { state: 'off'; reason: EditingOffReason; preview: boolean }
    ```
  - `explainBinding(ctx, wallet, wantedSceneId): Promise<EditingOffReason | null>` in `scene-binding.ts` — why a deployed request is not bound to `wantedSceneId` (`not_linked`: no location or no active setup; `linked_elsewhere`: setup for another scene; `deployment_unrecognised`: entity mismatch or unofficial realm; `scene_deleted`; `directory_down`). `bindSceneRequest` itself is unchanged.
  - `issuePreviewPass(app, user, wallet, approval: { id: string; sceneId: string; expiresAt: Date }, signInName?)` in `scene-pass.ts` — scene claims with `via: 'preview'`, `approvalId`, `locationId: null`; expires at the earlier of the normal pass life and the approval's end.
  - `POST /api/auth/platform` answer gains `editing?: EditingStatus`, only when the body's `sceneId` is a UUID and the wallet is verified (and for a guest in preview: `{ state: 'off', reason: 'guest', preview: true }`).
  - `authenticate`: for `via === 'preview'` — 401 `preview_approval_ended` unless `approvalLive(approvalId)` and the approval's user still has host, co-host or editor access to the scene; 403 `preview_pass_not_allowed` unless `routeOptions.config.scenePass.hyperfy`; then the normal scene check. `dclHudNeedsRedeploy` is skipped for it. `lastSeenAt` is stamped at most once a minute, off the request's path.

Sign-in rules, in order, for a verified wallet with a UUID body `sceneId`:
1. Localhost realm in cloud mode: a live approval for (wallet, signed scene id, body scene id) whose user still has edit access → `issuePreviewPass`, `editing: { state: 'on', role, editAreas: null, preview: { approvalId, expiresAt } }`. Otherwise visitor pass with `{ state: 'off', reason: 'preview_unapproved', preview: true }`.
2. Deployed, bound to the body scene: `editing` is `on` with the wallet's role and edit areas (reuse what `POST /api/setup/status` computes for a member), or `{ state: 'off', reason: 'no_role', preview: false }` when it has none.
3. Deployed, not bound to it: `{ state: 'off', reason: explainBinding(...), preview: false }`.

Self-hosted (`config.mode !== 'cloud'`) local preview keeps its existing per-wallet binding and reports through rule 2 or 3.

- [ ] **Step 1: Write the failing tests** in `test/preview-pass.test.ts` (signed-fetch helpers: `test/helpers/dcl-sign.ts`; set `config.mode = 'cloud'` for the file):
  - no approval → `scene.sceneId` null, `editing` is `{ state: 'off', reason: 'preview_unapproved', preview: true }`.
  - approved → `scene.sceneId` is the scene, `editing.state` is `'on'`, `editing.role` is `'host'`, token claims carry `via: 'preview'`.
  - the pass: `PUT /api/instances/:id` in the scene is 200; `POST /api/scenes/:id/roles`, `POST /api/scenes/:id/transfer-host`, `POST /api/upload-tokens`, `POST /api/auth/handoff` and `GET /api/keys` are 403 `preview_pass_not_allowed`; another scene's instance is 403.
  - revoked → next request 401 `preview_approval_ended`. Clock 24 h + 1 ms on → same.
  - approver demoted to no access → next request 401 `preview_approval_ended`, and a fresh sign-in is `preview_unapproved`.
  - same wallet, different signed scene id → `preview_unapproved`.
  - a deployed-realm request never matches a preview approval.
  - no `sceneId` in the body → no `editing` key at all (old packages unaffected).
  - deployed and bound, owner wallet → `editing.state` `'on'`, role `'host'`; a stranger's wallet → `{ state: 'off', reason: 'no_role', preview: false }`.
  - deployed, scene has no destination → `reason: 'not_linked'`; location set up for another scene → `'linked_elsewhere'`.
- [ ] **Step 2: Add a route walk** to `test/scene-pass-guard.test.ts`, modelled on the Hyperfy one: every route without `scenePass.hyperfy` refuses a preview pass for its own scene with 403 `preview_pass_not_allowed`.
- [ ] **Step 3: Run** both files — fail.
- [ ] **Step 4: Implement.**
- [ ] **Step 5: Run** both files plus `test/auth-platform*.test.ts test/scene-binding*.test.ts` — pass. Run `pnpm turbo typecheck --filter=@virvixr/server`.
- [ ] **Step 6: Commit** `feat(preview): sign-in names the editing state; preview pass held to HUD routes`.

### Task 4: Core client carries `editing`

**Files:**
- Modify: `packages/core/src/Virvi.ts` (beside `_binding`), the auth response type in `packages/client/src`
- Test: the existing core test file that covers `binding` (find with `grep -rn "binding" packages/core/test packages/core/src/*.test.ts`)

**Interfaces:**
- Produces: `virvi.editing: EditingStatus | null` (null until signed in, and when the server sent none); `virvi.signInAgain(): Promise<void>` — re-runs the platform sign-in with the same config and reconnects the room when the bound scene changed. Cleared wherever `_binding` is cleared.

- [ ] **Step 1: Failing test**: an auth answer with `editing` sets `virvi.editing`; one without leaves it null; a failed sign-in clears it.
- [ ] **Step 2: Run** — fails. **Step 3: Implement.** **Step 4: Run** the package's tests — pass.
- [ ] **Step 5: Commit** `feat(core): expose the server's editing status`.

### Task 5: The HUD's `sceneId` path

**Files:**
- Create: `packages/adapter-dcl/src/editing-off.ts` (pure: copy and decisions), `packages/adapter-dcl/src/editing-off.test.ts`
- Modify: `packages/adapter-dcl/src/index.ts` (the `if (config?.sceneId)` branch, about lines 240-290; `installConnectedHandler`), `packages/adapter-dcl/src/DclHUDRenderer.tsx`
- Modify: `packages/dcl/package.json` (version `2.26.0`), `apps/docs/src/content/docs/sdk/decentraland/changelog.md` and its `es/` twin, `apps/server/src/services/import/install-virvi.ts` (`VIRVI_DCL_RANGE = '^2.26.0'`) and the tests that pin it

**Interfaces:**
- Consumes: `virvi.editing`, `virvi.signInAgain()`; `POST /api/preview/requests` through a new `virvi.httpClient.requestPreviewApproval(sceneId): Promise<{ approveUrl: string }>` (signed fetch, add it to `packages/client/src/http.ts`).
- Produces in `editing-off.ts`:
  ```ts
  export type OffPanel = { heading: string; body: string; button: { label: string; action: 'preview_allow' | 'preview_reopen' | 'open_publish' | 'editing_recheck' } | null }
  export function hudPlan(editing: EditingStatus | null, bound: boolean): { hud: 'full' | 'off-panel' | 'none' | 'legacy'; panel: OffPanel | null; hideRoles: boolean }
  export function offPanel(reason: EditingOffReason, waiting: boolean): OffPanel
  ```
  `hudPlan` rules: `editing` null → `'legacy'` (today's behaviour, older server). `state: 'on'` → `'full'`, `hideRoles` true when `editing.preview` is set. `off` with `reason: 'no_role'` and `preview: false` → `'none'`. Any other `off` → `'off-panel'`.
  Panel copy, verbatim from the spec:
  - `preview_unapproved`: "Editing is off in this preview" / "This is a local preview, so Virvi can't tell it's your scene. Allow it from your dashboard to edit here for 24 hours." / "Allow editing"
  - waiting: "Waiting for your approval" / "Approve this preview in the page that just opened." / "Open the page again"
  - `not_linked`: "Editing is off here" / "This place isn't linked to the scene in Virvi yet. Link it on the scene's Publish tab, then come back." / "Open Publish tab"
  - `linked_elsewhere`: "Editing is off here" / "This place is linked to a different Virvi scene. Link it to this one on the scene's Publish tab." / "Open Publish tab"
  - `deployment_unrecognised`: "Editing is off here" / "This isn't the version Virvi last saw published here. Publish it again from Virvi, or redeploy." / "Open Publish tab"
  - `scene_deleted`: "Editing is off here" / "This Virvi scene was deleted. Restore it from your dashboard to edit." / no button
  - `directory_down`: "Editing is off here" / "Decentraland's servers aren't answering, so Virvi can't check this place yet." / "Check again"
  - `guest`: "Editing is off in this preview" / "Sign in to Decentraland with your wallet to edit here." / no button
- Renderer: `renderer.setEditingOff(panel: OffPanel | null)`; while set, the tab bar shows only Stats and Alerts and the panel renders in place of the others. `renderer.setRolesHidden(hidden: boolean)`.

Behaviour in the `sceneId` branch after `virvi.init`:
- `'full'`: call `installConnectedHandler(config.sceneId, editing.role)` (the handler the lookup path uses) with `editAreas`; with `hideRoles`, the Roles tab and `roles_*` actions, the upload-link action and the hand-off are not offered (Stats opens the plain dashboard link).
- `'off-panel'`: show the panel; wire `preview_allow` (request approval, `adapter.openUrl(approveUrl)`, switch to waiting, then call `signInAgain()` every 5 seconds for 10 minutes while the panel is open), `preview_reopen`, `open_publish` (`<dashboard>/scenes/?id=<sceneId>&tab=publish`), `editing_recheck`. When `editing` turns `on`, swap to `'full'` without a reload.
- `'none'`: no HUD is created for this wallet. Raffle, BEAT, giveaway, Open Mic and notice cards start as today.
- `'legacy'`: unchanged from today.
- A 401 `preview_approval_ended` on any HUD request: sign in again once and re-plan (it lands on the off panel).
- The console line and the Alerts warning stay, reworded: `[Virvi] Editing is off here: <panel body> To edit in-world at a deployed place, link it in Virvi and call createVirvi() without sceneId.`

- [ ] **Step 1: Write failing tests** in `editing-off.test.ts`: one per `hudPlan` rule above and one per reason for `offPanel` (exact strings); `offPanel('preview_unapproved', true)` is the waiting panel; no panel text contains "Only the host".
- [ ] **Step 2: Run** `pnpm --filter @virvixr/adapter-dcl test` — fails.
- [ ] **Step 3: Implement `editing-off.ts`, the renderer panel, and the branch.** Extract the branch's decision into a function that takes `hudPlan`'s result so the existing HUD tests can cover it without the engine.
- [ ] **Step 4: Add a source test** in the package's existing style: `layout_refresh` is handled on the `'full'` path of the `sceneId` branch, and `SceneLayoutPanel` is not reachable while `editingOff` is set.
- [ ] **Step 5: Run** the package tests, `pnpm --filter @virvixr/dcl test`, and `apps/server` `test/import-install-virvi.test.ts test/import-uninstall-virvi.test.ts` — pass. Build the bundle: `pnpm --filter @virvixr/dcl run bundle`.
- [ ] **Step 6: Changelog entry** for 2.26.0 in both languages: the editing-off panel; preview approval; **visitors with no role no longer see the HUD in scenes that pass `sceneId`**.
- [ ] **Step 7: Commit** `feat(dcl): the HUD says why editing is off; allow editing from a local preview (2.26.0)`.

### Task 6: Dashboard

**Files:**
- Create: `apps/web/src/app/pair/preview/[code]/page.tsx`, `client.tsx` (model on `apps/web/src/app/pair/sl/[code]`)
- Create: `apps/web/src/app/(dashboard)/scenes/[sceneId]/PreviewApprovals.tsx`, `FinishSetupCard.tsx`, and `apps/web/src/lib/finish-setup.ts` with its test
- Modify: `apps/web/src/lib/api.ts`, the Publish tab in `apps/web/src/app/(dashboard)/scenes/[sceneId]/client.tsx`, the en and es catalogs that hold `sceneEd.*`, `apps/server/src/app.ts` (static route for `/pair/preview/:code`, as `/pair/sl/:code` has)
- Test: `apps/web/src/app/pair/preview/preview-pair.test.ts`, `apps/web/src/lib/finish-setup.test.ts`

**Interfaces:**
- Consumes: Task 2's routes.
- Produces: `api.preview.request(code)`, `.approve(code)`, `.list(sceneId)`, `.revoke(sceneId, id)`; `needsFinishSetup(destinations: unknown[]): boolean` (true when empty); `FINISH_SETUP_SNIPPET = "import { createVirvi } from '@virvixr/dcl'\n\nawait createVirvi()"`.

Approval page: scene name, "reported by your preview: <label>", the wallet (shortened), "Allows editing from this preview for 24 hours. You can turn it off on the scene's Publish tab." Buttons Allow and Cancel. `reason: 'wallet_not_linked'` shows "This wallet isn't linked to your Virvi account yet" with a link to the wallet settings and returns here after linking. `reason: 'no_access'` shows "Your account can't edit this scene." After Allow: "Editing is on. Go back to Decentraland." Signed-out visitors go through sign-in and come back.

Publish tab: a "Preview editing" section listing live approvals (label, wallet, "ends in N h") each with "Turn off"; hidden when there are none. The Finish setup card shows on the scene page while the scene has no destination: two steps (link a World or parcels here; call `createVirvi()` with no scene id) and the copyable snippet.

- [ ] **Step 1: Failing tests**: `needsFinishSetup([])` true, `needsFinishSetup([{}])` false; source tests that the approval page calls `api.preview.approve`, shows the label as reported, and never says "Only the host"; en/es parity for every new key (extend the existing parity test).
- [ ] **Step 2: Run** `pnpm --filter @virvixr/web test` — fails. **Step 3: Implement.** **Step 4: Run** web tests, typecheck and `pnpm --filter @virvixr/web build` (exports `/pair/preview/_`).
- [ ] **Step 5: Commit** `feat(web): approve a local preview; Preview editing list; Finish setup card`.

### Task 7: MCP next steps and docs

**Files:**
- Modify: `apps/server/src/assistant/tools/read.ts` (`get_scene`, `get_scene_publishing`), `apps/server/src/assistant/tools/write.ts` (`create_scene`)
- Create: `apps/docs/src/content/docs/sdk/decentraland/cant-edit.md` and `apps/docs/src/content/docs/es/sdk/decentraland/cant-edit.md`; link from `install.md` in both
- Test: additions to `apps/server/test/assistant-tools.test.ts` and `apps/server/test/mcp.test.ts`

**Interfaces:**
- Produces: `nextSteps: string[]` on those three tool results while the scene has no linked Decentraland destination, exactly:
  1. `Link this scene to its World or parcels on the scene's Publish tab in the Virvi dashboard. These tools cannot do that.`
  2. `In the scene's code call createVirvi() with no sceneId. Passing sceneId shows content only: the in-world HUD will not edit.`
  Absent once a destination exists.

- [ ] **Step 1: Failing tests**: a new scene's `create_scene` and `get_scene` results carry both lines; after a destination is inserted, `get_scene` has no `nextSteps`.
- [ ] **Step 2: Run** — fails. **Step 3: Implement.**
- [ ] **Step 4: Write the docs page** "The HUD opens but I can't edit": the cases from Task 5's table in plain words, what each needs, how preview approval works, that it ends after 24 hours or when turned off, what it cannot do (roles, host transfer, uploads), and the known limit from the spec. Spanish twin.
- [ ] **Step 5: Run** the two test files and `pnpm --filter @virvixr/docs build` — pass.
- [ ] **Step 6: Commit** `feat(mcp,docs): next steps for an unlinked scene; "The HUD opens but I can't edit"`.

### Task 8: End-to-end check

- [ ] **Step 1:** Run the full web suite, the server files touched above plus all guard walks, typecheck for server, web and packages.
- [ ] **Step 2:** On a local server with a scratch database (recipe in the spec's repo notes: `DATABASE_URL`, `PORT=3010`, `JWT_SECRET=test-secret`, `DASHBOARD_DIR=apps/web/out`), sign in in a browser, create a pending request with a script, open `/pair/preview/<code>`, press Allow, confirm it appears under Preview editing, turn it off, confirm it is gone.
- [ ] **Step 3:** Record what was and was not verified. The in-world panel cannot be seen without publishing the package: say so.
