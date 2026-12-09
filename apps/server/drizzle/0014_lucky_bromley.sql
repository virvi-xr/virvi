CREATE TABLE "proof_welcome_drop_entries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chain" text NOT NULL,
	"contract_address" text NOT NULL,
	"user_id" uuid NOT NULL,
	"identity_id" uuid,
	"wallet_address" text NOT NULL,
	"account_ref" text NOT NULL,
	"qualifying_kind" text NOT NULL,
	"qualifying_identifier" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"tx_hash" text,
	"tx_nonce" integer,
	"raw_tx" text,
	"claim_deadline" bigint,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_retry_at" timestamp with time zone,
	"last_error" text,
	"blocked_at" timestamp with time zone,
	"blocked_by_user_id" uuid,
	"blocked_reason" text,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "proof_welcome_drop_identifiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chain" text NOT NULL,
	"contract_address" text NOT NULL,
	"entry_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"identifier" text NOT NULL,
	"display_label" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "proof_welcome_drop_entries" ADD CONSTRAINT "proof_welcome_drop_entries_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proof_welcome_drop_entries" ADD CONSTRAINT "proof_welcome_drop_entries_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proof_welcome_drop_entries" ADD CONSTRAINT "proof_welcome_drop_entries_blocked_by_user_id_users_id_fk" FOREIGN KEY ("blocked_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proof_welcome_drop_identifiers" ADD CONSTRAINT "proof_welcome_drop_identifiers_entry_id_proof_welcome_drop_entries_id_fk" FOREIGN KEY ("entry_id") REFERENCES "public"."proof_welcome_drop_entries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proof_welcome_drop_identifiers" ADD CONSTRAINT "proof_welcome_drop_identifiers_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "proof_welcome_drop_entries_account_uq" ON "proof_welcome_drop_entries" USING btree ("chain","contract_address","user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "proof_welcome_drop_entries_wallet_uq" ON "proof_welcome_drop_entries" USING btree ("chain","contract_address","wallet_address");--> statement-breakpoint
CREATE UNIQUE INDEX "proof_welcome_drop_entries_ref_uq" ON "proof_welcome_drop_entries" USING btree ("chain","contract_address","account_ref");--> statement-breakpoint
CREATE INDEX "proof_welcome_drop_entries_status_idx" ON "proof_welcome_drop_entries" USING btree ("chain","contract_address","status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "proof_welcome_drop_identifiers_uq" ON "proof_welcome_drop_identifiers" USING btree ("chain","contract_address","kind","identifier");--> statement-breakpoint
CREATE INDEX "proof_welcome_drop_identifiers_entry_idx" ON "proof_welcome_drop_identifiers" USING btree ("entry_id");