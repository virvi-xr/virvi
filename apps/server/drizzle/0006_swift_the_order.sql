CREATE TABLE "ad_house_earnings" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"day" date NOT NULL,
	"scene_id" uuid NOT NULL,
	"element_id" uuid NOT NULL,
	"owner_user_id" uuid,
	"organization_id" uuid,
	"verified_on_screen_views" integer DEFAULT 0 NOT NULL,
	"distinct_wallets" integer DEFAULT 0 NOT NULL,
	"rate_cpm_cents" integer NOT NULL,
	"rate_source" text NOT NULL,
	"earned_cents" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'accrued' NOT NULL,
	"flag_reason" text,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ad_space_settings" ADD COLUMN "allow_house_ads" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "ad_house_earnings" ADD CONSTRAINT "ad_house_earnings_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_house_earnings" ADD CONSTRAINT "ad_house_earnings_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_house_earnings" ADD CONSTRAINT "ad_house_earnings_organization_id_organizations_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_house_earnings" ADD CONSTRAINT "ad_house_earnings_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ad_house_earnings_day_element_idx" ON "ad_house_earnings" USING btree ("day","element_id");--> statement-breakpoint
CREATE INDEX "ad_house_earnings_owner_day_idx" ON "ad_house_earnings" USING btree ("owner_user_id","day");--> statement-breakpoint
CREATE INDEX "ad_house_earnings_scene_day_idx" ON "ad_house_earnings" USING btree ("scene_id","day");