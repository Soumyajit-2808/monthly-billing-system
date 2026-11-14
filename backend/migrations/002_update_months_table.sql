-- Migration: 002_update_months_table.sql
-- Description: Drop obsolete global (month, year) constraint so each user can have their own months,
--              relying on existing unique_user_month_year constraint.
--              Add created_at timestamp column for tracking.

ALTER TABLE months DROP CONSTRAINT IF EXISTS months_month_year_key;

ALTER TABLE months ADD COLUMN IF NOT EXISTS created_at TIMESTAMP WITHOUT TIME ZONE DEFAULT CURRENT_TIMESTAMP;
