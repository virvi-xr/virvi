ALTER TABLE "identity_credentials" ADD COLUMN "revoke_category" text;--> statement-breakpoint
ALTER TABLE "identity_delegations" ADD COLUMN "show_publicly" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "identity_recovery_requests" ADD COLUMN "initiated_channel" text DEFAULT 'authenticated' NOT NULL;