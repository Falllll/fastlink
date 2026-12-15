CREATE TABLE "job_state" (
	"name" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "link_daily_stats" ADD COLUMN "devices" jsonb DEFAULT '{}'::jsonb NOT NULL;