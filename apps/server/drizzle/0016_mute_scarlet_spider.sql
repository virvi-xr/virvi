CREATE TABLE "ai_media_generations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text DEFAULT 'image' NOT NULL,
	"preset" text DEFAULT 'screen' NOT NULL,
	"prompt" text NOT NULL,
	"style" text,
	"reference_asset_id" uuid,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"variant_count" integer DEFAULT 1 NOT NULL,
	"cost_cents" integer DEFAULT 0 NOT NULL,
	"charged_cents" integer DEFAULT 0 NOT NULL,
	"refunded_cents" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"saved_asset_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "ai_media_generations" ADD CONSTRAINT "ai_media_generations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_media_generations" ADD CONSTRAINT "ai_media_generations_reference_asset_id_media_assets_id_fk" FOREIGN KEY ("reference_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_media_generations_user_created_idx" ON "ai_media_generations" USING btree ("user_id","created_at");