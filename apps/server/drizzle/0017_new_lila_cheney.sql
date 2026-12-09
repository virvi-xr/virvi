ALTER TABLE "open_mic_series" ADD COLUMN "control_mode" text DEFAULT 'host_marshalled' NOT NULL;--> statement-breakpoint
ALTER TABLE "open_mic_series" ADD COLUMN "auto_advance_grace_seconds" integer DEFAULT 60 NOT NULL;--> statement-breakpoint
ALTER TABLE "open_mic_sessions" ADD COLUMN "control_mode" text DEFAULT 'host_marshalled' NOT NULL;--> statement-breakpoint
ALTER TABLE "open_mic_sessions" ADD COLUMN "auto_advance_grace_seconds" integer DEFAULT 60 NOT NULL;