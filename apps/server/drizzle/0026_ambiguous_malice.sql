CREATE TABLE "dcl_item_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sync_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"token_id" text NOT NULL,
	"issued_id" integer NOT NULL,
	"event_type" text NOT NULL,
	"buyer_or_recipient" text NOT NULL,
	"seller_or_minter" text,
	"price_wei_mana" text,
	"tx_hash" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"source" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dcl_item_holder_syncs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"network" text DEFAULT 'MATIC' NOT NULL,
	"contract_address" text NOT NULL,
	"item_id" text NOT NULL,
	"collection_name" text,
	"item_name" text,
	"category" text,
	"rarity" text,
	"thumbnail" text,
	"creator" text,
	"managers" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"max_supply" integer,
	"total_minted" integer DEFAULT 0 NOT NULL,
	"burned_count" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'idle' NOT NULL,
	"profiles_unavailable" boolean DEFAULT false NOT NULL,
	"sales_unavailable" boolean DEFAULT false NOT NULL,
	"last_issued_id" integer DEFAULT 0 NOT NULL,
	"synced_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"last_refresh_requested_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dcl_item_tokens" (
	"sync_id" uuid NOT NULL,
	"token_id" text NOT NULL,
	"issued_id" integer NOT NULL,
	"current_owner" text NOT NULL,
	"is_burned" boolean DEFAULT false NOT NULL,
	"minted_at" timestamp with time zone,
	"transferred_at" timestamp with time zone,
	"sold_at" timestamp with time zone,
	CONSTRAINT "dcl_item_tokens_sync_id_token_id_pk" PRIMARY KEY("sync_id","token_id")
);
--> statement-breakpoint
CREATE TABLE "dcl_profile_cache" (
	"wallet" text PRIMARY KEY NOT NULL,
	"dcl_name" text,
	"has_claimed_name" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "dcl_item_events" ADD CONSTRAINT "dcl_item_events_sync_id_dcl_item_holder_syncs_id_fk" FOREIGN KEY ("sync_id") REFERENCES "public"."dcl_item_holder_syncs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dcl_item_tokens" ADD CONSTRAINT "dcl_item_tokens_sync_id_dcl_item_holder_syncs_id_fk" FOREIGN KEY ("sync_id") REFERENCES "public"."dcl_item_holder_syncs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "dcl_item_events_sync_key_uq" ON "dcl_item_events" USING btree ("sync_id","event_key");--> statement-breakpoint
CREATE INDEX "dcl_item_events_sync_occurred_idx" ON "dcl_item_events" USING btree ("sync_id","occurred_at","issued_id");--> statement-breakpoint
CREATE INDEX "dcl_item_events_sync_buyer_idx" ON "dcl_item_events" USING btree ("sync_id","buyer_or_recipient");--> statement-breakpoint
CREATE UNIQUE INDEX "dcl_item_holder_syncs_item_uq" ON "dcl_item_holder_syncs" USING btree ("network","contract_address","item_id");--> statement-breakpoint
CREATE INDEX "dcl_item_holder_syncs_creator_idx" ON "dcl_item_holder_syncs" USING btree ("creator");--> statement-breakpoint
CREATE INDEX "dcl_item_tokens_sync_owner_idx" ON "dcl_item_tokens" USING btree ("sync_id","current_owner");--> statement-breakpoint
CREATE INDEX "dcl_item_tokens_sync_issued_idx" ON "dcl_item_tokens" USING btree ("sync_id","issued_id");