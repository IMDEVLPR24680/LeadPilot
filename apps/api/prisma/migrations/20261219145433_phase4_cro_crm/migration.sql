-- CreateEnum
CREATE TYPE "CrmStage" AS ENUM ('new', 'contacted', 'meeting', 'proposal', 'won', 'lost');

-- CreateEnum
CREATE TYPE "CroMode" AS ENUM ('off', 'review', 'autopilot');

-- CreateEnum
CREATE TYPE "KnowledgeType" AS ENUM ('service', 'faq', 'price_range', 'link');

-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "ai_answered_through" TIMESTAMP(3),
ADD COLUMN     "ai_disclosed" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "ai_draft" TEXT,
ADD COLUMN     "ai_turns" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "escalation_reason" TEXT;

-- AlterTable
ALTER TABLE "crm_leads" ADD COLUMN     "assigned_at" TIMESTAMP(3),
ADD COLUMN     "conversation_id" UUID,
ADD COLUMN     "handover_summary" TEXT,
ADD COLUMN     "push_error" TEXT,
ADD COLUMN     "push_status" TEXT,
ALTER COLUMN "stage" DROP DEFAULT;

-- Keep any existing stage values (unknown ones become 'new').
ALTER TABLE "crm_leads" ALTER COLUMN "stage" TYPE "CrmStage"
  USING (CASE WHEN "stage" IN ('new','contacted','meeting','proposal','won','lost') THEN "stage" ELSE 'new' END)::"CrmStage";
ALTER TABLE "crm_leads" ALTER COLUMN "stage" SET DEFAULT 'new';

-- AlterTable
ALTER TABLE "messages" ADD COLUMN     "qualification_id" UUID;

-- AlterTable
ALTER TABLE "qualifications" ADD COLUMN     "action" TEXT,
ADD COLUMN     "cost_usd" DECIMAL(10,5),
ADD COLUMN     "explicit_interest" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "input_tokens" INTEGER,
ADD COLUMN     "model" TEXT,
ADD COLUMN     "model_score" INTEGER,
ADD COLUMN     "need" TEXT,
ADD COLUMN     "output_tokens" INTEGER;

-- CreateTable
CREATE TABLE "crm_notes" (
    "id" UUID NOT NULL,
    "crm_lead_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "crm_notes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "crm_connectors" (
    "id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "config" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "crm_connectors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cro_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "agent_name" TEXT NOT NULL DEFAULT 'Ayesha',
    "service_summary" TEXT NOT NULL DEFAULT '(placeholder) B2B services for growing businesses',
    "email_mode" "CroMode" NOT NULL DEFAULT 'review',
    "whatsapp_mode" "CroMode" NOT NULL DEFAULT 'review',
    "reply_delay_seconds" INTEGER NOT NULL DEFAULT 45,
    "daily_budget_usd" DECIMAL(10,2) NOT NULL DEFAULT 5,
    "handover_threshold" INTEGER NOT NULL DEFAULT 70,
    "weights" JSONB NOT NULL,
    "escalation_words" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "max_ai_turns" INTEGER NOT NULL DEFAULT 20,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cro_settings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "knowledge_items" (
    "id" UUID NOT NULL,
    "type" "KnowledgeType" NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "industry_id" UUID,
    "approved" BOOLEAN NOT NULL DEFAULT false,
    "approved_by" UUID,
    "approved_at" TIMESTAMP(3),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "knowledge_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "crm_notes_crm_lead_id_created_at_idx" ON "crm_notes"("crm_lead_id", "created_at");

-- CreateIndex
CREATE INDEX "knowledge_items_approved_active_idx" ON "knowledge_items"("approved", "active");

-- (crm_leads_assigned_to_stage_idx survives the type change above.)

-- CreateIndex
CREATE INDEX "crm_leads_stage_created_at_idx" ON "crm_leads"("stage", "created_at");

-- AddForeignKey
ALTER TABLE "crm_notes" ADD CONSTRAINT "crm_notes_crm_lead_id_fkey" FOREIGN KEY ("crm_lead_id") REFERENCES "crm_leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "crm_notes" ADD CONSTRAINT "crm_notes_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_items" ADD CONSTRAINT "knowledge_items_industry_id_fkey" FOREIGN KEY ("industry_id") REFERENCES "industries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "knowledge_items" ADD CONSTRAINT "knowledge_items_approved_by_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
