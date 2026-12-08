CREATE TABLE "ad_pricing_settings" (
	"id" text PRIMARY KEY DEFAULT 'default' NOT NULL,
	"config" jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ad_pricing_snapshots" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reason" text,
	"config" jsonb NOT NULL,
	"network_average" jsonb NOT NULL,
	"space_quotes" jsonb NOT NULL,
	"space_count" integer DEFAULT 0 NOT NULL,
	"created_by" uuid
);
--> statement-breakpoint
ALTER TABLE "ads" ADD COLUMN "cpm_cents" integer;--> statement-breakpoint
ALTER TABLE "ad_pricing_settings" ADD CONSTRAINT "ad_pricing_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_pricing_snapshots" ADD CONSTRAINT "ad_pricing_snapshots_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ad_pricing_snapshots_computed_at_idx" ON "ad_pricing_snapshots" USING btree ("computed_at");