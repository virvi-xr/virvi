CREATE TABLE "studio_design_pool_contributions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"design_id" uuid NOT NULL,
	"user_id" uuid,
	"kind" text NOT NULL,
	"amount" integer NOT NULL,
	"remaining" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"closed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "studio_design_pool_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"design_id" uuid NOT NULL,
	"contribution_id" uuid,
	"user_id" uuid,
	"kind" text NOT NULL,
	"action" text NOT NULL,
	"delta" integer NOT NULL,
	"reason" text,
	"job_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "studio_jobs" ADD COLUMN "counted_pool_contribution_id" uuid;--> statement-breakpoint
ALTER TABLE "studio_design_pool_contributions" ADD CONSTRAINT "studio_design_pool_contributions_design_id_studio_designs_id_fk" FOREIGN KEY ("design_id") REFERENCES "public"."studio_designs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_design_pool_contributions" ADD CONSTRAINT "studio_design_pool_contributions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_design_pool_ledger" ADD CONSTRAINT "studio_design_pool_ledger_design_id_studio_designs_id_fk" FOREIGN KEY ("design_id") REFERENCES "public"."studio_designs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_design_pool_ledger" ADD CONSTRAINT "studio_design_pool_ledger_contribution_id_studio_design_pool_contributions_id_fk" FOREIGN KEY ("contribution_id") REFERENCES "public"."studio_design_pool_contributions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "studio_design_pool_ledger" ADD CONSTRAINT "studio_design_pool_ledger_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "studio_design_pool_contrib_design_idx" ON "studio_design_pool_contributions" USING btree ("design_id","created_at");--> statement-breakpoint
CREATE INDEX "studio_design_pool_contrib_user_idx" ON "studio_design_pool_contributions" USING btree ("design_id","user_id");--> statement-breakpoint
CREATE INDEX "studio_design_pool_ledger_design_idx" ON "studio_design_pool_ledger" USING btree ("design_id","created_at");--> statement-breakpoint
ALTER TABLE "studio_jobs" ADD CONSTRAINT "studio_jobs_counted_pool_contribution_id_studio_design_pool_contributions_id_fk" FOREIGN KEY ("counted_pool_contribution_id") REFERENCES "public"."studio_design_pool_contributions"("id") ON DELETE set null ON UPDATE no action;