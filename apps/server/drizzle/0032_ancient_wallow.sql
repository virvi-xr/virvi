CREATE TABLE "identity_duress_configs" (
	"identity_id" uuid PRIMARY KEY NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"duress_credential_id" uuid,
	"secret_phrase_enc" text,
	"emergency_contacts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"notify_guardians" boolean DEFAULT true NOT NULL,
	"webhook_url" text,
	"custom_instructions" text,
	"include_location" boolean DEFAULT true NOT NULL,
	"soft_lock_on_trigger" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity_duress_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identity_id" uuid NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"trigger_type" text NOT NULL,
	"credential_id" uuid,
	"proof_id" text,
	"proof_short_code" text,
	"challenge_code" text,
	"proof_summary" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"location_data" jsonb,
	"alerts_sent" jsonb DEFAULT '{"emailsSent":0,"webhookSent":false,"guardiansNotified":0}'::jsonb NOT NULL,
	"triggered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by_credential_id" uuid
);
--> statement-breakpoint
ALTER TABLE "identity_duress_configs" ADD CONSTRAINT "identity_duress_configs_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_duress_configs" ADD CONSTRAINT "identity_duress_configs_duress_credential_id_identity_credentials_id_fk" FOREIGN KEY ("duress_credential_id") REFERENCES "public"."identity_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_duress_events" ADD CONSTRAINT "identity_duress_events_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_duress_events" ADD CONSTRAINT "identity_duress_events_credential_id_identity_credentials_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."identity_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "identity_duress_events" ADD CONSTRAINT "identity_duress_events_resolved_by_credential_id_identity_credentials_id_fk" FOREIGN KEY ("resolved_by_credential_id") REFERENCES "public"."identity_credentials"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "identity_duress_events_identity_status_idx" ON "identity_duress_events" USING btree ("identity_id","status");--> statement-breakpoint
CREATE INDEX "identity_duress_events_short_code_idx" ON "identity_duress_events" USING btree ("proof_short_code");--> statement-breakpoint
CREATE INDEX "identity_duress_events_challenge_code_idx" ON "identity_duress_events" USING btree ("challenge_code");