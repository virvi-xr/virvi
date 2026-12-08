CREATE TABLE "second_life_pairings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"user_id" uuid,
	"avatar_key" text NOT NULL,
	"avatar_name" text NOT NULL,
	"code_hash" text NOT NULL,
	"secret_hash" text NOT NULL,
	"role" text,
	"expires_at" timestamp with time zone NOT NULL,
	"approved_at" timestamp with time zone,
	"claimed_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "second_life_pairings" ADD CONSTRAINT "second_life_pairings_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "second_life_pairings" ADD CONSTRAINT "second_life_pairings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "second_life_pairings_code_hash_uq" ON "second_life_pairings" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "second_life_pairings_user_idx" ON "second_life_pairings" USING btree ("user_id","revoked_at");--> statement-breakpoint
CREATE INDEX "second_life_pairings_scene_idx" ON "second_life_pairings" USING btree ("scene_id");