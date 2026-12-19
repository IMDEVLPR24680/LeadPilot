-- Leads that came from a CSV upload get their own source type (GDPR record of source).
ALTER TYPE "SourceType" ADD VALUE 'import';
