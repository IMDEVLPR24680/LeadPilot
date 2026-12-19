-- Phase 3: email + WhatsApp sending, tracking, consent and suppression.
-- CreateEnum
CREATE TYPE "ConsentMode" AS ENUM ('opt_out_ok', 'consent_required', 'blocked');

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "RecipientStatus" ADD VALUE 'bounced';
ALTER TYPE "RecipientStatus" ADD VALUE 'skipped_no_consent';
ALTER TYPE "RecipientStatus" ADD VALUE 'skipped_no_address';

-- AlterEnum
ALTER TYPE "SourceType" ADD VALUE 'inbound';

-- DropIndex
DROP INDEX "conversations_status_idx";

-- AlterTable
ALTER TABLE "campaign_recipients" ADD COLUMN     "address_hash" TEXT,
ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "failure_reason" TEXT,
ADD COLUMN     "personalisation" TEXT,
ADD COLUMN     "queued_at" TIMESTAMP(3),
ADD COLUMN     "read_at" TIMESTAMP(3),
ADD COLUMN     "skip_reason" TEXT,
ADD COLUMN     "tracking_token" TEXT NOT NULL;

-- AlterTable
ALTER TABLE "campaigns" DROP COLUMN "industry_filter",
DROP COLUMN "schedule",
ADD COLUMN     "audience" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "completed_at" TIMESTAMP(3),
ADD COLUMN     "launched_by_id" UUID,
ADD COLUMN     "send_window" JSONB,
ADD COLUMN     "sending_domain_id" UUID,
ADD COLUMN     "start_at" TIMESTAMP(3),
ADD COLUMN     "started_at" TIMESTAMP(3),
ADD COLUMN     "timezone" TEXT NOT NULL DEFAULT 'UTC',
ADD COLUMN     "wa_number_id" UUID;

-- AlterTable
ALTER TABLE "contacts" ADD COLUMN     "is_general" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "opt_in_at" TIMESTAMP(3),
ADD COLUMN     "opt_in_source" TEXT,
ADD COLUMN     "wa_opt_in_at" TIMESTAMP(3),
ADD COLUMN     "wa_opt_in_source" TEXT,
ADD COLUMN     "wa_opt_in_status" "OptInStatus" NOT NULL DEFAULT 'unknown';

-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "campaign_id" UUID,
ADD COLUMN     "last_inbound_at" TIMESTAMP(3),
ADD COLUMN     "last_message_at" TIMESTAMP(3),
ADD COLUMN     "subject" TEXT;

-- AlterTable
ALTER TABLE "messages" ADD COLUMN     "campaign_id" UUID,
ADD COLUMN     "error" TEXT,
ADD COLUMN     "sent_by_id" UUID,
ADD COLUMN     "template_id" UUID;

-- AlterTable
ALTER TABLE "suppression_list" ADD COLUMN     "contact_id" UUID,
ADD COLUMN     "source" TEXT;

-- AlterTable
ALTER TABLE "templates" ADD COLUMN     "active" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "wa_category" TEXT,
ADD COLUMN     "wa_external_id" TEXT,
ADD COLUMN     "wa_rejected_reason" TEXT;

-- CreateTable
CREATE TABLE "sending_domains" (
    "id" UUID NOT NULL,
    "domain" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'ses',
    "spf_ok" BOOLEAN,
    "dkim_ok" BOOLEAN,
    "dmarc_ok" BOOLEAN,
    "details" JSONB,
    "checked_at" TIMESTAMP(3),
    "hourly_cap" INTEGER NOT NULL DEFAULT 20,
    "daily_cap" INTEGER NOT NULL DEFAULT 100,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sending_domains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wa_numbers" (
    "id" UUID NOT NULL,
    "phone_number_id" TEXT NOT NULL,
    "display_number" TEXT NOT NULL,
    "verified_name" TEXT,
    "quality_rating" TEXT NOT NULL DEFAULT 'UNKNOWN',
    "messaging_limit" TEXT,
    "status" TEXT NOT NULL DEFAULT 'active',
    "hourly_cap" INTEGER NOT NULL DEFAULT 30,
    "daily_cap" INTEGER NOT NULL DEFAULT 250,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wa_numbers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "provider_events" (
    "id" UUID NOT NULL,
    "provider" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "provider_msg_id" TEXT,
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "payload" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "processed_at" TIMESTAMP(3),
    "error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "provider_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "consent_rules" (
    "id" UUID NOT NULL,
    "country" TEXT NOT NULL,
    "channel" "Channel" NOT NULL,
    "mode" "ConsentMode" NOT NULL,
    "note" TEXT,

    CONSTRAINT "consent_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "opt_out_keywords" (
    "id" UUID NOT NULL,
    "keyword" TEXT NOT NULL,
    "language" TEXT NOT NULL,

    CONSTRAINT "opt_out_keywords_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sending_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "sender_name" TEXT NOT NULL,
    "company_name" TEXT NOT NULL,
    "physical_address" TEXT NOT NULL,
    "from_local_part" TEXT NOT NULL DEFAULT 'hello',
    "reply_domain" TEXT,
    "wa_click_to_chat" TEXT,
    "default_domain_id" UUID,
    "default_wa_number_id" UUID,
    "configured_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "sending_settings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "sending_domains_domain_key" ON "sending_domains"("domain");

-- CreateIndex
CREATE UNIQUE INDEX "wa_numbers_phone_number_id_key" ON "wa_numbers"("phone_number_id");

-- CreateIndex
CREATE INDEX "provider_events_processed_at_created_at_idx" ON "provider_events"("processed_at", "created_at");

-- CreateIndex
CREATE INDEX "provider_events_provider_msg_id_idx" ON "provider_events"("provider_msg_id");

-- CreateIndex
CREATE UNIQUE INDEX "provider_events_provider_event_id_key" ON "provider_events"("provider", "event_id");

-- CreateIndex
CREATE UNIQUE INDEX "consent_rules_country_channel_key" ON "consent_rules"("country", "channel");

-- CreateIndex
CREATE UNIQUE INDEX "opt_out_keywords_keyword_key" ON "opt_out_keywords"("keyword");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_recipients_tracking_token_key" ON "campaign_recipients"("tracking_token");

-- CreateIndex
CREATE INDEX "campaign_recipients_campaign_id_status_idx" ON "campaign_recipients"("campaign_id", "status");

-- CreateIndex
CREATE INDEX "conversations_status_last_message_at_idx" ON "conversations"("status", "last_message_at");

-- AddForeignKey
ALTER TABLE "suppression_list" ADD CONSTRAINT "suppression_list_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "contacts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_sending_domain_id_fkey" FOREIGN KEY ("sending_domain_id") REFERENCES "sending_domains"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_wa_number_id_fkey" FOREIGN KEY ("wa_number_id") REFERENCES "wa_numbers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "templates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "messages" ADD CONSTRAINT "messages_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;

