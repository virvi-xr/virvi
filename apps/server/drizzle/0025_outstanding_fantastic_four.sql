CREATE TABLE "remote_panel_prefs" (
	"user_id" uuid NOT NULL,
	"scene_id" uuid NOT NULL,
	"panel" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "remote_panel_prefs_user_id_scene_id_pk" PRIMARY KEY("user_id","scene_id")
);
--> statement-breakpoint
ALTER TABLE "remote_panel_prefs" ADD CONSTRAINT "remote_panel_prefs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "remote_panel_prefs" ADD CONSTRAINT "remote_panel_prefs_scene_id_scenes_id_fk" FOREIGN KEY ("scene_id") REFERENCES "public"."scenes"("id") ON DELETE cascade ON UPDATE no action;