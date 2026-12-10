CREATE TABLE "ad_campaigns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"buyer_user_id" uuid NOT NULL,
	"ad_id" uuid NOT NULL,
	"buy_kind" text NOT NULL,
	"venue_types" text[] DEFAULT '{}'::text[] NOT NULL,
	"target_element_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"audience" text DEFAULT 'family' NOT NULL,
	"budget_cents" integer NOT NULL,
	"cpm_cents" integer NOT NULL,
	"estimated_views" integer DEFAULT 0 NOT NULL,
	"rental_weeks" integer,
	"status" text DEFAULT 'pending_payment' NOT NULL,
	"stripe_session_id" text,
	"stripe_payment_intent_id" text,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ad_campaigns_ad_id_unique" UNIQUE("ad_id"),
	CONSTRAINT "ad_campaigns_stripe_session_id_unique" UNIQUE("stripe_session_id"),
	CONSTRAINT "ad_campaigns_stripe_payment_intent_id_unique" UNIQUE("stripe_payment_intent_id")
);
--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD CONSTRAINT "ad_campaigns_buyer_user_id_users_id_fk" FOREIGN KEY ("buyer_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_campaigns" ADD CONSTRAINT "ad_campaigns_ad_id_ads_id_fk" FOREIGN KEY ("ad_id") REFERENCES "public"."ads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ad_campaigns_buyer_idx" ON "ad_campaigns" USING btree ("buyer_user_id","created_at");--> statement-breakpoint
CREATE INDEX "ad_campaigns_status_idx" ON "ad_campaigns" USING btree ("status");