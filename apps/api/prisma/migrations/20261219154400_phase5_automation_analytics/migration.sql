-- CreateEnum
CREATE TYPE "AutomationRunStatus" AS ENUM ('queued', 'running', 'done', 'skipped', 'failed', 'dead', 'dry_run', 'dismissed');

-- AlterTable
ALTER TABLE "automation_rules" ADD COLUMN     "created_by_id" UUID,
ADD COLUMN     "description" TEXT,
ADD COLUMN     "dry_run" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "last_fired_at" TIMESTAMP(3),
ADD COLUMN     "last_run_at" TIMESTAMP(3),
ALTER COLUMN "active" SET DEFAULT false;

-- AlterTable
ALTER TABLE "companies" ADD COLUMN     "tags" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "last_outbound_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "messages" ADD COLUMN     "automation_run_id" UUID;

-- CreateTable
CREATE TABLE "automation_events" (
    "id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "company_id" UUID,
    "contact_id" UUID,
    "conversation_id" UUID,
    "campaign_id" UUID,
    "depth" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMP(3),

    CONSTRAINT "automation_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_runs" (
    "id" UUID NOT NULL,
    "rule_id" UUID NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "event_id" UUID,
    "company_id" UUID,
    "contact_id" UUID,
    "conversation_id" UUID,
    "campaign_id" UUID,
    "depth" INTEGER NOT NULL DEFAULT 0,
    "status" "AutomationRunStatus" NOT NULL DEFAULT 'queued',
    "skip_reason" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "log" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "automation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "metrics_daily" (
    "day" DATE NOT NULL,
    "metric" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT '',
    "industry_id" TEXT NOT NULL DEFAULT '',
    "value" DOUBLE PRECISION NOT NULL,

    CONSTRAINT "metrics_daily_pkey" PRIMARY KEY ("day","metric","channel","industry_id")
);

-- CreateTable
CREATE TABLE "app_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "time_zone" TEXT NOT NULL DEFAULT 'Asia/Karachi',
    "automation_paused" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "app_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "automation_events_processed_at_created_at_idx" ON "automation_events"("processed_at", "created_at");

-- CreateIndex
CREATE INDEX "automation_runs_status_created_at_idx" ON "automation_runs"("status", "created_at");

-- CreateIndex
CREATE INDEX "automation_runs_contact_id_created_at_idx" ON "automation_runs"("contact_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "automation_runs_rule_id_dedupe_key_key" ON "automation_runs"("rule_id", "dedupe_key");

-- CreateIndex
CREATE INDEX "automation_rules_active_trigger_type_idx" ON "automation_rules"("active", "trigger_type");

-- CreateIndex
CREATE INDEX "companies_tags_idx" ON "companies" USING GIN ("tags");

-- CreateIndex
CREATE INDEX "companies_created_at_idx" ON "companies"("created_at");

-- CreateIndex
CREATE INDEX "messages_automation_run_id_idx" ON "messages"("automation_run_id");

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_automation_run_id_fkey" FOREIGN KEY ("automation_run_id") REFERENCES "automation_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_rules" ADD CONSTRAINT "automation_rules_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_runs" ADD CONSTRAINT "automation_runs_rule_id_fkey" FOREIGN KEY ("rule_id") REFERENCES "automation_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill: when we last wrote to each conversation (for "no reply in X days").
UPDATE "conversations" c
SET "last_outbound_at" = m.last_out
FROM (SELECT "conversation_id", MAX("created_at") AS last_out FROM "messages" WHERE "direction" = 'outbound' GROUP BY "conversation_id") m
WHERE m."conversation_id" = c."id";
