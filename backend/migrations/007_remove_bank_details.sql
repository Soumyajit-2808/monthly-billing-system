-- Migration 007: Remove unnecessary bank-related columns from user_profiles
-- The actual physical billing forms do not contain any fields for bank details.
-- Drops: bank_account_number, bank_name, branch_name, ifsc_code

ALTER TABLE user_profiles
    DROP COLUMN IF EXISTS bank_account_number,
    DROP COLUMN IF EXISTS bank_name,
    DROP COLUMN IF EXISTS branch_name,
    DROP COLUMN IF EXISTS ifsc_code;
