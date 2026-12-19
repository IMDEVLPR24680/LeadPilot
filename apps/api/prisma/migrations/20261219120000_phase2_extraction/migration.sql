-- CreateEnum
CREATE TYPE "ConnectorKind" AS ENUM ('places_discovery', 'directory_crawler', 'provider_api', 'manual');

-- CreateEnum
CREATE TYPE "CategoryMethod" AS ENUM ('rule', 'llm', 'manual', 'import');

-- AlterTable
ALTER TABLE "companies" ADD COLUMN     "category_method" "CategoryMethod",
ADD COLUMN     "category_reason" TEXT,
ADD COLUMN     "content_hash" TEXT,
ADD COLUMN     "edited_fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "last_seen_at" TIMESTAMP(3),
ADD COLUMN     "place_id" TEXT,
ADD COLUMN     "review_reason" TEXT;

-- AlterTable
ALTER TABLE "extraction_jobs" ADD COLUMN     "created_by" UUID;

-- AlterTable
ALTER TABLE "sources" ADD COLUMN     "blocked_at" TIMESTAMP(3),
ADD COLUMN     "blocked_reason" TEXT,
ADD COLUMN     "config" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "connector" "ConnectorKind" NOT NULL DEFAULT 'manual',
ADD COLUMN     "default_query" JSONB,
ADD COLUMN     "schedule" TEXT;

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT,
    "link" TEXT,
    "read_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "notifications_user_id_read_at_created_at_idx" ON "notifications"("user_id", "read_at", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "companies_place_id_key" ON "companies"("place_id");

-- CreateIndex
CREATE INDEX "companies_status_collected_at_idx" ON "companies"("status", "collected_at");

-- CreateIndex
CREATE INDEX "companies_source_id_idx" ON "companies"("source_id");

-- CreateIndex
CREATE INDEX "companies_retention_until_idx" ON "companies"("retention_until");

-- AddForeignKey
ALTER TABLE "extraction_jobs" ADD CONSTRAINT "extraction_jobs_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

