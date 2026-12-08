CREATE TYPE "public"."analytics_claim_status" AS ENUM('active', 'lapsed');--> statement-breakpoint
CREATE TYPE "public"."analytics_scene_kind" AS ENUM('parcels', 'world', 'preview', 'hyperfy', 'ar');--> statement-breakpoint
CREATE TYPE "public"."auth_method_type" AS ENUM('email', 'wallet', 'oauth');--> statement-breakpoint
CREATE TYPE "public"."booking_status" AS ENUM('pending', 'confirmed', 'live', 'ended', 'canceled');--> statement-breakpoint
CREATE TYPE "public"."collaborator_role" AS ENUM('owner', 'editor', 'viewer');--> statement-breakpoint
CREATE TYPE "public"."dcl_destination_kind" AS ENUM('world', 'parcels');--> statement-breakpoint
CREATE TYPE "public"."dcl_destination_mode" AS ENUM('virvi', 'sign');--> statement-breakpoint
CREATE TYPE "public"."dcl_destination_status" AS ENUM('ok', 'needs_review', 'over_budget', 'unreachable');--> statement-breakpoint
CREATE TYPE "public"."deployment_status" AS ENUM('pending', 'building', 'deploying', 'deployed', 'failed', 'awaiting_signature');--> statement-breakpoint
CREATE TYPE "public"."element_type" AS ENUM('image', 'video', 'nft', 'sound', 'widget', 'custom', 'model', 'ad_space', 'claim_point');--> statement-breakpoint
CREATE TYPE "public"."invite_status" AS ENUM('pending', 'accepted', 'declined', 'expired');--> statement-breakpoint
CREATE TYPE "public"."org_role" AS ENUM('owner', 'admin', 'member');--> statement-breakpoint
CREATE TYPE "public"."scene_import_status" AS ENUM('uploaded', 'building', 'built', 'deploying', 'awaiting_signature', 'deployed', 'failed');--> statement-breakpoint
CREATE TYPE "public"."scene_role" AS ENUM('cohost', 'editor', 'viewer');--> statement-breakpoint
CREATE TYPE "public"."setup_end_reason" AS ENUM('redeployed', 'deleted', 'replaced');--> statement-breakpoint
CREATE TYPE "public"."streaming_server_status" AS ENUM('provisioning', 'ready', 'live', 'offline', 'error', 'terminated');--> statement-breakpoint
CREATE TYPE "public"."streaming_server_type" AS ENUM('shared', 'dedicated');--> statement-breakpoint
CREATE TYPE "public"."subscription_status" AS ENUM('active', 'past_due', 'canceled', 'trialing', 'unpaid', 'incomplete');--> statement-breakpoint
CREATE TYPE "public"."subscription_tier" AS ENUM('free', 'creator', 'pro', 'studio', 'enterprise');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('admin', 'creator', 'viewer');--> statement-breakpoint
CREATE TYPE "public"."venue_kind" AS ENUM('permanent', 'popup');--> statement-breakpoint
CREATE TYPE "public"."venue_role" AS ENUM('host', 'cohost', 'sound', 'vj', 'lighting', 'performer', 'door');--> statement-breakpoint
CREATE TYPE "public"."venue_scope" AS ENUM('screens', 'playlist', 'lights.cue', 'lights.faders', 'schedule', 'presets', 'audio', 'moderation', 'crew');--> statement-breakpoint
CREATE SEQUENCE "public"."beat_token_id_polygon_amoy_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE SEQUENCE "public"."beat_token_id_polygon_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "access_grants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"booking_id" uuid NOT NULL,
	"scene_id" uuid NOT NULL,
	"wallet_address" text,
	"user_id" uuid,
	"role" "venue_role" NOT NULL,
	"scopes" "venue_scope"[] NOT NULL,
	"valid_from" timestamp with time zone NOT NULL,
	"valid_until" timestamp with time zone NOT NULL,
	"granted_by_user_id" uuid,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_grants_subject_present" CHECK ("access_grants"."wallet_address" IS NOT NULL OR "access_grants"."user_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "account_backups" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"endpoint" text NOT NULL,
	"bucket" text NOT NULL,
	"region" text DEFAULT 'auto' NOT NULL,
	"prefix" text DEFAULT '' NOT NULL,
	"access_key_id" text NOT NULL,
	"secret_enc" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_attempt_at" timestamp with time zone,
	"last_ok_at" timestamp with time zone,
	"last_ok_key" text,
	"last_ok_bytes" integer,
	"last_error" text,
	"failures" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "account_wallet_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"wallet" text NOT NULL,
	"event" text NOT NULL,
	"linked_at" timestamp with time zone,
	"linked_by" jsonb,
	"by_user_id" uuid,
	"request_id" uuid,
	"note" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ad_creatives" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"ad_id" uuid NOT NULL,
	"shape" text NOT NULL,
	"kind" text NOT NULL,
	"media_asset_id" uuid,
	"url" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ad_daily_space" (
	"ad_id" uuid NOT NULL,
	"element_id" uuid NOT NULL,
	"scene_id" uuid NOT NULL,
	"day" date NOT NULL,
	"level" text NOT NULL,
	"verified" boolean NOT NULL,
	"views" integer NOT NULL,
	"look_ms_sum" bigint DEFAULT 0 NOT NULL,
	"look_count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "ad_daily_space_ad_id_element_id_day_level_verified_pk" PRIMARY KEY("ad_id","element_id","day","level","verified")
);
--> statement-breakpoint
CREATE TABLE "ad_daily_viewers" (
	"ad_id" uuid NOT NULL,
	"day" date NOT NULL,
	"level" text NOT NULL,
	"verified" boolean NOT NULL,
	"viewers" integer NOT NULL,
	CONSTRAINT "ad_daily_viewers_ad_id_day_level_verified_pk" PRIMARY KEY("ad_id","day","level","verified")
);
--> statement-breakpoint
CREATE TABLE "ad_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"ad_id" uuid NOT NULL,
	"element_id" uuid NOT NULL,
	"scene_id" uuid NOT NULL,
	"level" text NOT NULL,
	"day" date NOT NULL,
	"viewer_key" text NOT NULL,
	"verified" boolean NOT NULL,
	"house" boolean NOT NULL,
	"dwell_ms" integer,
	"occurred_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ad_placements" (
	"ad_id" uuid NOT NULL,
	"element_id" uuid NOT NULL,
	CONSTRAINT "ad_placements_ad_id_element_id_pk" PRIMARY KEY("ad_id","element_id")
);
--> statement-breakpoint
CREATE TABLE "ad_reviews" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"ad_id" uuid NOT NULL,
	"decision" text NOT NULL,
	"audience" text,
	"reason" text,
	"reviewer_kind" text NOT NULL,
	"reviewer_id" uuid,
	"reviewer_label" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ad_space_approvals" (
	"ad_id" uuid NOT NULL,
	"element_id" uuid NOT NULL,
	"decision" text NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ad_space_approvals_ad_id_element_id_pk" PRIMARY KEY("ad_id","element_id")
);
--> statement-breakpoint
CREATE TABLE "ad_space_settings" (
	"element_id" uuid PRIMARY KEY NOT NULL,
	"content" text NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "admin_cost_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"vendor" text DEFAULT '' NOT NULL,
	"category" text DEFAULT 'infrastructure' NOT NULL,
	"cadence" text DEFAULT 'monthly' NOT NULL,
	"amount_cents" integer NOT NULL,
	"start_month" text NOT NULL,
	"end_month" text,
	"notes" text DEFAULT '' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"click_url" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"review_status" text DEFAULT 'pending' NOT NULL,
	"audience" text,
	"reject_reason" text,
	"reviewer_kind" text,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "advertiser_leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text,
	"company" text,
	"website" text,
	"message" text,
	"consent_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "advertiser_leads_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "analytics_consents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"subject_hash" text NOT NULL,
	"decision" text NOT NULL,
	"version" integer NOT NULL,
	"scene_id" uuid,
	"platform" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analytics_copresence_daily" (
	"scene_id" uuid NOT NULL,
	"day" date NOT NULL,
	"visitor_a" text NOT NULL,
	"visitor_b" text NOT NULL,
	"overlap_sec" integer NOT NULL,
	CONSTRAINT "analytics_copresence_daily_scene_id_day_visitor_a_visitor_b_pk" PRIMARY KEY("scene_id","day","visitor_a","visitor_b")
);
--> statement-breakpoint
CREATE TABLE "analytics_dirty_hours" (
	"scene_id" uuid NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	CONSTRAINT "analytics_dirty_hours_scene_id_hour_pk" PRIMARY KEY("scene_id","hour")
);
--> statement-breakpoint
CREATE TABLE "analytics_events" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"scene_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"visitor_hash" text NOT NULL,
	"type" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"data" jsonb
);
--> statement-breakpoint
CREATE TABLE "analytics_heatmap_daily" (
	"scene_id" uuid NOT NULL,
	"day" date NOT NULL,
	"cell_x" smallint NOT NULL,
	"cell_z" smallint NOT NULL,
	"cell_y" smallint,
	"dwell_sec" integer DEFAULT 0 NOT NULL,
	"visits" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analytics_job_runs" (
	"name" text PRIMARY KEY NOT NULL,
	"last_run_day" date NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analytics_positions" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"scene_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"x" real NOT NULL,
	"y" real NOT NULL,
	"z" real NOT NULL,
	"heading" smallint DEFAULT 0 NOT NULL,
	"moving" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "analytics_rollup_hourly" (
	"scene_id" uuid NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	"sessions" integer DEFAULT 0 NOT NULL,
	"unique_visitors" integer DEFAULT 0 NOT NULL,
	"new_visitors" integer DEFAULT 0 NOT NULL,
	"returning_visitors" integer DEFAULT 0 NOT NULL,
	"verified_sessions" integer DEFAULT 0 NOT NULL,
	"peak_concurrency" integer DEFAULT 0 NOT NULL,
	"dwell_avg_sec" integer DEFAULT 0 NOT NULL,
	"dwell_p50_sec" integer DEFAULT 0 NOT NULL,
	"dwell_p90_sec" integer DEFAULT 0 NOT NULL,
	"interactions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"video" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sound" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"emotes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"countries" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"platforms" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"camera_modes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "analytics_rollup_hourly_scene_id_hour_pk" PRIMARY KEY("scene_id","hour")
);
--> statement-breakpoint
CREATE TABLE "analytics_scenes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "analytics_scene_kind" NOT NULL,
	"location_key" text NOT NULL,
	"realm" text NOT NULL,
	"base_parcel" text,
	"parcels" text[] DEFAULT '{}'::text[] NOT NULL,
	"world_name" text,
	"active_entity_id" text,
	"title" text,
	"salt" text NOT NULL,
	"claimed_by_user_id" uuid,
	"claim_status" "analytics_claim_status",
	"claimed_at" timestamp with time zone,
	"lapsed_at" timestamp with time zone,
	"virvi_scene_id" uuid,
	"wallet_visibility" boolean DEFAULT false NOT NULL,
	"is_preview" boolean DEFAULT false NOT NULL,
	"verified_session_share" real DEFAULT 0 NOT NULL,
	"last_entity_check_at" timestamp with time zone,
	"last_activity_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "analytics_scenes_location_key_unique" UNIQUE("location_key")
);
--> statement-breakpoint
CREATE TABLE "analytics_sessions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"scene_id" uuid NOT NULL,
	"visitor_hash" text NOT NULL,
	"wallet" text,
	"display_name" text,
	"is_guest" boolean DEFAULT false NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"platform" text,
	"device" text,
	"realm" text,
	"country" text,
	"camera_mode" text,
	"is_returning" boolean DEFAULT false NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"last_seen_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"duration_sec" integer DEFAULT 0 NOT NULL,
	"event_count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "api_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"name" text NOT NULL,
	"key_hash" text NOT NULL,
	"key_prefix" text NOT NULL,
	"scopes" text[],
	"oauth_client_id" text,
	"last_used_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_attest_challenges" (
	"challenge" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_attest_keys" (
	"key_id" text PRIMARY KEY NOT NULL,
	"public_key" text NOT NULL,
	"counter" bigint DEFAULT 0 NOT NULL,
	"user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_launch_signups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"apps" text[] NOT NULL,
	"consent_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "app_launch_signups_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "ar_adjustments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"instance_id" uuid NOT NULL,
	"d_position" jsonb NOT NULL,
	"d_rotation" jsonb NOT NULL,
	"scale_factor" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ar_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"code_hash" text,
	"secret_hash" text NOT NULL,
	"device_name" text,
	"kind" text,
	"purpose" text DEFAULT 'builder' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"code_expires_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ar_devices_code_hash_unique" UNIQUE("code_hash")
);
--> statement-breakpoint
CREATE TABLE "ar_floors" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"name" text NOT NULL,
	"height_m" real DEFAULT 0 NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ar_markers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"floor_id" uuid NOT NULL,
	"ring_id" bigint NOT NULL,
	"code" text NOT NULL,
	"diameter_mm" real DEFAULT 140 NOT NULL,
	"where_text" text,
	"pose_x" real,
	"pose_y" real,
	"pose_z" real,
	"heading_deg" real,
	"pose_recorded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ar_markers_ring_id_unique" UNIQUE("ring_id"),
	CONSTRAINT "ar_markers_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "ar_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"space_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"platform" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ar_spaces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"name" text NOT NULL,
	"place" text,
	"lat" double precision,
	"lng" double precision,
	"published" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "asset_library_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"category" text,
	"tags" text[],
	"storage_key" text NOT NULL,
	"cdn_url" text,
	"thumbnail_url" text,
	"file_size_bytes" integer DEFAULT 0 NOT NULL,
	"triangle_count" integer,
	"texture_count" integer,
	"material_count" integer,
	"dimensions" jsonb,
	"license" text,
	"author" text,
	"is_public" boolean DEFAULT false NOT NULL,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"pack_id" text,
	"style" text,
	"venue_tags" text[],
	"source_ref" text,
	"content_hash" text,
	"sittables" jsonb,
	"status" text DEFAULT 'ready' NOT NULL,
	"error" text,
	"upload_code" text,
	"shared_at" timestamp with time zone,
	"price_cents" integer,
	"taken_down_at" timestamp with time zone,
	"takedown_reason" text
);
--> statement-breakpoint
CREATE TABLE "asset_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_item_id" uuid NOT NULL,
	"reporter_id" uuid,
	"reason" text NOT NULL,
	"details" text,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "assistant_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid,
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"plan_id" uuid,
	"step" integer,
	"tool" text NOT NULL,
	"effect" text NOT NULL,
	"args_redacted" jsonb NOT NULL,
	"args" jsonb,
	"args_hash" text NOT NULL,
	"label" text NOT NULL,
	"detail" text,
	"org_name" text,
	"status" text NOT NULL,
	"result_summary" text,
	"error" text,
	"undo" jsonb,
	"after" jsonb,
	"confirmation_token_hash" text,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "assistant_conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"title" text NOT NULL,
	"wallet_refs" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assistant_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"role" text NOT NULL,
	"content" jsonb NOT NULL,
	"tokens_in" integer DEFAULT 0 NOT NULL,
	"tokens_out" integer DEFAULT 0 NOT NULL,
	"model" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "assistant_shows" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"conversation_id" uuid,
	"event_id" uuid,
	"title" text NOT NULL,
	"start_time" timestamp with time zone,
	"items" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "assistant_usage" (
	"user_id" uuid NOT NULL,
	"day" text NOT NULL,
	"messages" integer DEFAULT 0 NOT NULL,
	"tokens_in" integer DEFAULT 0 NOT NULL,
	"tokens_out" integer DEFAULT 0 NOT NULL,
	"cost_usd" double precision DEFAULT 0 NOT NULL,
	CONSTRAINT "assistant_usage_user_id_day_pk" PRIMARY KEY("user_id","day")
);
--> statement-breakpoint
CREATE TABLE "auth_handoff_codes" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"wallet" text,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"kind" text DEFAULT 'account' NOT NULL,
	"sign_in_method" text,
	"scene_id" uuid,
	"location_id" uuid,
	"pass_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "beat_arcs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"beat_id" uuid NOT NULL,
	"ring_id" bigint NOT NULL,
	"code" text NOT NULL,
	"kind" text DEFAULT 'printed' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "beat_arcs_beat_id_unique" UNIQUE("beat_id"),
	CONSTRAINT "beat_arcs_ring_id_unique" UNIQUE("ring_id"),
	CONSTRAINT "beat_arcs_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "beat_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"beat_id" uuid NOT NULL,
	"user_id" uuid,
	"wallet" text,
	"display_name" text,
	"consent_version" integer NOT NULL,
	"consented_at" timestamp with time zone DEFAULT now(),
	"seconds_present" integer DEFAULT 0,
	"last_seen_at" timestamp with time zone,
	"status" text DEFAULT 'present' NOT NULL,
	"source" text DEFAULT 'decentraland' NOT NULL,
	"install_key_id" text,
	"event_checked_in_at" timestamp with time zone,
	"seconds_at_event_scan" integer,
	"seconds_bridged" integer DEFAULT 0 NOT NULL,
	"app_consent_version" integer,
	"app_consented_at" timestamp with time zone,
	"delete_requested" boolean DEFAULT false NOT NULL,
	"scanned_by" uuid,
	"batch_id" uuid,
	"mint_tx" text,
	"fail_reason" text,
	"claimed_at" timestamp with time zone,
	"minted_at" timestamp with time zone,
	"replaced_wallet" text,
	"reissue_tx" text,
	"reissued_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "beat_claims_wallet_or_status_chk" CHECK ("beat_claims"."wallet" is not null or "beat_claims"."status" in ('present', 'waiting', 'removed'))
);
--> statement-breakpoint
CREATE TABLE "beat_contracts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"chain" text DEFAULT 'polygon' NOT NULL,
	"address" text NOT NULL,
	"address_lower" text NOT NULL,
	"name" text NOT NULL,
	"symbol" text DEFAULT '' NOT NULL,
	"origin" text DEFAULT 'external_imported' NOT NULL,
	"standard" text NOT NULL,
	"distribution_mode" text DEFAULT 'delegated_mint' NOT NULL,
	"mint_function_signature" text,
	"vault_wallet" text,
	"default_token_id" text,
	"capabilities" jsonb NOT NULL,
	"metadata_overrides" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"delegation_verified" boolean DEFAULT false NOT NULL,
	"delegation_checked_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "beat_holdings" (
	"chain" text NOT NULL,
	"contract" text NOT NULL,
	"token_id" bigint NOT NULL,
	"wallet" text NOT NULL,
	"balance" numeric NOT NULL,
	"replaced_by" text,
	"updated_block" bigint NOT NULL,
	CONSTRAINT "beat_holdings_chain_contract_token_id_wallet_pk" PRIMARY KEY("chain","contract","token_id","wallet")
);
--> statement-breakpoint
CREATE TABLE "beat_index_cursors" (
	"chain" text NOT NULL,
	"contract" text NOT NULL,
	"last_block" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "beat_index_cursors_chain_contract_pk" PRIMARY KEY("chain","contract")
);
--> statement-breakpoint
CREATE TABLE "beat_mint_batches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chain" text NOT NULL,
	"kind" text NOT NULL,
	"beat_id" uuid,
	"token_id" bigint NOT NULL,
	"wallets" text[],
	"nonce" bigint NOT NULL,
	"tx_hash" text,
	"raw_tx" text,
	"tx_hashes" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" text DEFAULT 'sending' NOT NULL,
	"code_count" integer,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"next_attempt_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "beat_network_claims" (
	"beat_id" uuid NOT NULL,
	"net_hash" text NOT NULL,
	"claims" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "beat_network_claims_beat_id_net_hash_pk" PRIMARY KEY("beat_id","net_hash")
);
--> statement-breakpoint
CREATE TABLE "beat_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"beat_id" uuid NOT NULL,
	"user_id" uuid,
	"kind" text NOT NULL,
	"cap_from" integer NOT NULL,
	"cap_to" integer NOT NULL,
	"method" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"credit_cents" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"stripe_session_id" text,
	"stripe_payment_intent" text,
	"paid_at" timestamp with time zone,
	"refunded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "beat_payments_stripe_session_id_unique" UNIQUE("stripe_session_id")
);
--> statement-breakpoint
CREATE TABLE "beat_reissue_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"chain" text NOT NULL,
	"call_index" integer NOT NULL,
	"kind" text NOT NULL,
	"token_ids" text[] NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"file" jsonb NOT NULL,
	"checksum" text NOT NULL,
	"proposed_at" timestamp with time zone NOT NULL,
	"proposed_block" bigint,
	"done_at" timestamp with time zone,
	"voided_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "beat_reissue_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_id" uuid NOT NULL,
	"file_id" uuid,
	"claim_id" uuid,
	"beat_id" uuid,
	"chain" text NOT NULL,
	"token_id" bigint NOT NULL,
	"tradeable" boolean NOT NULL,
	"state" text NOT NULL,
	"blockers" text[] DEFAULT '{}'::text[] NOT NULL,
	"call_index" integer,
	"proposed_at" timestamp with time zone,
	"proposed_block" bigint,
	"tx_hash" text,
	"reissued_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "beat_reissue_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"old_wallet" text NOT NULL,
	"new_wallet" text NOT NULL,
	"loss" text,
	"reason" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"filed_via" jsonb,
	"cancelled_via" jsonb,
	"reviewer_user_id" uuid,
	"review_note" text,
	"audit" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"proof_evidence" jsonb,
	"reviewed_at" timestamp with time zone,
	"proposed_at" timestamp with time zone,
	"done_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"withdrawn_at" timestamp with time zone,
	"data_deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "beat_scenes" (
	"beat_id" uuid NOT NULL,
	"scene_id" uuid NOT NULL,
	CONSTRAINT "beat_scenes_beat_id_scene_id_pk" PRIMARY KEY("beat_id","scene_id")
);
--> statement-breakpoint
CREATE TABLE "beat_tracking_gaps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"beat_id" uuid NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "beats" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_id" bigint,
	"chain" text NOT NULL,
	"owner_user_id" uuid,
	"name" text NOT NULL,
	"description" text NOT NULL,
	"image_media_id" uuid,
	"image_url" text,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"min_present_seconds" integer DEFAULT 300 NOT NULL,
	"tracked_through" timestamp with time zone,
	"supply_cap" integer DEFAULT 100 NOT NULL,
	"tradeable" boolean DEFAULT false NOT NULL,
	"wallet_required" boolean DEFAULT false NOT NULL,
	"allowed_claims" text[],
	"status" text DEFAULT 'draft' NOT NULL,
	"frozen_at" timestamp with time zone,
	"created_on_chain_tx" text,
	"created_on_chain_at" timestamp with time zone,
	"closed_on_chain_at" timestamp with time zone,
	"contract_address" text,
	"payment_id" uuid,
	"hold_mints" boolean DEFAULT false NOT NULL,
	"auto_claim" boolean DEFAULT true NOT NULL,
	"mints_released_at" timestamp with time zone,
	"max_batch" integer,
	"scheduled_ends_at" timestamp with time zone,
	"network_salt" text,
	"art_failed_at" timestamp with time zone,
	"art_attempts" integer DEFAULT 0 NOT NULL,
	"art_next_attempt_at" timestamp with time zone,
	"location_type" text DEFAULT 'scene' NOT NULL,
	"location_label" text,
	"location_platform" text,
	"location_url" text,
	"location_venue" text,
	"location_city" text,
	"location_country" text,
	"location_address" text,
	"location_map_url" text,
	"pin_lat" double precision,
	"pin_lng" double precision,
	"pin_radius_m" integer,
	"custom_contract_id" uuid,
	"external_token_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bookings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"venue_id" uuid NOT NULL,
	"renter_user_id" uuid,
	"renter_wallet" text,
	"title" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"status" "booking_status" DEFAULT 'pending' NOT NULL,
	"booking_preset_id" uuid,
	"hold_expires_at" timestamp with time zone,
	"payment_ref" jsonb,
	"blocked_range" "tstzrange" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "bookings_renter_present" CHECK ("bookings"."renter_user_id" IS NOT NULL OR "bookings"."renter_wallet" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "catalog_packs" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"source" text NOT NULL,
	"license" text NOT NULL,
	"attribution" text NOT NULL,
	"source_url" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "community_streams" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"streaming_server_id" uuid,
	"url" text,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"thumbnail_url" text,
	"rating" text NOT NULL,
	"schedule" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"consent_version" integer NOT NULL,
	"consented_at" timestamp with time zone NOT NULL,
	"pending_changes" jsonb,
	"review_note" text,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"outside_live" boolean DEFAULT false NOT NULL,
	"outside_live_since" timestamp with time zone,
	"outside_down_since" timestamp with time zone,
	"outside_checked_at" timestamp with time zone,
	"outside_last_ok_at" timestamp with time zone,
	"outside_seq" text,
	"unreachable_reported_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "creator_vaults" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"chain" text DEFAULT 'polygon' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"contract_address" text,
	"deploy_tx_hash" text,
	"deploy_block_number" integer,
	"deployed_at" timestamp with time zone,
	"token_address" text NOT NULL,
	"token_symbol" text NOT NULL,
	"token_decimals" integer DEFAULT 18 NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"participant_wallets" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"linked_event_id" uuid,
	"share_token" text,
	"auto_distribute" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dcl_stream_states" (
	"scene_id" uuid PRIMARY KEY NOT NULL,
	"live" boolean DEFAULT false NOT NULL,
	"live_since" timestamp with time zone,
	"last_report_at" timestamp with time zone DEFAULT now() NOT NULL,
	"key_created_at" timestamp with time zone,
	"key_ends_at" timestamp with time zone,
	"notified_for" text,
	"key_notified_for" text
);
--> statement-breakpoint
CREATE TABLE "dcl_world_destinations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"owner_wallet" text NOT NULL,
	"kind" "dcl_destination_kind" DEFAULT 'world' NOT NULL,
	"world_name" text,
	"base" text NOT NULL,
	"parcels" text[] NOT NULL,
	"mode" "dcl_destination_mode" NOT NULL,
	"granted_at" timestamp with time zone,
	"status" "dcl_destination_status" DEFAULT 'ok' NOT NULL,
	"status_detail" text,
	"last_entity_id" text,
	"deployed_files" text[] DEFAULT '{}'::text[] NOT NULL,
	"pending_since" timestamp with time zone,
	"adopted" boolean DEFAULT false NOT NULL,
	"spawn" jsonb,
	"pending_import_id" uuid,
	"map_status" text DEFAULT 'unknown' NOT NULL,
	"map_entity_id" text,
	"map_assets" integer,
	"map_since" timestamp with time zone,
	"map_check_at" timestamp with time zone,
	"map_checked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dcl_world_destinations_world_name_unique" UNIQUE("world_name")
);
--> statement-breakpoint
CREATE TABLE "email_verification_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"email" text NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "email_verification_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "error_budget" (
	"day" date NOT NULL,
	"key" text NOT NULL,
	"n" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "error_budget_day_key_pk" PRIMARY KEY("day","key")
);
--> statement-breakpoint
CREATE TABLE "error_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"signature_id" uuid NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text NOT NULL,
	"kind" text NOT NULL,
	"release" text,
	"route" text,
	"method" text,
	"path" text,
	"status" integer,
	"request_id" text,
	"browser" text,
	"os" text,
	"user_hash" text,
	"org_id" uuid,
	"scene_id" uuid,
	"count" integer DEFAULT 1 NOT NULL,
	"user_facing" boolean DEFAULT false NOT NULL,
	"error_type" text,
	"message" text,
	"stack" text,
	"error_body" jsonb,
	"breadcrumbs" jsonb
);
--> statement-breakpoint
CREATE TABLE "error_hourly" (
	"signature_id" uuid NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	"count" bigint DEFAULT 0 NOT NULL,
	"users" bigint DEFAULT 0 NOT NULL,
	"ips" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "error_hourly_signature_id_hour_pk" PRIMARY KEY("signature_id","hour")
);
--> statement-breakpoint
CREATE TABLE "error_hourly_dims" (
	"signature_id" uuid NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	"dim" text NOT NULL,
	"value" text NOT NULL,
	"count" bigint DEFAULT 0 NOT NULL,
	CONSTRAINT "error_hourly_dims_signature_id_hour_dim_value_pk" PRIMARY KEY("signature_id","hour","dim","value")
);
--> statement-breakpoint
CREATE TABLE "error_hourly_users" (
	"signature_id" uuid NOT NULL,
	"hour" timestamp with time zone NOT NULL,
	"user_hash" text NOT NULL,
	CONSTRAINT "error_hourly_users_signature_id_hour_user_hash_pk" PRIMARY KEY("signature_id","hour","user_hash")
);
--> statement-breakpoint
CREATE TABLE "error_ip_keys" (
	"day" date PRIMARY KEY NOT NULL,
	"key" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "error_prompt_asked" (
	"user_hash" text PRIMARY KEY NOT NULL,
	"asked_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "error_prompt_known" (
	"signature_id" uuid NOT NULL,
	"user_hash" text NOT NULL,
	"shown_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "error_prompt_known_signature_id_user_hash_pk" PRIMARY KEY("signature_id","user_hash")
);
--> statement-breakpoint
CREATE TABLE "error_prompt_state" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"opted_out" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "error_releases" (
	"release" text PRIMARY KEY NOT NULL,
	"seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "error_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"signature_id" uuid NOT NULL,
	"user_id" uuid,
	"description" text NOT NULL,
	"payload" jsonb NOT NULL,
	"release" text,
	"screenshot_key" text,
	"screenshot_type" text,
	"screenshot_bytes" integer,
	"linear_posted_at" timestamp with time zone,
	"linear_skipped" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "error_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"thresholds" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "error_signatures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"hash" text NOT NULL,
	"signature" text NOT NULL,
	"source" text NOT NULL,
	"kind" text NOT NULL,
	"status" integer,
	"route" text,
	"error_type" text,
	"message" text,
	"expected" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"first_release" text,
	"last_release" text,
	"total_count" bigint DEFAULT 0 NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid,
	"regressed_at" timestamp with time zone,
	"user_reports" integer DEFAULT 0 NOT NULL,
	"stored_day" date,
	"stored_today" integer DEFAULT 0 NOT NULL,
	"seen_users" boolean DEFAULT false NOT NULL,
	"linear_issue_id" text,
	"linear_issue_key" text,
	"linear_issue_url" text,
	"linear_filed_at" timestamp with time zone,
	"linear_filed_reason" text,
	"linear_commented_at" timestamp with time zone,
	"linear_quiet_at" timestamp with time zone,
	"linear_regression_at" timestamp with time zone,
	"linear_filing_at" timestamp with time zone,
	"linear_done_at" timestamp with time zone,
	"linear_closed_at" timestamp with time zone,
	"linear_closed_state" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_external_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"external_event_id" uuid NOT NULL,
	"relation" text DEFAULT 'mirrors' NOT NULL,
	"seen_starts_at" timestamp with time zone NOT NULL,
	"seen_ends_at" timestamp with time zone,
	"seen_status" text DEFAULT 'active' NOT NULL,
	"notified_for" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_feeds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"url" text NOT NULL,
	"name" text NOT NULL,
	"platform" text DEFAULT 'other' NOT NULL,
	"added_by" uuid,
	"public" boolean DEFAULT false NOT NULL,
	"last_synced_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "event_giveaway_links" (
	"event_id" uuid NOT NULL,
	"giveaway_id" uuid NOT NULL,
	CONSTRAINT "event_giveaway_links_event_id_giveaway_id_pk" PRIMARY KEY("event_id","giveaway_id")
);
--> statement-breakpoint
CREATE TABLE "event_scene_links" (
	"event_id" uuid NOT NULL,
	"scene_id" uuid NOT NULL,
	CONSTRAINT "event_scene_links_event_id_scene_id_pk" PRIMARY KEY("event_id","scene_id")
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"start_time" timestamp with time zone,
	"end_time" timestamp with time zone,
	"timezone" text DEFAULT 'UTC',
	"listed_public" boolean DEFAULT false NOT NULL,
	"go_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "external_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_key" text NOT NULL,
	"platform" text NOT NULL,
	"feed_id" uuid,
	"external_id" text NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"image_url" text,
	"location" text,
	"url" text,
	"organiser" text,
	"categories" text[] DEFAULT '{}'::text[] NOT NULL,
	"attendees" integer,
	"status" text DEFAULT 'active' NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "giveaway_claim_mints" (
	"claim_id" uuid NOT NULL,
	"contract_address" text NOT NULL,
	"status" text DEFAULT 'waiting' NOT NULL,
	"tx_id" uuid,
	"token_ids" text[],
	CONSTRAINT "giveaway_claim_mints_claim_id_contract_address_pk" PRIMARY KEY("claim_id","contract_address")
);
--> statement-breakpoint
CREATE TABLE "giveaway_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"giveaway_id" uuid NOT NULL,
	"user_id" uuid,
	"wallet" text NOT NULL,
	"consent_version" integer NOT NULL,
	"consented_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seconds_present" integer DEFAULT 0,
	"last_seen_at" timestamp with time zone,
	"status" text DEFAULT 'present',
	"fail_reason" text,
	"claimed_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "giveaway_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"giveaway_id" uuid NOT NULL,
	"name" text,
	"image_url" text,
	"contract_address" text,
	"token_id" text,
	"metadata" jsonb,
	"item_id" text,
	"rarity" text,
	"mint_state" text,
	"remaining" integer,
	"checked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "giveaway_scenes" (
	"giveaway_id" uuid NOT NULL,
	"scene_id" uuid NOT NULL,
	CONSTRAINT "giveaway_scenes_giveaway_id_scene_id_pk" PRIMARY KEY("giveaway_id","scene_id")
);
--> statement-breakpoint
CREATE TABLE "giveaway_txs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"giveaway_id" uuid,
	"chain" text NOT NULL,
	"kind" text NOT NULL,
	"from_address" text NOT NULL,
	"to_address" text NOT NULL,
	"contract_address" text,
	"nonce" bigint,
	"raw_tx" text,
	"tx_hash" text,
	"tx_hashes" text[] DEFAULT '{}'::text[],
	"status" text DEFAULT 'sending' NOT NULL,
	"value_wei" numeric(78, 0) DEFAULT '0' NOT NULL,
	"fee_wei" numeric(78, 0),
	"covered" boolean DEFAULT false NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"next_attempt_at" timestamp with time zone,
	"replaced_seen_block" bigint,
	"replaced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "giveaways" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"chain" text DEFAULT 'polygon' NOT NULL,
	"wallet_address" text,
	"wallet_key_enc" text,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"claim_cap" integer,
	"min_present_seconds" integer DEFAULT 0 NOT NULL,
	"paused_reason" text,
	"paused_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"delete_state" text,
	"disabled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "hyperfy_pairings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"world_id" uuid NOT NULL,
	"user_id" uuid,
	"code_hash" text,
	"secret_hash" text,
	"hyperfy_player_id" text,
	"player_name" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"code_expires_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hyperfy_pairings_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "hyperfy_pairings_kind_check" CHECK (("hyperfy_pairings"."secret_hash" IS NOT NULL) <> ("hyperfy_pairings"."hyperfy_player_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "hyperfy_worlds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'self' NOT NULL,
	"key_hash" text NOT NULL,
	"key_prefix" text NOT NULL,
	"world_secret_hash" text,
	"last_seen_at" timestamp with time zone,
	"app_version" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"slug" text,
	"address" text,
	"fly_app" text,
	"status" text DEFAULT 'running' NOT NULL,
	"error_message" text,
	"admin_code_enc" text,
	"ends_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"purge_after" timestamp with time zone,
	"purged_at" timestamp with time zone,
	"purge_claimed_at" timestamp with time zone,
	"quiesced_at" timestamp with time zone,
	CONSTRAINT "hyperfy_worlds_key_hash_unique" UNIQUE("key_hash")
);
--> statement-breakpoint
CREATE TABLE "identities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"urn" text NOT NULL,
	"owner_user_id" uuid NOT NULL,
	"handle" text NOT NULL,
	"display_name" text NOT NULL,
	"avatar_url" text,
	"banner_url" text,
	"bio" text DEFAULT '' NOT NULL,
	"genesis_fingerprint" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identities_urn_unique" UNIQUE("urn"),
	CONSTRAINT "identities_handle_unique" UNIQUE("handle")
);
--> statement-breakpoint
CREATE TABLE "identity_attestations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"attestation_id" text NOT NULL,
	"attester_identity_id" uuid NOT NULL,
	"subject_identity_id" uuid,
	"subject_identity_urn" text NOT NULL,
	"subject_genesis_fingerprint" text NOT NULL,
	"category" text NOT NULL,
	"statement" text NOT NULL,
	"context" text,
	"content_sha256" text,
	"attestation_artifact" jsonb NOT NULL,
	"attestation_hash" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoke_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_attestations_attestation_id_unique" UNIQUE("attestation_id")
);
--> statement-breakpoint
CREATE TABLE "identity_bindings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identity_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"external_id" text NOT NULL,
	"display_label" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"verification_method" text NOT NULL,
	"proof_evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"anchors_genesis_fingerprint" boolean DEFAULT false NOT NULL,
	"dispute_reason" text,
	"disputed_against_binding_id" uuid,
	"authorized_by_credential_id" uuid,
	"verified_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"compromised_at" timestamp with time zone,
	"compromise_note" text,
	"revoked_by_credential_id" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"challenge_code" text NOT NULL,
	"identity_id" uuid NOT NULL,
	"purpose" text DEFAULT 'identity-verification' NOT NULL,
	"nonce" text NOT NULL,
	"context" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"require_post_quantum" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"proof_artifact" jsonb,
	"proof_short_code" text,
	"fulfilled_by_credential_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"retain_until" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_challenges_challenge_code_unique" UNIQUE("challenge_code")
);
--> statement-breakpoint
CREATE TABLE "identity_credentials" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identity_id" uuid NOT NULL,
	"credential_id" text NOT NULL,
	"label" text NOT NULL,
	"kind" text DEFAULT 'webauthn' NOT NULL,
	"algorithm" text NOT NULL,
	"public_key_cose" text NOT NULL,
	"public_key_jwk" jsonb,
	"public_key_raw" text,
	"encrypted_seed_vault" jsonb,
	"key_fingerprint" text NOT NULL,
	"aaguid" text DEFAULT '00000000-0000-0000-0000-000000000000' NOT NULL,
	"backup_eligible" boolean DEFAULT false NOT NULL,
	"backup_state" boolean DEFAULT false NOT NULL,
	"storage_class" text DEFAULT 'unknown' NOT NULL,
	"attestation_type" text DEFAULT 'none' NOT NULL,
	"transports" text[] DEFAULT '{}'::text[] NOT NULL,
	"sign_count" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"is_genesis" boolean DEFAULT false NOT NULL,
	"authorized_by_credential_id" uuid,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoke_reason" text,
	"revoked_by_credential_id" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_credentials_credential_id_unique" UNIQUE("credential_id")
);
--> statement-breakpoint
CREATE TABLE "identity_delegations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"delegation_id" text NOT NULL,
	"identity_id" uuid NOT NULL,
	"issuer_credential_id" uuid,
	"delegate_label" text NOT NULL,
	"delegate_algorithm" text NOT NULL,
	"delegate_public_key" text NOT NULL,
	"delegate_key_fingerprint" text NOT NULL,
	"scopes" text[] DEFAULT '{}'::text[] NOT NULL,
	"audience" text NOT NULL,
	"grant_artifact" jsonb NOT NULL,
	"grant_hash" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"not_before" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoke_reason" text,
	"revoked_by_credential_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_delegations_delegation_id_unique" UNIQUE("delegation_id")
);
--> statement-breakpoint
CREATE TABLE "identity_guardian_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"approval_id" text NOT NULL,
	"guardian_set_id" uuid NOT NULL,
	"subject_identity_id" uuid NOT NULL,
	"recovery_request_id" text NOT NULL,
	"guardian_identity_urn" text NOT NULL,
	"guardian_genesis_fingerprint" text NOT NULL,
	"proposed_credential_fingerprint" text NOT NULL,
	"challenge_nonce" text NOT NULL,
	"approval_artifact" jsonb NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_guardian_approvals_approval_id_unique" UNIQUE("approval_id")
);
--> statement-breakpoint
CREATE TABLE "identity_guardian_objections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"objection_id" text NOT NULL,
	"subject_identity_id" uuid NOT NULL,
	"recovery_request_id" text NOT NULL,
	"reason" text NOT NULL,
	"objection_artifact" jsonb NOT NULL,
	"issued_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_guardian_objections_objection_id_unique" UNIQUE("objection_id")
);
--> statement-breakpoint
CREATE TABLE "identity_guardian_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"set_id" text NOT NULL,
	"identity_id" uuid NOT NULL,
	"policy_version" integer NOT NULL,
	"threshold" integer NOT NULL,
	"min_hold_hours" integer DEFAULT 48 NOT NULL,
	"guardian_set_hash" text NOT NULL,
	"commitment_artifact" jsonb NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_guardian_sets_set_id_unique" UNIQUE("set_id")
);
--> statement-breakpoint
CREATE TABLE "identity_org_audit_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_identity_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"event_type" text NOT NULL,
	"actor_identity_urn" text NOT NULL,
	"prev_event_hash" text,
	"event_hash" text NOT NULL,
	"event_artifact" jsonb NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity_org_authorizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"authorization_id" text NOT NULL,
	"org_identity_id" uuid NOT NULL,
	"member_identity_id" uuid,
	"member_identity_urn" text NOT NULL,
	"member_genesis_fingerprint" text NOT NULL,
	"policy_version" integer NOT NULL,
	"role" text NOT NULL,
	"scopes" text[] DEFAULT '{}'::text[] NOT NULL,
	"audience" text NOT NULL,
	"authorization_artifact" jsonb NOT NULL,
	"authorization_hash" text NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"not_before" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoke_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_org_authorizations_authorization_id_unique" UNIQUE("authorization_id")
);
--> statement-breakpoint
CREATE TABLE "identity_proof_artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"short_code" text NOT NULL,
	"identity_id" uuid NOT NULL,
	"proof_id" text NOT NULL,
	"mode" text NOT NULL,
	"artifact" jsonb NOT NULL,
	"proof_expires_at" timestamp with time zone NOT NULL,
	"retain_until" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_proof_artifacts_short_code_unique" UNIQUE("short_code")
);
--> statement-breakpoint
CREATE TABLE "identity_recovery_methods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identity_id" uuid NOT NULL,
	"kind" text DEFAULT 'offline_root_key' NOT NULL,
	"label" text NOT NULL,
	"algorithm" text NOT NULL,
	"public_key_jwk" jsonb NOT NULL,
	"key_fingerprint" text NOT NULL,
	"pq_algorithm" text,
	"pq_public_key" text,
	"status" text DEFAULT 'active' NOT NULL,
	"authorized_by_credential_id" uuid,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoke_reason" text,
	"revoked_by_credential_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity_recovery_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identity_id" uuid NOT NULL,
	"recovery_method_id" uuid NOT NULL,
	"initiated_by_user_id" uuid NOT NULL,
	"status" text DEFAULT 'pending_hold' NOT NULL,
	"reason" text NOT NULL,
	"challenge_nonce" text NOT NULL,
	"recovery_signature" jsonb NOT NULL,
	"hold_hours" integer DEFAULT 48 NOT NULL,
	"executable_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"objected_at" timestamp with time zone,
	"objected_by_credential_id" uuid,
	"objection_reason" text,
	"completed_at" timestamp with time zone,
	"enrolled_credential_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity_security_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identity_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"event_type" text NOT NULL,
	"actor_credential_id" uuid,
	"target_credential_id" uuid,
	"payload" jsonb NOT NULL,
	"assertion" jsonb,
	"pq_signature" jsonb,
	"prev_event_hash" text,
	"event_hash" text NOT NULL,
	"occurred_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity_security_policies" (
	"identity_id" uuid PRIMARY KEY NOT NULL,
	"require_multi_factor_for_policy_changes" boolean DEFAULT false NOT NULL,
	"require_multi_factor_for_high_assurance" boolean DEFAULT false NOT NULL,
	"recovery_hold_hours" integer DEFAULT 48 NOT NULL,
	"notify_on_security_events" boolean DEFAULT true NOT NULL,
	"require_post_quantum_proofs" boolean DEFAULT false NOT NULL,
	"updated_by_credential_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity_webauthn_ceremonies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"identity_id" uuid,
	"purpose" text NOT NULL,
	"challenge_hash" text NOT NULL,
	"challenge" text NOT NULL,
	"action_context" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"step_up_token_hash" text,
	"step_up_credential_id" uuid,
	"step_up_assertion" jsonb,
	"step_up_consumed_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "identity_webauthn_ceremonies_challenge_hash_unique" UNIQUE("challenge_hash"),
	CONSTRAINT "identity_webauthn_ceremonies_step_up_token_hash_unique" UNIQUE("step_up_token_hash")
);
--> statement-breakpoint
CREATE TABLE "instance_branding" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text,
	"logo_key" text,
	"logo_url" text,
	"favicon_key" text,
	"favicon_url" text,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "listing_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"listing_id" uuid NOT NULL,
	"title" text NOT NULL,
	"reason" text NOT NULL,
	"details" text,
	"reporter_hash" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "location_setups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"analytics_scene_id" uuid NOT NULL,
	"virvi_scene_id" uuid NOT NULL,
	"host_user_id" uuid,
	"deployment_entity_id" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"end_reason" "setup_end_reason"
);
--> statement-breakpoint
CREATE TABLE "mcp_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"api_key_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"scene_id" uuid,
	"ok" boolean NOT NULL,
	"error" text,
	"at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid,
	"owner_id" uuid NOT NULL,
	"filename" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"storage_key" text,
	"public_url" text,
	"folder" text DEFAULT '/',
	"metadata" jsonb,
	"status" text DEFAULT 'ready' NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_captions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"media_id" uuid NOT NULL,
	"lang" text NOT NULL,
	"label" text NOT NULL,
	"storage_key" text NOT NULL,
	"url" text NOT NULL,
	"cue_count" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "model_stats" (
	"url" text PRIMARY KEY NOT NULL,
	"triangles" integer,
	"texture_count" integer,
	"texture_bytes" bigint,
	"max_texture_px" integer,
	"error" text,
	"measured_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "moderation_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"target_type" text NOT NULL,
	"target_id" text NOT NULL,
	"action" text NOT NULL,
	"reason" text,
	"actor_id" uuid,
	"owner_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "moderation_appeals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_item_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"message" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"response" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "notification_settings" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"muted" text[] DEFAULT '{}'::text[] NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"data" jsonb NOT NULL,
	"group_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "oauth_clients" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"redirect_uris" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_codes" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"access" text NOT NULL,
	"scene_ids" text[] DEFAULT '{}'::text[] NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "open_mic_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"slot_id" uuid,
	"sender_user_id" uuid NOT NULL,
	"sender_name" text NOT NULL,
	"sender_role" text NOT NULL,
	"kind" text DEFAULT 'chat' NOT NULL,
	"cue_code" text,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "open_mic_series" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"venue_id" uuid,
	"owner_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"frequency" text DEFAULT 'weekly' NOT NULL,
	"day_of_week" integer,
	"start_time_local" text DEFAULT '20:00' NOT NULL,
	"duration_minutes" integer DEFAULT 120 NOT NULL,
	"signup_opens_hours_before" integer DEFAULT 24 NOT NULL,
	"signup_closes_at_start" boolean DEFAULT false NOT NULL,
	"max_set_minutes" integer DEFAULT 15 NOT NULL,
	"min_set_minutes" integer DEFAULT 3 NOT NULL,
	"default_set_minutes" integer DEFAULT 10 NOT NULL,
	"buffer_minutes" integer DEFAULT 2 NOT NULL,
	"max_slots" integer DEFAULT 20 NOT NULL,
	"require_approval" boolean DEFAULT false NOT NULL,
	"target_element_id" uuid,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "open_mic_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"series_id" uuid,
	"scene_id" uuid NOT NULL,
	"venue_id" uuid,
	"event_id" uuid,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"signup_opens_at" timestamp with time zone NOT NULL,
	"signup_closes_at_start" boolean DEFAULT false NOT NULL,
	"max_set_minutes" integer DEFAULT 15 NOT NULL,
	"min_set_minutes" integer DEFAULT 3 NOT NULL,
	"default_set_minutes" integer DEFAULT 10 NOT NULL,
	"buffer_minutes" integer DEFAULT 2 NOT NULL,
	"max_slots" integer DEFAULT 20 NOT NULL,
	"require_approval" boolean DEFAULT false NOT NULL,
	"target_element_id" uuid,
	"status" text DEFAULT 'scheduled' NOT NULL,
	"active_slot_id" uuid,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "open_mic_slots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"session_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"wallet_address" text,
	"stage_name" text NOT NULL,
	"set_title" text,
	"requested_minutes" integer DEFAULT 10 NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"approved" boolean DEFAULT true NOT NULL,
	"stream_key" text,
	"playback_id" text,
	"ingest_status" text DEFAULT 'offline' NOT NULL,
	"soundcheck_passed" boolean DEFAULT false NOT NULL,
	"live_started_at" timestamp with time zone,
	"live_ends_at" timestamp with time zone,
	"live_ended_at" timestamp with time zone,
	"paused_remaining_seconds" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "open_mic_slots_stream_key_unique" UNIQUE("stream_key"),
	CONSTRAINT "open_mic_slots_playback_id_unique" UNIQUE("playback_id")
);
--> statement-breakpoint
CREATE TABLE "org_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" "org_role" DEFAULT 'member' NOT NULL,
	"invited_by" uuid NOT NULL,
	"status" "invite_status" DEFAULT 'pending' NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_invites_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "org_members" (
	"org_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "org_role" DEFAULT 'member' NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_members_org_id_user_id_pk" PRIMARY KEY("org_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "organizations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"billing_owner_id" uuid,
	"logo_url" text,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "organizations_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "password_reset_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "password_reset_tokens_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "platform_callbacks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"element_id" text,
	"element_type" text,
	"platform" text NOT NULL,
	"mode" text DEFAULT 'element' NOT NULL,
	"callback_url" text NOT NULL,
	"region" text,
	"metadata" jsonb,
	"failure_count" integer DEFAULT 0 NOT NULL,
	"last_registered" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "privacy_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"decision" text NOT NULL,
	"version" integer NOT NULL,
	"via" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "project_sponsorships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"applicant_user_id" uuid NOT NULL,
	"project_type" text DEFAULT 'wearable' NOT NULL,
	"platform" text DEFAULT 'decentraland' NOT NULL,
	"title" text NOT NULL,
	"concept" text NOT NULL,
	"reference_urls" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"studio_design_id" uuid,
	"payout_wallet" text NOT NULL,
	"payout_wallet_lower" text NOT NULL,
	"payout_input_label" text DEFAULT '' NOT NULL,
	"payout_resolved_source" text DEFAULT 'address' NOT NULL,
	"requested_studio_support" boolean DEFAULT true NOT NULL,
	"requested_submission_fee" boolean DEFAULT true NOT NULL,
	"public_pitch" boolean DEFAULT false NOT NULL,
	"status" text DEFAULT 'submitted' NOT NULL,
	"sponsor_user_id" uuid,
	"sponsor_name" text,
	"terms_model" text,
	"creator_share_bps" integer DEFAULT 10000 NOT NULL,
	"approved_prompts" integer DEFAULT 0 NOT NULL,
	"approved_finalizations" integer DEFAULT 0 NOT NULL,
	"cover_submission_fee" boolean DEFAULT false NOT NULL,
	"estimated_submission_fee_usd_cents" integer DEFAULT 0 NOT NULL,
	"recoup_multiplier_pct" integer DEFAULT 100 NOT NULL,
	"credits_granted_at" timestamp with time zone,
	"terms_accepted_at" timestamp with time zone,
	"reviewer_note" text DEFAULT '' NOT NULL,
	"creator_submission_note" text DEFAULT '' NOT NULL,
	"split_contract_id" uuid,
	"published_collection_address" text,
	"published_marketplace_url" text,
	"publish_tx_hash" text,
	"creatorship_transferred_tx_hash" text,
	"reviewed_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "raffle_draws" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"raffle_id" uuid NOT NULL,
	"snapshot_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"mode" text NOT NULL,
	"algorithm" text DEFAULT 'v1' NOT NULL,
	"pool" jsonb NOT NULL,
	"seed" text NOT NULL,
	"winner_entry_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"drawn_by" uuid,
	"drawn_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "raffle_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"raffle_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"wallet" text,
	"display_name" text,
	"consent_version" integer NOT NULL,
	"consented_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seconds_present" integer DEFAULT 0 NOT NULL,
	"last_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "raffle_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"raffle_id" uuid NOT NULL,
	"taken_at" timestamp with time zone DEFAULT now() NOT NULL,
	"trigger" text NOT NULL,
	"entry_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "raffles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"created_by" uuid,
	"name" text NOT NULL,
	"prize" text NOT NULL,
	"rules" text,
	"winners_count" integer NOT NULL,
	"mode" text,
	"min_present_seconds" integer DEFAULT 300 NOT NULL,
	"auto_snapshot_minutes" integer,
	"status" text DEFAULT 'draft' NOT NULL,
	"host_terms_accepted_at" timestamp with time zone,
	"opened_at" timestamp with time zone,
	"first_drawn_at" timestamp with time zone,
	"last_drawn_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"next_auto_snapshot_at" timestamp with time zone,
	"opens_at" timestamp with time zone,
	"open_error" text,
	"open_error_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "room_scans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"org_id" uuid,
	"name" text NOT NULL,
	"source" text NOT NULL,
	"layout" jsonb NOT NULL,
	"plot" jsonb,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "room_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scan_id" uuid,
	"user_id" uuid NOT NULL,
	"options" jsonb NOT NULL,
	"nudges" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"storage_key" text NOT NULL,
	"glb_url" text NOT NULL,
	"triangles" integer NOT NULL,
	"plot" jsonb NOT NULL,
	"offset" jsonb NOT NULL,
	"scene_element_id" uuid,
	"asset_item_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scene_activity" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"actor_user_id" uuid,
	"actor_wallet" text,
	"via" text NOT NULL,
	"action" text NOT NULL,
	"subject_type" text,
	"subject_id" text,
	"subject_name" text,
	"detail" jsonb,
	"count" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scene_code_previews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"created_by" uuid,
	"status" text DEFAULT 'starting' NOT NULL,
	"app_name" text NOT NULL,
	"url" text NOT NULL,
	"token_hash" text,
	"error" text,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "scene_code_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"files" jsonb NOT NULL,
	"message" text DEFAULT '' NOT NULL,
	"author_id" uuid,
	"author_kind" text DEFAULT 'person' NOT NULL,
	"build_status" text DEFAULT 'pending' NOT NULL,
	"build_problems" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"bundle_key" text,
	"bundle_bytes" integer,
	"built_at" timestamp with time zone,
	"build_token_hash" text,
	"build_machine_id" text,
	"build_started_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scene_collaborators" (
	"scene_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" "collaborator_role" DEFAULT 'viewer' NOT NULL,
	CONSTRAINT "scene_collaborators_scene_id_user_id_pk" PRIMARY KEY("scene_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "scene_deployments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"status" "deployment_status" DEFAULT 'pending' NOT NULL,
	"deployment_type" text NOT NULL,
	"target" jsonb NOT NULL,
	"asset_bundle" jsonb,
	"deployed_by" uuid,
	"error_message" text,
	"catalyst_entity_id" text,
	"infrastructure_id" text,
	"destination_id" uuid,
	"deployed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"removed_at" timestamp with time zone,
	"removal_outcome" text
);
--> statement-breakpoint
CREATE TABLE "scene_element_instances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"element_id" uuid NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"custom_id" text,
	"custom_rendering" boolean DEFAULT false NOT NULL,
	"position" jsonb,
	"rotation" jsonb,
	"scale" jsonb,
	"click_event" jsonb,
	"parent_instance_id" uuid,
	"with_collisions" boolean DEFAULT false NOT NULL,
	"properties" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scene_elements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"preset_id" uuid NOT NULL,
	"type" "element_type" NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"custom_id" text,
	"custom_rendering" boolean DEFAULT false NOT NULL,
	"click_event" jsonb,
	"properties" jsonb,
	"cloned_from_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scene_imports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"scene_id" uuid NOT NULL,
	"world_name" text,
	"location_kind" "dcl_destination_kind" DEFAULT 'world' NOT NULL,
	"base" text,
	"parcels" text[] DEFAULT '{}'::text[] NOT NULL,
	"kind" text NOT NULL,
	"status" "scene_import_status" DEFAULT 'uploaded' NOT NULL,
	"error_code" text,
	"error_message" text,
	"source_key" text NOT NULL,
	"original_key" text,
	"built_key_prefix" text,
	"log_key" text,
	"build_token_hash" text,
	"machine_id" text,
	"destination_id" uuid,
	"deployment_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"built_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"files_deleted_at" timestamp with time zone,
	"virvi_already_present" boolean DEFAULT false NOT NULL,
	"thumbnail_outcome" text,
	"thumbnail_note" text,
	"navmap_thumbnail" text,
	"sandbox" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scene_library" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"media_asset_id" uuid,
	"asset_item_id" uuid,
	"added_by" uuid,
	"booking_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scene_library_one_item" CHECK (("scene_library"."media_asset_id" IS NULL) <> ("scene_library"."asset_item_id" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "scene_preset_schedule_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"schedule_id" uuid NOT NULL,
	"scene_id" uuid NOT NULL,
	"occurrence_start" timestamp with time zone NOT NULL,
	"occurrence_end" timestamp with time zone,
	"status" text NOT NULL,
	"previous_preset_id" uuid,
	"outcome" text,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scene_preset_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"preset_id" uuid NOT NULL,
	"recurrence" text NOT NULL,
	"start_date" text NOT NULL,
	"start_time" text NOT NULL,
	"weekdays" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"duration_minutes" integer,
	"timezone" text NOT NULL,
	"return_to_preset_id" uuid,
	"enabled" boolean DEFAULT true NOT NULL,
	"event_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scene_presets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"name" text NOT NULL,
	"locale" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scene_removals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"label" text NOT NULL,
	"target" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"error_message" text,
	"pending" jsonb,
	"requested_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "scene_roles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"wallet_address" text NOT NULL,
	"user_id" uuid,
	"role" "scene_role" NOT NULL,
	"granted_by_user_id" uuid,
	"area" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "scene_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"preset_id" uuid NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"trigger" jsonb NOT NULL,
	"actions" jsonb NOT NULL,
	"fired_for" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "scene_state" (
	"scene_id" uuid NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scene_state_scene_id_key_pk" PRIMARY KEY("scene_id","key")
);
--> statement-breakpoint
CREATE TABLE "scenes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"thumbnail_url" text,
	"thumbnail_key" text,
	"thumbnail_bytes" integer,
	"thumbnail_source" text,
	"active_preset_id" uuid,
	"code_version" integer,
	"state_writes" text DEFAULT 'staff' NOT NULL,
	"community_max_rating" text DEFAULT 'all' NOT NULL,
	"privacy_button" jsonb,
	"dcl_hud_version" text,
	"dcl_hud_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone,
	"deleted_by" uuid,
	"deleted_org_id" uuid,
	"restorer_ids" uuid[],
	"purging_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "screen_showings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"element_id" uuid NOT NULL,
	"title" text,
	"description" text,
	"poster_url" text,
	"items" jsonb NOT NULL,
	"recurrence" text NOT NULL,
	"start_date" text NOT NULL,
	"start_time" text NOT NULL,
	"weekdays" integer[] DEFAULT '{}'::integer[] NOT NULL,
	"timezone" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"adjustments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"event_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "split_contract_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contract_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"method" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"stripe_session_id" text,
	"stripe_payment_intent_id" text,
	"paid_at" timestamp with time zone,
	"refunded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "split_contract_payments_stripe_session_id_unique" UNIQUE("stripe_session_id")
);
--> statement-breakpoint
CREATE TABLE "split_contract_recipients" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contract_id" uuid NOT NULL,
	"position" integer NOT NULL,
	"address" text NOT NULL,
	"address_lower" text NOT NULL,
	"input_label" text DEFAULT '' NOT NULL,
	"resolved_source" text DEFAULT 'address' NOT NULL,
	"percent_bps" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "split_contract_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"contract_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text DEFAULT 'distributor' NOT NULL,
	"granted_by_user_id" uuid,
	"matched_wallet" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "split_contracts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"kind" text DEFAULT 'split' NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"chain" text DEFAULT 'polygon' NOT NULL,
	"protocol" text DEFAULT '0xsplits-v2.2-push' NOT NULL,
	"factory_address" text NOT NULL,
	"contract_address" text,
	"split_hash" text,
	"salt" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"distribution_incentive" integer DEFAULT 0 NOT NULL,
	"deploy_tx_hash" text,
	"deploy_block_number" integer,
	"deploy_error" text,
	"deployed_at" timestamp with time zone,
	"waterfall_factory_address" text,
	"waterfall_address" text,
	"waterfall_tx_hash" text,
	"waterfall_block_number" integer,
	"payback_recipient" text,
	"payback_recipient_lower" text,
	"payback_input_label" text DEFAULT '' NOT NULL,
	"payback_resolved_source" text DEFAULT 'address' NOT NULL,
	"payback_token_address" text,
	"payback_token_symbol" text,
	"payback_token_decimals" integer,
	"payback_amount_wei" text,
	"payback_amount_display" text,
	"waterfall_tranches" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"is_mutable" boolean DEFAULT false NOT NULL,
	"controller_address" text,
	"controller_address_lower" text,
	"controller_input_label" text DEFAULT '' NOT NULL,
	"controller_resolved_source" text DEFAULT 'address' NOT NULL,
	"share_token" text,
	"share_role" text,
	"share_enabled_at" timestamp with time zone,
	"auto_distribute" boolean DEFAULT false NOT NULL,
	"last_auto_distribute_at" timestamp with time zone,
	"last_auto_distribute_tx" text,
	"last_auto_distribute_error" text,
	"last_known_balances" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "status_checks" (
	"component" text NOT NULL,
	"minute" timestamp with time zone NOT NULL,
	"state" text NOT NULL,
	"detail" text,
	CONSTRAINT "status_checks_component_minute_pk" PRIMARY KEY("component","minute")
);
--> statement-breakpoint
CREATE TABLE "status_incident_updates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"incident_id" uuid NOT NULL,
	"status" text NOT NULL,
	"body" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "status_incidents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"status" text NOT NULL,
	"kind" text DEFAULT 'incident' NOT NULL,
	"components" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "streaming_servers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"type" "streaming_server_type" DEFAULT 'shared' NOT NULL,
	"status" "streaming_server_status" DEFAULT 'provisioning' NOT NULL,
	"rtmp_url" text,
	"stream_key" text,
	"playback_id" text,
	"hls_playlist_url" text,
	"region" text DEFAULT 'us-east-1',
	"infrastructure_id" text,
	"scene_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "streaming_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"server_id" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"duration_seconds" integer,
	"peak_bitrate" integer,
	"peak_viewers" integer,
	"recorded" boolean DEFAULT false NOT NULL,
	"vod_storage_key" text,
	"vod_url" text
);
--> statement-breakpoint
CREATE TABLE "studio_credit_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"delta_cents" integer NOT NULL,
	"reason" text NOT NULL,
	"ref_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_credits" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"balance_cents" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_design_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"design_id" uuid NOT NULL,
	"email" text,
	"wallet" text,
	"role" text NOT NULL,
	"token" text NOT NULL,
	"invited_by" uuid NOT NULL,
	"user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"declined_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"resend_count" integer DEFAULT 0 NOT NULL,
	"last_sent_at" timestamp with time zone,
	CONSTRAINT "studio_design_invites_token_unique" UNIQUE("token"),
	CONSTRAINT "studio_design_invites_one_target" CHECK (("studio_design_invites"."email" IS NULL) <> ("studio_design_invites"."wallet" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "studio_design_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"design_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"left_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "studio_designs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"agent" text NOT NULL,
	"scene_shape" text,
	"status" text DEFAULT 'idle' NOT NULL,
	"archived_at" timestamp with time zone,
	"last_job_at" timestamp with time zone,
	"machine_id" text,
	"machine_claimed_at" timestamp with time zone,
	"worker_token_hash" text,
	"warmed_at" timestamp with time zone,
	"finalized_at" timestamp with time zone,
	"wall_shown_at" timestamp with time zone,
	"wall_hidden_at" timestamp with time zone,
	"wall_marketplace_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studio_designs_worker_token_hash_unique" UNIQUE("worker_token_hash")
);
--> statement-breakpoint
CREATE TABLE "studio_digest_weeks" (
	"week_start" date PRIMARY KEY NOT NULL,
	"ratings" integer DEFAULT 0 NOT NULL,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_emote_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"design_id" uuid NOT NULL,
	"revisions" text NOT NULL,
	"emote" text NOT NULL,
	"body_shape" text NOT NULL,
	"state" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_entitlements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"revision_id" uuid NOT NULL,
	"payment_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"design_id" uuid NOT NULL,
	"category" text NOT NULL,
	"kind" text NOT NULL,
	"amount_cents" integer NOT NULL,
	"method" text DEFAULT 'card' NOT NULL,
	"credit_cents" integer DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"job_id" uuid,
	"package_key" text,
	"checks" jsonb,
	"asset_item_ids" jsonb,
	"library_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studio_entitlements_revision_id_unique" UNIQUE("revision_id")
);
--> statement-breakpoint
CREATE TABLE "studio_finalize_credits" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"balance" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_flags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by" uuid
);
--> statement-breakpoint
CREATE TABLE "studio_gift_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code_hash" text NOT NULL,
	"code_hint" text NOT NULL,
	"note" text,
	"prompts" integer NOT NULL,
	"finalizes" integer NOT NULL,
	"max_uses" integer NOT NULL,
	"uses" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone,
	"disabled_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studio_gift_codes_code_hash_unique" UNIQUE("code_hash")
);
--> statement-breakpoint
CREATE TABLE "studio_gift_redemptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_help_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"design_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"text" text NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_idea_uses" (
	"idea_id" text PRIMARY KEY NOT NULL,
	"user_id" uuid,
	"design_id" uuid,
	"used_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"design_id" uuid NOT NULL,
	"type" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"payload" jsonb NOT NULL,
	"result" jsonb,
	"phase" text,
	"progress" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"counted" boolean DEFAULT false NOT NULL,
	"counted_day" date,
	"counted_from" text,
	"by_admin_id" uuid,
	"user_id" uuid,
	"background" boolean DEFAULT false NOT NULL,
	"feedback_for" uuid,
	"timings" jsonb,
	"taken_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_kind_defaults" (
	"kind" text PRIMARY KEY NOT NULL,
	"agent" text NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_lessons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"text" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"source_rating_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"drafted" text DEFAULT 'admin' NOT NULL,
	"created_by" uuid,
	"updated_by" uuid,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_mana_refunds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"report_id" uuid,
	"usd_cents" integer NOT NULL,
	"to_address" text NOT NULL,
	"status" text NOT NULL,
	"mana_amount_wei" text,
	"tx_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"decided_by" uuid,
	CONSTRAINT "studio_mana_refunds_tx_hash_unique" UNIQUE("tx_hash")
);
--> statement-breakpoint
CREATE TABLE "studio_mana_scan" (
	"id" text PRIMARY KEY NOT NULL,
	"last_block" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_mana_transfers" (
	"tx_hash" text NOT NULL,
	"log_index" integer NOT NULL,
	"from_address" text NOT NULL,
	"amount_wei" text NOT NULL,
	"block_number" bigint NOT NULL,
	"payment_id" uuid,
	"status" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studio_mana_transfers_tx_hash_log_index_pk" PRIMARY KEY("tx_hash","log_index")
);
--> statement-breakpoint
CREATE TABLE "studio_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"design_id" uuid NOT NULL,
	"role" text NOT NULL,
	"agent" text,
	"text" text NOT NULL,
	"job_id" uuid,
	"proposal" jsonb,
	"user_id" uuid,
	"by_admin_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_mistake_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entitlement_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"text" text NOT NULL,
	"refund_cents" integer NOT NULL,
	"credited_cents" integer DEFAULT 0 NOT NULL,
	"mana_cents" integer DEFAULT 0 NOT NULL,
	"status" text NOT NULL,
	"stripe_refund_id" text,
	"reviewed_at" timestamp with time zone,
	"reviewed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "studio_mistake_reports_entitlement_id_unique" UNIQUE("entitlement_id")
);
--> statement-breakpoint
CREATE TABLE "studio_pauses" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"paused_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paused_by" uuid
);
--> statement-breakpoint
CREATE TABLE "studio_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"design_id" uuid,
	"kind" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"amount_cents" integer NOT NULL,
	"lines" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"prompts" integer DEFAULT 0 NOT NULL,
	"gifts_held" integer DEFAULT 0 NOT NULL,
	"method" text DEFAULT 'card' NOT NULL,
	"credit_held_cents" integer DEFAULT 0 NOT NULL,
	"mana_amount_wei" text,
	"mana_usd_rate" text,
	"mana_tx_hash" text,
	"stripe_session_id" text,
	"stripe_session_url" text,
	"stripe_payment_intent" text,
	"refunded_cents" integer DEFAULT 0 NOT NULL,
	"refund_due_cents" integer DEFAULT 0 NOT NULL,
	"refund_attempts" integer DEFAULT 0 NOT NULL,
	"by_admin_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"paid_at" timestamp with time zone,
	CONSTRAINT "studio_payments_mana_tx_hash_unique" UNIQUE("mana_tx_hash"),
	CONSTRAINT "studio_payments_stripe_session_id_unique" UNIQUE("stripe_session_id")
);
--> statement-breakpoint
CREATE TABLE "studio_pieces" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"design_id" uuid NOT NULL,
	"category" text NOT NULL,
	"name" text NOT NULL,
	"latest_revision_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_prompt_credits" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"balance" integer DEFAULT 0 NOT NULL,
	"gifted" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_ratings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"design_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"rating" text NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"note" text,
	"kind" text NOT NULL,
	"agent" text,
	"model" text,
	"prompt" text,
	"cost_usd" double precision,
	"handled_at" timestamp with time zone,
	"handled_by" uuid,
	"auto_check" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_renders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"revision_id" uuid NOT NULL,
	"view_key" text NOT NULL,
	"job_id" uuid NOT NULL,
	"frames" integer DEFAULT 0 NOT NULL,
	"fps" double precision,
	"status" text NOT NULL,
	"pending_job_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"piece_id" uuid NOT NULL,
	"number" integer NOT NULL,
	"job_id" uuid NOT NULL,
	"change_kind" text NOT NULL,
	"meta" jsonb NOT NULL,
	"checker" jsonb,
	"files" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_scope_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"design_id" uuid,
	"job_id" uuid,
	"by" text NOT NULL,
	"category" text NOT NULL,
	"note" text NOT NULL,
	"message" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_set_renders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"design_id" uuid NOT NULL,
	"revisions" text NOT NULL,
	"view_key" text NOT NULL,
	"job_id" uuid NOT NULL,
	"frames" integer DEFAULT 0 NOT NULL,
	"fps" double precision,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_trial_spend_days" (
	"day" date PRIMARY KEY NOT NULL,
	"cost_usd" double precision DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_uploads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"design_id" uuid NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"content_type" text NOT NULL,
	"size" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "studio_usage_days" (
	"user_id" uuid NOT NULL,
	"day" date NOT NULL,
	"prompts" integer DEFAULT 0 NOT NULL,
	"cost_usd" double precision DEFAULT 0 NOT NULL,
	"prompt_helps" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "studio_usage_days_user_id_day_pk" PRIMARY KEY("user_id","day")
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid,
	"user_id" uuid NOT NULL,
	"stripe_customer_id" text,
	"stripe_subscription_id" text,
	"stripe_price_id" text,
	"tier" "subscription_tier" DEFAULT 'free' NOT NULL,
	"status" "subscription_status" DEFAULT 'active' NOT NULL,
	"current_period_start" timestamp with time zone,
	"current_period_end" timestamp with time zone,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_stripe_subscription_id_unique" UNIQUE("stripe_subscription_id")
);
--> statement-breakpoint
CREATE TABLE "summit_signups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"join_as" text NOT NULL,
	"party_size" integer,
	"city" text,
	"expected_guests" integer,
	"interests" text[] DEFAULT '{}'::text[] NOT NULL,
	"source" text,
	"in_person_status" text,
	"consent_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "summit_signups_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "system_flags" (
	"key" text PRIMARY KEY NOT NULL,
	"set_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "terms_acceptances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"version" text NOT NULL,
	"via" text NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trial_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"kind" text NOT NULL,
	"action" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trust_ledger_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"from_identity_id" uuid,
	"to_identity_id" uuid NOT NULL,
	"dharma_amount" double precision NOT NULL,
	"karma_amount" double precision DEFAULT 0 NOT NULL,
	"effectiveness" double precision DEFAULT 1 NOT NULL,
	"category" text DEFAULT 'general' NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"source_key" text,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trust_profiles" (
	"identity_id" uuid PRIMARY KEY NOT NULL,
	"dharma_balance" double precision DEFAULT 0 NOT NULL,
	"karma_balance" double precision DEFAULT 0 NOT NULL,
	"lifetime_karma_earned" double precision DEFAULT 0 NOT NULL,
	"lifetime_dharma_gifted" double precision DEFAULT 0 NOT NULL,
	"lifetime_dharma_awarded" double precision DEFAULT 0 NOT NULL,
	"gifts_received_count" integer DEFAULT 0 NOT NULL,
	"gifts_sent_count" integer DEFAULT 0 NOT NULL,
	"unique_endorsers_count" integer DEFAULT 0 NOT NULL,
	"last_calculated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "upload_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"user_id" uuid NOT NULL,
	"scene_id" uuid,
	"max_uploads" integer DEFAULT 10 NOT NULL,
	"upload_count" integer DEFAULT 0 NOT NULL,
	"kinds" text[],
	"minter_wallet" text,
	"minter_verified" boolean DEFAULT false NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "upload_tokens_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "user_auth_methods" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"type" "auth_method_type" NOT NULL,
	"identifier" text NOT NULL,
	"credential_hash" text,
	"metadata" jsonb,
	"linked_at" timestamp with time zone,
	"linked_by" jsonb DEFAULT '{"method":"unknown"}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"display_name" text NOT NULL,
	"email" text,
	"email_verified_at" timestamp with time zone,
	"role" "user_role" DEFAULT 'creator' NOT NULL,
	"active_org_id" uuid,
	"is_trial" boolean DEFAULT false NOT NULL,
	"trial_last_active_at" timestamp with time zone,
	"trial_ip_hash" text,
	"trial_device_hash" text,
	"trial_imports" integer DEFAULT 0 NOT NULL,
	"onboarding_dismissed_at" timestamp with time zone,
	"suspended_at" timestamp with time zone,
	"suspended_reason" text,
	"privacy_button_default" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "venues" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"org_id" uuid,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text,
	"kind" "venue_kind" DEFAULT 'permanent' NOT NULL,
	"default_preset_id" uuid NOT NULL,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"rules" jsonb NOT NULL,
	"rentable_element_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"is_listed" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "venues_scene_id_unique" UNIQUE("scene_id"),
	CONSTRAINT "venues_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "wallet_blocks" (
	"wallet" text PRIMARY KEY NOT NULL,
	"user_id" uuid,
	"request_id" uuid,
	"reason" text NOT NULL,
	"by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wallet_challenges" (
	"nonce" text PRIMARY KEY NOT NULL,
	"address" text NOT NULL,
	"message" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"webhook_id" uuid NOT NULL,
	"event" text NOT NULL,
	"payload" jsonb NOT NULL,
	"dedupe_key" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"response_status" integer,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"delivered_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "webhooks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"url" text NOT NULL,
	"events" text[] NOT NULL,
	"salt" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "welcome_back_invites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"invite_kind" text DEFAULT 'welcome_back' NOT NULL,
	"recipient_name" text NOT NULL,
	"recipient_org" text,
	"recipient_email" text,
	"personal_note" text,
	"tier" "subscription_tier" DEFAULT 'studio' NOT NULL,
	"duration_months" integer DEFAULT 24 NOT NULL,
	"summit_vip" boolean DEFAULT true NOT NULL,
	"travel_reimbursement_usd" integer DEFAULT 500 NOT NULL,
	"card_style" text DEFAULT 'vip_pass' NOT NULL,
	"redeemed_by_user_id" uuid,
	"redeemed_at" timestamp with time zone,
	"summit_rsvp_status" text,
	"summit_party_size" integer,
	"summit_rsvp_at" timestamp with time zone,
	"travel_reimbursement_requested" boolean DEFAULT false NOT NULL,
	"rsvp_contact_email" text,
	"summit_signup_id" uuid,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "welcome_back_invites_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "whats_on_hidden" (
	"listing_id" uuid PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"reason" text NOT NULL,
	"hidden_by" uuid,
	"hidden_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grants" ADD CONSTRAINT "access_grants_granted_by_user_id_users_id_fk" FOREIGN KEY ("granted_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_backups" ADD CONSTRAINT "account_backups_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_wallet_events" ADD CONSTRAINT "account_wallet_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_wallet_events" ADD CONSTRAINT "account_wallet_events_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_wallet_events" ADD CONSTRAINT "account_wallet_events_request_id_beat_reissue_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."beat_reissue_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_creatives" ADD CONSTRAINT "ad_creatives_ad_id_ads_id_fk" FOREIGN KEY ("ad_id") REFERENCES "public"."ads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_creatives" ADD CONSTRAINT "ad_creatives_media_asset_id_media_assets_id_fk" FOREIGN KEY ("media_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_daily_space" ADD CONSTRAINT "ad_daily_space_ad_id_ads_id_fk" FOREIGN KEY ("ad_id") REFERENCES "public"."ads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_daily_space" ADD CONSTRAINT "ad_daily_space_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_daily_viewers" ADD CONSTRAINT "ad_daily_viewers_ad_id_ads_id_fk" FOREIGN KEY ("ad_id") REFERENCES "public"."ads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_events" ADD CONSTRAINT "ad_events_ad_id_ads_id_fk" FOREIGN KEY ("ad_id") REFERENCES "public"."ads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_events" ADD CONSTRAINT "ad_events_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_placements" ADD CONSTRAINT "ad_placements_ad_id_ads_id_fk" FOREIGN KEY ("ad_id") REFERENCES "public"."ads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_placements" ADD CONSTRAINT "ad_placements_element_id_scene_elements_id_fk" FOREIGN KEY ("element_id") REFERENCES "public"."scene_elements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_reviews" ADD CONSTRAINT "ad_reviews_ad_id_ads_id_fk" FOREIGN KEY ("ad_id") REFERENCES "public"."ads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_space_approvals" ADD CONSTRAINT "ad_space_approvals_ad_id_ads_id_fk" FOREIGN KEY ("ad_id") REFERENCES "public"."ads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_space_approvals" ADD CONSTRAINT "ad_space_approvals_element_id_scene_elements_id_fk" FOREIGN KEY ("element_id") REFERENCES "public"."scene_elements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_space_settings" ADD CONSTRAINT "ad_space_settings_element_id_scene_elements_id_fk" FOREIGN KEY ("element_id") REFERENCES "public"."scene_elements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "admin_cost_entries" ADD CONSTRAINT "admin_cost_entries_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ads" ADD CONSTRAINT "ads_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ads" ADD CONSTRAINT "ads_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_consents" ADD CONSTRAINT "analytics_consents_scene_id_analytics_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."analytics_scenes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_copresence_daily" ADD CONSTRAINT "analytics_copresence_daily_scene_id_analytics_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."analytics_scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_dirty_hours" ADD CONSTRAINT "analytics_dirty_hours_scene_id_analytics_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."analytics_scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_events" ADD CONSTRAINT "analytics_events_scene_id_analytics_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."analytics_scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_heatmap_daily" ADD CONSTRAINT "analytics_heatmap_daily_scene_id_analytics_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."analytics_scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_positions" ADD CONSTRAINT "analytics_positions_scene_id_analytics_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."analytics_scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_rollup_hourly" ADD CONSTRAINT "analytics_rollup_hourly_scene_id_analytics_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."analytics_scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_scenes" ADD CONSTRAINT "analytics_scenes_claimed_by_user_id_users_id_fk" FOREIGN KEY ("claimed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_scenes" ADD CONSTRAINT "analytics_scenes_virvi_scene_id_scenes_id_fk" FOREIGN KEY ("virvi_scene_id") REFERENCES "public"."scenes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "analytics_sessions" ADD CONSTRAINT "analytics_sessions_scene_id_analytics_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."analytics_scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "api_keys" ADD CONSTRAINT "api_keys_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_attest_challenges" ADD CONSTRAINT "app_attest_challenges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "app_attest_keys" ADD CONSTRAINT "app_attest_keys_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ar_adjustments" ADD CONSTRAINT "ar_adjustments_space_id_ar_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."ar_spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ar_adjustments" ADD CONSTRAINT "ar_adjustments_instance_id_scene_element_instances_id_fk" FOREIGN KEY ("instance_id") REFERENCES "public"."scene_element_instances"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ar_devices" ADD CONSTRAINT "ar_devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ar_floors" ADD CONSTRAINT "ar_floors_space_id_ar_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."ar_spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ar_markers" ADD CONSTRAINT "ar_markers_floor_id_ar_floors_id_fk" FOREIGN KEY ("floor_id") REFERENCES "public"."ar_floors"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ar_reports" ADD CONSTRAINT "ar_reports_space_id_ar_spaces_id_fk" FOREIGN KEY ("space_id") REFERENCES "public"."ar_spaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ar_spaces" ADD CONSTRAINT "ar_spaces_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_library_items" ADD CONSTRAINT "asset_library_items_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_library_items" ADD CONSTRAINT "asset_library_items_pack_id_catalog_packs_id_fk" FOREIGN KEY ("pack_id") REFERENCES "public"."catalog_packs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_reports" ADD CONSTRAINT "asset_reports_asset_item_id_asset_library_items_id_fk" FOREIGN KEY ("asset_item_id") REFERENCES "public"."asset_library_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_reports" ADD CONSTRAINT "asset_reports_reporter_id_users_id_fk" FOREIGN KEY ("reporter_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_actions" ADD CONSTRAINT "assistant_actions_conversation_id_assistant_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."assistant_conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_actions" ADD CONSTRAINT "assistant_actions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_conversations" ADD CONSTRAINT "assistant_conversations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_messages" ADD CONSTRAINT "assistant_messages_conversation_id_assistant_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."assistant_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_shows" ADD CONSTRAINT "assistant_shows_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_shows" ADD CONSTRAINT "assistant_shows_conversation_id_assistant_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."assistant_conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_shows" ADD CONSTRAINT "assistant_shows_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assistant_usage" ADD CONSTRAINT "assistant_usage_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_handoff_codes" ADD CONSTRAINT "auth_handoff_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_handoff_codes" ADD CONSTRAINT "auth_handoff_codes_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "auth_handoff_codes" ADD CONSTRAINT "auth_handoff_codes_location_id_analytics_scenes_id_fk" FOREIGN KEY ("location_id") REFERENCES "public"."analytics_scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_arcs" ADD CONSTRAINT "beat_arcs_beat_id_beats_id_fk" FOREIGN KEY ("beat_id") REFERENCES "public"."beats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_claims" ADD CONSTRAINT "beat_claims_beat_id_beats_id_fk" FOREIGN KEY ("beat_id") REFERENCES "public"."beats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_claims" ADD CONSTRAINT "beat_claims_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_claims" ADD CONSTRAINT "beat_claims_scanned_by_users_id_fk" FOREIGN KEY ("scanned_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_claims" ADD CONSTRAINT "beat_claims_batch_id_beat_mint_batches_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."beat_mint_batches"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_contracts" ADD CONSTRAINT "beat_contracts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_mint_batches" ADD CONSTRAINT "beat_mint_batches_beat_id_beats_id_fk" FOREIGN KEY ("beat_id") REFERENCES "public"."beats"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_network_claims" ADD CONSTRAINT "beat_network_claims_beat_id_beats_id_fk" FOREIGN KEY ("beat_id") REFERENCES "public"."beats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_payments" ADD CONSTRAINT "beat_payments_beat_id_beats_id_fk" FOREIGN KEY ("beat_id") REFERENCES "public"."beats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_payments" ADD CONSTRAINT "beat_payments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_reissue_files" ADD CONSTRAINT "beat_reissue_files_request_id_beat_reissue_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."beat_reissue_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_reissue_items" ADD CONSTRAINT "beat_reissue_items_request_id_beat_reissue_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."beat_reissue_requests"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_reissue_items" ADD CONSTRAINT "beat_reissue_items_file_id_beat_reissue_files_id_fk" FOREIGN KEY ("file_id") REFERENCES "public"."beat_reissue_files"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_reissue_items" ADD CONSTRAINT "beat_reissue_items_claim_id_beat_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."beat_claims"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_reissue_items" ADD CONSTRAINT "beat_reissue_items_beat_id_beats_id_fk" FOREIGN KEY ("beat_id") REFERENCES "public"."beats"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_reissue_requests" ADD CONSTRAINT "beat_reissue_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_reissue_requests" ADD CONSTRAINT "beat_reissue_requests_reviewer_user_id_users_id_fk" FOREIGN KEY ("reviewer_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_scenes" ADD CONSTRAINT "beat_scenes_beat_id_beats_id_fk" FOREIGN KEY ("beat_id") REFERENCES "public"."beats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_scenes" ADD CONSTRAINT "beat_scenes_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beat_tracking_gaps" ADD CONSTRAINT "beat_tracking_gaps_beat_id_beats_id_fk" FOREIGN KEY ("beat_id") REFERENCES "public"."beats"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beats" ADD CONSTRAINT "beats_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beats" ADD CONSTRAINT "beats_image_media_id_media_assets_id_fk" FOREIGN KEY ("image_media_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beats" ADD CONSTRAINT "beats_payment_id_beat_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."beat_payments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beats" ADD CONSTRAINT "beats_custom_contract_id_beat_contracts_id_fk" FOREIGN KEY ("custom_contract_id") REFERENCES "public"."beat_contracts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_venue_id_venues_id_fk" FOREIGN KEY ("venue_id") REFERENCES "public"."venues"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_renter_user_id_users_id_fk" FOREIGN KEY ("renter_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bookings" ADD CONSTRAINT "bookings_booking_preset_id_scene_presets_id_fk" FOREIGN KEY ("booking_preset_id") REFERENCES "public"."scene_presets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_streams" ADD CONSTRAINT "community_streams_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_streams" ADD CONSTRAINT "community_streams_streaming_server_id_streaming_servers_id_fk" FOREIGN KEY ("streaming_server_id") REFERENCES "public"."streaming_servers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_streams" ADD CONSTRAINT "community_streams_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creator_vaults" ADD CONSTRAINT "creator_vaults_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dcl_stream_states" ADD CONSTRAINT "dcl_stream_states_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dcl_world_destinations" ADD CONSTRAINT "dcl_world_destinations_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dcl_world_destinations" ADD CONSTRAINT "dcl_world_destinations_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dcl_world_destinations" ADD CONSTRAINT "dcl_world_destinations_pending_import_id_scene_imports_id_fk" FOREIGN KEY ("pending_import_id") REFERENCES "public"."scene_imports"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "email_verification_tokens" ADD CONSTRAINT "email_verification_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "error_events" ADD CONSTRAINT "error_events_signature_id_error_signatures_id_fk" FOREIGN KEY ("signature_id") REFERENCES "public"."error_signatures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "error_hourly" ADD CONSTRAINT "error_hourly_signature_id_error_signatures_id_fk" FOREIGN KEY ("signature_id") REFERENCES "public"."error_signatures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "error_hourly_dims" ADD CONSTRAINT "error_hourly_dims_signature_id_error_signatures_id_fk" FOREIGN KEY ("signature_id") REFERENCES "public"."error_signatures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "error_hourly_users" ADD CONSTRAINT "error_hourly_users_signature_id_error_signatures_id_fk" FOREIGN KEY ("signature_id") REFERENCES "public"."error_signatures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "error_prompt_known" ADD CONSTRAINT "error_prompt_known_signature_id_error_signatures_id_fk" FOREIGN KEY ("signature_id") REFERENCES "public"."error_signatures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "error_prompt_state" ADD CONSTRAINT "error_prompt_state_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "error_reports" ADD CONSTRAINT "error_reports_signature_id_error_signatures_id_fk" FOREIGN KEY ("signature_id") REFERENCES "public"."error_signatures"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "error_reports" ADD CONSTRAINT "error_reports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_external_links" ADD CONSTRAINT "event_external_links_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_external_links" ADD CONSTRAINT "event_external_links_external_event_id_external_events_id_fk" FOREIGN KEY ("external_event_id") REFERENCES "public"."external_events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_feeds" ADD CONSTRAINT "event_feeds_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_giveaway_links" ADD CONSTRAINT "event_giveaway_links_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_giveaway_links" ADD CONSTRAINT "event_giveaway_links_giveaway_id_giveaways_id_fk" FOREIGN KEY ("giveaway_id") REFERENCES "public"."giveaways"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_scene_links" ADD CONSTRAINT "event_scene_links_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_scene_links" ADD CONSTRAINT "event_scene_links_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "external_events" ADD CONSTRAINT "external_events_feed_id_event_feeds_id_fk" FOREIGN KEY ("feed_id") REFERENCES "public"."event_feeds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "giveaway_claim_mints" ADD CONSTRAINT "giveaway_claim_mints_claim_id_giveaway_claims_id_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."giveaway_claims"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "giveaway_claim_mints" ADD CONSTRAINT "giveaway_claim_mints_tx_id_giveaway_txs_id_fk" FOREIGN KEY ("tx_id") REFERENCES "public"."giveaway_txs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "giveaway_claims" ADD CONSTRAINT "giveaway_claims_giveaway_id_giveaways_id_fk" FOREIGN KEY ("giveaway_id") REFERENCES "public"."giveaways"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "giveaway_claims" ADD CONSTRAINT "giveaway_claims_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "giveaway_items" ADD CONSTRAINT "giveaway_items_giveaway_id_giveaways_id_fk" FOREIGN KEY ("giveaway_id") REFERENCES "public"."giveaways"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "giveaway_scenes" ADD CONSTRAINT "giveaway_scenes_giveaway_id_giveaways_id_fk" FOREIGN KEY ("giveaway_id") REFERENCES "public"."giveaways"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "giveaway_scenes" ADD CONSTRAINT "giveaway_scenes_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "giveaway_txs" ADD CONSTRAINT "giveaway_txs_giveaway_id_giveaways_id_fk" FOREIGN KEY ("giveaway_id") REFERENCES "public"."giveaways"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "giveaways" ADD CONSTRAINT "giveaways_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "giveaways" ADD CONSTRAINT "giveaways_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hyperfy_pairings" ADD CONSTRAINT "hyperfy_pairings_world_id_hyperfy_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."hyperfy_worlds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hyperfy_pairings" ADD CONSTRAINT "hyperfy_pairings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hyperfy_worlds" ADD CONSTRAINT "hyperfy_worlds_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hyperfy_worlds" ADD CONSTRAINT "hyperfy_worlds_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identities" ADD CONSTRAINT "identities_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_attestations" ADD CONSTRAINT "identity_attestations_attester_identity_id_identities_id_fk" FOREIGN KEY ("attester_identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_attestations" ADD CONSTRAINT "identity_attestations_subject_identity_id_identities_id_fk" FOREIGN KEY ("subject_identity_id") REFERENCES "public"."identities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_bindings" ADD CONSTRAINT "identity_bindings_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_bindings" ADD CONSTRAINT "identity_bindings_authorized_by_credential_id_identity_credentials_id_fk" FOREIGN KEY ("authorized_by_credential_id") REFERENCES "public"."identity_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_bindings" ADD CONSTRAINT "identity_bindings_revoked_by_credential_id_identity_credentials_id_fk" FOREIGN KEY ("revoked_by_credential_id") REFERENCES "public"."identity_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_challenges" ADD CONSTRAINT "identity_challenges_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_challenges" ADD CONSTRAINT "identity_challenges_fulfilled_by_credential_id_identity_credentials_id_fk" FOREIGN KEY ("fulfilled_by_credential_id") REFERENCES "public"."identity_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_credentials" ADD CONSTRAINT "identity_credentials_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_delegations" ADD CONSTRAINT "identity_delegations_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_delegations" ADD CONSTRAINT "identity_delegations_issuer_credential_id_identity_credentials_id_fk" FOREIGN KEY ("issuer_credential_id") REFERENCES "public"."identity_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_delegations" ADD CONSTRAINT "identity_delegations_revoked_by_credential_id_identity_credentials_id_fk" FOREIGN KEY ("revoked_by_credential_id") REFERENCES "public"."identity_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_guardian_approvals" ADD CONSTRAINT "identity_guardian_approvals_guardian_set_id_identity_guardian_sets_id_fk" FOREIGN KEY ("guardian_set_id") REFERENCES "public"."identity_guardian_sets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_guardian_approvals" ADD CONSTRAINT "identity_guardian_approvals_subject_identity_id_identities_id_fk" FOREIGN KEY ("subject_identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_guardian_objections" ADD CONSTRAINT "identity_guardian_objections_subject_identity_id_identities_id_fk" FOREIGN KEY ("subject_identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_guardian_sets" ADD CONSTRAINT "identity_guardian_sets_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_org_audit_events" ADD CONSTRAINT "identity_org_audit_events_org_identity_id_identities_id_fk" FOREIGN KEY ("org_identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_org_authorizations" ADD CONSTRAINT "identity_org_authorizations_org_identity_id_identities_id_fk" FOREIGN KEY ("org_identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_org_authorizations" ADD CONSTRAINT "identity_org_authorizations_member_identity_id_identities_id_fk" FOREIGN KEY ("member_identity_id") REFERENCES "public"."identities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_proof_artifacts" ADD CONSTRAINT "identity_proof_artifacts_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_recovery_methods" ADD CONSTRAINT "identity_recovery_methods_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_recovery_methods" ADD CONSTRAINT "identity_recovery_methods_authorized_by_credential_id_identity_credentials_id_fk" FOREIGN KEY ("authorized_by_credential_id") REFERENCES "public"."identity_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_recovery_methods" ADD CONSTRAINT "identity_recovery_methods_revoked_by_credential_id_identity_credentials_id_fk" FOREIGN KEY ("revoked_by_credential_id") REFERENCES "public"."identity_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_recovery_requests" ADD CONSTRAINT "identity_recovery_requests_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_recovery_requests" ADD CONSTRAINT "identity_recovery_requests_recovery_method_id_identity_recovery_methods_id_fk" FOREIGN KEY ("recovery_method_id") REFERENCES "public"."identity_recovery_methods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_recovery_requests" ADD CONSTRAINT "identity_recovery_requests_initiated_by_user_id_users_id_fk" FOREIGN KEY ("initiated_by_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_recovery_requests" ADD CONSTRAINT "identity_recovery_requests_objected_by_credential_id_identity_credentials_id_fk" FOREIGN KEY ("objected_by_credential_id") REFERENCES "public"."identity_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_recovery_requests" ADD CONSTRAINT "identity_recovery_requests_enrolled_credential_id_identity_credentials_id_fk" FOREIGN KEY ("enrolled_credential_id") REFERENCES "public"."identity_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_security_events" ADD CONSTRAINT "identity_security_events_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_security_events" ADD CONSTRAINT "identity_security_events_actor_credential_id_identity_credentials_id_fk" FOREIGN KEY ("actor_credential_id") REFERENCES "public"."identity_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_security_events" ADD CONSTRAINT "identity_security_events_target_credential_id_identity_credentials_id_fk" FOREIGN KEY ("target_credential_id") REFERENCES "public"."identity_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_security_policies" ADD CONSTRAINT "identity_security_policies_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_security_policies" ADD CONSTRAINT "identity_security_policies_updated_by_credential_id_identity_credentials_id_fk" FOREIGN KEY ("updated_by_credential_id") REFERENCES "public"."identity_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_webauthn_ceremonies" ADD CONSTRAINT "identity_webauthn_ceremonies_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_webauthn_ceremonies" ADD CONSTRAINT "identity_webauthn_ceremonies_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instance_branding" ADD CONSTRAINT "instance_branding_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_setups" ADD CONSTRAINT "location_setups_analytics_scene_id_analytics_scenes_id_fk" FOREIGN KEY ("analytics_scene_id") REFERENCES "public"."analytics_scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_setups" ADD CONSTRAINT "location_setups_virvi_scene_id_scenes_id_fk" FOREIGN KEY ("virvi_scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "location_setups" ADD CONSTRAINT "location_setups_host_user_id_users_id_fk" FOREIGN KEY ("host_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_calls" ADD CONSTRAINT "mcp_calls_api_key_id_api_keys_id_fk" FOREIGN KEY ("api_key_id") REFERENCES "public"."api_keys"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_calls" ADD CONSTRAINT "mcp_calls_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_captions" ADD CONSTRAINT "media_captions_media_id_media_assets_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_actions" ADD CONSTRAINT "moderation_actions_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_appeals" ADD CONSTRAINT "moderation_appeals_asset_item_id_asset_library_items_id_fk" FOREIGN KEY ("asset_item_id") REFERENCES "public"."asset_library_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "moderation_appeals" ADD CONSTRAINT "moderation_appeals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification_settings" ADD CONSTRAINT "notification_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_codes" ADD CONSTRAINT "oauth_codes_client_id_oauth_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_codes" ADD CONSTRAINT "oauth_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_mic_messages" ADD CONSTRAINT "open_mic_messages_session_id_open_mic_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."open_mic_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_mic_messages" ADD CONSTRAINT "open_mic_messages_slot_id_open_mic_slots_id_fk" FOREIGN KEY ("slot_id") REFERENCES "public"."open_mic_slots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_mic_messages" ADD CONSTRAINT "open_mic_messages_sender_user_id_users_id_fk" FOREIGN KEY ("sender_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_mic_series" ADD CONSTRAINT "open_mic_series_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_mic_series" ADD CONSTRAINT "open_mic_series_venue_id_venues_id_fk" FOREIGN KEY ("venue_id") REFERENCES "public"."venues"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_mic_series" ADD CONSTRAINT "open_mic_series_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_mic_sessions" ADD CONSTRAINT "open_mic_sessions_series_id_open_mic_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."open_mic_series"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_mic_sessions" ADD CONSTRAINT "open_mic_sessions_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_mic_sessions" ADD CONSTRAINT "open_mic_sessions_venue_id_venues_id_fk" FOREIGN KEY ("venue_id") REFERENCES "public"."venues"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_mic_sessions" ADD CONSTRAINT "open_mic_sessions_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_mic_sessions" ADD CONSTRAINT "open_mic_sessions_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_mic_slots" ADD CONSTRAINT "open_mic_slots_session_id_open_mic_sessions_id_fk" FOREIGN KEY ("session_id") REFERENCES "public"."open_mic_sessions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "open_mic_slots" ADD CONSTRAINT "open_mic_slots_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_invites" ADD CONSTRAINT "org_invites_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_invites" ADD CONSTRAINT "org_invites_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_members" ADD CONSTRAINT "org_members_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_members" ADD CONSTRAINT "org_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "password_reset_tokens" ADD CONSTRAINT "password_reset_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_callbacks" ADD CONSTRAINT "platform_callbacks_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "privacy_decisions" ADD CONSTRAINT "privacy_decisions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_sponsorships" ADD CONSTRAINT "project_sponsorships_applicant_user_id_users_id_fk" FOREIGN KEY ("applicant_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_sponsorships" ADD CONSTRAINT "project_sponsorships_studio_design_id_studio_designs_id_fk" FOREIGN KEY ("studio_design_id") REFERENCES "public"."studio_designs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_sponsorships" ADD CONSTRAINT "project_sponsorships_sponsor_user_id_users_id_fk" FOREIGN KEY ("sponsor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_sponsorships" ADD CONSTRAINT "project_sponsorships_split_contract_id_split_contracts_id_fk" FOREIGN KEY ("split_contract_id") REFERENCES "public"."split_contracts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raffle_draws" ADD CONSTRAINT "raffle_draws_raffle_id_raffles_id_fk" FOREIGN KEY ("raffle_id") REFERENCES "public"."raffles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raffle_draws" ADD CONSTRAINT "raffle_draws_drawn_by_users_id_fk" FOREIGN KEY ("drawn_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raffle_entries" ADD CONSTRAINT "raffle_entries_raffle_id_raffles_id_fk" FOREIGN KEY ("raffle_id") REFERENCES "public"."raffles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raffle_entries" ADD CONSTRAINT "raffle_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raffle_snapshots" ADD CONSTRAINT "raffle_snapshots_raffle_id_raffles_id_fk" FOREIGN KEY ("raffle_id") REFERENCES "public"."raffles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raffles" ADD CONSTRAINT "raffles_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "raffles" ADD CONSTRAINT "raffles_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_scans" ADD CONSTRAINT "room_scans_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_sets" ADD CONSTRAINT "room_sets_scan_id_room_scans_id_fk" FOREIGN KEY ("scan_id") REFERENCES "public"."room_scans"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_sets" ADD CONSTRAINT "room_sets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_sets" ADD CONSTRAINT "room_sets_scene_element_id_scene_elements_id_fk" FOREIGN KEY ("scene_element_id") REFERENCES "public"."scene_elements"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "room_sets" ADD CONSTRAINT "room_sets_asset_item_id_asset_library_items_id_fk" FOREIGN KEY ("asset_item_id") REFERENCES "public"."asset_library_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_activity" ADD CONSTRAINT "scene_activity_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_activity" ADD CONSTRAINT "scene_activity_actor_user_id_users_id_fk" FOREIGN KEY ("actor_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_code_previews" ADD CONSTRAINT "scene_code_previews_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_code_previews" ADD CONSTRAINT "scene_code_previews_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_code_versions" ADD CONSTRAINT "scene_code_versions_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_code_versions" ADD CONSTRAINT "scene_code_versions_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_collaborators" ADD CONSTRAINT "scene_collaborators_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_collaborators" ADD CONSTRAINT "scene_collaborators_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_deployments" ADD CONSTRAINT "scene_deployments_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_deployments" ADD CONSTRAINT "scene_deployments_deployed_by_users_id_fk" FOREIGN KEY ("deployed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_deployments" ADD CONSTRAINT "scene_deployments_destination_id_dcl_world_destinations_id_fk" FOREIGN KEY ("destination_id") REFERENCES "public"."dcl_world_destinations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_element_instances" ADD CONSTRAINT "scene_element_instances_element_id_scene_elements_id_fk" FOREIGN KEY ("element_id") REFERENCES "public"."scene_elements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_elements" ADD CONSTRAINT "scene_elements_preset_id_scene_presets_id_fk" FOREIGN KEY ("preset_id") REFERENCES "public"."scene_presets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_imports" ADD CONSTRAINT "scene_imports_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_imports" ADD CONSTRAINT "scene_imports_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_imports" ADD CONSTRAINT "scene_imports_destination_id_dcl_world_destinations_id_fk" FOREIGN KEY ("destination_id") REFERENCES "public"."dcl_world_destinations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_imports" ADD CONSTRAINT "scene_imports_deployment_id_scene_deployments_id_fk" FOREIGN KEY ("deployment_id") REFERENCES "public"."scene_deployments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_library" ADD CONSTRAINT "scene_library_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_library" ADD CONSTRAINT "scene_library_media_asset_id_media_assets_id_fk" FOREIGN KEY ("media_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_library" ADD CONSTRAINT "scene_library_asset_item_id_asset_library_items_id_fk" FOREIGN KEY ("asset_item_id") REFERENCES "public"."asset_library_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_library" ADD CONSTRAINT "scene_library_added_by_users_id_fk" FOREIGN KEY ("added_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_library" ADD CONSTRAINT "scene_library_booking_id_bookings_id_fk" FOREIGN KEY ("booking_id") REFERENCES "public"."bookings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_preset_schedule_runs" ADD CONSTRAINT "scene_preset_schedule_runs_schedule_id_scene_preset_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."scene_preset_schedules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_preset_schedule_runs" ADD CONSTRAINT "scene_preset_schedule_runs_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_preset_schedule_runs" ADD CONSTRAINT "scene_preset_schedule_runs_previous_preset_id_scene_presets_id_fk" FOREIGN KEY ("previous_preset_id") REFERENCES "public"."scene_presets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_preset_schedules" ADD CONSTRAINT "scene_preset_schedules_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_preset_schedules" ADD CONSTRAINT "scene_preset_schedules_preset_id_scene_presets_id_fk" FOREIGN KEY ("preset_id") REFERENCES "public"."scene_presets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_preset_schedules" ADD CONSTRAINT "scene_preset_schedules_return_to_preset_id_scene_presets_id_fk" FOREIGN KEY ("return_to_preset_id") REFERENCES "public"."scene_presets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_preset_schedules" ADD CONSTRAINT "scene_preset_schedules_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_preset_schedules" ADD CONSTRAINT "scene_preset_schedules_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_presets" ADD CONSTRAINT "scene_presets_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_removals" ADD CONSTRAINT "scene_removals_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_removals" ADD CONSTRAINT "scene_removals_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_roles" ADD CONSTRAINT "scene_roles_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_roles" ADD CONSTRAINT "scene_roles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_roles" ADD CONSTRAINT "scene_roles_granted_by_user_id_users_id_fk" FOREIGN KEY ("granted_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_rules" ADD CONSTRAINT "scene_rules_preset_id_scene_presets_id_fk" FOREIGN KEY ("preset_id") REFERENCES "public"."scene_presets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scene_state" ADD CONSTRAINT "scene_state_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scenes" ADD CONSTRAINT "scenes_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scenes" ADD CONSTRAINT "scenes_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scenes" ADD CONSTRAINT "scenes_deleted_by_users_id_fk" FOREIGN KEY ("deleted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "screen_showings" ADD CONSTRAINT "screen_showings_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "screen_showings" ADD CONSTRAINT "screen_showings_element_id_scene_elements_id_fk" FOREIGN KEY ("element_id") REFERENCES "public"."scene_elements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "screen_showings" ADD CONSTRAINT "screen_showings_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "screen_showings" ADD CONSTRAINT "screen_showings_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "split_contract_payments" ADD CONSTRAINT "split_contract_payments_contract_id_split_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."split_contracts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "split_contract_payments" ADD CONSTRAINT "split_contract_payments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "split_contract_recipients" ADD CONSTRAINT "split_contract_recipients_contract_id_split_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."split_contracts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "split_contract_shares" ADD CONSTRAINT "split_contract_shares_contract_id_split_contracts_id_fk" FOREIGN KEY ("contract_id") REFERENCES "public"."split_contracts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "split_contract_shares" ADD CONSTRAINT "split_contract_shares_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "split_contract_shares" ADD CONSTRAINT "split_contract_shares_granted_by_user_id_users_id_fk" FOREIGN KEY ("granted_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "split_contracts" ADD CONSTRAINT "split_contracts_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_incident_updates" ADD CONSTRAINT "status_incident_updates_incident_id_status_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."status_incidents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_incident_updates" ADD CONSTRAINT "status_incident_updates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "status_incidents" ADD CONSTRAINT "status_incidents_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "streaming_servers" ADD CONSTRAINT "streaming_servers_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "streaming_servers" ADD CONSTRAINT "streaming_servers_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "streaming_servers" ADD CONSTRAINT "streaming_servers_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "streaming_sessions" ADD CONSTRAINT "streaming_sessions_server_id_streaming_servers_id_fk" FOREIGN KEY ("server_id") REFERENCES "public"."streaming_servers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_credit_ledger" ADD CONSTRAINT "studio_credit_ledger_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_credits" ADD CONSTRAINT "studio_credits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_design_invites" ADD CONSTRAINT "studio_design_invites_design_id_studio_designs_id_fk" FOREIGN KEY ("design_id") REFERENCES "public"."studio_designs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_design_invites" ADD CONSTRAINT "studio_design_invites_invited_by_users_id_fk" FOREIGN KEY ("invited_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_design_invites" ADD CONSTRAINT "studio_design_invites_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_design_members" ADD CONSTRAINT "studio_design_members_design_id_studio_designs_id_fk" FOREIGN KEY ("design_id") REFERENCES "public"."studio_designs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_design_members" ADD CONSTRAINT "studio_design_members_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_designs" ADD CONSTRAINT "studio_designs_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_emote_checks" ADD CONSTRAINT "studio_emote_checks_design_id_studio_designs_id_fk" FOREIGN KEY ("design_id") REFERENCES "public"."studio_designs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_entitlements" ADD CONSTRAINT "studio_entitlements_revision_id_studio_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."studio_revisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_entitlements" ADD CONSTRAINT "studio_entitlements_payment_id_studio_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."studio_payments"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_entitlements" ADD CONSTRAINT "studio_entitlements_design_id_studio_designs_id_fk" FOREIGN KEY ("design_id") REFERENCES "public"."studio_designs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_finalize_credits" ADD CONSTRAINT "studio_finalize_credits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_flags" ADD CONSTRAINT "studio_flags_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_gift_codes" ADD CONSTRAINT "studio_gift_codes_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_gift_redemptions" ADD CONSTRAINT "studio_gift_redemptions_code_id_studio_gift_codes_id_fk" FOREIGN KEY ("code_id") REFERENCES "public"."studio_gift_codes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_gift_redemptions" ADD CONSTRAINT "studio_gift_redemptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_help_requests" ADD CONSTRAINT "studio_help_requests_design_id_studio_designs_id_fk" FOREIGN KEY ("design_id") REFERENCES "public"."studio_designs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_help_requests" ADD CONSTRAINT "studio_help_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_idea_uses" ADD CONSTRAINT "studio_idea_uses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_idea_uses" ADD CONSTRAINT "studio_idea_uses_design_id_studio_designs_id_fk" FOREIGN KEY ("design_id") REFERENCES "public"."studio_designs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_jobs" ADD CONSTRAINT "studio_jobs_design_id_studio_designs_id_fk" FOREIGN KEY ("design_id") REFERENCES "public"."studio_designs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_mana_refunds" ADD CONSTRAINT "studio_mana_refunds_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_mana_refunds" ADD CONSTRAINT "studio_mana_refunds_report_id_studio_mistake_reports_id_fk" FOREIGN KEY ("report_id") REFERENCES "public"."studio_mistake_reports"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_mana_transfers" ADD CONSTRAINT "studio_mana_transfers_payment_id_studio_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."studio_payments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_messages" ADD CONSTRAINT "studio_messages_design_id_studio_designs_id_fk" FOREIGN KEY ("design_id") REFERENCES "public"."studio_designs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_mistake_reports" ADD CONSTRAINT "studio_mistake_reports_entitlement_id_studio_entitlements_id_fk" FOREIGN KEY ("entitlement_id") REFERENCES "public"."studio_entitlements"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_pauses" ADD CONSTRAINT "studio_pauses_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_payments" ADD CONSTRAINT "studio_payments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_payments" ADD CONSTRAINT "studio_payments_design_id_studio_designs_id_fk" FOREIGN KEY ("design_id") REFERENCES "public"."studio_designs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_pieces" ADD CONSTRAINT "studio_pieces_design_id_studio_designs_id_fk" FOREIGN KEY ("design_id") REFERENCES "public"."studio_designs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_prompt_credits" ADD CONSTRAINT "studio_prompt_credits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_ratings" ADD CONSTRAINT "studio_ratings_job_id_studio_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."studio_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_ratings" ADD CONSTRAINT "studio_ratings_design_id_studio_designs_id_fk" FOREIGN KEY ("design_id") REFERENCES "public"."studio_designs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_ratings" ADD CONSTRAINT "studio_ratings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_renders" ADD CONSTRAINT "studio_renders_revision_id_studio_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."studio_revisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_revisions" ADD CONSTRAINT "studio_revisions_piece_id_studio_pieces_id_fk" FOREIGN KEY ("piece_id") REFERENCES "public"."studio_pieces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_scope_events" ADD CONSTRAINT "studio_scope_events_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_scope_events" ADD CONSTRAINT "studio_scope_events_design_id_studio_designs_id_fk" FOREIGN KEY ("design_id") REFERENCES "public"."studio_designs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_set_renders" ADD CONSTRAINT "studio_set_renders_design_id_studio_designs_id_fk" FOREIGN KEY ("design_id") REFERENCES "public"."studio_designs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_uploads" ADD CONSTRAINT "studio_uploads_design_id_studio_designs_id_fk" FOREIGN KEY ("design_id") REFERENCES "public"."studio_designs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_usage_days" ADD CONSTRAINT "studio_usage_days_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "terms_acceptances" ADD CONSTRAINT "terms_acceptances_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_ledger_events" ADD CONSTRAINT "trust_ledger_events_from_identity_id_identities_id_fk" FOREIGN KEY ("from_identity_id") REFERENCES "public"."identities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_ledger_events" ADD CONSTRAINT "trust_ledger_events_to_identity_id_identities_id_fk" FOREIGN KEY ("to_identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trust_profiles" ADD CONSTRAINT "trust_profiles_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_tokens" ADD CONSTRAINT "upload_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "upload_tokens" ADD CONSTRAINT "upload_tokens_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_auth_methods" ADD CONSTRAINT "user_auth_methods_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venues" ADD CONSTRAINT "venues_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venues" ADD CONSTRAINT "venues_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "venues" ADD CONSTRAINT "venues_default_preset_id_scene_presets_id_fk" FOREIGN KEY ("default_preset_id") REFERENCES "public"."scene_presets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_blocks" ADD CONSTRAINT "wallet_blocks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_blocks" ADD CONSTRAINT "wallet_blocks_request_id_beat_reissue_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."beat_reissue_requests"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_blocks" ADD CONSTRAINT "wallet_blocks_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_webhook_id_webhooks_id_fk" FOREIGN KEY ("webhook_id") REFERENCES "public"."webhooks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webhooks" ADD CONSTRAINT "webhooks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "welcome_back_invites" ADD CONSTRAINT "welcome_back_invites_redeemed_by_user_id_users_id_fk" FOREIGN KEY ("redeemed_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "welcome_back_invites" ADD CONSTRAINT "welcome_back_invites_summit_signup_id_summit_signups_id_fk" FOREIGN KEY ("summit_signup_id") REFERENCES "public"."summit_signups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "welcome_back_invites" ADD CONSTRAINT "welcome_back_invites_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "whats_on_hidden" ADD CONSTRAINT "whats_on_hidden_hidden_by_users_id_fk" FOREIGN KEY ("hidden_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "access_grants_booking_wallet_uq" ON "access_grants" USING btree ("booking_id","wallet_address");--> statement-breakpoint
CREATE UNIQUE INDEX "access_grants_booking_user_uq" ON "access_grants" USING btree ("booking_id","user_id");--> statement-breakpoint
CREATE INDEX "access_grants_scene_wallet_idx" ON "access_grants" USING btree ("scene_id","wallet_address");--> statement-breakpoint
CREATE INDEX "access_grants_scene_user_idx" ON "access_grants" USING btree ("scene_id","user_id");--> statement-breakpoint
CREATE INDEX "account_wallet_events_user_idx" ON "account_wallet_events" USING btree ("user_id","at");--> statement-breakpoint
CREATE UNIQUE INDEX "ad_events_unique_space_view" ON "ad_events" USING btree ("ad_id","element_id","level","day","viewer_key");--> statement-breakpoint
CREATE INDEX "ad_events_ad_day_idx" ON "ad_events" USING btree ("ad_id","day");--> statement-breakpoint
CREATE INDEX "ad_reviews_ad_idx" ON "ad_reviews" USING btree ("ad_id","created_at");--> statement-breakpoint
CREATE INDEX "admin_cost_entries_category_idx" ON "admin_cost_entries" USING btree ("category");--> statement-breakpoint
CREATE INDEX "admin_cost_entries_active_start_idx" ON "admin_cost_entries" USING btree ("active","start_month");--> statement-breakpoint
CREATE INDEX "analytics_consents_subject_idx" ON "analytics_consents" USING btree ("subject_hash","version","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "analytics_events_session_seq_uq" ON "analytics_events" USING btree ("session_id","seq");--> statement-breakpoint
CREATE INDEX "analytics_events_scene_time_idx" ON "analytics_events" USING btree ("scene_id","occurred_at");--> statement-breakpoint
CREATE UNIQUE INDEX "analytics_heatmap_daily_cell_uq" ON "analytics_heatmap_daily" USING btree ("scene_id","day","cell_x","cell_z","cell_y");--> statement-breakpoint
CREATE UNIQUE INDEX "analytics_positions_session_seq_uq" ON "analytics_positions" USING btree ("session_id","seq");--> statement-breakpoint
CREATE INDEX "analytics_positions_scene_time_idx" ON "analytics_positions" USING btree ("scene_id","occurred_at");--> statement-breakpoint
CREATE INDEX "analytics_scenes_virvi_scene_idx" ON "analytics_scenes" USING btree ("virvi_scene_id");--> statement-breakpoint
CREATE INDEX "analytics_scenes_claimer_idx" ON "analytics_scenes" USING btree ("claimed_by_user_id");--> statement-breakpoint
CREATE INDEX "analytics_scenes_last_activity_idx" ON "analytics_scenes" USING btree ("last_activity_at");--> statement-breakpoint
CREATE INDEX "analytics_sessions_scene_started_idx" ON "analytics_sessions" USING btree ("scene_id","started_at");--> statement-breakpoint
CREATE INDEX "analytics_sessions_scene_seen_idx" ON "analytics_sessions" USING btree ("scene_id","last_seen_at");--> statement-breakpoint
CREATE INDEX "analytics_sessions_scene_visitor_idx" ON "analytics_sessions" USING btree ("scene_id","visitor_hash");--> statement-breakpoint
CREATE INDEX "analytics_sessions_open_seen_idx" ON "analytics_sessions" USING btree ("last_seen_at") WHERE ended_at is null;--> statement-breakpoint
CREATE INDEX "app_launch_signups_created_idx" ON "app_launch_signups" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ar_adjustments_space_instance_unique" ON "ar_adjustments" USING btree ("space_id","instance_id");--> statement-breakpoint
CREATE INDEX "ar_devices_user_idx" ON "ar_devices" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "ar_floors_space_idx" ON "ar_floors" USING btree ("space_id");--> statement-breakpoint
CREATE INDEX "ar_markers_floor_idx" ON "ar_markers" USING btree ("floor_id");--> statement-breakpoint
CREATE INDEX "ar_reports_status_idx" ON "ar_reports" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "ar_spaces_scene_idx" ON "ar_spaces" USING btree ("scene_id");--> statement-breakpoint
CREATE UNIQUE INDEX "asset_library_items_pack_ref" ON "asset_library_items" USING btree ("pack_id","source_ref");--> statement-breakpoint
CREATE INDEX "asset_library_items_content_hash_idx" ON "asset_library_items" USING btree ("content_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "asset_reports_open_uq" ON "asset_reports" USING btree ("asset_item_id","reporter_id") WHERE "asset_reports"."status" = 'open';--> statement-breakpoint
CREATE INDEX "asset_reports_status_idx" ON "asset_reports" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "assistant_actions_user_idx" ON "assistant_actions" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "assistant_actions_plan_idx" ON "assistant_actions" USING btree ("plan_id");--> statement-breakpoint
CREATE INDEX "assistant_conversations_user_idx" ON "assistant_conversations" USING btree ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "assistant_messages_conversation_idx" ON "assistant_messages" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "assistant_shows_user_idx" ON "assistant_shows" USING btree ("user_id","updated_at");--> statement-breakpoint
CREATE INDEX "assistant_shows_event_idx" ON "assistant_shows" USING btree ("event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "beat_claims_beat_wallet_uq" ON "beat_claims" USING btree ("beat_id","wallet");--> statement-breakpoint
CREATE UNIQUE INDEX "beat_claims_beat_user_uq" ON "beat_claims" USING btree ("beat_id","user_id") WHERE "beat_claims"."user_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "beat_claims_beat_install_key_uq" ON "beat_claims" USING btree ("beat_id","install_key_id") WHERE "beat_claims"."install_key_id" is not null;--> statement-breakpoint
CREATE INDEX "beat_claims_beat_status_idx" ON "beat_claims" USING btree ("beat_id","status");--> statement-breakpoint
CREATE INDEX "beat_contracts_owner_idx" ON "beat_contracts" USING btree ("owner_user_id","created_at");--> statement-breakpoint
CREATE INDEX "beat_contracts_chain_addr_idx" ON "beat_contracts" USING btree ("chain","address_lower");--> statement-breakpoint
CREATE UNIQUE INDEX "beat_contracts_owner_chain_addr_uq" ON "beat_contracts" USING btree ("owner_user_id","chain","address_lower");--> statement-breakpoint
CREATE INDEX "beat_holdings_chain_wallet_idx" ON "beat_holdings" USING btree ("chain","wallet");--> statement-breakpoint
CREATE UNIQUE INDEX "beat_mint_batches_chain_nonce_uq" ON "beat_mint_batches" USING btree ("chain","nonce");--> statement-breakpoint
CREATE INDEX "beat_mint_batches_chain_status_idx" ON "beat_mint_batches" USING btree ("chain","status");--> statement-breakpoint
CREATE INDEX "beat_reissue_files_request_idx" ON "beat_reissue_files" USING btree ("request_id","chain");--> statement-breakpoint
CREATE UNIQUE INDEX "beat_reissue_items_request_token_uq" ON "beat_reissue_items" USING btree ("request_id","chain","token_id");--> statement-breakpoint
CREATE INDEX "beat_reissue_items_chain_state_idx" ON "beat_reissue_items" USING btree ("chain","state");--> statement-breakpoint
CREATE UNIQUE INDEX "beat_reissue_requests_open_uq" ON "beat_reissue_requests" USING btree ("user_id") WHERE "beat_reissue_requests"."status" in ('pending', 'approved', 'proposed');--> statement-breakpoint
CREATE INDEX "beat_reissue_requests_status_idx" ON "beat_reissue_requests" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "beat_scenes_scene_idx" ON "beat_scenes" USING btree ("scene_id");--> statement-breakpoint
CREATE UNIQUE INDEX "beat_tracking_gaps_beat_started_uq" ON "beat_tracking_gaps" USING btree ("beat_id","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "beats_chain_token_id_uq" ON "beats" USING btree ("chain","token_id");--> statement-breakpoint
CREATE INDEX "beats_status_starts_at_idx" ON "beats" USING btree ("status","starts_at");--> statement-breakpoint
CREATE INDEX "bookings_venue_idx" ON "bookings" USING btree ("venue_id");--> statement-breakpoint
CREATE INDEX "bookings_status_idx" ON "bookings" USING btree ("status");--> statement-breakpoint
CREATE INDEX "community_streams_status_idx" ON "community_streams" USING btree ("status");--> statement-breakpoint
CREATE INDEX "community_streams_owner_idx" ON "community_streams" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "creator_vaults_owner_idx" ON "creator_vaults" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE INDEX "creator_vaults_chain_addr_idx" ON "creator_vaults" USING btree ("chain","contract_address");--> statement-breakpoint
CREATE INDEX "creator_vaults_event_idx" ON "creator_vaults" USING btree ("linked_event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "creator_vaults_share_token_uq" ON "creator_vaults" USING btree ("share_token");--> statement-breakpoint
CREATE INDEX "dcl_world_destinations_scene_idx" ON "dcl_world_destinations" USING btree ("scene_id");--> statement-breakpoint
CREATE INDEX "dcl_destinations_map_due" ON "dcl_world_destinations" USING btree ("map_check_at") WHERE map_status = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "dcl_destinations_parcels_base" ON "dcl_world_destinations" USING btree ("base") WHERE kind = 'parcels';--> statement-breakpoint
CREATE INDEX "email_verification_tokens_user_idx" ON "email_verification_tokens" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "error_events_signature_idx" ON "error_events" USING btree ("signature_id","occurred_at");--> statement-breakpoint
CREATE INDEX "error_events_request_idx" ON "error_events" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "error_events_received_idx" ON "error_events" USING btree ("received_at");--> statement-breakpoint
CREATE INDEX "error_hourly_hour_idx" ON "error_hourly" USING btree ("hour");--> statement-breakpoint
CREATE INDEX "error_hourly_dims_hour_idx" ON "error_hourly_dims" USING btree ("hour");--> statement-breakpoint
CREATE INDEX "error_hourly_users_hour_idx" ON "error_hourly_users" USING btree ("hour");--> statement-breakpoint
CREATE INDEX "error_prompt_asked_asked_idx" ON "error_prompt_asked" USING btree ("asked_at");--> statement-breakpoint
CREATE INDEX "error_prompt_known_shown_idx" ON "error_prompt_known" USING btree ("shown_at");--> statement-breakpoint
CREATE INDEX "error_reports_signature_idx" ON "error_reports" USING btree ("signature_id","created_at");--> statement-breakpoint
CREATE INDEX "error_reports_posted_idx" ON "error_reports" USING btree ("linear_posted_at");--> statement-breakpoint
CREATE UNIQUE INDEX "error_signatures_hash_uq" ON "error_signatures" USING btree ("hash");--> statement-breakpoint
CREATE INDEX "error_signatures_last_seen_idx" ON "error_signatures" USING btree ("last_seen_at");--> statement-breakpoint
CREATE INDEX "error_signatures_first_seen_idx" ON "error_signatures" USING btree ("first_seen_at");--> statement-breakpoint
CREATE UNIQUE INDEX "event_external_links_pair_uq" ON "event_external_links" USING btree ("event_id","external_event_id");--> statement-breakpoint
CREATE UNIQUE INDEX "external_events_source_uq" ON "external_events" USING btree ("source_key","external_id");--> statement-breakpoint
CREATE INDEX "external_events_starts_idx" ON "external_events" USING btree ("starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "giveaway_claims_giveaway_wallet_uq" ON "giveaway_claims" USING btree ("giveaway_id","wallet");--> statement-breakpoint
CREATE UNIQUE INDEX "giveaway_claims_giveaway_user_uq" ON "giveaway_claims" USING btree ("giveaway_id","user_id") WHERE user_id is not null;--> statement-breakpoint
CREATE INDEX "giveaway_scenes_scene_idx" ON "giveaway_scenes" USING btree ("scene_id");--> statement-breakpoint
CREATE INDEX "giveaway_txs_from_status_idx" ON "giveaway_txs" USING btree ("from_address","status");--> statement-breakpoint
CREATE INDEX "hyperfy_pairings_user_idx" ON "hyperfy_pairings" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "hyperfy_pairings_world_idx" ON "hyperfy_pairings" USING btree ("world_id");--> statement-breakpoint
CREATE INDEX "hyperfy_worlds_scene_idx" ON "hyperfy_worlds" USING btree ("scene_id");--> statement-breakpoint
CREATE UNIQUE INDEX "hyperfy_worlds_slug_uq" ON "hyperfy_worlds" USING btree ("slug") WHERE "hyperfy_worlds"."purged_at" IS NULL;--> statement-breakpoint
CREATE INDEX "identities_owner_idx" ON "identities" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "identity_attestations_attester_idx" ON "identity_attestations" USING btree ("attester_identity_id","status","created_at");--> statement-breakpoint
CREATE INDEX "identity_attestations_subject_urn_idx" ON "identity_attestations" USING btree ("subject_identity_urn","status","created_at");--> statement-breakpoint
CREATE INDEX "identity_bindings_identity_idx" ON "identity_bindings" USING btree ("identity_id","created_at");--> statement-breakpoint
CREATE INDEX "identity_bindings_kind_external_idx" ON "identity_bindings" USING btree ("kind","external_id");--> statement-breakpoint
CREATE INDEX "identity_challenges_identity_idx" ON "identity_challenges" USING btree ("identity_id","created_at");--> statement-breakpoint
CREATE INDEX "identity_challenges_retain_idx" ON "identity_challenges" USING btree ("retain_until");--> statement-breakpoint
CREATE INDEX "identity_credentials_identity_idx" ON "identity_credentials" USING btree ("identity_id");--> statement-breakpoint
CREATE INDEX "identity_credentials_identity_status_idx" ON "identity_credentials" USING btree ("identity_id","status");--> statement-breakpoint
CREATE INDEX "identity_delegations_identity_idx" ON "identity_delegations" USING btree ("identity_id","status","created_at");--> statement-breakpoint
CREATE INDEX "identity_guardian_approvals_req_idx" ON "identity_guardian_approvals" USING btree ("subject_identity_id","recovery_request_id","created_at");--> statement-breakpoint
CREATE INDEX "identity_guardian_objections_req_idx" ON "identity_guardian_objections" USING btree ("subject_identity_id","recovery_request_id","created_at");--> statement-breakpoint
CREATE INDEX "identity_guardian_sets_identity_idx" ON "identity_guardian_sets" USING btree ("identity_id","status","policy_version");--> statement-breakpoint
CREATE UNIQUE INDEX "identity_org_audit_events_org_seq_uq" ON "identity_org_audit_events" USING btree ("org_identity_id","seq");--> statement-breakpoint
CREATE INDEX "identity_org_authorizations_org_idx" ON "identity_org_authorizations" USING btree ("org_identity_id","status","created_at");--> statement-breakpoint
CREATE INDEX "identity_org_authorizations_member_urn_idx" ON "identity_org_authorizations" USING btree ("member_identity_urn","status","created_at");--> statement-breakpoint
CREATE INDEX "identity_proof_artifacts_identity_idx" ON "identity_proof_artifacts" USING btree ("identity_id","created_at");--> statement-breakpoint
CREATE INDEX "identity_proof_artifacts_retain_idx" ON "identity_proof_artifacts" USING btree ("retain_until");--> statement-breakpoint
CREATE INDEX "identity_recovery_methods_identity_idx" ON "identity_recovery_methods" USING btree ("identity_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "identity_recovery_methods_identity_fp_uq" ON "identity_recovery_methods" USING btree ("identity_id","key_fingerprint");--> statement-breakpoint
CREATE INDEX "identity_recovery_requests_identity_idx" ON "identity_recovery_requests" USING btree ("identity_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "identity_security_events_identity_seq_uq" ON "identity_security_events" USING btree ("identity_id","seq");--> statement-breakpoint
CREATE INDEX "identity_security_events_identity_idx" ON "identity_security_events" USING btree ("identity_id","occurred_at");--> statement-breakpoint
CREATE INDEX "identity_webauthn_ceremonies_user_idx" ON "identity_webauthn_ceremonies" USING btree ("user_id","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "listing_reports_open_uq" ON "listing_reports" USING btree ("listing_id","reporter_hash") WHERE "listing_reports"."status" = 'open';--> statement-breakpoint
CREATE INDEX "listing_reports_status_idx" ON "listing_reports" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "location_setups_one_active_uq" ON "location_setups" USING btree ("analytics_scene_id") WHERE "location_setups"."ended_at" IS NULL;--> statement-breakpoint
CREATE INDEX "location_setups_virvi_scene_idx" ON "location_setups" USING btree ("virvi_scene_id");--> statement-breakpoint
CREATE INDEX "mcp_calls_key_at_idx" ON "mcp_calls" USING btree ("api_key_id","at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "mcp_calls_at_idx" ON "mcp_calls" USING btree ("at");--> statement-breakpoint
CREATE UNIQUE INDEX "media_captions_media_lang_idx" ON "media_captions" USING btree ("media_id","lang");--> statement-breakpoint
CREATE INDEX "moderation_actions_created_idx" ON "moderation_actions" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "moderation_actions_target_idx" ON "moderation_actions" USING btree ("target_type","target_id");--> statement-breakpoint
CREATE UNIQUE INDEX "moderation_appeals_open_uq" ON "moderation_appeals" USING btree ("asset_item_id") WHERE "moderation_appeals"."status" = 'open';--> statement-breakpoint
CREATE INDEX "moderation_appeals_status_idx" ON "moderation_appeals" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "notifications_user_created_idx" ON "notifications" USING btree ("user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_unread_group_uq" ON "notifications" USING btree ("user_id","group_key") WHERE "notifications"."read_at" IS NULL AND "notifications"."group_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "open_mic_messages_session_created_idx" ON "open_mic_messages" USING btree ("session_id","created_at");--> statement-breakpoint
CREATE INDEX "open_mic_messages_slot_created_idx" ON "open_mic_messages" USING btree ("slot_id","created_at");--> statement-breakpoint
CREATE INDEX "open_mic_series_scene_idx" ON "open_mic_series" USING btree ("scene_id","created_at");--> statement-breakpoint
CREATE INDEX "open_mic_series_owner_idx" ON "open_mic_series" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "open_mic_sessions_scene_starts_idx" ON "open_mic_sessions" USING btree ("scene_id","starts_at");--> statement-breakpoint
CREATE INDEX "open_mic_sessions_series_starts_idx" ON "open_mic_sessions" USING btree ("series_id","starts_at");--> statement-breakpoint
CREATE INDEX "open_mic_sessions_status_idx" ON "open_mic_sessions" USING btree ("status","starts_at");--> statement-breakpoint
CREATE INDEX "open_mic_slots_session_pos_idx" ON "open_mic_slots" USING btree ("session_id","position");--> statement-breakpoint
CREATE INDEX "open_mic_slots_session_user_idx" ON "open_mic_slots" USING btree ("session_id","user_id");--> statement-breakpoint
CREATE INDEX "open_mic_slots_status_idx" ON "open_mic_slots" USING btree ("session_id","status");--> statement-breakpoint
CREATE INDEX "privacy_decisions_user_idx" ON "privacy_decisions" USING btree ("user_id","version","created_at");--> statement-breakpoint
CREATE INDEX "project_sponsorships_applicant_idx" ON "project_sponsorships" USING btree ("applicant_user_id","created_at");--> statement-breakpoint
CREATE INDEX "project_sponsorships_status_idx" ON "project_sponsorships" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "project_sponsorships_public_idx" ON "project_sponsorships" USING btree ("public_pitch","status","created_at");--> statement-breakpoint
CREATE INDEX "raffle_draws_raffle_idx" ON "raffle_draws" USING btree ("raffle_id");--> statement-breakpoint
CREATE UNIQUE INDEX "raffle_entries_raffle_wallet_uq" ON "raffle_entries" USING btree ("raffle_id","wallet");--> statement-breakpoint
CREATE UNIQUE INDEX "raffle_entries_raffle_user_uq" ON "raffle_entries" USING btree ("raffle_id","user_id");--> statement-breakpoint
CREATE INDEX "raffle_snapshots_raffle_idx" ON "raffle_snapshots" USING btree ("raffle_id");--> statement-breakpoint
CREATE UNIQUE INDEX "raffles_one_active_per_scene" ON "raffles" USING btree ("scene_id") WHERE status in ('open','drawn');--> statement-breakpoint
CREATE INDEX "raffles_status_next_auto_snapshot_idx" ON "raffles" USING btree ("status","next_auto_snapshot_at");--> statement-breakpoint
CREATE INDEX "raffles_opens_at_due_idx" ON "raffles" USING btree ("opens_at") WHERE status = 'draft' AND opens_at IS NOT NULL;--> statement-breakpoint
CREATE INDEX "room_scans_user_idx" ON "room_scans" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "room_sets_scan_idx" ON "room_sets" USING btree ("scan_id");--> statement-breakpoint
CREATE INDEX "room_sets_scene_element_idx" ON "room_sets" USING btree ("scene_element_id");--> statement-breakpoint
CREATE INDEX "scene_activity_scene_time_idx" ON "scene_activity" USING btree ("scene_id","last_at");--> statement-breakpoint
CREATE UNIQUE INDEX "scene_code_versions_scene_version_uq" ON "scene_code_versions" USING btree ("scene_id","version");--> statement-breakpoint
CREATE INDEX "scene_imports_world_status_idx" ON "scene_imports" USING btree ("world_name","status");--> statement-breakpoint
CREATE INDEX "scene_imports_user_created_idx" ON "scene_imports" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "scene_library_media_uq" ON "scene_library" USING btree ("scene_id","media_asset_id") WHERE "scene_library"."media_asset_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "scene_library_asset_uq" ON "scene_library" USING btree ("scene_id","asset_item_id") WHERE "scene_library"."asset_item_id" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "scene_library_scene_idx" ON "scene_library" USING btree ("scene_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scene_preset_schedule_runs_once_uq" ON "scene_preset_schedule_runs" USING btree ("schedule_id","occurrence_start");--> statement-breakpoint
CREATE INDEX "scene_preset_schedule_runs_scene_status_idx" ON "scene_preset_schedule_runs" USING btree ("scene_id","status");--> statement-breakpoint
CREATE INDEX "scene_preset_schedules_scene_idx" ON "scene_preset_schedules" USING btree ("scene_id");--> statement-breakpoint
CREATE INDEX "scene_preset_schedules_event_idx" ON "scene_preset_schedules" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "scene_removals_scene_idx" ON "scene_removals" USING btree ("scene_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scene_removals_scene_target_uq" ON "scene_removals" USING btree ("scene_id","target_id");--> statement-breakpoint
CREATE UNIQUE INDEX "scene_roles_active_wallet_uq" ON "scene_roles" USING btree ("scene_id","wallet_address") WHERE "scene_roles"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "scene_roles_wallet_idx" ON "scene_roles" USING btree ("wallet_address");--> statement-breakpoint
CREATE INDEX "scene_roles_user_idx" ON "scene_roles" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "scene_rules_preset_idx" ON "scene_rules" USING btree ("preset_id");--> statement-breakpoint
CREATE INDEX "scenes_deleted_at_idx" ON "scenes" USING btree ("deleted_at") WHERE deleted_at IS NOT NULL;--> statement-breakpoint
CREATE INDEX "screen_showings_element_idx" ON "screen_showings" USING btree ("element_id");--> statement-breakpoint
CREATE INDEX "screen_showings_scene_idx" ON "screen_showings" USING btree ("scene_id");--> statement-breakpoint
CREATE INDEX "screen_showings_event_idx" ON "screen_showings" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "split_contract_payments_contract_idx" ON "split_contract_payments" USING btree ("contract_id","created_at");--> statement-breakpoint
CREATE INDEX "split_contract_payments_user_idx" ON "split_contract_payments" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "split_contract_recipients_contract_idx" ON "split_contract_recipients" USING btree ("contract_id","position");--> statement-breakpoint
CREATE INDEX "split_contract_recipients_addr_lower_idx" ON "split_contract_recipients" USING btree ("address_lower");--> statement-breakpoint
CREATE UNIQUE INDEX "split_contract_recipients_contract_addr_uq" ON "split_contract_recipients" USING btree ("contract_id","address_lower");--> statement-breakpoint
CREATE INDEX "split_contract_shares_contract_idx" ON "split_contract_shares" USING btree ("contract_id","created_at");--> statement-breakpoint
CREATE INDEX "split_contract_shares_user_idx" ON "split_contract_shares" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "split_contract_shares_contract_user_uq" ON "split_contract_shares" USING btree ("contract_id","user_id");--> statement-breakpoint
CREATE INDEX "split_contracts_owner_idx" ON "split_contracts" USING btree ("owner_id","created_at");--> statement-breakpoint
CREATE INDEX "split_contracts_chain_addr_idx" ON "split_contracts" USING btree ("chain","contract_address");--> statement-breakpoint
CREATE INDEX "split_contracts_payback_lower_idx" ON "split_contracts" USING btree ("payback_recipient_lower");--> statement-breakpoint
CREATE INDEX "split_contracts_controller_lower_idx" ON "split_contracts" USING btree ("controller_address_lower");--> statement-breakpoint
CREATE UNIQUE INDEX "split_contracts_share_token_uq" ON "split_contracts" USING btree ("share_token");--> statement-breakpoint
CREATE INDEX "status_incident_updates_incident_idx" ON "status_incident_updates" USING btree ("incident_id","created_at");--> statement-breakpoint
CREATE INDEX "status_incidents_created_idx" ON "status_incidents" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "studio_credit_ledger_user_idx" ON "studio_credit_ledger" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "studio_design_invites_open_uq" ON "studio_design_invites" USING btree ("design_id","email") WHERE "studio_design_invites"."accepted_at" IS NULL AND "studio_design_invites"."declined_at" IS NULL AND "studio_design_invites"."cancelled_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "studio_design_invites_open_wallet_uq" ON "studio_design_invites" USING btree ("design_id","wallet") WHERE "studio_design_invites"."accepted_at" IS NULL AND "studio_design_invites"."declined_at" IS NULL AND "studio_design_invites"."cancelled_at" IS NULL;--> statement-breakpoint
CREATE INDEX "studio_design_invites_wallet_wait_idx" ON "studio_design_invites" USING btree ("wallet") WHERE "studio_design_invites"."wallet" IS NOT NULL AND "studio_design_invites"."user_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "studio_design_members_open_uq" ON "studio_design_members" USING btree ("design_id","user_id") WHERE "studio_design_members"."left_at" IS NULL;--> statement-breakpoint
CREATE INDEX "studio_design_members_user_idx" ON "studio_design_members" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "studio_designs_owner_idx" ON "studio_designs" USING btree ("owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "studio_emote_checks_uq" ON "studio_emote_checks" USING btree ("design_id","revisions","emote","body_shape");--> statement-breakpoint
CREATE INDEX "studio_entitlements_design_idx" ON "studio_entitlements" USING btree ("design_id");--> statement-breakpoint
CREATE UNIQUE INDEX "studio_flags_open_uq" ON "studio_flags" USING btree ("user_id") WHERE status = 'open';--> statement-breakpoint
CREATE UNIQUE INDEX "studio_gift_redemptions_code_user_idx" ON "studio_gift_redemptions" USING btree ("code_id","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "studio_help_requests_one_open_uq" ON "studio_help_requests" USING btree ("design_id") WHERE "studio_help_requests"."resolved_at" IS NULL;--> statement-breakpoint
CREATE INDEX "studio_help_requests_user_idx" ON "studio_help_requests" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "studio_jobs_design_status_idx" ON "studio_jobs" USING btree ("design_id","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "studio_jobs_one_open_prompt_uq" ON "studio_jobs" USING btree ("design_id") WHERE "studio_jobs"."type" = 'prompt' AND "studio_jobs"."status" IN ('queued', 'taken');--> statement-breakpoint
CREATE UNIQUE INDEX "studio_jobs_feedback_for_uq" ON "studio_jobs" USING btree ("feedback_for") WHERE "studio_jobs"."feedback_for" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "studio_lessons_kind_idx" ON "studio_lessons" USING btree ("kind","created_at");--> statement-breakpoint
CREATE INDEX "studio_messages_design_idx" ON "studio_messages" USING btree ("design_id","created_at");--> statement-breakpoint
CREATE INDEX "studio_payments_user_idx" ON "studio_payments" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "studio_payments_mana_open_idx" ON "studio_payments" USING btree ("mana_amount_wei") WHERE "studio_payments"."status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "studio_pieces_design_category_uq" ON "studio_pieces" USING btree ("design_id","category");--> statement-breakpoint
CREATE UNIQUE INDEX "studio_ratings_job_user_uq" ON "studio_ratings" USING btree ("job_id","user_id");--> statement-breakpoint
CREATE INDEX "studio_ratings_rating_idx" ON "studio_ratings" USING btree ("rating","created_at");--> statement-breakpoint
CREATE INDEX "studio_ratings_design_idx" ON "studio_ratings" USING btree ("design_id");--> statement-breakpoint
CREATE UNIQUE INDEX "studio_renders_revision_view_uq" ON "studio_renders" USING btree ("revision_id","view_key");--> statement-breakpoint
CREATE UNIQUE INDEX "studio_revisions_piece_number_uq" ON "studio_revisions" USING btree ("piece_id","number");--> statement-breakpoint
CREATE INDEX "studio_scope_events_user_idx" ON "studio_scope_events" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "studio_set_renders_view_uq" ON "studio_set_renders" USING btree ("design_id","revisions","view_key");--> statement-breakpoint
CREATE INDEX "studio_uploads_design_idx" ON "studio_uploads" USING btree ("design_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "studio_uploads_design_name_uq" ON "studio_uploads" USING btree ("design_id","name");--> statement-breakpoint
CREATE INDEX "summit_signups_created_idx" ON "summit_signups" USING btree ("created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "terms_acceptances_user_version_idx" ON "terms_acceptances" USING btree ("user_id","version");--> statement-breakpoint
CREATE INDEX "trial_events_user_kind_idx" ON "trial_events" USING btree ("user_id","kind");--> statement-breakpoint
CREATE UNIQUE INDEX "trial_events_blocked_uq" ON "trial_events" USING btree ("user_id") WHERE "trial_events"."kind" = 'blocked';--> statement-breakpoint
CREATE INDEX "trust_ledger_to_idx" ON "trust_ledger_events" USING btree ("to_identity_id","created_at");--> statement-breakpoint
CREATE INDEX "trust_ledger_from_idx" ON "trust_ledger_events" USING btree ("from_identity_id","created_at");--> statement-breakpoint
CREATE INDEX "trust_ledger_pair_idx" ON "trust_ledger_events" USING btree ("from_identity_id","to_identity_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "trust_ledger_source_key_uq" ON "trust_ledger_events" USING btree ("source_key") WHERE "trust_ledger_events"."source_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "trust_profiles_karma_idx" ON "trust_profiles" USING btree ("karma_balance");--> statement-breakpoint
CREATE INDEX "users_trial_idle_idx" ON "users" USING btree ("trial_last_active_at","id") WHERE "users"."is_trial";--> statement-breakpoint
CREATE INDEX "webhook_deliveries_hook_created_idx" ON "webhook_deliveries" USING btree ("webhook_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "webhook_deliveries_due_idx" ON "webhook_deliveries" USING btree ("next_attempt_at") WHERE status = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_deliveries_dedupe_uq" ON "webhook_deliveries" USING btree ("webhook_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "webhooks_user_idx" ON "webhooks" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "welcome_back_invites_redeemed_idx" ON "welcome_back_invites" USING btree ("redeemed_by_user_id");--> statement-breakpoint
CREATE INDEX "welcome_back_invites_created_idx" ON "welcome_back_invites" USING btree ("created_at");