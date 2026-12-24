CREATE TABLE "world_cast_relays" (
	"setup_id" uuid PRIMARY KEY NOT NULL,
	"generation" uuid DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" uuid NOT NULL,
	"wallet" text NOT NULL,
	"grants" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"state" text DEFAULT 'pairing' NOT NULL,
	"parts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"lease" uuid,
	"lease_until" timestamp with time zone,
	"booking_id" uuid,
	"wait_clear" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
ALTER TABLE "location_setups" ADD COLUMN "world_layout" jsonb;--> statement-breakpoint
ALTER TABLE "world_cast_relays" ADD CONSTRAINT "world_cast_relays_setup_id_location_setups_id_fk" FOREIGN KEY ("setup_id") REFERENCES "public"."location_setups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "world_cast_relays" ADD CONSTRAINT "world_cast_relays_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;