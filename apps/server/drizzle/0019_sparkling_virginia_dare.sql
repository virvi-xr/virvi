CREATE TABLE "asset_purchases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_item_id" uuid NOT NULL,
	"buyer_id" uuid NOT NULL,
	"seller_id" uuid,
	"price_cents" integer NOT NULL,
	"platform_fee_bps" integer DEFAULT 1000 NOT NULL,
	"platform_fee_cents" integer DEFAULT 0 NOT NULL,
	"seller_net_cents" integer DEFAULT 0 NOT NULL,
	"currency" text DEFAULT 'usd' NOT NULL,
	"stripe_session_id" text,
	"stripe_payment_intent_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"receipt_number" text,
	"ledger_entry_id" uuid,
	"purchased_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_purchases_stripe_session_id_unique" UNIQUE("stripe_session_id"),
	CONSTRAINT "asset_purchases_stripe_payment_intent_id_unique" UNIQUE("stripe_payment_intent_id"),
	CONSTRAINT "asset_purchases_receipt_number_unique" UNIQUE("receipt_number")
);
--> statement-breakpoint
ALTER TABLE "asset_purchases" ADD CONSTRAINT "asset_purchases_asset_item_id_asset_library_items_id_fk" FOREIGN KEY ("asset_item_id") REFERENCES "public"."asset_library_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_purchases" ADD CONSTRAINT "asset_purchases_buyer_id_users_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_purchases" ADD CONSTRAINT "asset_purchases_seller_id_users_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_purchases" ADD CONSTRAINT "asset_purchases_ledger_entry_id_creator_ledger_entries_id_fk" FOREIGN KEY ("ledger_entry_id") REFERENCES "public"."creator_ledger_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "asset_purchases_completed_buyer_asset_uq" ON "asset_purchases" USING btree ("asset_item_id","buyer_id") WHERE "asset_purchases"."status" = 'completed';--> statement-breakpoint
CREATE INDEX "asset_purchases_buyer_created_idx" ON "asset_purchases" USING btree ("buyer_id","created_at");--> statement-breakpoint
CREATE INDEX "asset_purchases_seller_created_idx" ON "asset_purchases" USING btree ("seller_id","created_at");