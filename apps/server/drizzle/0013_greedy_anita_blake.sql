CREATE TABLE "stream_hour_credits" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"balance_minutes" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "stream_hour_credits" ADD CONSTRAINT "stream_hour_credits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;