ALTER TABLE "files" DROP CONSTRAINT "file_size_positive";--> statement-breakpoint
ALTER TABLE "files" ALTER COLUMN "r2_object_key" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "files" ADD COLUMN "external_media" jsonb;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "file_storage_shape" CHECK (("files"."external_media" is null and "files"."r2_object_key" is not null and "files"."size_bytes" > 0) or ("files"."external_media" is not null and "files"."r2_object_key" is null and "files"."size_bytes" = 0));--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "file_size_positive" CHECK ("files"."size_bytes" >= 0);