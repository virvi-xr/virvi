CREATE TABLE "hyperfy_auth_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"world_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"code_hash" text NOT NULL,
	"code_challenge" text NOT NULL,
	"redirect_origin" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "hyperfy_auth_codes_code_hash_unique" UNIQUE("code_hash")
);
--> statement-breakpoint
ALTER TABLE "hyperfy_worlds" ADD COLUMN "auth_policy" text DEFAULT 'open' NOT NULL;--> statement-breakpoint
ALTER TABLE "hyperfy_auth_codes" ADD CONSTRAINT "hyperfy_auth_codes_world_id_hyperfy_worlds_id_fk" FOREIGN KEY ("world_id") REFERENCES "public"."hyperfy_worlds"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "hyperfy_auth_codes" ADD CONSTRAINT "hyperfy_auth_codes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "hyperfy_auth_codes_world_idx" ON "hyperfy_auth_codes" USING btree ("world_id");--> statement-breakpoint
CREATE INDEX "hyperfy_auth_codes_user_idx" ON "hyperfy_auth_codes" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "hyperfy_auth_codes_expires_idx" ON "hyperfy_auth_codes" USING btree ("expires_at");