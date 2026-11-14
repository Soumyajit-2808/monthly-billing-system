-- Migration: 003_add_localization_preferences.sql
-- Description: Adds language_preference and digit_preference columns to user_profiles table idempotently

ALTER TABLE user_profiles
ADD COLUMN IF NOT EXISTS language_preference VARCHAR(10) DEFAULT 'bn';

ALTER TABLE user_profiles
ADD COLUMN IF NOT EXISTS digit_preference VARCHAR(10) DEFAULT 'en';
