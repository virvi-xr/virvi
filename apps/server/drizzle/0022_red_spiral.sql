CREATE TABLE "city_building_leases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"building_id" uuid NOT NULL,
	"scene_id" uuid NOT NULL,
	"tenant_user_id" uuid NOT NULL,
	"tenant_wallet" text,
	"scene_role_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"price_cents" integer DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'usd' NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"stripe_session_id" text,
	"stripe_payment_intent_id" text,
	"renewed_count" integer DEFAULT 0 NOT NULL,
	"released_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "city_building_leases_stripe_session_id_unique" UNIQUE("stripe_session_id"),
	CONSTRAINT "city_building_leases_stripe_payment_intent_id_unique" UNIQUE("stripe_payment_intent_id")
);
--> statement-breakpoint
CREATE TABLE "city_buildings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"description" text,
	"zone" text NOT NULL,
	"area" jsonb NOT NULL,
	"zone_rules" jsonb NOT NULL,
	"monthly_price_cents" integer,
	"lease_term_days" integer DEFAULT 30 NOT NULL,
	"status" text DEFAULT 'available' NOT NULL,
	"is_listed" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "city_tenant_archives" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_user_id" uuid NOT NULL,
	"lease_id" uuid,
	"building_id" uuid,
	"scene_id" uuid,
	"building_name" text NOT NULL,
	"zone" text NOT NULL,
	"source_area" jsonb NOT NULL,
	"items" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"item_count" integer DEFAULT 0 NOT NULL,
	"restored_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "city_building_leases" ADD CONSTRAINT "city_building_leases_building_id_city_buildings_id_fk" FOREIGN KEY ("building_id") REFERENCES "public"."city_buildings"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "city_building_leases" ADD CONSTRAINT "city_building_leases_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "city_building_leases" ADD CONSTRAINT "city_building_leases_tenant_user_id_users_id_fk" FOREIGN KEY ("tenant_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "city_building_leases" ADD CONSTRAINT "city_building_leases_scene_role_id_scene_roles_id_fk" FOREIGN KEY ("scene_role_id") REFERENCES "public"."scene_roles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "city_buildings" ADD CONSTRAINT "city_buildings_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "city_buildings" ADD CONSTRAINT "city_buildings_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "city_tenant_archives" ADD CONSTRAINT "city_tenant_archives_tenant_user_id_users_id_fk" FOREIGN KEY ("tenant_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "city_tenant_archives" ADD CONSTRAINT "city_tenant_archives_lease_id_city_building_leases_id_fk" FOREIGN KEY ("lease_id") REFERENCES "public"."city_building_leases"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "city_tenant_archives" ADD CONSTRAINT "city_tenant_archives_building_id_city_buildings_id_fk" FOREIGN KEY ("building_id") REFERENCES "public"."city_buildings"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "city_tenant_archives" ADD CONSTRAINT "city_tenant_archives_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "city_building_leases_active_building_uq" ON "city_building_leases" USING btree ("building_id") WHERE "city_building_leases"."status" = 'active';--> statement-breakpoint
CREATE INDEX "city_building_leases_tenant_idx" ON "city_building_leases" USING btree ("tenant_user_id","status");--> statement-breakpoint
CREATE INDEX "city_building_leases_ends_at_idx" ON "city_building_leases" USING btree ("status","ends_at");--> statement-breakpoint
CREATE UNIQUE INDEX "city_buildings_scene_slug_uq" ON "city_buildings" USING btree ("scene_id","slug");--> statement-breakpoint
CREATE INDEX "city_buildings_scene_zone_idx" ON "city_buildings" USING btree ("scene_id","zone");--> statement-breakpoint
CREATE INDEX "city_buildings_status_listed_idx" ON "city_buildings" USING btree ("status","is_listed");--> statement-breakpoint
CREATE INDEX "city_tenant_archives_tenant_created_idx" ON "city_tenant_archives" USING btree ("tenant_user_id","created_at");