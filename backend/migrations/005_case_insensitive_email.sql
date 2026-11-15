-- Migration: 005_case_insensitive_email.sql
-- Description: Adds a unique index on LOWER(email) in the users table
--              to enforce case-insensitive email uniqueness at the database level.

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(email));
