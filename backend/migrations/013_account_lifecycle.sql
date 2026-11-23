-- ============================================================================
-- Migration: 013_account_lifecycle.sql
-- Description: Establishes account lifecycle schema, session versioning, and reset tokens:
--              1. Adds token_version INTEGER NOT NULL DEFAULT 1 to public.users.
--              2. Adds password_changed_at TIMESTAMPTZ to public.users.
--              3. Adds password_reset_token_hash VARCHAR(64) to public.users.
--              4. Adds password_reset_expires_at TIMESTAMPTZ to public.users.
--              5. Creates partial index on password_reset_token_hash.
--              6. Creates composite index for deterministic administrative user queries.
-- Milestone: 8F
-- Architecture Note:
--   Adding columns with constant defaults in PostgreSQL 11+ is an instantaneous
--   metadata-only operation (zero table rewrite, zero exclusive table lock).
--   Preserves all existing active user sessions with token_version = 1.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. USER ACCOUNT LIFECYCLE & SESSION VERSIONING COLUMNS
-- ----------------------------------------------------------------------------

ALTER TABLE public.users
    ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS password_reset_token_hash VARCHAR(64),
    ADD COLUMN IF NOT EXISTS password_reset_expires_at TIMESTAMPTZ;

-- Ensure default remains explicit if columns pre-existed without defaults
ALTER TABLE public.users
    ALTER COLUMN token_version SET DEFAULT 1;

-- ----------------------------------------------------------------------------
-- 2. PARTIAL INDEX FOR FAST RESET TOKEN LOOKUPS
-- ----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_users_password_reset_token_hash
    ON public.users (password_reset_token_hash)
    WHERE password_reset_token_hash IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 3. COMPOSITE INDEX FOR DETERMINISTIC ADMINISTRATIVE USER QUERIES
-- ----------------------------------------------------------------------------

CREATE INDEX IF NOT EXISTS idx_users_created_at_id
    ON public.users (created_at DESC, id DESC);
