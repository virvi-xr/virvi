CREATE TABLE "preview_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"scene_id" uuid NOT NULL,
	"user_id" uuid,
	"wallet" text NOT NULL,
	"preview_key" text NOT NULL,
	"label" text NOT NULL,
	"role" text,
	"code_hash" text,
	"code_expires_at" timestamp with time zone,
	"approved_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "preview_approvals" ADD CONSTRAINT "preview_approvals_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "preview_approvals" ADD CONSTRAINT "preview_approvals_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "preview_approvals_code_hash_uq" ON "preview_approvals" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "preview_approvals_key_idx" ON "preview_approvals" USING btree ("preview_key","scene_id");--> statement-breakpoint
CREATE INDEX "preview_approvals_scene_idx" ON "preview_approvals" USING btree ("scene_id");