CREATE TABLE "operator_continuity_state" (
	"id" text PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_check_in_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_check_in_by" uuid,
	"last_check_in_method" text DEFAULT 'bootstrap' NOT NULL,
	"last_check_in_note" text,
	"reminder_days" integer DEFAULT 7 NOT NULL,
	"warning_days" integer DEFAULT 30 NOT NULL,
	"last_admin_reminder_at" timestamp with time zone,
	"reminder_count" integer DEFAULT 0 NOT NULL,
	"warning_triggered_at" timestamp with time zone,
	"user_warning_emails_sent_at" timestamp with time zone,
	"discord_alert_sent_at" timestamp with time zone,
	"hud_alert_sent_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "operator_continuity_state" ADD CONSTRAINT "operator_continuity_state_last_check_in_by_users_id_fk" FOREIGN KEY ("last_check_in_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;