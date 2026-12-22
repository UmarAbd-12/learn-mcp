-- 0010_tasks.sql
-- Extends reports to track MCP Task lifecycle (input_required, cancelled, progress_pct, elicitation prompt).

ALTER TABLE reports DROP CONSTRAINT IF EXISTS reports_status_check;
ALTER TABLE reports
  ADD CONSTRAINT reports_status_check
  CHECK (status IN ('running', 'input_required', 'awaiting_approval', 'published', 'refused', 'cancelled', 'failed'));

ALTER TABLE reports ADD COLUMN IF NOT EXISTS progress_pct INTEGER NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100);
ALTER TABLE reports ADD COLUMN IF NOT EXISTS input_prompt JSONB;
