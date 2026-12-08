CREATE TABLE "event_locations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"platform_id" uuid,
	"platform_slug" text NOT NULL,
	"custom_platform_name" text,
	"label" text,
	"join_url" text,
	"metadata" jsonb,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"is_primary" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "metaverse_platforms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"category" text DEFAULT 'custom' NOT NULL,
	"homepage_url" text,
	"icon_url" text,
	"accent_color" text,
	"join_url_template" text,
	"join_hint" text,
	"verified" boolean DEFAULT false NOT NULL,
	"created_by_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "metaverse_platforms_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "image_url" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "image_key" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "image_width" integer;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "image_height" integer;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "image_vertical_url" text;--> statement-breakpoint
ALTER TABLE "events" ADD COLUMN "hidden_derived_locations" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "event_locations" ADD CONSTRAINT "event_locations_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_locations" ADD CONSTRAINT "event_locations_platform_id_metaverse_platforms_id_fk" FOREIGN KEY ("platform_id") REFERENCES "public"."metaverse_platforms"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "metaverse_platforms" ADD CONSTRAINT "metaverse_platforms_created_by_user_id_users_id_fk" FOREIGN KEY ("created_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "event_locations_event_idx" ON "event_locations" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "metaverse_platforms_verified_idx" ON "metaverse_platforms" USING btree ("verified");--> statement-breakpoint
CREATE INDEX "metaverse_platforms_creator_idx" ON "metaverse_platforms" USING btree ("created_by_user_id");