CREATE TABLE "creator_ledger_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"source" text NOT NULL,
	"reference_type" text NOT NULL,
	"reference_id" text,
	"gross_cents" integer DEFAULT 0 NOT NULL,
	"platform_fee_bps" integer DEFAULT 1000 NOT NULL,
	"platform_fee_cents" integer DEFAULT 0 NOT NULL,
	"net_cents" integer NOT NULL,
	"currency" text DEFAULT 'usd' NOT NULL,
	"status" text DEFAULT 'available' NOT NULL,
	"available_at" timestamp with time zone DEFAULT now() NOT NULL,
	"receipt_number" text NOT NULL,
	"description" text NOT NULL,
	"metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "creator_ledger_entries_receipt_number_unique" UNIQUE("receipt_number")
);
--> statement-breakpoint
CREATE TABLE "creator_payout_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text DEFAULT 'stripe_connect' NOT NULL,
	"stripe_account_id" text,
	"country" text DEFAULT 'US' NOT NULL,
	"currency" text DEFAULT 'usd' NOT NULL,
	"onboarding_status" text DEFAULT 'not_started' NOT NULL,
	"charges_enabled" boolean DEFAULT false NOT NULL,
	"payouts_enabled" boolean DEFAULT false NOT NULL,
	"details_submitted" boolean DEFAULT false NOT NULL,
	"tax_form_status" text DEFAULT 'unsubmitted' NOT NULL,
	"requirements_due" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"payout_hold" boolean DEFAULT false NOT NULL,
	"payout_hold_reason" text,
	"payout_hold_set_by" uuid,
	"payout_hold_set_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "creator_payout_accounts_user_id_unique" UNIQUE("user_id"),
	CONSTRAINT "creator_payout_accounts_stripe_account_id_unique" UNIQUE("stripe_account_id")
);
--> statement-breakpoint
CREATE TABLE "creator_payouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"payout_account_id" uuid,
	"amount_cents" integer NOT NULL,
	"currency" text DEFAULT 'usd' NOT NULL,
	"status" text DEFAULT 'requested' NOT NULL,
	"stripe_transfer_id" text,
	"failure_reason" text,
	"receipt_number" text NOT NULL,
	"ledger_entry_id" uuid,
	"processed_by" uuid,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "creator_payouts_stripe_transfer_id_unique" UNIQUE("stripe_transfer_id"),
	CONSTRAINT "creator_payouts_receipt_number_unique" UNIQUE("receipt_number")
);
--> statement-breakpoint
ALTER TABLE "creator_ledger_entries" ADD CONSTRAINT "creator_ledger_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creator_payout_accounts" ADD CONSTRAINT "creator_payout_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creator_payout_accounts" ADD CONSTRAINT "creator_payout_accounts_payout_hold_set_by_users_id_fk" FOREIGN KEY ("payout_hold_set_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creator_payouts" ADD CONSTRAINT "creator_payouts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creator_payouts" ADD CONSTRAINT "creator_payouts_payout_account_id_creator_payout_accounts_id_fk" FOREIGN KEY ("payout_account_id") REFERENCES "public"."creator_payout_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creator_payouts" ADD CONSTRAINT "creator_payouts_ledger_entry_id_creator_ledger_entries_id_fk" FOREIGN KEY ("ledger_entry_id") REFERENCES "public"."creator_ledger_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "creator_payouts" ADD CONSTRAINT "creator_payouts_processed_by_users_id_fk" FOREIGN KEY ("processed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "creator_ledger_entries_user_created_idx" ON "creator_ledger_entries" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "creator_ledger_entries_user_status_idx" ON "creator_ledger_entries" USING btree ("user_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "creator_ledger_entries_ref_uq" ON "creator_ledger_entries" USING btree ("source","reference_type","reference_id");--> statement-breakpoint
CREATE INDEX "creator_payout_accounts_status_idx" ON "creator_payout_accounts" USING btree ("onboarding_status","payout_hold");--> statement-breakpoint
CREATE INDEX "creator_payouts_user_created_idx" ON "creator_payouts" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "creator_payouts_status_idx" ON "creator_payouts" USING btree ("status","requested_at");