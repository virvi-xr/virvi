CREATE TABLE "proof_chat_conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"identity_a_id" uuid NOT NULL,
	"identity_b_id" uuid NOT NULL,
	"initiated_by_identity_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"blocked_by_identity_id" uuid,
	"last_message_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "proof_chat_devices" (
	"id" uuid PRIMARY KEY NOT NULL,
	"identity_id" uuid NOT NULL,
	"label" text NOT NULL,
	"x25519_identity_key" text NOT NULL,
	"x25519_signed_prekey" text NOT NULL,
	"x25519_signed_prekey_id" integer DEFAULT 1 NOT NULL,
	"ml_kem768_public_key" text NOT NULL,
	"ml_kem768_prekey_id" integer DEFAULT 1 NOT NULL,
	"bundle_json" jsonb NOT NULL,
	"bundle_proof_json" jsonb NOT NULL,
	"encrypted_key_vault" jsonb,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "proof_chat_messages" (
	"id" uuid PRIMARY KEY NOT NULL,
	"conversation_id" uuid NOT NULL,
	"sender_identity_id" uuid NOT NULL,
	"sender_device_id" uuid NOT NULL,
	"recipient_device_id" uuid NOT NULL,
	"message_kind" text DEFAULT 'message' NOT NULL,
	"has_proof_signature" boolean DEFAULT false NOT NULL,
	"envelope_json" jsonb NOT NULL,
	"sender_copy_json" jsonb,
	"delivered_at" timestamp with time zone,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "proof_chat_one_time_prekeys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"device_id" uuid NOT NULL,
	"key_id" integer NOT NULL,
	"public_key" text NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "proof_chat_settings" (
	"identity_id" uuid PRIMARY KEY NOT NULL,
	"contact_policy" text DEFAULT 'requests' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "proof_chat_conversations" ADD CONSTRAINT "proof_chat_conversations_identity_a_id_identities_id_fk" FOREIGN KEY ("identity_a_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proof_chat_conversations" ADD CONSTRAINT "proof_chat_conversations_identity_b_id_identities_id_fk" FOREIGN KEY ("identity_b_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proof_chat_conversations" ADD CONSTRAINT "proof_chat_conversations_initiated_by_identity_id_identities_id_fk" FOREIGN KEY ("initiated_by_identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proof_chat_conversations" ADD CONSTRAINT "proof_chat_conversations_blocked_by_identity_id_identities_id_fk" FOREIGN KEY ("blocked_by_identity_id") REFERENCES "public"."identities"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proof_chat_devices" ADD CONSTRAINT "proof_chat_devices_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proof_chat_messages" ADD CONSTRAINT "proof_chat_messages_conversation_id_proof_chat_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."proof_chat_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proof_chat_messages" ADD CONSTRAINT "proof_chat_messages_sender_identity_id_identities_id_fk" FOREIGN KEY ("sender_identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proof_chat_messages" ADD CONSTRAINT "proof_chat_messages_sender_device_id_proof_chat_devices_id_fk" FOREIGN KEY ("sender_device_id") REFERENCES "public"."proof_chat_devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proof_chat_messages" ADD CONSTRAINT "proof_chat_messages_recipient_device_id_proof_chat_devices_id_fk" FOREIGN KEY ("recipient_device_id") REFERENCES "public"."proof_chat_devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proof_chat_one_time_prekeys" ADD CONSTRAINT "proof_chat_one_time_prekeys_device_id_proof_chat_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."proof_chat_devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proof_chat_settings" ADD CONSTRAINT "proof_chat_settings_identity_id_identities_id_fk" FOREIGN KEY ("identity_id") REFERENCES "public"."identities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "proof_chat_conversations_pair_uq" ON "proof_chat_conversations" USING btree ("identity_a_id","identity_b_id");--> statement-breakpoint
CREATE INDEX "proof_chat_conversations_a_idx" ON "proof_chat_conversations" USING btree ("identity_a_id","last_message_at");--> statement-breakpoint
CREATE INDEX "proof_chat_conversations_b_idx" ON "proof_chat_conversations" USING btree ("identity_b_id","last_message_at");--> statement-breakpoint
CREATE INDEX "proof_chat_devices_identity_status_idx" ON "proof_chat_devices" USING btree ("identity_id","status");--> statement-breakpoint
CREATE INDEX "proof_chat_messages_conv_created_idx" ON "proof_chat_messages" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "proof_chat_otpk_device_key_uq" ON "proof_chat_one_time_prekeys" USING btree ("device_id","key_id");--> statement-breakpoint
CREATE INDEX "proof_chat_otpk_device_avail_idx" ON "proof_chat_one_time_prekeys" USING btree ("device_id","consumed_at");