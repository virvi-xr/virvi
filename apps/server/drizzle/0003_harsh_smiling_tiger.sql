CREATE TABLE "dmca_counter_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"notice_id" uuid NOT NULL,
	"user_id" uuid,
	"respondent_name" text NOT NULL,
	"respondent_email" text NOT NULL,
	"respondent_phone" text,
	"respondent_address" text NOT NULL,
	"removed_material_description" text NOT NULL,
	"good_faith_statement" text NOT NULL,
	"perjury_confirmed" boolean NOT NULL,
	"jurisdiction_consent" boolean NOT NULL,
	"signature" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"admin_notes" text,
	"reviewed_by" uuid,
	"forwarded_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dmca_notices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"case_number" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"claimant_name" text NOT NULL,
	"claimant_organization" text,
	"claimant_email" text NOT NULL,
	"claimant_phone" text,
	"claimant_address" text NOT NULL,
	"work_description" text NOT NULL,
	"work_url" text,
	"infringing_urls" jsonb NOT NULL,
	"good_faith_confirmed" boolean NOT NULL,
	"perjury_confirmed" boolean NOT NULL,
	"signature" text NOT NULL,
	"target_type" text,
	"target_id" text,
	"target_user_id" uuid,
	"strike_active" boolean DEFAULT false NOT NULL,
	"admin_notes" text,
	"reviewed_by" uuid,
	"reviewed_at" timestamp with time zone,
	"restore_eligible_at" timestamp with time zone,
	"reporter_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dmca_notices_case_number_unique" UNIQUE("case_number")
);
--> statement-breakpoint
ALTER TABLE "dmca_counter_notices" ADD CONSTRAINT "dmca_counter_notices_notice_id_dmca_notices_id_fk" FOREIGN KEY ("notice_id") REFERENCES "public"."dmca_notices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dmca_counter_notices" ADD CONSTRAINT "dmca_counter_notices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dmca_counter_notices" ADD CONSTRAINT "dmca_counter_notices_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dmca_notices" ADD CONSTRAINT "dmca_notices_target_user_id_users_id_fk" FOREIGN KEY ("target_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "dmca_notices" ADD CONSTRAINT "dmca_notices_reviewed_by_users_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "dmca_counter_notices_notice_idx" ON "dmca_counter_notices" USING btree ("notice_id");--> statement-breakpoint
CREATE INDEX "dmca_counter_notices_status_idx" ON "dmca_counter_notices" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "dmca_notices_status_idx" ON "dmca_notices" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "dmca_notices_target_strike_idx" ON "dmca_notices" USING btree ("target_user_id","strike_active");