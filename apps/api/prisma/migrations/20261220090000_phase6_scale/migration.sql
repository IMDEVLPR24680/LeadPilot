-- Phase 6: batched time rules, and audit_logs partitioned by month.

-- Time rules work through every matching lead over several ticks.
ALTER TABLE "automation_rules" ADD COLUMN "pending_tick" TIMESTAMP(3), ADD COLUMN "pending_cursor" UUID;

-- audit_logs: append-only and the largest table over time. Monthly partitions keep
-- indexes small and make retention a cheap DROP (see AuditPartitionService).
ALTER TABLE "audit_logs" RENAME TO "audit_logs_unpartitioned";
ALTER TABLE "audit_logs_unpartitioned" RENAME CONSTRAINT "audit_logs_pkey" TO "audit_logs_unpartitioned_pkey";
ALTER INDEX "audit_logs_entity_entity_id_idx" RENAME TO "audit_logs_unpartitioned_entity_idx";
ALTER INDEX "audit_logs_actor_id_created_at_idx" RENAME TO "audit_logs_unpartitioned_actor_idx";
ALTER INDEX "audit_logs_action_created_at_idx" RENAME TO "audit_logs_unpartitioned_action_idx";
ALTER INDEX "audit_logs_created_at_idx" RENAME TO "audit_logs_unpartitioned_created_idx";

CREATE TABLE "audit_logs" (
    "id" BIGINT NOT NULL DEFAULT nextval('audit_logs_id_seq'),
    "actor_type" "ActorType" NOT NULL,
    "actor_id" TEXT,
    "action" TEXT NOT NULL,
    "entity" TEXT NOT NULL,
    "entity_id" TEXT,
    "before_json" JSONB,
    "after_json" JSONB,
    "ip" TEXT,
    "request_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id", "created_at")
) PARTITION BY RANGE ("created_at");

ALTER SEQUENCE "audit_logs_id_seq" OWNED BY "audit_logs"."id";

CREATE INDEX "audit_logs_entity_entity_id_idx" ON "audit_logs"("entity", "entity_id");
CREATE INDEX "audit_logs_actor_id_created_at_idx" ON "audit_logs"("actor_id", "created_at");
CREATE INDEX "audit_logs_action_created_at_idx" ON "audit_logs"("action", "created_at");
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at");

-- Rows outside every monthly partition land here; the service creates months ahead.
CREATE TABLE "audit_logs_default" PARTITION OF "audit_logs" DEFAULT;

-- One partition per month from the oldest row to three months ahead.
DO $$
DECLARE m date := date_trunc('month', COALESCE((SELECT min(created_at) FROM audit_logs_unpartitioned), now()))::date;
BEGIN
  WHILE m <= (date_trunc('month', now()) + interval '3 months')::date LOOP
    EXECUTE format('CREATE TABLE %I PARTITION OF audit_logs FOR VALUES FROM (%L) TO (%L)',
      'audit_logs_' || to_char(m, 'YYYY_MM'), m, (m + interval '1 month')::date);
    m := (m + interval '1 month')::date;
  END LOOP;
END $$;

INSERT INTO "audit_logs" SELECT * FROM "audit_logs_unpartitioned";
DROP TABLE "audit_logs_unpartitioned";

-- Keep audit_logs append-only with no gap (prisma/sql/001_audit_append_only.sql re-applies
-- the same triggers after every deploy). Row triggers on a partitioned table apply to every
-- partition; retention drops whole expired months instead of deleting rows.
-- The function is defined here too, so this works on a fresh database where 001 has not run yet.
CREATE OR REPLACE FUNCTION audit_logs_block_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only (% blocked)', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION audit_logs_block_mutation();
CREATE TRIGGER audit_logs_no_truncate BEFORE TRUNCATE ON audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION audit_logs_block_mutation();
