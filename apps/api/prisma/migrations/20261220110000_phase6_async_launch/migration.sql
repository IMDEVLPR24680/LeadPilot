-- Large audiences are built by the worker: the campaign waits in "launching" meanwhile (P6).
ALTER TYPE "CampaignStatus" ADD VALUE 'launching' AFTER 'draft';
