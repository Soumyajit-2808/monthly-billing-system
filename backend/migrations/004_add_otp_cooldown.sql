-- Migration: 004_add_otp_cooldown.sql
-- Description: Adds verification_otp_sent_at timestamp column to users table
--              for enforcing a 60-second cooldown between OTP requests.

ALTER TABLE users ADD COLUMN IF NOT EXISTS verification_otp_sent_at TIMESTAMP WITHOUT TIME ZONE;
