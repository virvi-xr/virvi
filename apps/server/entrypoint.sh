#!/bin/sh
set -e

# Auto-create/update database tables on first boot
if [ -n "$DATABASE_URL" ]; then
  echo "[virvi-server] Running drizzle-kit push to sync schema..."
  cd /app/apps/server
  # Drop the legacy (never-populated) analytics tables first, or push stops at a rename prompt.
  timeout 30 node scripts/pre-push-upgrade.mjs 2>&1 || echo "[virvi-server] pre-push upgrade SQL failed or timed out"
  # Bound drizzle-kit push so a transient Postgres lock/introspection stall never hangs a Railway deploy past healthcheck timeout.
  timeout 45 sh -c 'yes | npx drizzle-kit push 2>&1' || echo "[virvi-server] drizzle-kit push failed or timed out, trying raw SQL fallback..."

  # Fallback: ensure critical columns exist even if drizzle-kit push fails
  echo "[virvi-server] Ensuring critical schema columns exist..."
  node -e "
    const postgres = require('postgres');
    const sql = postgres(process.env.DATABASE_URL);
    (async () => {
      // Enums
      try {
        await sql\`DO \$\$ BEGIN CREATE TYPE org_role AS ENUM ('owner','admin','member'); EXCEPTION WHEN duplicate_object THEN NULL; END \$\$\`;
        await sql\`DO \$\$ BEGIN CREATE TYPE invite_status AS ENUM ('pending','accepted','declined','expired'); EXCEPTION WHEN duplicate_object THEN NULL; END \$\$\`;
        console.log('[virvi-server] enums ensured');
      } catch(e) { console.log('[virvi-server] enums:', e.message); }

      // Organizations table
      try {
        await sql\`CREATE TABLE IF NOT EXISTS organizations (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, slug TEXT UNIQUE NOT NULL, billing_owner_id UUID, logo_url TEXT, metadata JSONB, created_at TIMESTAMPTZ DEFAULT NOW(), updated_at TIMESTAMPTZ DEFAULT NOW())\`;
        console.log('[virvi-server] organizations table ensured');
      } catch(e) { console.log('[virvi-server] organizations:', e.message); }

      // streaming_servers.scene_id: deleting a scene unlinks its streaming server (was no action, so the delete failed)
      try {
        await sql\`DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'streaming_servers_scene_id_scenes_id_fk' AND confdeltype <> 'n') THEN ALTER TABLE streaming_servers DROP CONSTRAINT streaming_servers_scene_id_scenes_id_fk; ALTER TABLE streaming_servers ADD CONSTRAINT streaming_servers_scene_id_scenes_id_fk FOREIGN KEY (scene_id) REFERENCES scenes(id) ON DELETE SET NULL; END IF; END \$\$\`;
      } catch(e) { console.log('[virvi-server] streaming_servers scene fk:', e.message); }

      // trial account columns on users
      for (const def of ['is_trial BOOLEAN NOT NULL DEFAULT false', 'trial_last_active_at TIMESTAMPTZ', 'trial_ip_hash TEXT', 'trial_device_hash TEXT', 'trial_imports INTEGER NOT NULL DEFAULT 0']) {
        try {
          await sql.unsafe(\`ALTER TABLE users ADD COLUMN IF NOT EXISTS \${def}\`);
        } catch(e) { console.log('[virvi-server] users trial column:', e.message); }
      }
      try {
        await sql\`CREATE INDEX IF NOT EXISTS users_trial_idle_idx ON users (trial_last_active_at, id) WHERE is_trial\`;
      } catch(e) { console.log('[virvi-server] users trial index:', e.message); }

      // org_id columns on all data tables
      const orgIdTables = ['users', 'scenes', 'media_assets', 'events', 'giveaways', 'subscriptions', 'streaming_servers'];
      for (const table of orgIdTables) {
        const col = table === 'users' ? 'active_org_id' : 'org_id';
        try {
          await sql.unsafe(\`ALTER TABLE \${table} ADD COLUMN IF NOT EXISTS \${col} UUID\`);
          console.log('[virvi-server] ' + col + ' on ' + table + ' ensured');
        } catch(e) { console.log('[virvi-server] ' + table + '.' + col + ':', e.message); }
      }

      // Other new tables
      try {
        await sql\`CREATE TABLE IF NOT EXISTS org_members (org_id UUID NOT NULL, user_id UUID NOT NULL, role org_role NOT NULL DEFAULT 'member', joined_at TIMESTAMPTZ DEFAULT NOW(), PRIMARY KEY (org_id, user_id))\`;
        await sql\`CREATE TABLE IF NOT EXISTS org_invites (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), org_id UUID NOT NULL, email TEXT NOT NULL, role org_role NOT NULL DEFAULT 'member', invited_by UUID NOT NULL, status invite_status NOT NULL DEFAULT 'pending', token TEXT UNIQUE NOT NULL, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW())\`;
        await sql\`CREATE TABLE IF NOT EXISTS api_keys (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL, org_id UUID, name TEXT NOT NULL, key_hash TEXT NOT NULL, key_prefix TEXT NOT NULL, scopes TEXT[], last_used_at TIMESTAMPTZ, expires_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW())\`;
        await sql\`CREATE TABLE IF NOT EXISTS password_reset_tokens (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL, token TEXT UNIQUE NOT NULL, expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ, created_at TIMESTAMPTZ DEFAULT NOW())\`;
        console.log('[virvi-server] new tables ensured');
      } catch(e) { console.log('[virvi-server] new tables:', e.message); }

      // Hand-off codes (HUD Stats tab sign-in); matches authHandoffCodes in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS auth_handoff_codes (code_hash TEXT PRIMARY KEY, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, wallet TEXT NOT NULL, expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`ALTER TABLE auth_handoff_codes ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'account'\`;
        await sql\`ALTER TABLE auth_handoff_codes ADD COLUMN IF NOT EXISTS scene_id UUID REFERENCES scenes(id) ON DELETE CASCADE\`;
        await sql\`ALTER TABLE auth_handoff_codes ADD COLUMN IF NOT EXISTS location_id UUID REFERENCES analytics_scenes(id) ON DELETE CASCADE\`;
        await sql\`ALTER TABLE auth_handoff_codes ADD COLUMN IF NOT EXISTS pass_expires_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE auth_handoff_codes ALTER COLUMN wallet DROP NOT NULL\`;
        await sql\`ALTER TABLE auth_handoff_codes ADD COLUMN IF NOT EXISTS sign_in_method TEXT\`;
        console.log('[virvi-server] auth_handoff_codes table ensured');
      } catch(e) { console.log('[virvi-server] auth_handoff_codes:', e.message); }

      // Wallet blocks and wallet events (LIV-11 reissue; matches walletBlocks and accountWalletEvents in src/db/schema.ts).
      // Sign-in reads wallet_blocks on every wallet session, so they are made here, apart from the BEAT block (M-4): if
      // that block fails, sign-in still works. The BEAT block adds their links to beat_reissue_requests.
      try {
        await sql\`CREATE TABLE IF NOT EXISTS wallet_blocks (wallet TEXT PRIMARY KEY, user_id UUID CONSTRAINT wallet_blocks_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, request_id UUID, reason TEXT NOT NULL, by_user_id UUID CONSTRAINT wallet_blocks_by_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE TABLE IF NOT EXISTS account_wallet_events (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL CONSTRAINT account_wallet_events_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, wallet TEXT NOT NULL, event TEXT NOT NULL, linked_at TIMESTAMPTZ, linked_by JSONB, by_user_id UUID CONSTRAINT account_wallet_events_by_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, request_id UUID, note TEXT, at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS account_wallet_events_user_idx ON account_wallet_events (user_id, at)\`;
        console.log('[virvi-server] wallet blocks ensured');
      } catch(e) { console.log('[virvi-server] wallet blocks:', e.message); }

      // Terms of Service agreements; matches termsAcceptances in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS terms_acceptances (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL CONSTRAINT terms_acceptances_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, version TEXT NOT NULL, via TEXT NOT NULL, accepted_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS terms_acceptances_user_version_idx ON terms_acceptances (user_id, version)\`;
        console.log('[virvi-server] terms_acceptances table ensured');
      } catch(e) { console.log('[virvi-server] terms_acceptances:', e.message); }

      // Privacy decisions (GDPR notice); match analyticsConsents and privacyDecisions in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS analytics_consents (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), subject_hash TEXT NOT NULL, decision TEXT NOT NULL, version INTEGER NOT NULL, scene_id UUID CONSTRAINT analytics_consents_scene_id_analytics_scenes_id_fk REFERENCES analytics_scenes(id) ON DELETE SET NULL, platform TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS analytics_consents_subject_idx ON analytics_consents (subject_hash, version, created_at)\`;
        await sql\`CREATE TABLE IF NOT EXISTS privacy_decisions (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL CONSTRAINT privacy_decisions_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, decision TEXT NOT NULL, version INTEGER NOT NULL, via TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS privacy_decisions_user_idx ON privacy_decisions (user_id, version, created_at)\`;
        console.log('[virvi-server] privacy decision tables ensured');
      } catch(e) { console.log('[virvi-server] privacy decision tables:', e.message); }

      // Per-scene media library; matches sceneLibrary in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS scene_library (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), scene_id UUID NOT NULL REFERENCES scenes(id) ON DELETE CASCADE, media_asset_id UUID REFERENCES media_assets(id) ON DELETE CASCADE, asset_item_id UUID REFERENCES asset_library_items(id) ON DELETE CASCADE, added_by UUID REFERENCES users(id) ON DELETE SET NULL, booking_id UUID REFERENCES bookings(id) ON DELETE CASCADE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), CONSTRAINT scene_library_one_item CHECK ((media_asset_id IS NULL) <> (asset_item_id IS NULL)))\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS scene_library_media_uq ON scene_library (scene_id, media_asset_id) WHERE media_asset_id IS NOT NULL\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS scene_library_asset_uq ON scene_library (scene_id, asset_item_id) WHERE asset_item_id IS NOT NULL\`;
        await sql\`CREATE INDEX IF NOT EXISTS scene_library_scene_idx ON scene_library (scene_id)\`;
        console.log('[virvi-server] scene_library table ensured');
      } catch(e) { console.log('[virvi-server] scene_library:', e.message); }

      // Catalog packs; matches catalogPacks / assetLibraryItems in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS catalog_packs (id TEXT PRIMARY KEY, name TEXT NOT NULL, source TEXT NOT NULL, license TEXT NOT NULL, attribution TEXT NOT NULL, source_url TEXT NOT NULL, enabled BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`ALTER TABLE asset_library_items ADD COLUMN IF NOT EXISTS pack_id TEXT REFERENCES catalog_packs(id) ON DELETE RESTRICT\`;
        await sql\`ALTER TABLE asset_library_items ADD COLUMN IF NOT EXISTS style TEXT\`;
        await sql\`ALTER TABLE asset_library_items ADD COLUMN IF NOT EXISTS venue_tags TEXT[]\`;
        await sql\`ALTER TABLE asset_library_items ADD COLUMN IF NOT EXISTS source_ref TEXT\`;
        await sql\`ALTER TABLE asset_library_items ADD COLUMN IF NOT EXISTS content_hash TEXT\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS asset_library_items_pack_ref ON asset_library_items (pack_id, source_ref)\`;
        await sql\`CREATE INDEX IF NOT EXISTS asset_library_items_content_hash_idx ON asset_library_items (content_hash)\`;
        console.log('[virvi-server] catalog packs ensured');
      } catch(e) { console.log('[virvi-server] catalog packs:', e.message); }

      // Scene imports; matches sceneImportStatusEnum / dclDestinationKindEnum / sceneImports and dclWorldDestinations'
      // pendingImportId, kind, nullable world_name and parcels base index in src/db/schema.ts.
      // markFailed and afterWorldDeploy touch scene_imports on every World deploy, so it must exist.
      try {
        await sql\`DO \$\$ BEGIN CREATE TYPE dcl_destination_kind AS ENUM ('world','parcels'); EXCEPTION WHEN duplicate_object THEN NULL; END \$\$\`;
        await sql\`DO \$\$ BEGIN CREATE TYPE scene_import_status AS ENUM ('uploaded','building','built','deploying','awaiting_signature','deployed','failed'); EXCEPTION WHEN duplicate_object THEN NULL; END \$\$\`;
        await sql\`CREATE TABLE IF NOT EXISTS scene_imports (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, scene_id UUID NOT NULL REFERENCES scenes(id) ON DELETE CASCADE, world_name TEXT NOT NULL, kind TEXT NOT NULL, status scene_import_status NOT NULL DEFAULT 'uploaded', error_code TEXT, error_message TEXT, source_key TEXT NOT NULL, built_key_prefix TEXT, log_key TEXT, build_token_hash TEXT, machine_id TEXT, destination_id UUID REFERENCES dcl_world_destinations(id) ON DELETE SET NULL, deployment_id UUID REFERENCES scene_deployments(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), built_at TIMESTAMPTZ, finished_at TIMESTAMPTZ)\`;
        await sql\`ALTER TABLE scene_imports ADD COLUMN IF NOT EXISTS files_deleted_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE scene_imports ADD COLUMN IF NOT EXISTS original_key TEXT\`;
        await sql\`ALTER TABLE scene_imports ADD COLUMN IF NOT EXISTS virvi_already_present BOOLEAN NOT NULL DEFAULT FALSE\`;
        await sql\`ALTER TABLE scene_imports ADD COLUMN IF NOT EXISTS thumbnail_outcome TEXT, ADD COLUMN IF NOT EXISTS thumbnail_note TEXT\`;
        await sql\`ALTER TABLE scene_imports ADD COLUMN IF NOT EXISTS navmap_thumbnail TEXT\`;
        await sql\`ALTER TABLE scene_imports ADD COLUMN IF NOT EXISTS sandbox BOOLEAN NOT NULL DEFAULT FALSE\`;
        await sql\`ALTER TABLE scene_imports ALTER COLUMN world_name DROP NOT NULL\`;
        await sql\`ALTER TABLE scene_imports ADD COLUMN IF NOT EXISTS location_kind dcl_destination_kind NOT NULL DEFAULT 'world', ADD COLUMN IF NOT EXISTS base TEXT, ADD COLUMN IF NOT EXISTS parcels TEXT[] NOT NULL DEFAULT '{}'::text[]\`;
        await sql\`CREATE INDEX IF NOT EXISTS scene_imports_world_status_idx ON scene_imports (world_name, status)\`;
        await sql\`CREATE INDEX IF NOT EXISTS scene_imports_user_created_idx ON scene_imports (user_id, created_at)\`;
        await sql\`ALTER TABLE dcl_world_destinations ADD COLUMN IF NOT EXISTS pending_import_id UUID REFERENCES scene_imports(id) ON DELETE SET NULL\`;
        await sql\`ALTER TABLE dcl_world_destinations ADD COLUMN IF NOT EXISTS kind dcl_destination_kind NOT NULL DEFAULT 'world'\`;
        await sql\`ALTER TABLE dcl_world_destinations ALTER COLUMN world_name DROP NOT NULL\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS dcl_destinations_parcels_base ON dcl_world_destinations (base) WHERE kind = 'parcels'\`;
        console.log('[virvi-server] scene_imports ensured');
      } catch(e) { console.log('[virvi-server] scene_imports:', e.message); }

      // LIV-135 map data (abgen Initial Scene State) per destination; matches dclWorldDestinations.map* in src/db/schema.ts
      try {
        await sql\`ALTER TABLE dcl_world_destinations ADD COLUMN IF NOT EXISTS map_status TEXT NOT NULL DEFAULT 'unknown', ADD COLUMN IF NOT EXISTS map_entity_id TEXT, ADD COLUMN IF NOT EXISTS map_assets INTEGER, ADD COLUMN IF NOT EXISTS map_since TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS map_check_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS map_checked_at TIMESTAMPTZ\`;
        await sql\`CREATE INDEX IF NOT EXISTS dcl_destinations_map_due ON dcl_world_destinations (map_check_at) WHERE map_status = 'pending'\`;
        console.log('[virvi-server] dcl_world_destinations map columns ensured');
      } catch(e) { console.log('[virvi-server] dcl_world_destinations map columns:', e.message); }

      // Hyperfy worlds; matches hyperfyWorlds in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS hyperfy_worlds (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), scene_id UUID NOT NULL REFERENCES scenes(id) ON DELETE CASCADE, owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'self', key_hash TEXT NOT NULL UNIQUE, key_prefix TEXT NOT NULL, last_seen_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS hyperfy_worlds_scene_idx ON hyperfy_worlds (scene_id)\`;
        await sql\`ALTER TABLE hyperfy_worlds ADD COLUMN IF NOT EXISTS slug TEXT, ADD COLUMN IF NOT EXISTS address TEXT, ADD COLUMN IF NOT EXISTS fly_app TEXT, ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'running', ADD COLUMN IF NOT EXISTS error_message TEXT, ADD COLUMN IF NOT EXISTS admin_code_enc TEXT, ADD COLUMN IF NOT EXISTS ends_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS purge_after TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS purged_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS purge_claimed_at TIMESTAMPTZ, ADD COLUMN IF NOT EXISTS quiesced_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE hyperfy_worlds ADD COLUMN IF NOT EXISTS world_secret_hash TEXT\`;
        await sql\`ALTER TABLE hyperfy_worlds ADD COLUMN IF NOT EXISTS app_version TEXT\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS hyperfy_worlds_slug_uq ON hyperfy_worlds (slug) WHERE purged_at IS NULL\`;
        console.log('[virvi-server] hyperfy worlds ensured');
      } catch(e) { console.log('[virvi-server] hyperfy worlds:', e.message); }
      // Webhooks (LIV-39); matches webhooks and webhookDeliveries in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS webhooks (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL CONSTRAINT webhooks_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, url TEXT NOT NULL, events TEXT[] NOT NULL, salt TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS webhooks_user_idx ON webhooks (user_id)\`;
        await sql\`CREATE TABLE IF NOT EXISTS webhook_deliveries (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), webhook_id UUID NOT NULL CONSTRAINT webhook_deliveries_webhook_id_webhooks_id_fk REFERENCES webhooks(id) ON DELETE CASCADE, event TEXT NOT NULL, payload JSONB NOT NULL, dedupe_key TEXT, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, next_attempt_at TIMESTAMPTZ, response_status INTEGER, last_error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), delivered_at TIMESTAMPTZ)\`;
        await sql\`CREATE INDEX IF NOT EXISTS webhook_deliveries_hook_created_idx ON webhook_deliveries (webhook_id, created_at DESC)\`;
        await sql\`CREATE INDEX IF NOT EXISTS webhook_deliveries_due_idx ON webhook_deliveries (next_attempt_at) WHERE status = 'pending'\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS webhook_deliveries_dedupe_uq ON webhook_deliveries (webhook_id, dedupe_key)\`;
        console.log('[virvi-server] webhook tables ensured');
      } catch(e) { console.log('[virvi-server] webhook tables:', e.message); }
      // OAuth for MCP clients (LIV-170); matches oauthClients, oauthCodes and apiKeys.oauthClientId in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS oauth_clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, redirect_uris TEXT[] NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE TABLE IF NOT EXISTS oauth_codes (code_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL CONSTRAINT oauth_codes_client_id_oauth_clients_id_fk REFERENCES oauth_clients(id) ON DELETE CASCADE, user_id UUID NOT NULL CONSTRAINT oauth_codes_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, redirect_uri TEXT NOT NULL, code_challenge TEXT NOT NULL, access TEXT NOT NULL, scene_ids TEXT[] NOT NULL DEFAULT '{}'::text[], expires_at TIMESTAMPTZ NOT NULL, used_at TIMESTAMPTZ)\`;
        await sql\`ALTER TABLE api_keys ADD COLUMN IF NOT EXISTS oauth_client_id TEXT\`;
        console.log('[virvi-server] oauth tables ensured');
      } catch(e) { console.log('[virvi-server] oauth tables:', e.message); }
      // Community streams (LIV-163); matches communityStreams in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS community_streams (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), owner_id UUID NOT NULL CONSTRAINT community_streams_owner_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, streaming_server_id UUID CONSTRAINT community_streams_streaming_server_id_streaming_servers_id_fk REFERENCES streaming_servers(id) ON DELETE SET NULL, url TEXT, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', thumbnail_url TEXT, rating TEXT NOT NULL, schedule TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', consent_version INTEGER NOT NULL, consented_at TIMESTAMPTZ NOT NULL, pending_changes JSONB, review_note TEXT, reviewed_by UUID CONSTRAINT community_streams_reviewed_by_users_id_fk REFERENCES users(id) ON DELETE SET NULL, reviewed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS community_streams_status_idx ON community_streams (status)\`;
        await sql\`CREATE INDEX IF NOT EXISTS community_streams_owner_idx ON community_streams (owner_id)\`;
        await sql\`ALTER TABLE community_streams ADD COLUMN IF NOT EXISTS outside_live BOOLEAN NOT NULL DEFAULT false\`;
        await sql\`ALTER TABLE community_streams ADD COLUMN IF NOT EXISTS outside_live_since TIMESTAMPTZ\`;
        await sql\`ALTER TABLE community_streams ADD COLUMN IF NOT EXISTS outside_down_since TIMESTAMPTZ\`;
        await sql\`ALTER TABLE community_streams ADD COLUMN IF NOT EXISTS outside_checked_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE community_streams ADD COLUMN IF NOT EXISTS outside_last_ok_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE community_streams ADD COLUMN IF NOT EXISTS outside_seq TEXT\`;
        await sql\`ALTER TABLE community_streams ADD COLUMN IF NOT EXISTS unreachable_reported_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE scenes ADD COLUMN IF NOT EXISTS community_max_rating TEXT NOT NULL DEFAULT 'all'\`;
        await sql\`ALTER TABLE scenes ADD COLUMN IF NOT EXISTS privacy_button JSONB\`;
        console.log('[virvi-server] community streams ensured');
      } catch(e) { console.log('[virvi-server] community streams:', e.message); }
      // Account backups (LIV-248); matches accountBackups in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS account_backups (user_id UUID PRIMARY KEY CONSTRAINT account_backups_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, endpoint TEXT NOT NULL, bucket TEXT NOT NULL, region TEXT NOT NULL DEFAULT 'auto', prefix TEXT NOT NULL DEFAULT '', access_key_id TEXT NOT NULL, secret_enc TEXT NOT NULL, enabled BOOLEAN NOT NULL DEFAULT true, last_attempt_at TIMESTAMPTZ, last_ok_at TIMESTAMPTZ, last_ok_key TEXT, last_ok_bytes INTEGER, last_error TEXT, failures INTEGER NOT NULL DEFAULT 0, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
      } catch(e) { console.error('account_backups fallback:', e.message); }
      // Scene code (LIV-256); matches sceneCodeVersions in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS scene_code_versions (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), scene_id UUID NOT NULL CONSTRAINT scene_code_versions_scene_id_scenes_id_fk REFERENCES scenes(id) ON DELETE CASCADE, version INTEGER NOT NULL, files JSONB NOT NULL, message TEXT NOT NULL DEFAULT '', author_id UUID CONSTRAINT scene_code_versions_author_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, author_kind TEXT NOT NULL DEFAULT 'person', build_status TEXT NOT NULL DEFAULT 'pending', build_problems JSONB NOT NULL DEFAULT '[]'::jsonb, bundle_key TEXT, bundle_bytes INTEGER, built_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS scene_code_versions_scene_version_uq ON scene_code_versions (scene_id, version)\`;
        await sql\`ALTER TABLE scene_code_versions ADD COLUMN IF NOT EXISTS build_token_hash TEXT\`;
        await sql\`ALTER TABLE scene_code_versions ADD COLUMN IF NOT EXISTS build_machine_id TEXT\`;
        await sql\`ALTER TABLE scene_code_versions ADD COLUMN IF NOT EXISTS build_started_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE scenes ADD COLUMN IF NOT EXISTS code_version INTEGER\`;
        await sql\`CREATE TABLE IF NOT EXISTS scene_code_previews (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), scene_id UUID NOT NULL CONSTRAINT scene_code_previews_scene_id_scenes_id_fk REFERENCES scenes(id) ON DELETE CASCADE, version INTEGER NOT NULL, created_by UUID CONSTRAINT scene_code_previews_created_by_users_id_fk REFERENCES users(id) ON DELETE SET NULL, status TEXT NOT NULL DEFAULT 'starting', app_name TEXT NOT NULL, url TEXT NOT NULL, token_hash TEXT, error TEXT, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), ended_at TIMESTAMPTZ)\`;
      } catch(e) { console.error('scene_code_versions fallback:', e.message); }
      // Decentraland stream state (LIV-245); matches dclStreamStates in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS dcl_stream_states (scene_id UUID PRIMARY KEY CONSTRAINT dcl_stream_states_scene_id_scenes_id_fk REFERENCES scenes(id) ON DELETE CASCADE, live BOOLEAN NOT NULL DEFAULT false, live_since TIMESTAMPTZ, last_report_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), key_created_at TIMESTAMPTZ, key_ends_at TIMESTAMPTZ, notified_for TEXT, key_notified_for TEXT)\`;
      } catch(e) { console.error('dcl_stream_states fallback:', e.message); }
      // What's on reports (LIV-34); matches listingReports and whatsOnHidden in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS listing_reports (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), listing_id UUID NOT NULL, title TEXT NOT NULL, reason TEXT NOT NULL, details TEXT, reporter_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), resolved_at TIMESTAMPTZ)\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS listing_reports_open_uq ON listing_reports (listing_id, reporter_hash) WHERE status = 'open'\`;
        await sql\`CREATE INDEX IF NOT EXISTS listing_reports_status_idx ON listing_reports (status, created_at)\`;
        await sql\`CREATE TABLE IF NOT EXISTS whats_on_hidden (listing_id UUID PRIMARY KEY, title TEXT NOT NULL, reason TEXT NOT NULL, hidden_by UUID CONSTRAINT whats_on_hidden_hidden_by_users_id_fk REFERENCES users(id) ON DELETE SET NULL, hidden_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
      } catch(e) { console.error('listing_reports fallback:', e.message); }
      // Event aggregation (LIV-90); matches eventFeeds and externalEvents in src/db/schema.ts
      try {
        await sql\`ALTER TABLE events ADD COLUMN IF NOT EXISTS listed_public BOOLEAN NOT NULL DEFAULT false\`;
        await sql\`ALTER TABLE events ADD COLUMN IF NOT EXISTS go_url TEXT\`;
        await sql\`CREATE TABLE IF NOT EXISTS event_feeds (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), url TEXT NOT NULL, name TEXT NOT NULL, platform TEXT NOT NULL DEFAULT 'other', added_by UUID CONSTRAINT event_feeds_added_by_users_id_fk REFERENCES users(id) ON DELETE CASCADE, public BOOLEAN NOT NULL DEFAULT false, last_synced_at TIMESTAMPTZ, last_error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE TABLE IF NOT EXISTS external_events (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), source_key TEXT NOT NULL, platform TEXT NOT NULL, feed_id UUID CONSTRAINT external_events_feed_id_event_feeds_id_fk REFERENCES event_feeds(id) ON DELETE CASCADE, external_id TEXT NOT NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', starts_at TIMESTAMPTZ NOT NULL, ends_at TIMESTAMPTZ, image_url TEXT, location TEXT, url TEXT, organiser TEXT, categories TEXT[] NOT NULL DEFAULT '{}'::text[], attendees INTEGER, status TEXT NOT NULL DEFAULT 'active', last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS external_events_source_uq ON external_events (source_key, external_id)\`;
        await sql\`CREATE INDEX IF NOT EXISTS external_events_starts_idx ON external_events (starts_at)\`;
        await sql\`CREATE TABLE IF NOT EXISTS event_external_links (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), event_id UUID NOT NULL CONSTRAINT event_external_links_event_id_events_id_fk REFERENCES events(id) ON DELETE CASCADE, external_event_id UUID NOT NULL CONSTRAINT event_external_links_external_event_id_external_events_id_fk REFERENCES external_events(id) ON DELETE CASCADE, relation TEXT NOT NULL DEFAULT 'mirrors', seen_starts_at TIMESTAMPTZ NOT NULL, seen_ends_at TIMESTAMPTZ, seen_status TEXT NOT NULL DEFAULT 'active', notified_for TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS event_external_links_pair_uq ON event_external_links (event_id, external_event_id)\`;
        console.log('[virvi-server] event aggregation tables ensured');
      } catch(e) { console.log('[virvi-server] event aggregation tables:', e.message); }
      // Video captions (LIV-42); matches mediaCaptions in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS media_captions (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), media_id UUID NOT NULL CONSTRAINT media_captions_media_id_media_assets_id_fk REFERENCES media_assets(id) ON DELETE CASCADE, lang TEXT NOT NULL, label TEXT NOT NULL, storage_key TEXT NOT NULL, url TEXT NOT NULL, cue_count INTEGER NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS media_captions_media_lang_idx ON media_captions (media_id, lang)\`;
        console.log('[virvi-server] media captions ensured');
      } catch(e) { console.log('[virvi-server] media captions:', e.message); }
      // MCP call log (LIV-170); matches mcpCalls in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS mcp_calls (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), api_key_id UUID NOT NULL CONSTRAINT mcp_calls_api_key_id_api_keys_id_fk REFERENCES api_keys(id) ON DELETE CASCADE, user_id UUID NOT NULL CONSTRAINT mcp_calls_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, tool TEXT NOT NULL, scene_id UUID, ok BOOLEAN NOT NULL, error TEXT, at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS mcp_calls_key_at_idx ON mcp_calls (api_key_id, at DESC)\`;
        await sql\`CREATE INDEX IF NOT EXISTS mcp_calls_at_idx ON mcp_calls (at)\`;
        console.log('[virvi-server] mcp call log ensured');
      } catch(e) { console.log('[virvi-server] mcp call log:', e.message); }
      // Getting-started checklist (LIV-37); matches users.onboardingDismissedAt in src/db/schema.ts
      try {
        await sql\`ALTER TABLE users ADD COLUMN IF NOT EXISTS onboarding_dismissed_at TIMESTAMPTZ\`;
        // Suspended accounts (LIV-34); matches users.suspendedAt and suspendedReason
        await sql\`ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE users ADD COLUMN IF NOT EXISTS suspended_reason TEXT\`;
        await sql\`ALTER TABLE users ADD COLUMN IF NOT EXISTS privacy_button_default JSONB\`;
        console.log('[virvi-server] onboarding column ensured');
      } catch(e) { console.log('[virvi-server] onboarding column:', e.message); }
      // Notification settings (LIV-30): the bell's muted notice groups; matches notificationSettings in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS notification_settings (user_id UUID PRIMARY KEY CONSTRAINT notification_settings_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, muted TEXT[] NOT NULL DEFAULT '{}'::text[], updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        console.log('[virvi-server] notification settings ensured');
      } catch(e) { console.log('[virvi-server] notification settings:', e.message); }
      // Tenant areas (LIV-32): an editor wallet role limited to part of the scene; matches sceneRoles.area in src/db/schema.ts
      try {
        await sql\`ALTER TABLE scene_roles ADD COLUMN IF NOT EXISTS area JSONB\`;
        console.log('[virvi-server] scene role areas ensured');
      } catch(e) { console.log('[virvi-server] scene role areas:', e.message); }
      // Ads; matches ads / adCreatives / adPlacements / adEvents / adReviews / adSpaceSettings / adSpaceApprovals in src/db/schema.ts
      try {
        await sql\`ALTER TYPE element_type ADD VALUE IF NOT EXISTS 'ad_space'\`;
        await sql\`CREATE TABLE IF NOT EXISTS ads (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, kind TEXT NOT NULL, click_url TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', starts_at TIMESTAMPTZ, ends_at TIMESTAMPTZ, created_by UUID REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE TABLE IF NOT EXISTS ad_creatives (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), ad_id UUID NOT NULL REFERENCES ads(id) ON DELETE CASCADE, shape TEXT NOT NULL, kind TEXT NOT NULL, media_asset_id UUID REFERENCES media_assets(id) ON DELETE SET NULL, url TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE TABLE IF NOT EXISTS ad_placements (ad_id UUID NOT NULL REFERENCES ads(id) ON DELETE CASCADE, element_id UUID NOT NULL REFERENCES scene_elements(id) ON DELETE CASCADE, PRIMARY KEY (ad_id, element_id))\`;
        await sql\`CREATE TABLE IF NOT EXISTS ad_events (id BIGSERIAL PRIMARY KEY, ad_id UUID NOT NULL REFERENCES ads(id) ON DELETE CASCADE, element_id UUID NOT NULL, scene_id UUID NOT NULL REFERENCES scenes(id) ON DELETE CASCADE, level TEXT NOT NULL, day DATE NOT NULL, viewer_key TEXT NOT NULL, verified BOOLEAN NOT NULL, house BOOLEAN NOT NULL, dwell_ms INTEGER, occurred_at TIMESTAMPTZ NOT NULL)\`;
        await sql\`DROP INDEX IF EXISTS ad_events_unique_view\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS ad_events_unique_space_view ON ad_events (ad_id, element_id, level, day, viewer_key)\`;
        await sql\`CREATE INDEX IF NOT EXISTS ad_events_ad_day_idx ON ad_events (ad_id, day)\`;
        await sql\`ALTER TABLE ads ADD COLUMN IF NOT EXISTS review_status TEXT NOT NULL DEFAULT 'pending'\`;
        await sql\`ALTER TABLE ads ADD COLUMN IF NOT EXISTS audience TEXT\`;
        await sql\`ALTER TABLE ads ADD COLUMN IF NOT EXISTS reject_reason TEXT\`;
        await sql\`ALTER TABLE ads ADD COLUMN IF NOT EXISTS reviewer_kind TEXT\`;
        await sql\`ALTER TABLE ads ADD COLUMN IF NOT EXISTS reviewed_by UUID REFERENCES users(id) ON DELETE SET NULL\`;
        await sql\`ALTER TABLE ads ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ\`;
        await sql\`CREATE TABLE IF NOT EXISTS ad_reviews (id BIGSERIAL PRIMARY KEY, ad_id UUID NOT NULL REFERENCES ads(id) ON DELETE CASCADE, decision TEXT NOT NULL, audience TEXT, reason TEXT, reviewer_kind TEXT NOT NULL, reviewer_id UUID, reviewer_label TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS ad_reviews_ad_idx ON ad_reviews (ad_id, created_at)\`;
        await sql\`CREATE TABLE IF NOT EXISTS ad_space_settings (element_id UUID PRIMARY KEY REFERENCES scene_elements(id) ON DELETE CASCADE, content TEXT NOT NULL, updated_by UUID, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE TABLE IF NOT EXISTS ad_space_approvals (ad_id UUID NOT NULL REFERENCES ads(id) ON DELETE CASCADE, element_id UUID NOT NULL REFERENCES scene_elements(id) ON DELETE CASCADE, decision TEXT NOT NULL, decided_by UUID, decided_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (ad_id, element_id))\`;
        console.log('[virvi-server] ads ensured');
      } catch(e) { console.log('[virvi-server] ads:', e.message); }

      // Upload status (two-step companion uploads); matches mediaAssets / uploadTokens in src/db/schema.ts
      try {
        await sql\`ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'ready'\`;
        await sql\`ALTER TABLE media_assets ADD COLUMN IF NOT EXISTS error TEXT\`;
        await sql\`ALTER TABLE media_assets ALTER COLUMN storage_key DROP NOT NULL\`;
        await sql\`ALTER TABLE upload_tokens ADD COLUMN IF NOT EXISTS kinds TEXT[]\`;
        await sql\`ALTER TABLE upload_tokens ADD COLUMN IF NOT EXISTS minter_wallet TEXT\`;
        await sql\`ALTER TABLE upload_tokens ADD COLUMN IF NOT EXISTS minter_verified BOOLEAN NOT NULL DEFAULT false\`;
        console.log('[virvi-server] media status columns ensured');
      } catch(e) { console.log('[virvi-server] media status columns:', e.message); }

      // One-time startup job markers; matches systemFlags in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS system_flags (key TEXT PRIMARY KEY, set_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        console.log('[virvi-server] system_flags table ensured');
      } catch(e) { console.log('[virvi-server] system_flags:', e.message); }

      // Advertiser early-access list; matches advertiserLeads in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS advertiser_leads (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), email TEXT NOT NULL UNIQUE, name TEXT, company TEXT, website TEXT, message TEXT, consent_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        console.log('[virvi-server] advertiser_leads table ensured');
      } catch(e) { console.log('[virvi-server] advertiser_leads:', e.message); }

      // Virvi Summit sign-ups; matches summitSignups in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS summit_signups (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), email TEXT NOT NULL, name TEXT NOT NULL, join_as TEXT NOT NULL, party_size INTEGER, city TEXT, expected_guests INTEGER, interests TEXT[] NOT NULL DEFAULT '{}'::text[], source TEXT, in_person_status TEXT, consent_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), CONSTRAINT summit_signups_email_unique UNIQUE (email))\`;
        await sql\`CREATE INDEX IF NOT EXISTS summit_signups_created_idx ON summit_signups (created_at)\`;
        console.log('[virvi-server] summit_signups table ensured');
      } catch(e) { console.log('[virvi-server] summit_signups:', e.message); }
      try {
        // AR app launch sign-ups (virvi.io/downloads)
        await sql\`CREATE TABLE IF NOT EXISTS app_launch_signups (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), email TEXT NOT NULL, apps TEXT[] NOT NULL, consent_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), CONSTRAINT app_launch_signups_email_unique UNIQUE (email))\`;
        await sql\`CREATE INDEX IF NOT EXISTS app_launch_signups_created_idx ON app_launch_signups (created_at)\`;
        console.log('[virvi-server] app_launch_signups table ensured');
      } catch(e) { console.log('[virvi-server] app_launch_signups:', e.message); }

      // Room scans and the sets built from them; matches roomScans / roomSets in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS room_scans (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, org_id UUID, name TEXT NOT NULL, source TEXT NOT NULL, layout JSONB NOT NULL, captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS room_scans_user_idx ON room_scans (user_id)\`;
        await sql\`ALTER TABLE room_scans ADD COLUMN IF NOT EXISTS plot JSONB\`;
        await sql\`CREATE TABLE IF NOT EXISTS room_sets (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), scan_id UUID REFERENCES room_scans(id) ON DELETE SET NULL, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, options JSONB NOT NULL, nudges JSONB NOT NULL DEFAULT '{}'::jsonb, storage_key TEXT NOT NULL, glb_url TEXT NOT NULL, triangles INTEGER NOT NULL, plot JSONB NOT NULL, \"offset\" JSONB NOT NULL, scene_element_id UUID REFERENCES scene_elements(id) ON DELETE SET NULL, asset_item_id UUID REFERENCES asset_library_items(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS room_sets_scan_idx ON room_sets (scan_id)\`;
        await sql\`CREATE INDEX IF NOT EXISTS room_sets_scene_element_idx ON room_sets (scene_element_id)\`;
        console.log('[virvi-server] room_scans / room_sets tables ensured');
      } catch(e) { console.log('[virvi-server] room_scans / room_sets:', e.message); }

      // Design Studio scene pieces in the asset library; matches assetLibraryItems.sittables and studioEntitlements.assetItemIds
      try {
        await sql\`ALTER TABLE asset_library_items ADD COLUMN IF NOT EXISTS sittables JSONB\`;
        await sql\`ALTER TABLE asset_library_items ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'ready'\`;
        await sql\`ALTER TABLE asset_library_items ADD COLUMN IF NOT EXISTS error TEXT\`;
        await sql\`ALTER TABLE asset_library_items ADD COLUMN IF NOT EXISTS upload_code TEXT\`;
        await sql\`ALTER TABLE studio_entitlements ADD COLUMN IF NOT EXISTS asset_item_ids JSONB\`;
        console.log('[virvi-server] scene library columns ensured');
      } catch(e) { console.log('[virvi-server] scene library columns:', e.message); }

      // uploaded_by: deleting an account leaves its public models ownerless (was no action, so the delete failed)
      try {
        await sql\`DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'asset_library_items_uploaded_by_users_id_fk' AND confdeltype <> 'n') THEN ALTER TABLE asset_library_items DROP CONSTRAINT asset_library_items_uploaded_by_users_id_fk; ALTER TABLE asset_library_items ADD CONSTRAINT asset_library_items_uploaded_by_users_id_fk FOREIGN KEY (uploaded_by) REFERENCES users(id) ON DELETE SET NULL; END IF; END \$\$\`;
        console.log('[virvi-server] asset_library_items.uploaded_by is ON DELETE SET NULL');
      } catch(e) { console.log('[virvi-server] asset_library_items.uploaded_by:', e.message); }

      // Signed-out trial funnel; matches trialEvents in src/db/schema.ts (user_id is deliberately not a foreign key)
      try {
        await sql\`CREATE TABLE IF NOT EXISTS trial_events (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID, kind TEXT NOT NULL, action TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS trial_events_user_kind_idx ON trial_events (user_id, kind)\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS trial_events_blocked_uq ON trial_events (user_id) WHERE kind = 'blocked'\`;
        console.log('[virvi-server] trial_events ensured');
      } catch(e) { console.log('[virvi-server] trial_events:', e.message); }
      // Studio job phase and latest progress lines, for polling clients; matches studioJobs.phase / progress in src/db/schema.ts
      try {
        await sql\`ALTER TABLE studio_jobs ADD COLUMN IF NOT EXISTS phase TEXT\`;
        await sql\`ALTER TABLE studio_jobs ADD COLUMN IF NOT EXISTS progress JSONB NOT NULL DEFAULT '[]'::jsonb\`;
        console.log('[virvi-server] studio_jobs phase and progress ensured');
      } catch(e) { console.log('[virvi-server] studio_jobs phase and progress:', e.message); }
      // Studio wall of fame; matches studioDesigns.wallShownAt / wallHiddenAt / wallMarketplaceUrl in src/db/schema.ts
      try {
        await sql\`ALTER TABLE studio_designs ADD COLUMN IF NOT EXISTS wall_shown_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE studio_designs ADD COLUMN IF NOT EXISTS wall_hidden_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE studio_designs ADD COLUMN IF NOT EXISTS wall_marketplace_url TEXT\`;
        console.log('[virvi-server] studio wall columns ensured');
      } catch(e) { console.log('[virvi-server] studio wall columns:', e.message); }

      // Studio gift codes; matches studioGiftCodes / studioGiftRedemptions / studioFinalizeCredits in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS studio_trial_spend_days (day DATE PRIMARY KEY, cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0)\`;
        await sql\`CREATE TABLE IF NOT EXISTS studio_gift_codes (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), code_hash TEXT NOT NULL UNIQUE, code_hint TEXT NOT NULL, note TEXT, prompts INTEGER NOT NULL, finalizes INTEGER NOT NULL, max_uses INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0, expires_at TIMESTAMPTZ, disabled_at TIMESTAMPTZ, created_by UUID REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE TABLE IF NOT EXISTS studio_gift_redemptions (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), code_id UUID NOT NULL REFERENCES studio_gift_codes(id) ON DELETE CASCADE, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS studio_gift_redemptions_code_user_idx ON studio_gift_redemptions (code_id, user_id)\`;
        await sql\`CREATE TABLE IF NOT EXISTS studio_finalize_credits (user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, balance INTEGER NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        console.log('[virvi-server] studio gift code tables ensured');
      } catch(e) { console.log('[virvi-server] studio gift codes:', e.message); }
      // Gift columns on existing tables, each on its own so a failure above can't skip them (usage reads both)
      try {
        await sql\`ALTER TABLE studio_prompt_credits ADD COLUMN IF NOT EXISTS gifted INTEGER NOT NULL DEFAULT 0\`;
        console.log('[virvi-server] studio_prompt_credits.gifted ensured');
      } catch(e) { console.log('[virvi-server] studio_prompt_credits.gifted:', e.message); }
      try {
        await sql\`ALTER TABLE studio_payments ADD COLUMN IF NOT EXISTS gifts_held INTEGER NOT NULL DEFAULT 0\`;
        console.log('[virvi-server] studio_payments.gifts_held ensured');
      } catch(e) { console.log('[virvi-server] studio_payments.gifts_held:', e.message); }

      // Scene thumbnail (LIV-88): matches scenes.thumbnailKey and scenes.thumbnailBytes in src/db/schema.ts
      try {
        await sql\`ALTER TABLE scenes ADD COLUMN IF NOT EXISTS thumbnail_key TEXT\`;
        await sql\`ALTER TABLE scenes ADD COLUMN IF NOT EXISTS thumbnail_bytes INTEGER\`;
        // LIV-89: where the thumbnail came from; every thumbnail from before it was recorded was uploaded in Virvi
        await sql\`ALTER TABLE scenes ADD COLUMN IF NOT EXISTS thumbnail_source TEXT\`;
        await sql\`UPDATE scenes SET thumbnail_source = 'upload' WHERE thumbnail_key IS NOT NULL AND thumbnail_source IS NULL\`;
        console.log('[virvi-server] scenes thumbnail columns ensured');
      } catch(e) { console.log('[virvi-server] scenes thumbnail columns:', e.message); }

      // Design Studio credit and MANA: new columns; matches studioPayments, studioEntitlements and studioMistakeReports in src/db/schema.ts
      try {
        await sql\`ALTER TABLE studio_payments ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'card'\`;
        await sql\`ALTER TABLE studio_payments ADD COLUMN IF NOT EXISTS credit_held_cents INTEGER NOT NULL DEFAULT 0\`;
        await sql\`ALTER TABLE studio_payments ADD COLUMN IF NOT EXISTS mana_amount_wei TEXT\`;
        await sql\`ALTER TABLE studio_payments ADD COLUMN IF NOT EXISTS mana_usd_rate TEXT\`;
        await sql\`ALTER TABLE studio_payments ADD COLUMN IF NOT EXISTS mana_tx_hash TEXT\`;
        await sql\`DO \$\$ BEGIN ALTER TABLE studio_payments ADD CONSTRAINT studio_payments_mana_tx_hash_unique UNIQUE (mana_tx_hash); EXCEPTION WHEN duplicate_table OR duplicate_object THEN NULL; END \$\$\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS studio_payments_mana_open_idx ON studio_payments (mana_amount_wei) WHERE status = 'pending'\`;
        await sql\`ALTER TABLE studio_entitlements ADD COLUMN IF NOT EXISTS method TEXT NOT NULL DEFAULT 'card'\`;
        await sql\`ALTER TABLE studio_entitlements ADD COLUMN IF NOT EXISTS credit_cents INTEGER NOT NULL DEFAULT 0\`;
        await sql\`ALTER TABLE studio_mistake_reports ADD COLUMN IF NOT EXISTS credited_cents INTEGER NOT NULL DEFAULT 0\`;
        await sql\`ALTER TABLE studio_mistake_reports ADD COLUMN IF NOT EXISTS mana_cents INTEGER NOT NULL DEFAULT 0\`;
        console.log('[virvi-server] studio credit and MANA columns ensured');
      } catch(e) { console.log('[virvi-server] studio credit and MANA columns:', e.message); }
      // Design Studio credit and MANA: new tables; matches studioCredits, studioCreditLedger, studioManaTransfers, studioManaScan and studioManaRefunds
      try {
        await sql\`CREATE TABLE IF NOT EXISTS studio_credits (user_id UUID PRIMARY KEY CONSTRAINT studio_credits_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, balance_cents INTEGER NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE TABLE IF NOT EXISTS studio_credit_ledger (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL CONSTRAINT studio_credit_ledger_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, delta_cents INTEGER NOT NULL, reason TEXT NOT NULL, ref_id TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS studio_credit_ledger_user_idx ON studio_credit_ledger (user_id, created_at)\`;
        await sql\`CREATE TABLE IF NOT EXISTS studio_mana_transfers (tx_hash TEXT NOT NULL, log_index INTEGER NOT NULL, from_address TEXT NOT NULL, amount_wei TEXT NOT NULL, block_number BIGINT NOT NULL, payment_id UUID CONSTRAINT studio_mana_transfers_payment_id_studio_payments_id_fk REFERENCES studio_payments(id) ON DELETE SET NULL, status TEXT NOT NULL, note TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), CONSTRAINT studio_mana_transfers_tx_hash_log_index_pk PRIMARY KEY (tx_hash, log_index))\`;
        await sql\`CREATE TABLE IF NOT EXISTS studio_mana_scan (id TEXT PRIMARY KEY, last_block BIGINT NOT NULL)\`;
        await sql\`CREATE TABLE IF NOT EXISTS studio_mana_refunds (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL CONSTRAINT studio_mana_refunds_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, report_id UUID CONSTRAINT studio_mana_refunds_report_id_studio_mistake_reports_id_fk REFERENCES studio_mistake_reports(id) ON DELETE SET NULL, usd_cents INTEGER NOT NULL, to_address TEXT NOT NULL, status TEXT NOT NULL, mana_amount_wei TEXT, tx_hash TEXT CONSTRAINT studio_mana_refunds_tx_hash_unique UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), decided_at TIMESTAMPTZ, decided_by UUID)\`;
        console.log('[virvi-server] studio credit and MANA tables ensured');
      } catch(e) { console.log('[virvi-server] studio credit and MANA tables:', e.message); }
      // Design Studio credit and MANA: a transfer and a MANA-back request outlive their payment and report (ON DELETE SET NULL)
      try {
        await sql\`DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'studio_mana_transfers_payment_id_studio_payments_id_fk' AND conrelid = 'studio_mana_transfers'::regclass AND confdeltype <> 'n') THEN ALTER TABLE studio_mana_transfers DROP CONSTRAINT studio_mana_transfers_payment_id_studio_payments_id_fk; ALTER TABLE studio_mana_transfers ADD CONSTRAINT studio_mana_transfers_payment_id_studio_payments_id_fk FOREIGN KEY (payment_id) REFERENCES studio_payments(id) ON DELETE SET NULL; END IF; END \$\$\`;
        await sql\`DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'studio_mana_refunds_report_id_studio_mistake_reports_id_fk' AND conrelid = 'studio_mana_refunds'::regclass AND confdeltype <> 'n') THEN ALTER TABLE studio_mana_refunds DROP CONSTRAINT studio_mana_refunds_report_id_studio_mistake_reports_id_fk; ALTER TABLE studio_mana_refunds ADD CONSTRAINT studio_mana_refunds_report_id_studio_mistake_reports_id_fk FOREIGN KEY (report_id) REFERENCES studio_mistake_reports(id) ON DELETE SET NULL; END IF; END \$\$\`;
        console.log('[virvi-server] studio MANA foreign keys ensured');
      } catch(e) { console.log('[virvi-server] studio MANA foreign keys:', e.message); }

      // Design Studio admin help: who in Virvi support sent a prompt or granted a finalize; matches studioJobs, studioMessages and studioPayments in src/db/schema.ts
      try {
        await sql\`ALTER TABLE studio_jobs ADD COLUMN IF NOT EXISTS by_admin_id UUID\`;
        await sql\`ALTER TABLE studio_messages ADD COLUMN IF NOT EXISTS by_admin_id UUID\`;
        await sql\`ALTER TABLE studio_payments ADD COLUMN IF NOT EXISTS by_admin_id UUID\`;
        console.log('[virvi-server] studio admin help columns ensured');
      } catch(e) { console.log('[virvi-server] studio admin help columns:', e.message); }

      // Design Studio ratings and lessons (LIV-142); matches studioRatings, studioLessons, studioDigestWeeks, studioKindDefaults and studioJobs.feedbackFor in src/db/schema.ts
      try {
        await sql\`ALTER TABLE studio_jobs ADD COLUMN IF NOT EXISTS feedback_for UUID\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS studio_jobs_feedback_for_uq ON studio_jobs (feedback_for) WHERE feedback_for IS NOT NULL\`;
        await sql\`CREATE TABLE IF NOT EXISTS studio_ratings (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), job_id UUID NOT NULL CONSTRAINT studio_ratings_job_id_studio_jobs_id_fk REFERENCES studio_jobs(id) ON DELETE CASCADE, design_id UUID NOT NULL CONSTRAINT studio_ratings_design_id_studio_designs_id_fk REFERENCES studio_designs(id) ON DELETE CASCADE, user_id UUID NOT NULL CONSTRAINT studio_ratings_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, rating TEXT NOT NULL, tags JSONB NOT NULL DEFAULT '[]'::jsonb, note TEXT, kind TEXT NOT NULL, agent TEXT, model TEXT, prompt TEXT, cost_usd DOUBLE PRECISION, handled_at TIMESTAMPTZ, handled_by UUID, auto_check BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS studio_ratings_job_user_uq ON studio_ratings (job_id, user_id)\`;
        await sql\`CREATE INDEX IF NOT EXISTS studio_ratings_rating_idx ON studio_ratings (rating, created_at)\`;
        await sql\`CREATE INDEX IF NOT EXISTS studio_ratings_design_idx ON studio_ratings (design_id)\`;
        await sql\`CREATE TABLE IF NOT EXISTS studio_lessons (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), kind TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', enabled BOOLEAN NOT NULL DEFAULT true, source_rating_ids JSONB NOT NULL DEFAULT '[]'::jsonb, drafted TEXT NOT NULL DEFAULT 'admin', created_by UUID, updated_by UUID, approved_by UUID, approved_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS studio_lessons_kind_idx ON studio_lessons (kind, created_at)\`;
        await sql\`CREATE TABLE IF NOT EXISTS studio_digest_weeks (week_start DATE PRIMARY KEY, ratings INTEGER NOT NULL DEFAULT 0, claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), sent_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`ALTER TABLE studio_digest_weeks ADD COLUMN IF NOT EXISTS claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()\`;
        await sql\`CREATE TABLE IF NOT EXISTS studio_kind_defaults (kind TEXT PRIMARY KEY, agent TEXT NOT NULL, updated_by UUID, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        console.log('[virvi-server] studio ratings and lessons ensured');
      } catch(e) { console.log('[virvi-server] studio ratings and lessons:', e.message); }

      // Design Studio prompt help: how many times a day an account asked to improve a prompt; matches studioUsageDays.promptHelps in src/db/schema.ts
      try {
        await sql\`ALTER TABLE studio_usage_days ADD COLUMN IF NOT EXISTS prompt_helps INTEGER NOT NULL DEFAULT 0\`;
        console.log('[virvi-server] studio_usage_days.prompt_helps ensured');
      } catch(e) { console.log('[virvi-server] studio_usage_days.prompt_helps:', e.message); }

      // Design Studio prompt ideas: the example prompts someone sent as a first prompt, retired for everyone; matches studioIdeaUses in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS studio_idea_uses (idea_id TEXT PRIMARY KEY, user_id UUID CONSTRAINT studio_idea_uses_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, design_id UUID CONSTRAINT studio_idea_uses_design_id_studio_designs_id_fk REFERENCES studio_designs(id) ON DELETE SET NULL, used_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        console.log('[virvi-server] studio_idea_uses ensured');
      } catch(e) { console.log('[virvi-server] studio_idea_uses:', e.message); }
      // Design Studio first-reply wait: each prompt job's timings, and when a design's machine was last warmed; matches studioJobs.timings and studioDesigns.warmedAt in src/db/schema.ts
      try {
        await sql\`ALTER TABLE studio_jobs ADD COLUMN IF NOT EXISTS timings JSONB\`;
        await sql\`ALTER TABLE studio_designs ADD COLUMN IF NOT EXISTS warmed_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE studio_designs ADD COLUMN IF NOT EXISTS scene_shape TEXT\`;
        console.log('[virvi-server] studio timings and warmed_at ensured');
      } catch(e) { console.log('[virvi-server] studio timings and warmed_at:', e.message); }

      // Design Studio collaboration (LIV-159): members, invites, senders, notifications, and a payment that outlives its payer; matches studioDesignMembers, studioDesignInvites, notifications, studioMessages.userId, studioJobs.userId and studioPayments.userId in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS studio_design_members (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), design_id UUID NOT NULL CONSTRAINT studio_design_members_design_id_studio_designs_id_fk REFERENCES studio_designs(id) ON DELETE CASCADE, user_id UUID NOT NULL CONSTRAINT studio_design_members_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL, joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), left_at TIMESTAMPTZ)\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS studio_design_members_open_uq ON studio_design_members (design_id, user_id) WHERE left_at IS NULL\`;
        await sql\`CREATE INDEX IF NOT EXISTS studio_design_members_user_idx ON studio_design_members (user_id)\`;
        await sql\`CREATE TABLE IF NOT EXISTS studio_design_invites (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), design_id UUID NOT NULL CONSTRAINT studio_design_invites_design_id_studio_designs_id_fk REFERENCES studio_designs(id) ON DELETE CASCADE, email TEXT NOT NULL, role TEXT NOT NULL, token TEXT NOT NULL UNIQUE, invited_by UUID NOT NULL CONSTRAINT studio_design_invites_invited_by_users_id_fk REFERENCES users(id) ON DELETE CASCADE, user_id UUID CONSTRAINT studio_design_invites_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), expires_at TIMESTAMPTZ NOT NULL, accepted_at TIMESTAMPTZ, declined_at TIMESTAMPTZ, cancelled_at TIMESTAMPTZ)\`;
        await sql\`ALTER TABLE studio_design_invites ADD COLUMN IF NOT EXISTS resend_count INTEGER NOT NULL DEFAULT 0\`;
        await sql\`ALTER TABLE studio_design_invites ADD COLUMN IF NOT EXISTS last_sent_at TIMESTAMPTZ\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS studio_design_invites_open_uq ON studio_design_invites (design_id, email) WHERE accepted_at IS NULL AND declined_at IS NULL AND cancelled_at IS NULL\`;
        await sql\`CREATE TABLE IF NOT EXISTS notifications (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL CONSTRAINT notifications_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, data JSONB NOT NULL, group_key TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), read_at TIMESTAMPTZ)\`;
        await sql\`CREATE INDEX IF NOT EXISTS notifications_user_created_idx ON notifications (user_id, created_at DESC)\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS notifications_unread_group_uq ON notifications (user_id, group_key) WHERE read_at IS NULL AND group_key IS NOT NULL\`;
        await sql\`ALTER TABLE studio_messages ADD COLUMN IF NOT EXISTS user_id UUID\`;
        await sql\`ALTER TABLE studio_jobs ADD COLUMN IF NOT EXISTS user_id UUID\`;
        console.log('[virvi-server] studio collaboration ensured');
      } catch(e) { console.log('[virvi-server] studio collaboration:', e.message); }
      // Design Studio invites by linked wallet: email or wallet, exactly one; matches studioDesignInvites in src/db/schema.ts
      try {
        await sql\`ALTER TABLE studio_design_invites ADD COLUMN IF NOT EXISTS wallet TEXT\`;
        await sql\`ALTER TABLE studio_design_invites ALTER COLUMN email DROP NOT NULL\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS studio_design_invites_open_wallet_uq ON studio_design_invites (design_id, wallet) WHERE accepted_at IS NULL AND declined_at IS NULL AND cancelled_at IS NULL\`;
        await sql\`CREATE INDEX IF NOT EXISTS studio_design_invites_wallet_wait_idx ON studio_design_invites (wallet) WHERE wallet IS NOT NULL AND user_id IS NULL\`;
        await sql\`DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'studio_design_invites_one_target' AND conrelid = 'studio_design_invites'::regclass) THEN ALTER TABLE studio_design_invites ADD CONSTRAINT studio_design_invites_one_target CHECK ((email IS NULL) <> (wallet IS NULL)); END IF; END \$\$\`;
        console.log('[virvi-server] studio wallet invites ensured');
      } catch(e) { console.log('[virvi-server] studio wallet invites:', e.message); }
      // A deleted payer's payment stays (user_id null, ON DELETE SET NULL); matches studioPayments.userId in src/db/schema.ts
      try {
        await sql\`ALTER TABLE studio_payments ALTER COLUMN user_id DROP NOT NULL\`;
        await sql\`DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'studio_payments_user_id_users_id_fk' AND conrelid = 'studio_payments'::regclass AND confdeltype <> 'n') THEN ALTER TABLE studio_payments DROP CONSTRAINT studio_payments_user_id_users_id_fk; ALTER TABLE studio_payments ADD CONSTRAINT studio_payments_user_id_users_id_fk FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL; END IF; END \$\$\`;
        console.log('[virvi-server] studio_payments.user_id nullable ensured');
      } catch(e) { console.log('[virvi-server] studio_payments.user_id nullable:', e.message); }

      // Hyperfy HUD pairings; matches hyperfyPairings in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS hyperfy_pairings (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), world_id UUID NOT NULL REFERENCES hyperfy_worlds(id) ON DELETE CASCADE, user_id UUID REFERENCES users(id) ON DELETE CASCADE, code_hash TEXT UNIQUE, secret_hash TEXT, hyperfy_player_id TEXT, player_name TEXT, status TEXT NOT NULL DEFAULT 'pending', code_expires_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ, last_used_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS hyperfy_pairings_user_idx ON hyperfy_pairings (user_id)\`;
        await sql\`CREATE INDEX IF NOT EXISTS hyperfy_pairings_world_idx ON hyperfy_pairings (world_id)\`;
        await sql\`ALTER TABLE hyperfy_pairings DROP CONSTRAINT IF EXISTS hyperfy_pairings_kind_check\`;
        await sql\`ALTER TABLE hyperfy_pairings ADD CONSTRAINT hyperfy_pairings_kind_check CHECK ((secret_hash IS NOT NULL) <> (hyperfy_player_id IS NOT NULL))\`;
        console.log('[virvi-server] hyperfy_pairings table ensured');
      } catch(e) { console.log('[virvi-server] hyperfy_pairings:', e.message); }

      // Deleting a scene (LIV-83): soft delete, deployment removals; matches scenes, sceneDeployments and sceneRemovals in src/db/schema.ts
      try {
        await sql\`ALTER TABLE scenes ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE scenes ADD COLUMN IF NOT EXISTS deleted_by UUID CONSTRAINT scenes_deleted_by_users_id_fk REFERENCES users(id) ON DELETE SET NULL\`;
        await sql\`ALTER TABLE scenes ADD COLUMN IF NOT EXISTS deleted_org_id UUID\`;
        await sql\`ALTER TABLE scenes ADD COLUMN IF NOT EXISTS restorer_ids UUID[]\`;
        await sql\`ALTER TABLE scenes ADD COLUMN IF NOT EXISTS purging_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ\`;
        await sql\`CREATE INDEX IF NOT EXISTS scenes_deleted_at_idx ON scenes (deleted_at) WHERE deleted_at IS NOT NULL\`;
        await sql\`ALTER TABLE scene_deployments ADD COLUMN IF NOT EXISTS removed_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE scene_deployments ADD COLUMN IF NOT EXISTS removal_outcome TEXT\`;
        await sql\`CREATE TABLE IF NOT EXISTS scene_removals (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), scene_id UUID NOT NULL CONSTRAINT scene_removals_scene_id_scenes_id_fk REFERENCES scenes(id) ON DELETE CASCADE, kind TEXT NOT NULL, target_id UUID NOT NULL, label TEXT NOT NULL, target JSONB NOT NULL DEFAULT '{}'::jsonb, status TEXT NOT NULL DEFAULT 'pending', error_message TEXT, pending JSONB, requested_by UUID CONSTRAINT scene_removals_requested_by_users_id_fk REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), finished_at TIMESTAMPTZ)\`;
        await sql\`CREATE INDEX IF NOT EXISTS scene_removals_scene_idx ON scene_removals (scene_id)\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS scene_removals_scene_target_uq ON scene_removals (scene_id, target_id)\`;
        console.log('[virvi-server] scene delete columns ensured');
      } catch(e) { console.log('[virvi-server] scene delete columns:', e.message); }
      // Heatmap height (LIV-85): matches analyticsHeatmapDaily in src/db/schema.ts (and scripts/pre-push-upgrade.mjs)
      try {
        await sql\`DO \$\$ DECLARE pk text; BEGIN
          IF to_regclass('analytics_heatmap_daily') IS NOT NULL THEN
            ALTER TABLE analytics_heatmap_daily ADD COLUMN IF NOT EXISTS cell_y smallint;
            SELECT conname INTO pk FROM pg_constraint WHERE conrelid = 'analytics_heatmap_daily'::regclass AND contype = 'p';
            IF pk IS NOT NULL THEN EXECUTE format('ALTER TABLE analytics_heatmap_daily DROP CONSTRAINT %I', pk); END IF;
            IF to_regclass('analytics_heatmap_daily_cell_uq') IS NULL THEN
              CREATE UNIQUE INDEX analytics_heatmap_daily_cell_uq ON analytics_heatmap_daily (scene_id, day, cell_x, cell_z, cell_y);
            END IF;
          END IF;
        END \$\$\`;
        console.log('[virvi-server] heatmap cell_y ensured');
      } catch(e) { console.log('[virvi-server] heatmap cell_y:', e.message); }
      // Error reporting (LIV-66); matches errorSignatures, errorEvents, errorHourly, errorHourlyDims, errorHourlyUsers, errorReports, errorSettings, errorBudget, errorReleases, errorIpKeys, errorPromptState, errorPromptAsked and errorPromptKnown in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS error_signatures (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), hash TEXT NOT NULL, signature TEXT NOT NULL, source TEXT NOT NULL, kind TEXT NOT NULL, status INTEGER, route TEXT, error_type TEXT, message TEXT, expected TEXT, first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), first_release TEXT, last_release TEXT, total_count BIGINT NOT NULL DEFAULT 0, resolved_at TIMESTAMPTZ, resolved_by UUID, regressed_at TIMESTAMPTZ, user_reports INTEGER NOT NULL DEFAULT 0, linear_issue_id TEXT, linear_issue_key TEXT, linear_issue_url TEXT, linear_filed_at TIMESTAMPTZ, linear_filed_reason TEXT, linear_commented_at TIMESTAMPTZ, linear_quiet_at TIMESTAMPTZ, linear_regression_at TIMESTAMPTZ, stored_day DATE, stored_today INTEGER NOT NULL DEFAULT 0, seen_users BOOLEAN NOT NULL DEFAULT false, linear_filing_at TIMESTAMPTZ, linear_done_at TIMESTAMPTZ, linear_closed_at TIMESTAMPTZ, linear_closed_state TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS error_signatures_hash_uq ON error_signatures (hash)\`;
        await sql\`CREATE INDEX IF NOT EXISTS error_signatures_last_seen_idx ON error_signatures (last_seen_at)\`;
        await sql\`CREATE INDEX IF NOT EXISTS error_signatures_first_seen_idx ON error_signatures (first_seen_at)\`;
        await sql\`CREATE TABLE IF NOT EXISTS error_events (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), signature_id UUID NOT NULL CONSTRAINT error_events_signature_id_error_signatures_id_fk REFERENCES error_signatures(id) ON DELETE CASCADE, occurred_at TIMESTAMPTZ NOT NULL, received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), source TEXT NOT NULL, kind TEXT NOT NULL, release TEXT, route TEXT, method TEXT, path TEXT, status INTEGER, request_id TEXT, browser TEXT, os TEXT, user_hash TEXT, org_id UUID, scene_id UUID, count INTEGER NOT NULL DEFAULT 1, user_facing BOOLEAN NOT NULL DEFAULT false, error_type TEXT, message TEXT, stack TEXT, error_body JSONB, breadcrumbs JSONB)\`;
        await sql\`CREATE INDEX IF NOT EXISTS error_events_signature_idx ON error_events (signature_id, occurred_at)\`;
        await sql\`CREATE INDEX IF NOT EXISTS error_events_request_idx ON error_events (request_id)\`;
        await sql\`CREATE INDEX IF NOT EXISTS error_events_received_idx ON error_events (received_at)\`;
        await sql\`CREATE TABLE IF NOT EXISTS error_hourly (signature_id UUID NOT NULL CONSTRAINT error_hourly_signature_id_error_signatures_id_fk REFERENCES error_signatures(id) ON DELETE CASCADE, hour TIMESTAMPTZ NOT NULL, count BIGINT NOT NULL DEFAULT 0, users BIGINT NOT NULL DEFAULT 0, ips BIGINT NOT NULL DEFAULT 0, CONSTRAINT error_hourly_signature_id_hour_pk PRIMARY KEY (signature_id, hour))\`;
        await sql\`CREATE INDEX IF NOT EXISTS error_hourly_hour_idx ON error_hourly (hour)\`;
        await sql\`CREATE TABLE IF NOT EXISTS error_hourly_dims (signature_id UUID NOT NULL CONSTRAINT error_hourly_dims_signature_id_error_signatures_id_fk REFERENCES error_signatures(id) ON DELETE CASCADE, hour TIMESTAMPTZ NOT NULL, dim TEXT NOT NULL, value TEXT NOT NULL, count BIGINT NOT NULL DEFAULT 0, CONSTRAINT error_hourly_dims_signature_id_hour_dim_value_pk PRIMARY KEY (signature_id, hour, dim, value))\`;
        await sql\`CREATE INDEX IF NOT EXISTS error_hourly_dims_hour_idx ON error_hourly_dims (hour)\`;
        await sql\`CREATE TABLE IF NOT EXISTS error_hourly_users (signature_id UUID NOT NULL CONSTRAINT error_hourly_users_signature_id_error_signatures_id_fk REFERENCES error_signatures(id) ON DELETE CASCADE, hour TIMESTAMPTZ NOT NULL, user_hash TEXT NOT NULL, CONSTRAINT error_hourly_users_signature_id_hour_user_hash_pk PRIMARY KEY (signature_id, hour, user_hash))\`;
        await sql\`CREATE INDEX IF NOT EXISTS error_hourly_users_hour_idx ON error_hourly_users (hour)\`;
        await sql\`CREATE TABLE IF NOT EXISTS error_reports (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), signature_id UUID NOT NULL CONSTRAINT error_reports_signature_id_error_signatures_id_fk REFERENCES error_signatures(id) ON DELETE CASCADE, user_id UUID CONSTRAINT error_reports_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, description TEXT NOT NULL, payload JSONB NOT NULL, release TEXT, screenshot_key TEXT, screenshot_type TEXT, screenshot_bytes INTEGER, linear_posted_at TIMESTAMPTZ, linear_skipped TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS error_reports_signature_idx ON error_reports (signature_id, created_at)\`;
        // Fix round 1 upgrades of tables made before it: 64-bit counters, per-day sampling and distinct addresses
        await sql\`DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'error_signatures' AND column_name = 'stored_day') THEN ALTER TABLE error_signatures ADD COLUMN stored_day DATE; END IF; END \$\$\`;
        await sql\`DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'error_signatures' AND column_name = 'stored_today') THEN ALTER TABLE error_signatures ADD COLUMN stored_today INTEGER NOT NULL DEFAULT 0; END IF; END \$\$\`;
        // Each ALTER runs only when needed: an ALTER TABLE locks the table even when it changes nothing (N3)
        await sql\`DO \$\$ BEGIN IF (SELECT data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'error_hourly' AND column_name = 'count') = 'integer' THEN ALTER TABLE error_hourly ALTER COLUMN count TYPE BIGINT; END IF; END \$\$\`;
        await sql\`DO \$\$ BEGIN IF (SELECT data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'error_hourly' AND column_name = 'users') = 'integer' THEN ALTER TABLE error_hourly ALTER COLUMN users TYPE BIGINT; END IF; END \$\$\`;
        await sql\`DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'error_hourly' AND column_name = 'ips') THEN ALTER TABLE error_hourly ADD COLUMN ips BIGINT NOT NULL DEFAULT 0; END IF; END \$\$\`;
        await sql\`DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'error_hourly' AND column_name = 'stored') THEN ALTER TABLE error_hourly DROP COLUMN stored; END IF; END \$\$\`;
        await sql\`DO \$\$ BEGIN IF (SELECT data_type FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'error_hourly_dims' AND column_name = 'count') = 'integer' THEN ALTER TABLE error_hourly_dims ALTER COLUMN count TYPE BIGINT; END IF; END \$\$\`;
        // Fix round 2: shared daily budgets, known releases, per-day address keys, and who has hit a signature
        await sql\`DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'error_signatures' AND column_name = 'seen_users') THEN ALTER TABLE error_signatures ADD COLUMN seen_users BOOLEAN NOT NULL DEFAULT false; END IF; END \$\$\`;
        await sql\`CREATE TABLE IF NOT EXISTS error_budget (day DATE NOT NULL, key TEXT NOT NULL, n BIGINT NOT NULL DEFAULT 0, CONSTRAINT error_budget_day_key_pk PRIMARY KEY (day, key))\`;
        await sql\`CREATE TABLE IF NOT EXISTS error_releases (release TEXT PRIMARY KEY, seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE TABLE IF NOT EXISTS error_ip_keys (day DATE PRIMARY KEY, key TEXT NOT NULL)\`;
        // Phase 2: report prompts, screenshots, reports posted to Linear, and Done read back from Linear
        await sql\`DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'error_signatures' AND column_name = 'linear_filing_at') THEN ALTER TABLE error_signatures ADD COLUMN linear_filing_at TIMESTAMPTZ; END IF; END \$\$\`;
        await sql\`DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'error_signatures' AND column_name = 'linear_done_at') THEN ALTER TABLE error_signatures ADD COLUMN linear_done_at TIMESTAMPTZ; END IF; END \$\$\`;
        await sql\`DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'error_reports' AND column_name = 'screenshot_key') THEN ALTER TABLE error_reports ADD COLUMN screenshot_key TEXT; END IF; END \$\$\`;
        await sql\`DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'error_reports' AND column_name = 'screenshot_type') THEN ALTER TABLE error_reports ADD COLUMN screenshot_type TEXT; END IF; END \$\$\`;
        await sql\`DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'error_reports' AND column_name = 'screenshot_bytes') THEN ALTER TABLE error_reports ADD COLUMN screenshot_bytes INTEGER; END IF; END \$\$\`;
        await sql\`DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'error_reports' AND column_name = 'linear_posted_at') THEN ALTER TABLE error_reports ADD COLUMN linear_posted_at TIMESTAMPTZ; END IF; END \$\$\`;
        await sql\`DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'error_reports' AND column_name = 'linear_skipped') THEN ALTER TABLE error_reports ADD COLUMN linear_skipped TEXT; END IF; END \$\$\`;
        await sql\`CREATE INDEX IF NOT EXISTS error_reports_posted_idx ON error_reports (linear_posted_at)\`;
        await sql\`CREATE TABLE IF NOT EXISTS error_prompt_state (user_id UUID PRIMARY KEY CONSTRAINT error_prompt_state_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, opted_out BOOLEAN NOT NULL DEFAULT false, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'error_signatures' AND column_name = 'linear_closed_at') THEN ALTER TABLE error_signatures ADD COLUMN linear_closed_at TIMESTAMPTZ; END IF; END \$\$\`;
        await sql\`DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'error_signatures' AND column_name = 'linear_closed_state') THEN ALTER TABLE error_signatures ADD COLUMN linear_closed_state TEXT; END IF; END \$\$\`;
        // Fix round 2: ask times by account hash only; the per-account table keeps the setting alone
        await sql\`DO \$\$ BEGIN IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'error_prompt_state' AND column_name = 'asked_at') THEN ALTER TABLE error_prompt_state DROP COLUMN asked_at; END IF; END \$\$\`;
        await sql\`CREATE TABLE IF NOT EXISTS error_prompt_asked (user_hash TEXT PRIMARY KEY, asked_at TIMESTAMPTZ NOT NULL)\`;
        await sql\`CREATE INDEX IF NOT EXISTS error_prompt_asked_asked_idx ON error_prompt_asked (asked_at)\`;
        await sql\`CREATE TABLE IF NOT EXISTS error_prompt_known (signature_id UUID NOT NULL CONSTRAINT error_prompt_known_signature_id_error_signatures_id_fk REFERENCES error_signatures(id) ON DELETE CASCADE, user_hash TEXT NOT NULL, shown_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), CONSTRAINT error_prompt_known_signature_id_user_hash_pk PRIMARY KEY (signature_id, user_hash))\`;
        await sql\`CREATE INDEX IF NOT EXISTS error_prompt_known_shown_idx ON error_prompt_known (shown_at)\`;
        await sql\`CREATE TABLE IF NOT EXISTS error_settings (id TEXT PRIMARY KEY, thresholds JSONB NOT NULL DEFAULT '{}'::jsonb, updated_by UUID, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        console.log('[virvi-server] error reporting tables ensured');
      } catch(e) { console.log('[virvi-server] error reporting tables:', e.message); }
      // Raffles (LIV-55); matches raffles, raffleEntries, raffleSnapshots and raffleDraws in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS raffles (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), scene_id UUID NOT NULL CONSTRAINT raffles_scene_id_scenes_id_fk REFERENCES scenes(id) ON DELETE CASCADE, created_by UUID CONSTRAINT raffles_created_by_users_id_fk REFERENCES users(id) ON DELETE SET NULL, name TEXT NOT NULL, prize TEXT NOT NULL, rules TEXT, winners_count INTEGER NOT NULL, mode TEXT, min_present_seconds INTEGER NOT NULL DEFAULT 300, auto_snapshot_minutes INTEGER, status TEXT NOT NULL DEFAULT 'draft', host_terms_accepted_at TIMESTAMPTZ, opened_at TIMESTAMPTZ, first_drawn_at TIMESTAMPTZ, last_drawn_at TIMESTAMPTZ, ended_at TIMESTAMPTZ, next_auto_snapshot_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS raffles_one_active_per_scene ON raffles (scene_id) WHERE status in ('open','drawn')\`;
        await sql\`CREATE INDEX IF NOT EXISTS raffles_status_next_auto_snapshot_idx ON raffles (status, next_auto_snapshot_at)\`;
        await sql\`ALTER TABLE raffles ADD COLUMN IF NOT EXISTS opens_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE raffles ADD COLUMN IF NOT EXISTS open_error TEXT\`;
        await sql\`ALTER TABLE raffles ADD COLUMN IF NOT EXISTS open_error_at TIMESTAMPTZ\`;
        await sql\`CREATE INDEX IF NOT EXISTS raffles_opens_at_due_idx ON raffles (opens_at) WHERE status = 'draft' AND opens_at IS NOT NULL\`;
        await sql\`CREATE TABLE IF NOT EXISTS raffle_entries (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), raffle_id UUID NOT NULL CONSTRAINT raffle_entries_raffle_id_raffles_id_fk REFERENCES raffles(id) ON DELETE CASCADE, user_id UUID NOT NULL CONSTRAINT raffle_entries_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, wallet TEXT, display_name TEXT, consent_version INTEGER NOT NULL, consented_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), seconds_present INTEGER NOT NULL DEFAULT 0, last_seen_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS raffle_entries_raffle_wallet_uq ON raffle_entries (raffle_id, wallet)\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS raffle_entries_raffle_user_uq ON raffle_entries (raffle_id, user_id)\`;
        await sql\`CREATE TABLE IF NOT EXISTS raffle_snapshots (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), raffle_id UUID NOT NULL CONSTRAINT raffle_snapshots_raffle_id_raffles_id_fk REFERENCES raffles(id) ON DELETE CASCADE, taken_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), trigger TEXT NOT NULL, entry_ids UUID[] NOT NULL DEFAULT '{}'::uuid[])\`;
        await sql\`CREATE INDEX IF NOT EXISTS raffle_snapshots_raffle_idx ON raffle_snapshots (raffle_id)\`;
        await sql\`CREATE TABLE IF NOT EXISTS raffle_draws (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), raffle_id UUID NOT NULL CONSTRAINT raffle_draws_raffle_id_raffles_id_fk REFERENCES raffles(id) ON DELETE CASCADE, snapshot_ids UUID[] NOT NULL DEFAULT '{}'::uuid[], mode TEXT NOT NULL, algorithm TEXT NOT NULL DEFAULT 'v1', pool JSONB NOT NULL, seed TEXT NOT NULL, winner_entry_ids UUID[] NOT NULL DEFAULT '{}'::uuid[], drawn_by UUID CONSTRAINT raffle_draws_drawn_by_users_id_fk REFERENCES users(id) ON DELETE SET NULL, drawn_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS raffle_draws_raffle_idx ON raffle_draws (raffle_id)\`;
        console.log('[virvi-server] raffle tables ensured');
      } catch(e) { console.log('[virvi-server] raffle tables:', e.message); }
      // BEATs (LIV-11); matches beats, beatScenes, beatPayments, beatMintBatches, beatClaims, beatNetworkClaims, beatReissueRequests and beatReissueItems and the token id sequences in src/db/schema.ts
      try {
        await sql\`CREATE SEQUENCE IF NOT EXISTS beat_token_id_polygon_amoy_seq START WITH 1\`;
        await sql\`CREATE SEQUENCE IF NOT EXISTS beat_token_id_polygon_seq START WITH 1\`;
        await sql\`CREATE TABLE IF NOT EXISTS beats (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), token_id BIGINT, chain TEXT NOT NULL, owner_user_id UUID CONSTRAINT beats_owner_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, name TEXT NOT NULL, description TEXT NOT NULL, image_media_id UUID CONSTRAINT beats_image_media_id_media_assets_id_fk REFERENCES media_assets(id) ON DELETE SET NULL, image_url TEXT, starts_at TIMESTAMPTZ NOT NULL, ends_at TIMESTAMPTZ NOT NULL, min_present_seconds INTEGER NOT NULL DEFAULT 300, supply_cap INTEGER NOT NULL DEFAULT 100, tradeable BOOLEAN NOT NULL DEFAULT false, status TEXT NOT NULL DEFAULT 'draft', frozen_at TIMESTAMPTZ, created_on_chain_tx TEXT, created_on_chain_at TIMESTAMPTZ, closed_on_chain_at TIMESTAMPTZ, payment_id UUID, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS beats_chain_token_id_uq ON beats (chain, token_id)\`;
        await sql\`CREATE INDEX IF NOT EXISTS beats_status_starts_at_idx ON beats (status, starts_at)\`;
        await sql\`CREATE TABLE IF NOT EXISTS beat_scenes (beat_id UUID NOT NULL CONSTRAINT beat_scenes_beat_id_beats_id_fk REFERENCES beats(id) ON DELETE CASCADE, scene_id UUID NOT NULL CONSTRAINT beat_scenes_scene_id_scenes_id_fk REFERENCES scenes(id) ON DELETE CASCADE, CONSTRAINT beat_scenes_beat_id_scene_id_pk PRIMARY KEY (beat_id, scene_id))\`;
        await sql\`CREATE INDEX IF NOT EXISTS beat_scenes_scene_idx ON beat_scenes (scene_id)\`;
        await sql\`CREATE TABLE IF NOT EXISTS beat_payments (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), beat_id UUID NOT NULL CONSTRAINT beat_payments_beat_id_beats_id_fk REFERENCES beats(id) ON DELETE CASCADE, user_id UUID CONSTRAINT beat_payments_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, kind TEXT NOT NULL, cap_from INTEGER NOT NULL, cap_to INTEGER NOT NULL, method TEXT NOT NULL, amount_cents INTEGER NOT NULL, credit_cents INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'pending', stripe_session_id TEXT CONSTRAINT beat_payments_stripe_session_id_unique UNIQUE, stripe_payment_intent TEXT, paid_at TIMESTAMPTZ, refunded_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'beats_payment_id_beat_payments_id_fk' AND conrelid = 'beats'::regclass) THEN ALTER TABLE beats ADD CONSTRAINT beats_payment_id_beat_payments_id_fk FOREIGN KEY (payment_id) REFERENCES beat_payments(id) ON DELETE SET NULL; END IF; END \$\$\`;
        await sql\`CREATE TABLE IF NOT EXISTS beat_mint_batches (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), chain TEXT NOT NULL, kind TEXT NOT NULL, beat_id UUID CONSTRAINT beat_mint_batches_beat_id_beats_id_fk REFERENCES beats(id) ON DELETE SET NULL, token_id BIGINT NOT NULL, wallets TEXT[], nonce BIGINT NOT NULL, tx_hash TEXT, raw_tx TEXT, tx_hashes TEXT[] NOT NULL DEFAULT '{}'::text[], status TEXT NOT NULL DEFAULT 'sending', attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, sent_at TIMESTAMPTZ, confirmed_at TIMESTAMPTZ, next_attempt_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS beat_mint_batches_chain_nonce_uq ON beat_mint_batches (chain, nonce)\`;
        await sql\`CREATE INDEX IF NOT EXISTS beat_mint_batches_chain_status_idx ON beat_mint_batches (chain, status)\`;
        await sql\`CREATE TABLE IF NOT EXISTS beat_claims (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), beat_id UUID NOT NULL CONSTRAINT beat_claims_beat_id_beats_id_fk REFERENCES beats(id) ON DELETE CASCADE, user_id UUID CONSTRAINT beat_claims_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, wallet TEXT NOT NULL, display_name TEXT, consent_version INTEGER NOT NULL, consented_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), seconds_present INTEGER NOT NULL DEFAULT 0, last_seen_at TIMESTAMPTZ, status TEXT NOT NULL DEFAULT 'present', delete_requested BOOLEAN NOT NULL DEFAULT false, batch_id UUID CONSTRAINT beat_claims_batch_id_beat_mint_batches_id_fk REFERENCES beat_mint_batches(id) ON DELETE SET NULL, mint_tx TEXT, fail_reason TEXT, claimed_at TIMESTAMPTZ, minted_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS beat_claims_beat_wallet_uq ON beat_claims (beat_id, wallet)\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS beat_claims_beat_user_uq ON beat_claims (beat_id, user_id) WHERE user_id is not null\`;
        await sql\`CREATE INDEX IF NOT EXISTS beat_claims_beat_status_idx ON beat_claims (beat_id, status)\`;
        await sql\`ALTER TABLE beat_claims ALTER COLUMN consented_at DROP NOT NULL\`;
        await sql\`ALTER TABLE beat_claims ALTER COLUMN seconds_present DROP NOT NULL\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS hold_mints BOOLEAN NOT NULL DEFAULT false\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS auto_claim BOOLEAN NOT NULL DEFAULT true\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS mints_released_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS max_batch INTEGER\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS scheduled_ends_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE beat_mint_batches ADD COLUMN IF NOT EXISTS code_count INTEGER\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS network_salt TEXT\`;
        await sql\`CREATE TABLE IF NOT EXISTS beat_network_claims (beat_id UUID NOT NULL CONSTRAINT beat_network_claims_beat_id_beats_id_fk REFERENCES beats(id) ON DELETE CASCADE, net_hash TEXT NOT NULL, claims INTEGER NOT NULL DEFAULT 0, CONSTRAINT beat_network_claims_beat_id_net_hash_pk PRIMARY KEY (beat_id, net_hash))\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS art_failed_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS art_attempts INTEGER NOT NULL DEFAULT 0\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS art_next_attempt_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS location_type TEXT NOT NULL DEFAULT 'scene'\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS location_label TEXT\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS location_platform TEXT\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS location_url TEXT\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS location_venue TEXT\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS location_city TEXT\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS location_country TEXT\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS location_address TEXT\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS location_map_url TEXT\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS contract_address TEXT\`;
        await sql\`ALTER TABLE beat_claims ADD COLUMN IF NOT EXISTS replaced_wallet TEXT\`;
        await sql\`ALTER TABLE beat_claims ADD COLUMN IF NOT EXISTS reissue_tx TEXT\`;
        await sql\`ALTER TABLE beat_claims ADD COLUMN IF NOT EXISTS reissued_at TIMESTAMPTZ\`;
        await sql\`CREATE TABLE IF NOT EXISTS beat_reissue_requests (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID CONSTRAINT beat_reissue_requests_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, old_wallet TEXT NOT NULL, new_wallet TEXT NOT NULL, loss TEXT, reason TEXT, status TEXT NOT NULL DEFAULT 'pending', filed_via JSONB, cancelled_via JSONB, reviewer_user_id UUID CONSTRAINT beat_reissue_requests_reviewer_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, review_note TEXT, audit JSONB NOT NULL DEFAULT '[]'::jsonb, reviewed_at TIMESTAMPTZ, proposed_at TIMESTAMPTZ, done_at TIMESTAMPTZ, cancelled_at TIMESTAMPTZ, withdrawn_at TIMESTAMPTZ, data_deleted_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`ALTER TABLE beat_reissue_requests ADD COLUMN IF NOT EXISTS loss TEXT\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS beat_reissue_requests_open_uq ON beat_reissue_requests (user_id) WHERE status in ('pending', 'approved', 'proposed')\`;
        await sql\`CREATE INDEX IF NOT EXISTS beat_reissue_requests_status_idx ON beat_reissue_requests (status, created_at)\`;
        await sql\`CREATE TABLE IF NOT EXISTS beat_reissue_files (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), request_id UUID NOT NULL CONSTRAINT beat_reissue_files_request_id_beat_reissue_requests_id_fk REFERENCES beat_reissue_requests(id) ON DELETE CASCADE, chain TEXT NOT NULL, call_index INTEGER NOT NULL, kind TEXT NOT NULL, token_ids TEXT[] NOT NULL, status TEXT NOT NULL DEFAULT 'proposed', file JSONB NOT NULL, checksum TEXT NOT NULL, proposed_at TIMESTAMPTZ NOT NULL, proposed_block BIGINT, done_at TIMESTAMPTZ, voided_at TIMESTAMPTZ)\`;
        await sql\`CREATE INDEX IF NOT EXISTS beat_reissue_files_request_idx ON beat_reissue_files (request_id, chain)\`;
        await sql\`CREATE TABLE IF NOT EXISTS beat_reissue_items (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), request_id UUID NOT NULL CONSTRAINT beat_reissue_items_request_id_beat_reissue_requests_id_fk REFERENCES beat_reissue_requests(id) ON DELETE CASCADE, file_id UUID CONSTRAINT beat_reissue_items_file_id_beat_reissue_files_id_fk REFERENCES beat_reissue_files(id) ON DELETE SET NULL, claim_id UUID CONSTRAINT beat_reissue_items_claim_id_beat_claims_id_fk REFERENCES beat_claims(id) ON DELETE SET NULL, beat_id UUID CONSTRAINT beat_reissue_items_beat_id_beats_id_fk REFERENCES beats(id) ON DELETE SET NULL, chain TEXT NOT NULL, token_id BIGINT NOT NULL, tradeable BOOLEAN NOT NULL, state TEXT NOT NULL, blockers TEXT[] NOT NULL DEFAULT '{}'::text[], call_index INTEGER, proposed_at TIMESTAMPTZ, proposed_block BIGINT, tx_hash TEXT, reissued_at TIMESTAMPTZ)\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS beat_reissue_items_request_token_uq ON beat_reissue_items (request_id, chain, token_id)\`;
        await sql\`CREATE INDEX IF NOT EXISTS beat_reissue_items_chain_state_idx ON beat_reissue_items (chain, state)\`;
        // wallet_blocks and account_wallet_events are made in their own block (above); their links to reissue requests here
        await sql\`DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'wallet_blocks_request_id_beat_reissue_requests_id_fk' AND conrelid = 'wallet_blocks'::regclass) THEN ALTER TABLE wallet_blocks ADD CONSTRAINT wallet_blocks_request_id_beat_reissue_requests_id_fk FOREIGN KEY (request_id) REFERENCES beat_reissue_requests(id) ON DELETE SET NULL; END IF; END \$\$\`;
        await sql\`DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'account_wallet_events_request_id_beat_reissue_requests_id_fk' AND conrelid = 'account_wallet_events'::regclass) THEN ALTER TABLE account_wallet_events ADD CONSTRAINT account_wallet_events_request_id_beat_reissue_requests_id_fk FOREIGN KEY (request_id) REFERENCES beat_reissue_requests(id) ON DELETE SET NULL; END IF; END \$\$\`;
        await sql\`CREATE TABLE IF NOT EXISTS beat_holdings (chain TEXT NOT NULL, contract TEXT NOT NULL, token_id BIGINT NOT NULL, wallet TEXT NOT NULL, balance NUMERIC NOT NULL, replaced_by TEXT, updated_block BIGINT NOT NULL, CONSTRAINT beat_holdings_chain_contract_token_id_wallet_pk PRIMARY KEY (chain, contract, token_id, wallet))\`;
        await sql\`ALTER TABLE beat_holdings ADD COLUMN IF NOT EXISTS replaced_by TEXT\`;
        await sql\`CREATE INDEX IF NOT EXISTS beat_holdings_chain_wallet_idx ON beat_holdings (chain, wallet)\`;
        await sql\`CREATE TABLE IF NOT EXISTS beat_index_cursors (chain TEXT NOT NULL, contract TEXT NOT NULL, last_block BIGINT NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), CONSTRAINT beat_index_cursors_chain_contract_pk PRIMARY KEY (chain, contract))\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS pin_lat DOUBLE PRECISION\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS pin_lng DOUBLE PRECISION\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS pin_radius_m INTEGER\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS wallet_required BOOLEAN NOT NULL DEFAULT false\`;
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS allowed_claims TEXT[]\`;
        await sql\`ALTER TABLE beat_claims ALTER COLUMN wallet DROP NOT NULL\`;
        await sql\`ALTER TABLE beat_claims ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'decentraland'\`;
        await sql\`ALTER TABLE beat_claims ADD COLUMN IF NOT EXISTS install_key_id TEXT\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS beat_claims_beat_install_key_uq ON beat_claims (beat_id, install_key_id) WHERE install_key_id is not null\`;
        await sql\`ALTER TABLE beat_claims ADD COLUMN IF NOT EXISTS event_checked_in_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE beat_claims ADD COLUMN IF NOT EXISTS seconds_at_event_scan INTEGER\`;
        await sql\`ALTER TABLE beat_claims ADD COLUMN IF NOT EXISTS app_consent_version INTEGER\`;
        await sql\`ALTER TABLE beat_claims ADD COLUMN IF NOT EXISTS app_consented_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE beat_claims ADD COLUMN IF NOT EXISTS scanned_by UUID CONSTRAINT beat_claims_scanned_by_users_id_fk REFERENCES users(id) ON DELETE SET NULL\`;
        await sql\`DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'beat_claims_wallet_or_status_chk' AND conrelid = 'beat_claims'::regclass) THEN ALTER TABLE beat_claims ADD CONSTRAINT beat_claims_wallet_or_status_chk CHECK (wallet is not null or status in ('present', 'waiting', 'removed')); END IF; END \$\$\`;
        await sql\`CREATE TABLE IF NOT EXISTS beat_arcs (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), beat_id UUID NOT NULL CONSTRAINT beat_arcs_beat_id_unique UNIQUE CONSTRAINT beat_arcs_beat_id_beats_id_fk REFERENCES beats(id) ON DELETE CASCADE, ring_id BIGINT NOT NULL CONSTRAINT beat_arcs_ring_id_unique UNIQUE, code TEXT NOT NULL CONSTRAINT beat_arcs_code_unique UNIQUE, kind TEXT NOT NULL DEFAULT 'printed', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        // BEAT tracking gaps (LIV-252); matches beatTrackingGaps, beats.tracked_through and beat_claims.seconds_bridged in src/db/schema.ts
        await sql\`ALTER TABLE beats ADD COLUMN IF NOT EXISTS tracked_through TIMESTAMPTZ\`;
        await sql\`ALTER TABLE beat_claims ADD COLUMN IF NOT EXISTS seconds_bridged INTEGER NOT NULL DEFAULT 0\`;
        await sql\`CREATE TABLE IF NOT EXISTS beat_tracking_gaps (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), beat_id UUID NOT NULL CONSTRAINT beat_tracking_gaps_beat_id_beats_id_fk REFERENCES beats(id) ON DELETE CASCADE, started_at TIMESTAMPTZ NOT NULL, ended_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS beat_tracking_gaps_beat_started_uq ON beat_tracking_gaps (beat_id, started_at)\`;
        console.log('[virvi-server] BEAT tables ensured');
      } catch(e) { console.log('[virvi-server] BEAT tables:', e.message); }
      // BEAT app: the Virvi app's BEAT claims: App Attest keys and challenges, and the visitor purpose of a paired device (matches appAttestKeys, appAttestChallenges and arDevices.purpose in src/db/schema.ts; ar_devices is made by drizzle-kit push, so its column is added only where the table exists)
      try {
        await sql\`CREATE TABLE IF NOT EXISTS app_attest_keys (key_id TEXT PRIMARY KEY, public_key TEXT NOT NULL, counter BIGINT NOT NULL DEFAULT 0, user_id UUID CONSTRAINT app_attest_keys_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE TABLE IF NOT EXISTS app_attest_challenges (challenge TEXT PRIMARY KEY, user_id UUID NOT NULL CONSTRAINT app_attest_challenges_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, expires_at TIMESTAMPTZ NOT NULL)\`;
        await sql\`DO \$\$ BEGIN IF to_regclass('ar_devices') IS NOT NULL THEN ALTER TABLE ar_devices ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT 'builder'; END IF; END \$\$\`;
        console.log('[virvi-server] BEAT app tables ensured');
      } catch(e) { console.log('[virvi-server] BEAT app tables:', e.message); }
      // BEAT contract backfill (LIV-11 I-2): BEATs created on chain before beats.contract_address existed are on the first
      // Amoy contract. Only rows still without one are touched (a create records its contract when it is planned), so
      // this is harmless on every boot
      try {
        await sql\`UPDATE beats SET contract_address = '0x444676bb1C156d2606c629925B55031482352428' WHERE chain = 'polygon-amoy' AND created_on_chain_tx IS NOT NULL AND contract_address IS NULL\`;
        console.log('[virvi-server] BEAT contract backfill ensured');
      } catch(e) { console.log('[virvi-server] BEAT contract backfill:', e.message); }
      // Automatic wearable giveaways (LIV-194); matches giveaways, giveawayItems, giveawayScenes, giveawayClaims, giveawayTxs and giveawayClaimMints in src/db/schema.ts. pre-push-upgrade.mjs moves the old giveaway_claims aside first
      try {
        await sql\`CREATE TABLE IF NOT EXISTS giveaways (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), org_id UUID CONSTRAINT giveaways_org_id_organizations_id_fk REFERENCES organizations(id) ON DELETE CASCADE, owner_id UUID NOT NULL CONSTRAINT giveaways_owner_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, enabled BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`ALTER TABLE giveaways ALTER COLUMN enabled SET DEFAULT false\`;
        await sql\`ALTER TABLE giveaways ADD COLUMN IF NOT EXISTS chain TEXT NOT NULL DEFAULT 'polygon'\`;
        await sql\`ALTER TABLE giveaways ADD COLUMN IF NOT EXISTS wallet_address TEXT\`;
        await sql\`ALTER TABLE giveaways ADD COLUMN IF NOT EXISTS wallet_key_enc TEXT\`;
        await sql\`ALTER TABLE giveaways ADD COLUMN IF NOT EXISTS starts_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE giveaways ADD COLUMN IF NOT EXISTS ends_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE giveaways ADD COLUMN IF NOT EXISTS claim_cap INTEGER\`;
        await sql\`ALTER TABLE giveaways ADD COLUMN IF NOT EXISTS min_present_seconds INTEGER NOT NULL DEFAULT 0\`;
        await sql\`ALTER TABLE giveaways ADD COLUMN IF NOT EXISTS paused_reason TEXT\`;
        await sql\`ALTER TABLE giveaways ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE giveaways ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE giveaways ADD COLUMN IF NOT EXISTS delete_state TEXT\`;
        await sql\`ALTER TABLE giveaways ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ\`;
        await sql\`CREATE TABLE IF NOT EXISTS giveaway_items (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), giveaway_id UUID NOT NULL CONSTRAINT giveaway_items_giveaway_id_giveaways_id_fk REFERENCES giveaways(id) ON DELETE CASCADE, name TEXT, image_url TEXT, contract_address TEXT, token_id TEXT, metadata JSONB)\`;
        await sql\`ALTER TABLE giveaway_items ADD COLUMN IF NOT EXISTS item_id TEXT\`;
        await sql\`ALTER TABLE giveaway_items ADD COLUMN IF NOT EXISTS rarity TEXT\`;
        await sql\`ALTER TABLE giveaway_items ADD COLUMN IF NOT EXISTS mint_state TEXT\`;
        await sql\`ALTER TABLE giveaway_items ADD COLUMN IF NOT EXISTS remaining INTEGER\`;
        await sql\`ALTER TABLE giveaway_items ADD COLUMN IF NOT EXISTS checked_at TIMESTAMPTZ\`;
        await sql\`CREATE TABLE IF NOT EXISTS giveaway_scenes (giveaway_id UUID NOT NULL CONSTRAINT giveaway_scenes_giveaway_id_giveaways_id_fk REFERENCES giveaways(id) ON DELETE CASCADE, scene_id UUID NOT NULL CONSTRAINT giveaway_scenes_scene_id_scenes_id_fk REFERENCES scenes(id) ON DELETE CASCADE, CONSTRAINT giveaway_scenes_giveaway_id_scene_id_pk PRIMARY KEY (giveaway_id, scene_id))\`;
        await sql\`CREATE INDEX IF NOT EXISTS giveaway_scenes_scene_idx ON giveaway_scenes (scene_id)\`;
        await sql\`CREATE TABLE IF NOT EXISTS giveaway_claims (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), giveaway_id UUID NOT NULL CONSTRAINT giveaway_claims_giveaway_id_giveaways_id_fk REFERENCES giveaways(id) ON DELETE CASCADE, user_id UUID CONSTRAINT giveaway_claims_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, wallet TEXT NOT NULL, consent_version INTEGER NOT NULL, consented_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), seconds_present INTEGER DEFAULT 0, last_seen_at TIMESTAMPTZ, status TEXT DEFAULT 'present', fail_reason TEXT, claimed_at TIMESTAMPTZ, sent_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS giveaway_claims_giveaway_wallet_uq ON giveaway_claims (giveaway_id, wallet)\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS giveaway_claims_giveaway_user_uq ON giveaway_claims (giveaway_id, user_id) WHERE user_id is not null\`;
        await sql\`CREATE TABLE IF NOT EXISTS giveaway_txs (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), giveaway_id UUID CONSTRAINT giveaway_txs_giveaway_id_giveaways_id_fk REFERENCES giveaways(id) ON DELETE SET NULL, chain TEXT NOT NULL, kind TEXT NOT NULL, from_address TEXT NOT NULL, to_address TEXT NOT NULL, contract_address TEXT, nonce BIGINT, raw_tx TEXT, tx_hash TEXT, tx_hashes TEXT[] DEFAULT '{}'::text[], status TEXT NOT NULL DEFAULT 'sending', value_wei NUMERIC(78, 0) NOT NULL DEFAULT '0', fee_wei NUMERIC(78, 0), covered BOOLEAN NOT NULL DEFAULT false, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, sent_at TIMESTAMPTZ, confirmed_at TIMESTAMPTZ, next_attempt_at TIMESTAMPTZ, replaced_seen_block BIGINT, replaced_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`ALTER TABLE giveaway_txs ADD COLUMN IF NOT EXISTS replaced_seen_block BIGINT\`;
        await sql\`ALTER TABLE giveaway_txs ADD COLUMN IF NOT EXISTS replaced_at TIMESTAMPTZ\`;
        await sql\`CREATE INDEX IF NOT EXISTS giveaway_txs_from_status_idx ON giveaway_txs (from_address, status)\`;
        await sql\`CREATE TABLE IF NOT EXISTS giveaway_claim_mints (claim_id UUID NOT NULL CONSTRAINT giveaway_claim_mints_claim_id_giveaway_claims_id_fk REFERENCES giveaway_claims(id) ON DELETE CASCADE, contract_address TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'waiting', tx_id UUID CONSTRAINT giveaway_claim_mints_tx_id_giveaway_txs_id_fk REFERENCES giveaway_txs(id) ON DELETE SET NULL, token_ids TEXT[], CONSTRAINT giveaway_claim_mints_claim_id_contract_address_pk PRIMARY KEY (claim_id, contract_address))\`;
        console.log('[virvi-server] giveaway tables ensured');
      } catch(e) { console.log('[virvi-server] giveaway tables:', e.message); }
      // Wallet-link provenance (LIV-11 reissue); existing links read as linked by an unknown session
      try {
        await sql\`ALTER TABLE user_auth_methods ADD COLUMN IF NOT EXISTS linked_at TIMESTAMPTZ\`;
        await sql\`ALTER TABLE user_auth_methods ADD COLUMN IF NOT EXISTS linked_by JSONB NOT NULL DEFAULT '{\"method\":\"unknown\"}'::jsonb\`;
        console.log('[virvi-server] wallet link provenance ensured');
      } catch(e) { console.log('[virvi-server] wallet link provenance:', e.message); }
      // model enum value
      try {
        await sql\`ALTER TYPE element_type ADD VALUE IF NOT EXISTS 'model'\`;
        console.log('[virvi-server] model enum value ensured');
      } catch(e) { console.log('[virvi-server] model enum:', e.message); }
      // Giveaway kiosks; matches elementTypeEnum in src/db/schema.ts
      try {
        await sql\`ALTER TYPE element_type ADD VALUE IF NOT EXISTS 'claim_point'\`;
        console.log('[virvi-server] claim_point enum value ensured');
      } catch(e) { console.log('[virvi-server] claim_point enum:', e.message); }
      // Hyperfy analytics location kind
      try {
        await sql\`ALTER TYPE analytics_scene_kind ADD VALUE IF NOT EXISTS 'hyperfy'\`;
        console.log('[virvi-server] hyperfy analytics kind ensured');
      } catch(e) { console.log('[virvi-server] hyperfy analytics kind:', e.message); }
      // assistant (LIV-155); matches assistantConversations, assistantMessages, assistantActions, assistantUsage and assistantShows in src/db/schema.ts
      try {
        await sql\`CREATE TABLE IF NOT EXISTS assistant_conversations (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL CONSTRAINT assistant_conversations_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, org_id UUID, title TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`ALTER TABLE assistant_conversations ADD COLUMN IF NOT EXISTS wallet_refs JSONB NOT NULL DEFAULT '[]'::jsonb\`;
        await sql\`CREATE INDEX IF NOT EXISTS assistant_conversations_user_idx ON assistant_conversations (user_id, updated_at)\`;
        await sql\`CREATE TABLE IF NOT EXISTS assistant_messages (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id UUID NOT NULL CONSTRAINT assistant_messages_conversation_id_assistant_conversations_id_fk REFERENCES assistant_conversations(id) ON DELETE CASCADE, role TEXT NOT NULL, content JSONB NOT NULL, tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, model TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS assistant_messages_conversation_idx ON assistant_messages (conversation_id, created_at)\`;
        await sql\`CREATE TABLE IF NOT EXISTS assistant_actions (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), conversation_id UUID CONSTRAINT assistant_actions_conversation_id_assistant_conversations_id_fk REFERENCES assistant_conversations(id) ON DELETE SET NULL, user_id UUID NOT NULL CONSTRAINT assistant_actions_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, org_id UUID, plan_id UUID, step INTEGER, tool TEXT NOT NULL, effect TEXT NOT NULL, args_redacted JSONB NOT NULL, args JSONB, args_hash TEXT NOT NULL, label TEXT NOT NULL, org_name TEXT, status TEXT NOT NULL, result_summary TEXT, error TEXT, undo JSONB, after JSONB, confirmation_token_hash TEXT, expires_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), finished_at TIMESTAMPTZ)\`;
        await sql\`ALTER TABLE assistant_actions ADD COLUMN IF NOT EXISTS args JSONB\`;
        await sql\`ALTER TABLE assistant_actions ADD COLUMN IF NOT EXISTS detail TEXT\`;
        await sql\`CREATE INDEX IF NOT EXISTS assistant_actions_user_idx ON assistant_actions (user_id, created_at)\`;
        await sql\`CREATE INDEX IF NOT EXISTS assistant_actions_plan_idx ON assistant_actions (plan_id)\`;
        await sql\`CREATE TABLE IF NOT EXISTS assistant_usage (user_id UUID NOT NULL CONSTRAINT assistant_usage_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, day TEXT NOT NULL, messages INTEGER NOT NULL DEFAULT 0, tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, cost_usd DOUBLE PRECISION NOT NULL DEFAULT 0, CONSTRAINT assistant_usage_user_id_day_pk PRIMARY KEY (user_id, day))\`;
        await sql\`CREATE TABLE IF NOT EXISTS assistant_shows (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL CONSTRAINT assistant_shows_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, org_id UUID, conversation_id UUID CONSTRAINT assistant_shows_conversation_id_assistant_conversations_id_fk REFERENCES assistant_conversations(id) ON DELETE SET NULL, event_id UUID CONSTRAINT assistant_shows_event_id_events_id_fk REFERENCES events(id) ON DELETE SET NULL, title TEXT NOT NULL, start_time TIMESTAMPTZ, items JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), closed_at TIMESTAMPTZ)\`;
        await sql\`CREATE INDEX IF NOT EXISTS assistant_shows_user_idx ON assistant_shows (user_id, updated_at)\`;
        await sql\`CREATE INDEX IF NOT EXISTS assistant_shows_event_idx ON assistant_shows (event_id)\`;
        console.log('[virvi-server] assistant tables ensured');
      } catch(e) { console.log('[virvi-server] assistant tables:', e.message); }
      // Scene activity (LIV-32); matches sceneActivity
      try {
        await sql\`CREATE TABLE IF NOT EXISTS scene_activity (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), scene_id UUID NOT NULL CONSTRAINT scene_activity_scene_id_scenes_id_fk REFERENCES scenes(id) ON DELETE CASCADE, actor_user_id UUID CONSTRAINT scene_activity_actor_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, actor_wallet TEXT, via TEXT NOT NULL, action TEXT NOT NULL, subject_type TEXT, subject_id TEXT, subject_name TEXT, detail JSONB, count INTEGER NOT NULL DEFAULT 1, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), last_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS scene_activity_scene_time_idx ON scene_activity (scene_id, last_at)\`;
        console.log('[virvi-server] scene activity table ensured');
      } catch(e) { console.log('[virvi-server] scene activity table:', e.message); }
      // Scene rules (LIV-196); matches sceneRules
      try {
        await sql\`CREATE TABLE IF NOT EXISTS scene_rules (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), preset_id UUID NOT NULL CONSTRAINT scene_rules_preset_id_scene_presets_id_fk REFERENCES scene_presets(id) ON DELETE CASCADE, name TEXT NOT NULL DEFAULT '', enabled BOOLEAN NOT NULL DEFAULT true, trigger JSONB NOT NULL, actions JSONB NOT NULL, fired_for TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`ALTER TABLE scene_rules ADD COLUMN IF NOT EXISTS fired_for TEXT\`;
        await sql\`CREATE INDEX IF NOT EXISTS scene_rules_preset_idx ON scene_rules (preset_id)\`;
        console.log('[virvi-server] scene rules table ensured');
      } catch(e) { console.log('[virvi-server] scene rules table:', e.message); }
      // Scene state (LIV-158); matches sceneState and scenes.state_writes
      try {
        await sql\`ALTER TABLE scenes ADD COLUMN IF NOT EXISTS state_writes TEXT NOT NULL DEFAULT 'staff'\`;
        await sql\`CREATE TABLE IF NOT EXISTS scene_state (scene_id UUID NOT NULL CONSTRAINT scene_state_scene_id_scenes_id_fk REFERENCES scenes(id) ON DELETE CASCADE, key TEXT NOT NULL, value JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), CONSTRAINT scene_state_scene_id_key_pk PRIMARY KEY (scene_id, key))\`;
        console.log('[virvi-server] scene state table ensured');
      } catch(e) { console.log('[virvi-server] scene state table:', e.message); }
      // Status page (LIV-40); matches statusChecks, statusIncidents, statusIncidentUpdates
      try {
        await sql\`CREATE TABLE IF NOT EXISTS status_checks (component TEXT NOT NULL, minute TIMESTAMPTZ NOT NULL, state TEXT NOT NULL, detail TEXT, CONSTRAINT status_checks_component_minute_pk PRIMARY KEY (component, minute))\`;
        await sql\`CREATE TABLE IF NOT EXISTS status_incidents (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), title TEXT NOT NULL, status TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'incident', components JSONB NOT NULL DEFAULT '[]'::jsonb, created_by UUID CONSTRAINT status_incidents_created_by_users_id_fk REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), resolved_at TIMESTAMPTZ)\`;
        await sql\`CREATE INDEX IF NOT EXISTS status_incidents_created_idx ON status_incidents (created_at)\`;
        await sql\`CREATE TABLE IF NOT EXISTS status_incident_updates (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), incident_id UUID NOT NULL CONSTRAINT status_incident_updates_incident_id_status_incidents_id_fk REFERENCES status_incidents(id) ON DELETE CASCADE, status TEXT NOT NULL, body TEXT NOT NULL, created_by UUID CONSTRAINT status_incident_updates_created_by_users_id_fk REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS status_incident_updates_incident_idx ON status_incident_updates (incident_id, created_at)\`;
        console.log('[virvi-server] status page tables ensured');
      } catch(e) { console.log('[virvi-server] status page tables:', e.message); }
      // Model stats (LIV-41); matches modelStats
      try {
        await sql\`CREATE TABLE IF NOT EXISTS model_stats (url TEXT PRIMARY KEY, triangles INTEGER, texture_count INTEGER, texture_bytes BIGINT, max_texture_px INTEGER, error TEXT, measured_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        console.log('[virvi-server] model stats table ensured');
      } catch(e) { console.log('[virvi-server] model stats table:', e.message); }
      // Moderation (LIV-34); matches moderationActions, moderationAppeals
      try {
        await sql\`CREATE TABLE IF NOT EXISTS moderation_actions (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), target_type TEXT NOT NULL, target_id TEXT NOT NULL, action TEXT NOT NULL, reason TEXT, actor_id UUID CONSTRAINT moderation_actions_actor_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, owner_id UUID CONSTRAINT moderation_actions_owner_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`CREATE INDEX IF NOT EXISTS moderation_actions_created_idx ON moderation_actions (created_at)\`;
        await sql\`CREATE INDEX IF NOT EXISTS moderation_actions_target_idx ON moderation_actions (target_type, target_id)\`;
        await sql\`CREATE TABLE IF NOT EXISTS moderation_appeals (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), asset_item_id UUID NOT NULL CONSTRAINT moderation_appeals_asset_item_id_asset_library_items_id_fk REFERENCES asset_library_items(id) ON DELETE CASCADE, user_id UUID NOT NULL CONSTRAINT moderation_appeals_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, message TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', response TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), resolved_at TIMESTAMPTZ)\`;
        await sql\`CREATE UNIQUE INDEX IF NOT EXISTS moderation_appeals_open_uq ON moderation_appeals (asset_item_id) WHERE status = 'open'\`;
        await sql\`CREATE INDEX IF NOT EXISTS moderation_appeals_status_idx ON moderation_appeals (status, created_at)\`;
        console.log('[virvi-server] moderation tables ensured');
      } catch(e) { console.log('[virvi-server] moderation tables:', e.message); }
      // Sound plays (LIV-38); matches analyticsRollupHourly.sound
      try {
        await sql\`ALTER TABLE analytics_rollup_hourly ADD COLUMN IF NOT EXISTS sound JSONB NOT NULL DEFAULT '{}'::jsonb\`;
        console.log('[virvi-server] rollup sound column ensured');
      } catch(e) { console.log('[virvi-server] rollup sound column:', e.message); }
      // Welcome Back apology & VIP invites; matches welcomeBackInvites
      try {
        await sql\`CREATE TABLE IF NOT EXISTS welcome_back_invites (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), code TEXT NOT NULL UNIQUE, invite_kind TEXT NOT NULL DEFAULT 'welcome_back', recipient_name TEXT NOT NULL, recipient_org TEXT, recipient_email TEXT, personal_note TEXT, tier subscription_tier NOT NULL DEFAULT 'studio', duration_months INTEGER NOT NULL DEFAULT 24, summit_vip BOOLEAN NOT NULL DEFAULT true, travel_reimbursement_usd INTEGER NOT NULL DEFAULT 500, card_style TEXT NOT NULL DEFAULT 'vip_pass', redeemed_by_user_id UUID CONSTRAINT welcome_back_invites_redeemed_by_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, redeemed_at TIMESTAMPTZ, summit_rsvp_status TEXT, summit_party_size INTEGER, summit_rsvp_at TIMESTAMPTZ, travel_reimbursement_requested BOOLEAN NOT NULL DEFAULT false, rsvp_contact_email TEXT, summit_signup_id UUID CONSTRAINT welcome_back_invites_summit_signup_id_summit_signups_id_fk REFERENCES summit_signups(id) ON DELETE SET NULL, expires_at TIMESTAMPTZ, revoked_at TIMESTAMPTZ, created_by_user_id UUID CONSTRAINT welcome_back_invites_created_by_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())\`;
        await sql\`ALTER TABLE welcome_back_invites ADD COLUMN IF NOT EXISTS invite_kind TEXT NOT NULL DEFAULT 'welcome_back'\`;
        await sql\`CREATE INDEX IF NOT EXISTS welcome_back_invites_redeemed_idx ON welcome_back_invites (redeemed_by_user_id)\`;
        await sql\`CREATE INDEX IF NOT EXISTS welcome_back_invites_created_idx ON welcome_back_invites (created_at)\`;
        console.log('[virvi-server] welcome_back_invites table ensured');
      } catch(e) { console.log('[virvi-server] welcome_back_invites table:', e.message); }
      await sql.end();
    })();
  " 2>&1 || echo "[virvi-server] SQL fallback had errors"

  # Virvi Proof & Trust schema fallback (run via stdin heredoc so entrypoint.sh never exceeds Linux 128 KiB MAX_ARG_STRLEN)
  node <<'VIRVI_PROOF_SCHEMA_EOF' 2>&1 || echo "[virvi-server] Virvi Proof & Trust SQL fallback had errors"
    const postgres = require('postgres');
    const sql = postgres(process.env.DATABASE_URL);
    (async () => {
      // Virvi Proof (LIV-268) & Virvi Trust Reputation; matches identities, identity_*, trust_profiles, trust_ledger_events
      try {
        await sql`CREATE TABLE IF NOT EXISTS identities (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), urn TEXT NOT NULL CONSTRAINT identities_urn_unique UNIQUE, owner_user_id UUID NOT NULL CONSTRAINT identities_owner_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, handle TEXT NOT NULL CONSTRAINT identities_handle_unique UNIQUE, display_name TEXT NOT NULL, avatar_url TEXT, banner_url TEXT, bio TEXT NOT NULL DEFAULT '', genesis_fingerprint TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`ALTER TABLE identities ADD COLUMN IF NOT EXISTS banner_url TEXT`;
        await sql`CREATE INDEX IF NOT EXISTS identities_owner_idx ON identities (owner_user_id)`;
        await sql`CREATE TABLE IF NOT EXISTS identity_credentials (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), identity_id UUID NOT NULL CONSTRAINT identity_credentials_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE CASCADE, credential_id TEXT NOT NULL CONSTRAINT identity_credentials_credential_id_unique UNIQUE, label TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'webauthn', algorithm TEXT NOT NULL, public_key_cose TEXT NOT NULL, public_key_jwk JSONB, public_key_raw TEXT, encrypted_seed_vault JSONB, key_fingerprint TEXT NOT NULL, aaguid TEXT NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000', backup_eligible BOOLEAN NOT NULL DEFAULT false, backup_state BOOLEAN NOT NULL DEFAULT false, storage_class TEXT NOT NULL DEFAULT 'unknown', attestation_type TEXT NOT NULL DEFAULT 'none', transports TEXT[] NOT NULL DEFAULT '{}'::text[], sign_count INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active', is_genesis BOOLEAN NOT NULL DEFAULT false, authorized_by_credential_id UUID, last_used_at TIMESTAMPTZ, revoked_at TIMESTAMPTZ, revoke_reason TEXT, revoked_by_credential_id UUID, archived_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`ALTER TABLE identity_credentials ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`;
        await sql`ALTER TABLE identity_credentials ADD COLUMN IF NOT EXISTS public_key_raw TEXT`;
        await sql`ALTER TABLE identity_credentials ADD COLUMN IF NOT EXISTS encrypted_seed_vault JSONB`;
        await sql`CREATE INDEX IF NOT EXISTS identity_credentials_identity_idx ON identity_credentials (identity_id)`;
        await sql`CREATE INDEX IF NOT EXISTS identity_credentials_identity_status_idx ON identity_credentials (identity_id, status)`;
        await sql`CREATE TABLE IF NOT EXISTS identity_security_events (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), identity_id UUID NOT NULL CONSTRAINT identity_security_events_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE CASCADE, seq INTEGER NOT NULL, event_type TEXT NOT NULL, actor_credential_id UUID CONSTRAINT identity_security_events_actor_credential_id_identity_credentials_id_fk REFERENCES identity_credentials(id) ON DELETE SET NULL, target_credential_id UUID CONSTRAINT identity_security_events_target_credential_id_identity_credentials_id_fk REFERENCES identity_credentials(id) ON DELETE SET NULL, payload JSONB NOT NULL, assertion JSONB, pq_signature JSONB, prev_event_hash TEXT, event_hash TEXT NOT NULL, occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`ALTER TABLE identity_security_events ADD COLUMN IF NOT EXISTS pq_signature JSONB`;
        await sql`CREATE UNIQUE INDEX IF NOT EXISTS identity_security_events_identity_seq_uq ON identity_security_events (identity_id, seq)`;
        await sql`CREATE INDEX IF NOT EXISTS identity_security_events_identity_idx ON identity_security_events (identity_id, occurred_at)`;
        await sql`CREATE TABLE IF NOT EXISTS identity_webauthn_ceremonies (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL CONSTRAINT identity_webauthn_ceremonies_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, identity_id UUID CONSTRAINT identity_webauthn_ceremonies_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE CASCADE, purpose TEXT NOT NULL, challenge_hash TEXT NOT NULL CONSTRAINT identity_webauthn_ceremonies_challenge_hash_unique UNIQUE, challenge TEXT NOT NULL, action_context JSONB NOT NULL DEFAULT '{}'::jsonb, step_up_token_hash TEXT CONSTRAINT identity_webauthn_ceremonies_step_up_token_hash_unique UNIQUE, step_up_credential_id UUID, step_up_assertion JSONB, step_up_consumed_at TIMESTAMPTZ, expires_at TIMESTAMPTZ NOT NULL, consumed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS identity_webauthn_ceremonies_user_idx ON identity_webauthn_ceremonies (user_id, expires_at)`;
        await sql`CREATE TABLE IF NOT EXISTS identity_proof_artifacts (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), short_code TEXT NOT NULL CONSTRAINT identity_proof_artifacts_short_code_unique UNIQUE, identity_id UUID NOT NULL CONSTRAINT identity_proof_artifacts_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE CASCADE, proof_id TEXT NOT NULL, mode TEXT NOT NULL, artifact JSONB NOT NULL, proof_expires_at TIMESTAMPTZ NOT NULL, retain_until TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS identity_proof_artifacts_identity_idx ON identity_proof_artifacts (identity_id, created_at)`;
        await sql`CREATE INDEX IF NOT EXISTS identity_proof_artifacts_retain_idx ON identity_proof_artifacts (retain_until)`;
        await sql`CREATE TABLE IF NOT EXISTS identity_challenges (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), challenge_code TEXT NOT NULL CONSTRAINT identity_challenges_challenge_code_unique UNIQUE, identity_id UUID NOT NULL CONSTRAINT identity_challenges_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE CASCADE, purpose TEXT NOT NULL DEFAULT 'identity-verification', nonce TEXT NOT NULL, context JSONB NOT NULL DEFAULT '{}'::jsonb, require_post_quantum BOOLEAN NOT NULL DEFAULT false, status TEXT NOT NULL DEFAULT 'pending', proof_artifact JSONB, proof_short_code TEXT, fulfilled_by_credential_id UUID CONSTRAINT identity_challenges_fulfilled_by_credential_id_identity_credentials_id_fk REFERENCES identity_credentials(id) ON DELETE SET NULL, expires_at TIMESTAMPTZ NOT NULL, consumed_at TIMESTAMPTZ, retain_until TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`ALTER TABLE identity_challenges ADD COLUMN IF NOT EXISTS require_post_quantum BOOLEAN NOT NULL DEFAULT false`;
        await sql`CREATE INDEX IF NOT EXISTS identity_challenges_identity_idx ON identity_challenges (identity_id, created_at)`;
        await sql`CREATE INDEX IF NOT EXISTS identity_challenges_retain_idx ON identity_challenges (retain_until)`;
        await sql`CREATE TABLE IF NOT EXISTS identity_bindings (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), identity_id UUID NOT NULL CONSTRAINT identity_bindings_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE CASCADE, kind TEXT NOT NULL, external_id TEXT NOT NULL, display_label TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', verification_method TEXT NOT NULL, proof_evidence JSONB NOT NULL DEFAULT '{}'::jsonb, anchors_genesis_fingerprint BOOLEAN NOT NULL DEFAULT false, dispute_reason TEXT, disputed_against_binding_id UUID, authorized_by_credential_id UUID CONSTRAINT identity_bindings_authorized_by_credential_id_identity_credentials_id_fk REFERENCES identity_credentials(id) ON DELETE SET NULL, verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), revoked_at TIMESTAMPTZ, compromised_at TIMESTAMPTZ, compromise_note TEXT, revoked_by_credential_id UUID CONSTRAINT identity_bindings_revoked_by_credential_id_identity_credentials_id_fk REFERENCES identity_credentials(id) ON DELETE SET NULL, archived_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`ALTER TABLE identity_bindings ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ`;
        await sql`CREATE INDEX IF NOT EXISTS identity_bindings_identity_idx ON identity_bindings (identity_id, created_at)`;
        await sql`CREATE INDEX IF NOT EXISTS identity_bindings_kind_external_idx ON identity_bindings (kind, external_id)`;
        await sql`ALTER TABLE beat_reissue_requests ADD COLUMN IF NOT EXISTS proof_evidence JSONB`;
        await sql`CREATE TABLE IF NOT EXISTS identity_security_policies (identity_id UUID PRIMARY KEY CONSTRAINT identity_security_policies_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE CASCADE, require_multi_factor_for_policy_changes BOOLEAN NOT NULL DEFAULT false, require_multi_factor_for_high_assurance BOOLEAN NOT NULL DEFAULT false, recovery_hold_hours INTEGER NOT NULL DEFAULT 48, notify_on_security_events BOOLEAN NOT NULL DEFAULT true, require_post_quantum_proofs BOOLEAN NOT NULL DEFAULT false, updated_by_credential_id UUID CONSTRAINT identity_security_policies_updated_by_credential_id_identity_credentials_id_fk REFERENCES identity_credentials(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`ALTER TABLE identity_security_policies ADD COLUMN IF NOT EXISTS require_post_quantum_proofs BOOLEAN NOT NULL DEFAULT false`;
        await sql`CREATE TABLE IF NOT EXISTS identity_recovery_methods (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), identity_id UUID NOT NULL CONSTRAINT identity_recovery_methods_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE CASCADE, kind TEXT NOT NULL DEFAULT 'offline_root_key', label TEXT NOT NULL, algorithm TEXT NOT NULL, public_key_jwk JSONB NOT NULL, key_fingerprint TEXT NOT NULL, pq_algorithm TEXT, pq_public_key TEXT, status TEXT NOT NULL DEFAULT 'active', authorized_by_credential_id UUID CONSTRAINT identity_recovery_methods_authorized_by_credential_id_identity_credentials_id_fk REFERENCES identity_credentials(id) ON DELETE SET NULL, last_used_at TIMESTAMPTZ, revoked_at TIMESTAMPTZ, revoke_reason TEXT, revoked_by_credential_id UUID CONSTRAINT identity_recovery_methods_revoked_by_credential_id_identity_credentials_id_fk REFERENCES identity_credentials(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`ALTER TABLE identity_recovery_methods ADD COLUMN IF NOT EXISTS pq_algorithm TEXT`;
        await sql`ALTER TABLE identity_recovery_methods ADD COLUMN IF NOT EXISTS pq_public_key TEXT`;
        await sql`CREATE INDEX IF NOT EXISTS identity_recovery_methods_identity_idx ON identity_recovery_methods (identity_id, status)`;
        await sql`CREATE UNIQUE INDEX IF NOT EXISTS identity_recovery_methods_identity_fp_uq ON identity_recovery_methods (identity_id, key_fingerprint)`;
        await sql`CREATE TABLE IF NOT EXISTS identity_recovery_requests (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), identity_id UUID NOT NULL CONSTRAINT identity_recovery_requests_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE CASCADE, recovery_method_id UUID NOT NULL CONSTRAINT identity_recovery_requests_recovery_method_id_identity_recovery_methods_id_fk REFERENCES identity_recovery_methods(id) ON DELETE CASCADE, initiated_by_user_id UUID NOT NULL CONSTRAINT identity_recovery_requests_initiated_by_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, status TEXT NOT NULL DEFAULT 'pending_hold', reason TEXT NOT NULL, challenge_nonce TEXT NOT NULL, recovery_signature JSONB NOT NULL, hold_hours INTEGER NOT NULL DEFAULT 48, executable_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL, objected_at TIMESTAMPTZ, objected_by_credential_id UUID CONSTRAINT identity_recovery_requests_objected_by_credential_id_identity_credentials_id_fk REFERENCES identity_credentials(id) ON DELETE SET NULL, objection_reason TEXT, completed_at TIMESTAMPTZ, enrolled_credential_id UUID CONSTRAINT identity_recovery_requests_enrolled_credential_id_identity_credentials_id_fk REFERENCES identity_credentials(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS identity_recovery_requests_identity_idx ON identity_recovery_requests (identity_id, status, created_at)`;
        await sql`CREATE TABLE IF NOT EXISTS identity_delegations (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), delegation_id TEXT NOT NULL CONSTRAINT identity_delegations_delegation_id_unique UNIQUE, identity_id UUID NOT NULL CONSTRAINT identity_delegations_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE CASCADE, issuer_credential_id UUID CONSTRAINT identity_delegations_issuer_credential_id_identity_credentials_id_fk REFERENCES identity_credentials(id) ON DELETE SET NULL, delegate_label TEXT NOT NULL, delegate_algorithm TEXT NOT NULL, delegate_public_key TEXT NOT NULL, delegate_key_fingerprint TEXT NOT NULL, scopes TEXT[] NOT NULL DEFAULT '{}'::text[], audience TEXT NOT NULL, grant_artifact JSONB NOT NULL, grant_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', not_before TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL, revoked_at TIMESTAMPTZ, revoke_reason TEXT, revoked_by_credential_id UUID CONSTRAINT identity_delegations_revoked_by_credential_id_identity_credentials_id_fk REFERENCES identity_credentials(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS identity_delegations_identity_idx ON identity_delegations (identity_id, status, created_at)`;
        await sql`CREATE TABLE IF NOT EXISTS identity_attestations (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), attestation_id TEXT NOT NULL CONSTRAINT identity_attestations_attestation_id_unique UNIQUE, attester_identity_id UUID NOT NULL CONSTRAINT identity_attestations_attester_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE CASCADE, subject_identity_id UUID CONSTRAINT identity_attestations_subject_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE SET NULL, subject_identity_urn TEXT NOT NULL, subject_genesis_fingerprint TEXT NOT NULL, category TEXT NOT NULL, statement TEXT NOT NULL, context TEXT, content_sha256 TEXT, attestation_artifact JSONB NOT NULL, attestation_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', issued_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ, revoked_at TIMESTAMPTZ, revoke_reason TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS identity_attestations_attester_idx ON identity_attestations (attester_identity_id, status, created_at)`;
        await sql`CREATE INDEX IF NOT EXISTS identity_attestations_subject_urn_idx ON identity_attestations (subject_identity_urn, status, created_at)`;
        await sql`CREATE TABLE IF NOT EXISTS identity_guardian_sets (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), set_id TEXT NOT NULL CONSTRAINT identity_guardian_sets_set_id_unique UNIQUE, identity_id UUID NOT NULL CONSTRAINT identity_guardian_sets_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE CASCADE, policy_version INTEGER NOT NULL, threshold INTEGER NOT NULL, min_hold_hours INTEGER NOT NULL DEFAULT 48, guardian_set_hash TEXT NOT NULL, commitment_artifact JSONB NOT NULL, status TEXT NOT NULL DEFAULT 'active', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS identity_guardian_sets_identity_idx ON identity_guardian_sets (identity_id, status, policy_version)`;
        await sql`CREATE TABLE IF NOT EXISTS identity_guardian_approvals (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), approval_id TEXT NOT NULL CONSTRAINT identity_guardian_approvals_approval_id_unique UNIQUE, guardian_set_id UUID NOT NULL CONSTRAINT identity_guardian_approvals_guardian_set_id_identity_guardian_sets_id_fk REFERENCES identity_guardian_sets(id) ON DELETE CASCADE, subject_identity_id UUID NOT NULL CONSTRAINT identity_guardian_approvals_subject_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE CASCADE, recovery_request_id TEXT NOT NULL, guardian_identity_urn TEXT NOT NULL, guardian_genesis_fingerprint TEXT NOT NULL, proposed_credential_fingerprint TEXT NOT NULL, challenge_nonce TEXT NOT NULL, approval_artifact JSONB NOT NULL, issued_at TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS identity_guardian_approvals_req_idx ON identity_guardian_approvals (subject_identity_id, recovery_request_id, created_at)`;
        await sql`CREATE TABLE IF NOT EXISTS identity_guardian_objections (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), objection_id TEXT NOT NULL CONSTRAINT identity_guardian_objections_objection_id_unique UNIQUE, subject_identity_id UUID NOT NULL CONSTRAINT identity_guardian_objections_subject_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE CASCADE, recovery_request_id TEXT NOT NULL, reason TEXT NOT NULL, objection_artifact JSONB NOT NULL, issued_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS identity_guardian_objections_req_idx ON identity_guardian_objections (subject_identity_id, recovery_request_id, created_at)`;
        await sql`CREATE TABLE IF NOT EXISTS identity_org_authorizations (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), authorization_id TEXT NOT NULL CONSTRAINT identity_org_authorizations_authorization_id_unique UNIQUE, org_identity_id UUID NOT NULL CONSTRAINT identity_org_authorizations_org_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE CASCADE, member_identity_id UUID CONSTRAINT identity_org_authorizations_member_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE SET NULL, member_identity_urn TEXT NOT NULL, member_genesis_fingerprint TEXT NOT NULL, policy_version INTEGER NOT NULL, role TEXT NOT NULL, scopes TEXT[] NOT NULL DEFAULT '{}'::text[], audience TEXT NOT NULL, authorization_artifact JSONB NOT NULL, authorization_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', not_before TIMESTAMPTZ NOT NULL, expires_at TIMESTAMPTZ NOT NULL, revoked_at TIMESTAMPTZ, revoke_reason TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS identity_org_authorizations_org_idx ON identity_org_authorizations (org_identity_id, status, created_at)`;
        await sql`CREATE INDEX IF NOT EXISTS identity_org_authorizations_member_urn_idx ON identity_org_authorizations (member_identity_urn, status, created_at)`;
        await sql`CREATE TABLE IF NOT EXISTS identity_org_audit_events (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), org_identity_id UUID NOT NULL CONSTRAINT identity_org_audit_events_org_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE CASCADE, seq INTEGER NOT NULL, event_type TEXT NOT NULL, actor_identity_urn TEXT NOT NULL, prev_event_hash TEXT, event_hash TEXT NOT NULL, event_artifact JSONB NOT NULL, occurred_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE UNIQUE INDEX IF NOT EXISTS identity_org_audit_events_org_seq_uq ON identity_org_audit_events (org_identity_id, seq)`;
        await sql`CREATE TABLE IF NOT EXISTS trust_profiles (identity_id UUID PRIMARY KEY CONSTRAINT trust_profiles_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE CASCADE, dharma_balance DOUBLE PRECISION NOT NULL DEFAULT 0, karma_balance DOUBLE PRECISION NOT NULL DEFAULT 0, lifetime_karma_earned DOUBLE PRECISION NOT NULL DEFAULT 0, lifetime_dharma_gifted DOUBLE PRECISION NOT NULL DEFAULT 0, lifetime_dharma_awarded DOUBLE PRECISION NOT NULL DEFAULT 0, gifts_received_count INTEGER NOT NULL DEFAULT 0, gifts_sent_count INTEGER NOT NULL DEFAULT 0, unique_endorsers_count INTEGER NOT NULL DEFAULT 0, last_calculated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS trust_profiles_karma_idx ON trust_profiles (karma_balance)`;
        await sql`CREATE TABLE IF NOT EXISTS trust_ledger_events (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), kind TEXT NOT NULL, from_identity_id UUID CONSTRAINT trust_ledger_events_from_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE SET NULL, to_identity_id UUID NOT NULL CONSTRAINT trust_ledger_events_to_identity_id_identities_id_fk REFERENCES identities(id) ON DELETE CASCADE, dharma_amount DOUBLE PRECISION NOT NULL, karma_amount DOUBLE PRECISION NOT NULL DEFAULT 0, effectiveness DOUBLE PRECISION NOT NULL DEFAULT 1, category TEXT NOT NULL DEFAULT 'general', reason TEXT NOT NULL DEFAULT '', source_key TEXT, metadata JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS trust_ledger_to_idx ON trust_ledger_events (to_identity_id, created_at)`;
        await sql`CREATE INDEX IF NOT EXISTS trust_ledger_from_idx ON trust_ledger_events (from_identity_id, created_at)`;
        await sql`CREATE INDEX IF NOT EXISTS trust_ledger_pair_idx ON trust_ledger_events (from_identity_id, to_identity_id, created_at)`;
        await sql`CREATE UNIQUE INDEX IF NOT EXISTS trust_ledger_source_key_uq ON trust_ledger_events (source_key) WHERE source_key IS NOT NULL`;
        // Revenue-sharing split & waterfall contracts (LIV-164, LIV-169); matches splitContracts, splitContractRecipients, splitContractPayments
        await sql`CREATE TABLE IF NOT EXISTS split_contracts (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), owner_id UUID NOT NULL CONSTRAINT split_contracts_owner_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL DEFAULT 'split', name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', chain TEXT NOT NULL DEFAULT 'polygon', protocol TEXT NOT NULL DEFAULT '0xsplits-v2.2-push', factory_address TEXT NOT NULL, contract_address TEXT, split_hash TEXT, salt TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', distribution_incentive INTEGER NOT NULL DEFAULT 0, deploy_tx_hash TEXT, deploy_block_number INTEGER, deploy_error TEXT, deployed_at TIMESTAMPTZ, waterfall_factory_address TEXT, waterfall_address TEXT, waterfall_tx_hash TEXT, waterfall_block_number INTEGER, payback_recipient TEXT, payback_recipient_lower TEXT, payback_input_label TEXT NOT NULL DEFAULT '', payback_resolved_source TEXT NOT NULL DEFAULT 'address', payback_token_address TEXT, payback_token_symbol TEXT, payback_token_decimals INTEGER, payback_amount_wei TEXT, payback_amount_display TEXT, auto_distribute BOOLEAN NOT NULL DEFAULT false, last_auto_distribute_at TIMESTAMPTZ, last_auto_distribute_tx TEXT, last_auto_distribute_error TEXT, last_known_balances JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'split'`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS waterfall_factory_address TEXT`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS waterfall_address TEXT`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS waterfall_tx_hash TEXT`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS waterfall_block_number INTEGER`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS payback_recipient TEXT`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS payback_recipient_lower TEXT`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS payback_input_label TEXT NOT NULL DEFAULT ''`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS payback_resolved_source TEXT NOT NULL DEFAULT 'address'`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS payback_token_address TEXT`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS payback_token_symbol TEXT`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS payback_token_decimals INTEGER`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS payback_amount_wei TEXT`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS payback_amount_display TEXT`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS auto_distribute BOOLEAN NOT NULL DEFAULT false`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS last_auto_distribute_at TIMESTAMPTZ`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS last_auto_distribute_tx TEXT`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS last_auto_distribute_error TEXT`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS last_known_balances JSONB NOT NULL DEFAULT '{}'::jsonb`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS waterfall_tranches JSONB NOT NULL DEFAULT '[]'::jsonb`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS is_mutable BOOLEAN NOT NULL DEFAULT false`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS controller_address TEXT`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS controller_address_lower TEXT`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS controller_input_label TEXT NOT NULL DEFAULT ''`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS controller_resolved_source TEXT NOT NULL DEFAULT 'address'`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS share_token TEXT`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS share_role TEXT`;
        await sql`ALTER TABLE split_contracts ADD COLUMN IF NOT EXISTS share_enabled_at TIMESTAMPTZ`;
        await sql`CREATE INDEX IF NOT EXISTS split_contracts_owner_idx ON split_contracts (owner_id, created_at)`;
        await sql`CREATE INDEX IF NOT EXISTS split_contracts_chain_addr_idx ON split_contracts (chain, contract_address)`;
        await sql`CREATE INDEX IF NOT EXISTS split_contracts_payback_lower_idx ON split_contracts (payback_recipient_lower)`;
        await sql`CREATE INDEX IF NOT EXISTS split_contracts_controller_lower_idx ON split_contracts (controller_address_lower)`;
        await sql`CREATE UNIQUE INDEX IF NOT EXISTS split_contracts_share_token_uq ON split_contracts (share_token)`;
        await sql`CREATE TABLE IF NOT EXISTS split_contract_recipients (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), contract_id UUID NOT NULL CONSTRAINT split_contract_recipients_contract_id_split_contracts_id_fk REFERENCES split_contracts(id) ON DELETE CASCADE, position INTEGER NOT NULL, address TEXT NOT NULL, address_lower TEXT NOT NULL, input_label TEXT NOT NULL DEFAULT '', resolved_source TEXT NOT NULL DEFAULT 'address', percent_bps INTEGER NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS split_contract_recipients_contract_idx ON split_contract_recipients (contract_id, position)`;
        await sql`CREATE INDEX IF NOT EXISTS split_contract_recipients_addr_lower_idx ON split_contract_recipients (address_lower)`;
        await sql`CREATE UNIQUE INDEX IF NOT EXISTS split_contract_recipients_contract_addr_uq ON split_contract_recipients (contract_id, address_lower)`;
        await sql`CREATE TABLE IF NOT EXISTS split_contract_payments (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), contract_id UUID NOT NULL CONSTRAINT split_contract_payments_contract_id_split_contracts_id_fk REFERENCES split_contracts(id) ON DELETE CASCADE, user_id UUID NOT NULL CONSTRAINT split_contract_payments_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, method TEXT NOT NULL, amount_cents INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', stripe_session_id TEXT CONSTRAINT split_contract_payments_stripe_session_id_unique UNIQUE, stripe_payment_intent_id TEXT, paid_at TIMESTAMPTZ, refunded_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS split_contract_payments_contract_idx ON split_contract_payments (contract_id, created_at)`;
        await sql`CREATE INDEX IF NOT EXISTS split_contract_payments_user_idx ON split_contract_payments (user_id, created_at)`;
        await sql`CREATE TABLE IF NOT EXISTS split_contract_shares (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), contract_id UUID NOT NULL CONSTRAINT split_contract_shares_contract_id_split_contracts_id_fk REFERENCES split_contracts(id) ON DELETE CASCADE, user_id UUID NOT NULL CONSTRAINT split_contract_shares_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, role TEXT NOT NULL DEFAULT 'distributor', granted_by_user_id UUID CONSTRAINT split_contract_shares_granted_by_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, matched_wallet TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS split_contract_shares_contract_idx ON split_contract_shares (contract_id, created_at)`;
        await sql`CREATE INDEX IF NOT EXISTS split_contract_shares_user_idx ON split_contract_shares (user_id, created_at)`;
        await sql`CREATE UNIQUE INDEX IF NOT EXISTS split_contract_shares_contract_user_uq ON split_contract_shares (contract_id, user_id)`;
        await sql`CREATE TABLE IF NOT EXISTS creator_vaults (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), owner_id UUID NOT NULL CONSTRAINT creator_vaults_owner_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, kind TEXT NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', chain TEXT NOT NULL DEFAULT 'polygon', status TEXT NOT NULL DEFAULT 'draft', contract_address TEXT, deploy_tx_hash TEXT, deploy_block_number INTEGER, deployed_at TIMESTAMPTZ, token_address TEXT NOT NULL, token_symbol TEXT NOT NULL, token_decimals INTEGER NOT NULL DEFAULT 18, config JSONB NOT NULL DEFAULT '{}'::jsonb, participant_wallets JSONB NOT NULL DEFAULT '[]'::jsonb, linked_event_id UUID, share_token TEXT, auto_distribute BOOLEAN NOT NULL DEFAULT false, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS creator_vaults_owner_idx ON creator_vaults (owner_id, created_at)`;
        await sql`CREATE INDEX IF NOT EXISTS creator_vaults_chain_addr_idx ON creator_vaults (chain, contract_address)`;
        await sql`CREATE INDEX IF NOT EXISTS creator_vaults_event_idx ON creator_vaults (linked_event_id)`;
        await sql`CREATE UNIQUE INDEX IF NOT EXISTS creator_vaults_share_token_uq ON creator_vaults (share_token)`;
        // Creator project sponsorships (LIV-168); matches projectSponsorships in src/db/schema.ts
        await sql`CREATE TABLE IF NOT EXISTS project_sponsorships (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), applicant_user_id UUID NOT NULL CONSTRAINT project_sponsorships_applicant_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, project_type TEXT NOT NULL DEFAULT 'wearable', platform TEXT NOT NULL DEFAULT 'decentraland', title TEXT NOT NULL, concept TEXT NOT NULL, reference_urls JSONB NOT NULL DEFAULT '[]'::jsonb, studio_design_id UUID CONSTRAINT project_sponsorships_studio_design_id_studio_designs_id_fk REFERENCES studio_designs(id) ON DELETE SET NULL, payout_wallet TEXT NOT NULL, payout_wallet_lower TEXT NOT NULL, payout_input_label TEXT NOT NULL DEFAULT '', payout_resolved_source TEXT NOT NULL DEFAULT 'address', requested_studio_support BOOLEAN NOT NULL DEFAULT true, requested_submission_fee BOOLEAN NOT NULL DEFAULT true, public_pitch BOOLEAN NOT NULL DEFAULT false, status TEXT NOT NULL DEFAULT 'submitted', sponsor_user_id UUID CONSTRAINT project_sponsorships_sponsor_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, sponsor_name TEXT, terms_model TEXT, creator_share_bps INTEGER NOT NULL DEFAULT 10000, approved_prompts INTEGER NOT NULL DEFAULT 0, approved_finalizations INTEGER NOT NULL DEFAULT 0, cover_submission_fee BOOLEAN NOT NULL DEFAULT false, estimated_submission_fee_usd_cents INTEGER NOT NULL DEFAULT 0, recoup_multiplier_pct INTEGER NOT NULL DEFAULT 100, credits_granted_at TIMESTAMPTZ, terms_accepted_at TIMESTAMPTZ, reviewer_note TEXT NOT NULL DEFAULT '', creator_submission_note TEXT NOT NULL DEFAULT '', split_contract_id UUID CONSTRAINT project_sponsorships_split_contract_id_split_contracts_id_fk REFERENCES split_contracts(id) ON DELETE SET NULL, published_collection_address TEXT, published_marketplace_url TEXT, publish_tx_hash TEXT, creatorship_transferred_tx_hash TEXT, reviewed_at TIMESTAMPTZ, published_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS project_sponsorships_applicant_idx ON project_sponsorships (applicant_user_id, created_at)`;
        await sql`CREATE INDEX IF NOT EXISTS project_sponsorships_status_idx ON project_sponsorships (status, created_at)`;
        await sql`CREATE INDEX IF NOT EXISTS project_sponsorships_public_idx ON project_sponsorships (public_pitch, status, created_at)`;
        // Custom & imported attendance token contracts (LIV-247); matches beatContracts & beats.customContractId/externalTokenId in src/db/schema.ts
        await sql`CREATE TABLE IF NOT EXISTS beat_contracts (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), owner_user_id UUID NOT NULL CONSTRAINT beat_contracts_owner_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, chain TEXT NOT NULL DEFAULT 'polygon', address TEXT NOT NULL, address_lower TEXT NOT NULL, name TEXT NOT NULL, symbol TEXT NOT NULL DEFAULT '', origin TEXT NOT NULL DEFAULT 'external_imported', standard TEXT NOT NULL, distribution_mode TEXT NOT NULL DEFAULT 'delegated_mint', mint_function_signature TEXT, vault_wallet TEXT, default_token_id TEXT, capabilities JSONB NOT NULL, metadata_overrides JSONB NOT NULL DEFAULT '{}'::jsonb, delegation_verified BOOLEAN NOT NULL DEFAULT false, delegation_checked_at TIMESTAMPTZ, last_error TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS beat_contracts_owner_idx ON beat_contracts (owner_user_id, created_at)`;
        await sql`CREATE INDEX IF NOT EXISTS beat_contracts_chain_addr_idx ON beat_contracts (chain, address_lower)`;
        await sql`CREATE UNIQUE INDEX IF NOT EXISTS beat_contracts_owner_chain_addr_uq ON beat_contracts (owner_user_id, chain, address_lower)`;
        await sql`ALTER TABLE beats ADD COLUMN IF NOT EXISTS custom_contract_id UUID CONSTRAINT beats_custom_contract_id_beat_contracts_id_fk REFERENCES beat_contracts(id) ON DELETE SET NULL`;
        await sql`ALTER TABLE beats ADD COLUMN IF NOT EXISTS external_token_id TEXT`;
        // Admin monthly cost tracker; matches adminCostEntries in src/db/schema.ts
        await sql`CREATE TABLE IF NOT EXISTS admin_cost_entries (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, vendor TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT 'infrastructure', cadence TEXT NOT NULL DEFAULT 'monthly', amount_cents INTEGER NOT NULL, start_month TEXT NOT NULL, end_month TEXT, notes TEXT NOT NULL DEFAULT '', active BOOLEAN NOT NULL DEFAULT true, created_by_user_id UUID CONSTRAINT admin_cost_entries_created_by_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS admin_cost_entries_category_idx ON admin_cost_entries (category)`;
        await sql`CREATE INDEX IF NOT EXISTS admin_cost_entries_active_start_idx ON admin_cost_entries (active, start_month)`;
        // Open Mic for Venues & Scenes (LIV-288); matches venueRoleEnum('sound') + openMic* tables in src/db/schema.ts
        await sql`ALTER TYPE venue_role ADD VALUE IF NOT EXISTS 'sound'`;
        await sql`CREATE TABLE IF NOT EXISTS open_mic_series (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), scene_id UUID NOT NULL CONSTRAINT open_mic_series_scene_id_scenes_id_fk REFERENCES scenes(id) ON DELETE CASCADE, venue_id UUID CONSTRAINT open_mic_series_venue_id_venues_id_fk REFERENCES venues(id) ON DELETE SET NULL, owner_id UUID NOT NULL CONSTRAINT open_mic_series_owner_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', timezone TEXT NOT NULL DEFAULT 'UTC', frequency TEXT NOT NULL DEFAULT 'weekly', day_of_week INTEGER, start_time_local TEXT NOT NULL DEFAULT '20:00', duration_minutes INTEGER NOT NULL DEFAULT 120, signup_opens_hours_before INTEGER NOT NULL DEFAULT 24, signup_closes_at_start BOOLEAN NOT NULL DEFAULT false, max_set_minutes INTEGER NOT NULL DEFAULT 15, min_set_minutes INTEGER NOT NULL DEFAULT 3, default_set_minutes INTEGER NOT NULL DEFAULT 10, buffer_minutes INTEGER NOT NULL DEFAULT 2, max_slots INTEGER NOT NULL DEFAULT 20, require_approval BOOLEAN NOT NULL DEFAULT false, target_element_id UUID, active BOOLEAN NOT NULL DEFAULT true, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS open_mic_series_scene_idx ON open_mic_series (scene_id, created_at)`;
        await sql`CREATE INDEX IF NOT EXISTS open_mic_series_owner_idx ON open_mic_series (owner_id)`;
        await sql`CREATE TABLE IF NOT EXISTS open_mic_sessions (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), series_id UUID CONSTRAINT open_mic_sessions_series_id_open_mic_series_id_fk REFERENCES open_mic_series(id) ON DELETE SET NULL, scene_id UUID NOT NULL CONSTRAINT open_mic_sessions_scene_id_scenes_id_fk REFERENCES scenes(id) ON DELETE CASCADE, venue_id UUID CONSTRAINT open_mic_sessions_venue_id_venues_id_fk REFERENCES venues(id) ON DELETE SET NULL, event_id UUID CONSTRAINT open_mic_sessions_event_id_events_id_fk REFERENCES events(id) ON DELETE SET NULL, title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', timezone TEXT NOT NULL DEFAULT 'UTC', starts_at TIMESTAMPTZ NOT NULL, ends_at TIMESTAMPTZ NOT NULL, signup_opens_at TIMESTAMPTZ NOT NULL, signup_closes_at_start BOOLEAN NOT NULL DEFAULT false, max_set_minutes INTEGER NOT NULL DEFAULT 15, min_set_minutes INTEGER NOT NULL DEFAULT 3, default_set_minutes INTEGER NOT NULL DEFAULT 10, buffer_minutes INTEGER NOT NULL DEFAULT 2, max_slots INTEGER NOT NULL DEFAULT 20, require_approval BOOLEAN NOT NULL DEFAULT false, target_element_id UUID, status TEXT NOT NULL DEFAULT 'scheduled', active_slot_id UUID, created_by_user_id UUID CONSTRAINT open_mic_sessions_created_by_user_id_users_id_fk REFERENCES users(id) ON DELETE SET NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS open_mic_sessions_scene_starts_idx ON open_mic_sessions (scene_id, starts_at)`;
        await sql`CREATE INDEX IF NOT EXISTS open_mic_sessions_series_starts_idx ON open_mic_sessions (series_id, starts_at)`;
        await sql`CREATE INDEX IF NOT EXISTS open_mic_sessions_status_idx ON open_mic_sessions (status, starts_at)`;
        await sql`CREATE TABLE IF NOT EXISTS open_mic_slots (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), session_id UUID NOT NULL CONSTRAINT open_mic_slots_session_id_open_mic_sessions_id_fk REFERENCES open_mic_sessions(id) ON DELETE CASCADE, user_id UUID NOT NULL CONSTRAINT open_mic_slots_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, wallet_address TEXT, stage_name TEXT NOT NULL, set_title TEXT, requested_minutes INTEGER NOT NULL DEFAULT 10, position INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'queued', approved BOOLEAN NOT NULL DEFAULT true, stream_key TEXT CONSTRAINT open_mic_slots_stream_key_unique UNIQUE, playback_id TEXT CONSTRAINT open_mic_slots_playback_id_unique UNIQUE, ingest_status TEXT NOT NULL DEFAULT 'offline', soundcheck_passed BOOLEAN NOT NULL DEFAULT false, live_started_at TIMESTAMPTZ, live_ends_at TIMESTAMPTZ, live_ended_at TIMESTAMPTZ, paused_remaining_seconds INTEGER, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS open_mic_slots_session_pos_idx ON open_mic_slots (session_id, position)`;
        await sql`CREATE INDEX IF NOT EXISTS open_mic_slots_session_user_idx ON open_mic_slots (session_id, user_id)`;
        await sql`CREATE INDEX IF NOT EXISTS open_mic_slots_status_idx ON open_mic_slots (session_id, status)`;
        await sql`CREATE TABLE IF NOT EXISTS open_mic_messages (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), session_id UUID NOT NULL CONSTRAINT open_mic_messages_session_id_open_mic_sessions_id_fk REFERENCES open_mic_sessions(id) ON DELETE CASCADE, slot_id UUID CONSTRAINT open_mic_messages_slot_id_open_mic_slots_id_fk REFERENCES open_mic_slots(id) ON DELETE SET NULL, sender_user_id UUID NOT NULL CONSTRAINT open_mic_messages_sender_user_id_users_id_fk REFERENCES users(id) ON DELETE CASCADE, sender_name TEXT NOT NULL, sender_role TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'chat', cue_code TEXT, body TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`;
        await sql`CREATE INDEX IF NOT EXISTS open_mic_messages_session_created_idx ON open_mic_messages (session_id, created_at)`;
        await sql`CREATE INDEX IF NOT EXISTS open_mic_messages_slot_created_idx ON open_mic_messages (slot_id, created_at)`;
        console.log('[virvi-server] Virvi Proof, Trust, Contracts, Sponsorships, Custom BEAT, Admin Cost & Open Mic tables ensured');
      } catch(e) { console.log('[virvi-server] Virvi Proof & Trust tables:', e.message); }
      await sql.end();
    })();
VIRVI_PROOF_SCHEMA_EOF
  cd /app
fi

# Debug: verify dashboard exists
echo "[virvi-server] CWD: $(pwd)"
echo "[virvi-server] DASHBOARD_DIR: $DASHBOARD_DIR"
ls -la "${DASHBOARD_DIR:-./dashboard}/" 2>&1 | head -5 || echo "[virvi-server] WARNING: dashboard dir missing!"

# Start the server
exec node apps/server/dist/index.js
