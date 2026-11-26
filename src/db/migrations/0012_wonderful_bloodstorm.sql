CREATE TABLE "media_providers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_id" text NOT NULL,
	"name" text NOT NULL,
	"website_url" text NOT NULL,
	"endpoint_url" text NOT NULL,
	"schemes" jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "media_providers" ADD CONSTRAINT "media_providers_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_providers_owner" ON "media_providers" USING btree ("owner_id");--> statement-breakpoint
CREATE UNIQUE INDEX "media_providers_owner_endpoint" ON "media_providers" USING btree ("owner_id","endpoint_url");