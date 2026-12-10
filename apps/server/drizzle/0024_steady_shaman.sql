CREATE TABLE "oauth_identity_tokens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"client_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"scopes" text[] NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oauth_identity_tokens_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "oidc_signing_keys" (
	"kid" text PRIMARY KEY NOT NULL,
	"alg" text DEFAULT 'ES256' NOT NULL,
	"public_jwk" jsonb NOT NULL,
	"private_key_enc" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"retired_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "oauth_codes" ALTER COLUMN "code_challenge" SET DEFAULT '';--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD COLUMN "owner_id" uuid;--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD COLUMN "homepage_url" text;--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD COLUMN "logo_url" text;--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD COLUMN "client_type" text DEFAULT 'public' NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD COLUMN "client_secret_hash" text;--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD COLUMN "client_secret_prefix" text;--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD COLUMN "allowed_scopes" text[] DEFAULT ARRAY['openid','profile','email','proof','wallets']::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_codes" ADD COLUMN "scopes" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_codes" ADD COLUMN "nonce" text;--> statement-breakpoint
ALTER TABLE "oauth_codes" ADD COLUMN "auth_time" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "oauth_identity_tokens" ADD CONSTRAINT "oauth_identity_tokens_client_id_oauth_clients_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_clients"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_identity_tokens" ADD CONSTRAINT "oauth_identity_tokens_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "oauth_identity_tokens_user_idx" ON "oauth_identity_tokens" USING btree ("user_id","revoked_at");--> statement-breakpoint
CREATE INDEX "oauth_identity_tokens_client_idx" ON "oauth_identity_tokens" USING btree ("client_id");--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD CONSTRAINT "oauth_clients_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "oauth_clients_owner_idx" ON "oauth_clients" USING btree ("owner_id");