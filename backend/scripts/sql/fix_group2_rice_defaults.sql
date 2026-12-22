-- ============================================================================
-- Manual Reference Script: fix_group2_rice_defaults.sql
-- Purpose: Correct the column default (0.750 -> 0.075) introduced by
--          Migration 023 on public.app_rate_configurations, and ONLY update
--          rows that still hold the exact unedited 0.750 default value.
--
-- IMPORTANT:
-- - Stored outside backend/migrations/ intentionally so migrate.js's
--   closed-world checksum runner is unaffected.
-- - DO NOT execute against production without explicit authorization.
-- - Take and verify a database backup first.
-- ============================================================================

BEGIN;

-- 1. Correct column defaults for future inserts
ALTER TABLE public.app_rate_configurations
    ALTER COLUMN rice_g2_mother SET DEFAULT 0.075,
    ALTER COLUMN rice_g2_child SET DEFAULT 0.075;

-- 2. Preview affected rows before updating (optional standalone SELECT)
-- SELECT schedule_id, version, rice_g2_mother, rice_g2_child
-- FROM public.app_rate_configurations
-- WHERE rice_g2_mother = 0.750 OR rice_g2_child = 0.750;

-- 3. Update ONLY rows still holding the exact incorrect 0.750 default.
--    Does NOT overwrite custom user-configured values.
UPDATE public.app_rate_configurations
SET
    rice_g2_mother = CASE WHEN rice_g2_mother = 0.750 THEN 0.075 ELSE rice_g2_mother END,
    rice_g2_child  = CASE WHEN rice_g2_child  = 0.750 THEN 0.075 ELSE rice_g2_child  END,
    version = version + 1,
    updated_at = NOW()
WHERE rice_g2_mother = 0.750 OR rice_g2_child = 0.750;

COMMIT;
