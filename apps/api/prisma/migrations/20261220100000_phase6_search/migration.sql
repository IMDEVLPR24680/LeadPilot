-- Phase 6, found by the load tests at 1M companies (docs/load-test-results.md).

-- Lead search: substring matches on name, domain and city use trigram indexes instead of
-- reading every row. pg_trgm ships with PostgreSQL and is allowed on Amazon RDS.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX "companies_name_trgm_idx" ON "companies" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "companies_domain_trgm_idx" ON "companies" USING GIN ("domain" gin_trgm_ops);
CREATE INDEX "companies_city_trgm_idx" ON "companies" USING GIN ("city" gin_trgm_ops);

-- The lead table's default order (newest first) with no filter: read in index order
-- instead of sorting every row.
CREATE INDEX "companies_collected_at_idx" ON "companies"("collected_at");

-- The lead table's other sort orders (by name, by category confidence).
CREATE INDEX "companies_normalized_name_idx" ON "companies"("normalized_name");
CREATE INDEX "companies_industry_confidence_idx" ON "companies"("industry_confidence");

-- Analytics: new leads per industry in a date range.
CREATE INDEX "companies_industry_id_created_at_idx" ON "companies"("industry_id", "created_at");

-- Review queue: status = review, lowest confidence first, blanks on top (matches ORDER BY ... ASC NULLS FIRST, id).
CREATE INDEX "companies_status_confidence_idx" ON "companies"("status", "industry_confidence" ASC NULLS FIRST, "id");
