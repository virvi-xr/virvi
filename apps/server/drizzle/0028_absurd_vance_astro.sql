CREATE TABLE "dcl_item_holder_snapshot_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"wallet" text NOT NULL,
	"rank" integer,
	"quantity" integer,
	"dcl_name" text,
	"has_claimed_name" boolean DEFAULT false NOT NULL,
	"proof_handle" text,
	"still_holding" boolean,
	"occurred_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "dcl_item_holder_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"creator_user_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"network" text DEFAULT 'MATIC' NOT NULL,
	"contract_address" text NOT NULL,
	"item_id" text NOT NULL,
	"item_name" text,
	"collection_name" text,
	"thumbnail" text,
	"view" text NOT NULL,
	"filter_summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"wallet_count" integer DEFAULT 0 NOT NULL,
	"is_public" boolean DEFAULT false NOT NULL,
	"public_mode" text DEFAULT 'checker' NOT NULL,
	"revoked_at" timestamp with time zone,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dcl_item_holder_snapshots_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "giveaways" ADD COLUMN "allowlist_snapshot_id" uuid;--> statement-breakpoint
ALTER TABLE "dcl_item_holder_snapshot_entries" ADD CONSTRAINT "dcl_item_holder_snapshot_entries_snapshot_id_dcl_item_holder_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."dcl_item_holder_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dcl_item_holder_snapshots" ADD CONSTRAINT "dcl_item_holder_snapshots_creator_user_id_users_id_fk" FOREIGN KEY ("creator_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "dcl_item_holder_snapshot_entries_uq" ON "dcl_item_holder_snapshot_entries" USING btree ("snapshot_id","wallet");--> statement-breakpoint
CREATE INDEX "dcl_item_holder_snapshot_entries_rank_idx" ON "dcl_item_holder_snapshot_entries" USING btree ("snapshot_id","rank");--> statement-breakpoint
CREATE INDEX "dcl_item_holder_snapshots_creator_item_idx" ON "dcl_item_holder_snapshots" USING btree ("creator_user_id","contract_address","item_id");--> statement-breakpoint
ALTER TABLE "giveaways" ADD CONSTRAINT "giveaways_allowlist_snapshot_id_dcl_item_holder_snapshots_id_fk" FOREIGN KEY ("allowlist_snapshot_id") REFERENCES "public"."dcl_item_holder_snapshots"("id") ON DELETE set null ON UPDATE no action;