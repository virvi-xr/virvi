CREATE TABLE "studio_preview_mesh_fetches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"design_id" uuid NOT NULL,
	"revision_id" uuid NOT NULL,
	"category" text NOT NULL,
	"body_shape" text NOT NULL,
	"user_id" uuid,
	"ip_address" text,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "studio_preview_mesh_fetches" ADD CONSTRAINT "studio_preview_mesh_fetches_design_id_studio_designs_id_fk" FOREIGN KEY ("design_id") REFERENCES "public"."studio_designs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_preview_mesh_fetches" ADD CONSTRAINT "studio_preview_mesh_fetches_revision_id_studio_revisions_id_fk" FOREIGN KEY ("revision_id") REFERENCES "public"."studio_revisions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_preview_mesh_fetches" ADD CONSTRAINT "studio_preview_mesh_fetches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "studio_preview_mesh_fetches_design_idx" ON "studio_preview_mesh_fetches" USING btree ("design_id","fetched_at");--> statement-breakpoint
CREATE INDEX "studio_preview_mesh_fetches_user_idx" ON "studio_preview_mesh_fetches" USING btree ("user_id","fetched_at");